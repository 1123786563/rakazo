import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { asSystem, createDb } from "@rakazo/db";
import { withClientApi } from "@rakazo/testkit/client-api";
import { createWebServer } from "../../server/standalone-server.ts";
import { provisionNativeAccount } from "./native-flow.mjs";
import { networkGate } from "./network-gate.mjs";
import { auditRelay } from "./relay-storage.mjs";

// The operator uses real clients. Only the dedicated loopback sockets are interrupted.
process.umask(0o077);
const root = await realpath(process.argv[2]);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
const origin = "http://127.0.0.1:5195",
  api = "http://127.0.0.1:3195";
const secret = path.join(root, "private");
await mkdir(secret);
const code = randomBytes(3).toString("hex");
const email = `qa${randomBytes(8).toString("hex")}@example.test`;
const password = randomBytes(16).toString("hex");
const bot = `Relay${code}`;
const renamed = `Sync${code}`;
const clients = ["web", "desktop", "ios", "android"];
const markers = Object.fromEntries(clients.map((name) => [name, `Gap${name}${code}`]));
const save = (file, data) => writeFile(path.join(root, file), `${JSON.stringify(data, null, 2)}\n`);
const textOf = (message) =>
  message.blocks
    .filter((b) => b.kind === "text")
    .map((b) => b.text)
    .join("");
await withClientApi(
  path.join(secret, "data"),
  "scripted",
  async (start) => {
    await start();
    const gate = await networkGate(createWebServer(root, process.env));
    const cli = createInterface({ input: process.stdin });
    const db = createDb(process.env.DATABASE_URL);
    const sql = asSystem(db.prisma, "read the isolated reconnect test's message sequence");
    let botId, active;
    const checked = [];
    try {
      const { call, me } = await provisionNativeAccount({ api, origin, email, password });
      await save("private/account.json", { email, password });
      await save("plan.json", { code, bot, renamed, markers });
      async function history() {
        const bots = await call("bots/list");
        const matches = bots.filter((row) => [bot, renamed].includes(row.name));
        assert.equal(matches.length, 1, "Create the named test Bot in Web first");
        botId ??= matches[0].id;
        assert.equal(matches[0].id, botId);
        const { threadId, messages, run } = await call("threads/get", { botId });
        assert.equal(run, null, "Wait for the offline model to finish");
        const persisted = await sql.message.findMany({
          where: { threadId },
          orderBy: { seq: "asc" },
          select: { id: true, seq: true, role: true, authorUserId: true },
        });
        assert.deepEqual(
          messages.map(({ id, seq, role }) => ({ id, seq, role })),
          persisted.map(({ id, seq, role }) => ({ id, seq, role })),
        );
        assert.ok(
          persisted.filter((m) => m.role === "user").every((m) => m.authorUserId === me.userId),
        );
        const ids = messages.map((m) => m.id);
        assert.equal(new Set(ids).size, ids.length);
        return {
          botId,
          threadId,
          name: matches[0].name,
          ids,
          users: messages.filter((m) => m.role === "user").map(textOf),
          lastReply: messages.at(-1)?.role === "bot" ? textOf(messages.at(-1)) : "",
        };
      }
      console.log("Ready", origin, bot, renamed, markers);
      console.log(
        "status | history | cut <receiver> <sender> | restore | check | audit <stage> | finish | quit",
      );
      for await (const line of cli) {
        const [cmd, receiver, sender] = line.trim().split(/\s+/);
        if (cmd === "quit") break;
        try {
          if (cmd === "status") {
            console.log(JSON.stringify(gate.snapshots()));
            continue;
          }
          if (cmd === "history") {
            const data = await history();
            await save("history.json", data);
            console.log(data.name, data.ids.length, data.users);
            continue;
          }
          if (cmd === "audit") {
            console.log(await auditRelay(sql, root, receiver));
            continue;
          }
          if (cmd === "cut") {
            assert.ok(
              !active &&
                clients.includes(receiver) &&
                clients.includes(sender) &&
                receiver !== sender,
            );
            assert.ok(!checked.includes(receiver));
            const before = await history();
            const marker = markers[receiver];
            assert.ok(!before.users.includes(marker));
            const counters = gate.snapshots();
            assert.ok(counters[sender].live > 0, "The sending client must also be connected");
            await gate.cut(receiver);
            active = { receiver, sender, marker, before, counters, cut: Date.now() };
            await save(`${receiver}-offline.json`, active);
            console.log("Disconnected", receiver, "Send once from", sender, marker);
            continue;
          }
          assert.ok(active || cmd === "finish", "Cut one receiver first");
          if (cmd === "restore") {
            assert.ok(!active.restored);
            const { before, sender, receiver, marker, counters } = active;
            const current = await history();
            assert.deepEqual(current.users, [...before.users, marker]);
            assert.equal(current.ids.length, before.ids.length + 2);
            assert.deepEqual(current.ids.slice(0, -2), before.ids);
            assert.ok(current.lastReply.includes(marker), "Expected a reply to this submission");
            const during = gate.snapshots();
            assert.equal(during[sender].sends, counters[sender].sends + 1);
            assert.ok(during[receiver].offline && during[receiver].live === 0);
            assert.ok(
              during[receiver].rejected > counters[receiver].rejected,
              "No reconnect attempted while offline",
            );
            active.during = during;
            active.current = current;
            await save(`${receiver}-committed.json`, active);
            gate.resume(receiver);
            active.restored = Date.now();
            console.log("Online", receiver, "Inspect the visible message before reloading");
            continue;
          }
          if (cmd === "check") {
            assert.ok(active.restored);
            const { receiver, counters, current } = active;
            const after = gate.snapshots()[receiver];
            assert.ok(
              after.opens > counters[receiver].opens && after.live > 0,
              "No new live subscription",
            );
            assert.equal(after.documents, counters[receiver].documents, "Client document reloaded");
            assert.deepEqual(await history(), current);
            await save(`${receiver}-online.json`, { ...active, after, checked: Date.now() });
            checked.push(receiver);
            active = undefined;
            console.log("Reconnected", receiver, "without document reload. Checked", checked);
            continue;
          }
          if (cmd === "finish") {
            assert.deepEqual([...checked].sort(), [...clients].sort());
            const final = await history();
            for (const marker of Object.values(markers))
              assert.equal(final.users.filter((v) => v === marker).length, 1);
            await save("network.json", { checked, final });
            console.log("Network and storage checks completed. Verify UI receipts separately.");
            return;
          }
          console.log("Unknown command");
        } catch (error) {
          if (!(error instanceof assert.AssertionError)) throw error;
          console.log("Not accepted", error.message.split("\n")[0].slice(0, 170));
        }
      }
      process.exitCode = 1;
    } finally {
      cli.close();
      await gate.close();
      await db.prisma.$disconnect();
      await db.pool.end();
      await rm(secret, { recursive: true, force: true });
    }
  },
  3195,
);
