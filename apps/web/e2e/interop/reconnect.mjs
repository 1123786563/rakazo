import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { ComposioConnector, FakeComposioClient } from "@rakazo/adapters";
import { asSystem, createDb } from "@rakazo/db";
import { withClientApi } from "@rakazo/testkit/client-api";
import { createWebServer } from "../../server/standalone-server.ts";
import { lostReceipt } from "./lost-receipt.mjs";
import { provisionNativeAccount } from "./native-flow.mjs";
import { networkGate } from "./network-gate.mjs";
import { roleJourney, verifyPersonal } from "./relay-roles.mjs";
import { auditRelay } from "./relay-storage.mjs";
import { sessionJourney } from "./session-journey.mjs";

// The operator uses real clients. Only the dedicated loopback sockets are interrupted.
process.umask(0o077);
const root = await realpath(process.argv[2]);
assert.ok([undefined, "--account", "--roles"].includes(process.argv[3]));
const checkRoles = process.argv[3] === "--roles";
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
const outgoing = {
  web: `Browser${code}`,
  ios: `Iphone${code}`,
  android: `Android${code}`,
  desktop: markers.web,
};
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
    const receipt = lostReceipt();
    await start(
      undefined,
      receipt.response,
      checkRoles
        ? { composio: new ComposioConnector({ client: new FakeComposioClient() }) }
        : undefined,
    );
    const gate = await networkGate(createWebServer(root, process.env), receipt);
    const cli = createInterface({ input: process.stdin });
    const db = createDb(process.env.DATABASE_URL);
    const sql = asSystem(db.prisma, "read the isolated reconnect test's message sequence");
    let botId, active;
    const checked = [];
    try {
      await save("private/account.json", { email, password });
      await save("plan.json", { code, bot, renamed, markers });
      if (process.argv[3] === "--account") {
        await sessionJourney({ cli, sql, code, bot, email, save, textOf });
        return;
      }
      const {
        call,
        me,
        request,
        botId: chiefId,
        logout,
      } = await provisionNativeAccount({ api, origin, email, password });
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
      console.log(
        "Receipt trial: drop <sender> | retry | receipts | closed <removed|ios|android|web|desktop>",
      );
      console.log("Shared attachment trial: finish-preview");
      const stages = ["removed", "ios", "android", "web", "desktop"];
      const roles =
        checkRoles && roleJourney({ api, origin, email, code, me, call, request, sql, save });
      let restored;
      for await (const line of cli) {
        const [cmd, receiver, sender] = line.trim().split(/\s+/);
        if (cmd === "quit") break;
        if (roles && cmd === "role") {
          await roles(receiver);
          if (receiver === "finish") {
            const personal = await history();
            assert.deepEqual(
              personal,
              JSON.parse(await readFile(path.join(root, "history.json"), "utf8")),
            );
            const introduction = await verifyPersonal(sql, personal);
            await logout();
            assert.equal(await sql.session.count({ where: { userId: me.userId } }), 0);
            await save("role-reads.json", gate.roleReads);
            await save("closure.json", { activeSessions: 0, introduction });
            return;
          }
          continue;
        }
        try {
          if (cmd === "status") {
            console.log(JSON.stringify(gate.snapshots()));
            console.log(JSON.stringify(receipt.status()));
            continue;
          }
          if (cmd === "drop") {
            assert.ok(clients.includes(receiver) && gate.snapshots()[receiver].live > 0);
            const before = await history();
            receipt.arm(receiver, outgoing[receiver], before);
            await save(`before-retry-${receiver}.json`, before);
            console.log("Drop only the next accepted response for", receiver, outgoing[receiver]);
            continue;
          }
          if (cmd === "retry") {
            const current = await history();
            const proof = await receipt.check(sql, current);
            await save(`retry-${proof.name}.json`, proof);
            await save("history.json", current);
            console.log("Verified one retry and one reply for", proof.name, current.ids.length);
            continue;
          }
          if (cmd === "receipts") {
            assert.deepEqual(checked, ["web"]);
            const current = await history();
            const proofs = receipt.complete(clients, current);
            assert.equal(current.name, renamed);
            assert.deepEqual(current.users, [
              outgoing.web,
              outgoing.ios,
              outgoing.android,
              outgoing.desktop,
            ]);
            const count = await sql.session.count({ where: { userId: me.userId } });
            assert.equal(count, 5);
            restored = current;
            await save("receipts.json", { proofs, restored, sessions: count - 1 });
            console.log("Verified all retries after restart", restored.ids.length);
            continue;
          }
          if (cmd === "closed") {
            assert.ok(restored && receiver === stages[0], "Verify retries and log out in order");
            const bots = await sql.bot.count({ where: { id: restored.botId } });
            const threads = await sql.thread.count({ where: { id: restored.threadId } });
            assert.equal(bots, 0);
            assert.equal(threads, 0);
            const remaining = await call("bots/list");
            assert.deepEqual(
              remaining.map((b) => b.id),
              [chiefId],
            );
            const { messages, run } = await call("threads/get", { botId: chiefId });
            assert.equal(run, null);
            assert.deepEqual(messages.filter((m) => m.role === "user").map(textOf), [
              `Retained${code}`,
            ]);
            const count = await sql.session.count({ where: { userId: me.userId } });
            assert.equal(count, stages.length);
            await save("retained.json", { botId: chiefId });
            await save(`closed-${receiver}.json`, { bots, threads, sessions: count - 1, chiefId });
            console.log("Checked", receiver, "Remaining clients", count - 1);
            stages.shift();
            if (stages.length) continue;
            await logout();
            assert.equal(await sql.session.count({ where: { userId: me.userId } }), 0);
            await save("closure.json", { activeSessions: 0 });
            return;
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
          if (cmd === "finish-preview") {
            assert.ok(!active && checked.length === 0, "Use a fresh stack for preview removal");
            const shared = JSON.parse(await readFile(path.join(root, "shared.json"), "utf8"));
            assert.ok(shared.file?.id && shared.spaceId);
            const { spaceId, file } = shared;
            const membership = await sql.spaceMember.count({
              where: { spaceId, userId: me.userId },
            });
            assert.equal(membership, 0);
            const kept = await sql.artifact.findUniqueOrThrow({
              where: { id: file.id },
              select: { name: true, spaceId: true, size: true, userId: true },
            });
            assert.equal(kept.spaceId, spaceId);
            assert.equal(kept.name, `Proof${code}.txt`);
            assert.equal(Number(kept.size), Buffer.byteLength(`Sample${code}`));
            assert.notEqual(kept.userId, me.userId);
            const personal = await history();
            assert.equal(personal.name, renamed);
            assert.deepEqual(personal.users, [outgoing.web]);
            assert.equal(await sql.session.count({ where: { userId: me.userId } }), 1);
            await logout();
            const activeSessions = await sql.session.count({ where: { userId: me.userId } });
            assert.equal(activeSessions, 0);
            await save("preview.json", { personal, membership, file, activeSessions });
            return;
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
