import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fixtureSession, provisionNativeAccount } from "./native-flow.mjs";

export async function relayAccess(root, action) {
  assert.equal(path.dirname(await realpath(root)), await realpath(".tmp"));
  assert.match(path.basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
  const services = { api: "http://127.0.0.1:3195", origin: "http://127.0.0.1:5195" };
  const read = async (name) => JSON.parse(await readFile(path.join(root, `${name}.json`), "utf8"));
  const save = async (name, value) =>
    writeFile(path.join(root, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  const { code, renamed } = await read("plan");
  const personal = await read("history");
  assert.equal(personal.name, renamed);
  const account = await read("private/account");
  assert.match(account.email, /^qa[a-f0-9]{16}@example[.]test$/);
  const member = await fixtureSession({ ...services, ...account });
  let owner;
  try {
    const { userId } = await member.call("me");
    const original = await member.call("threads/get", { botId: personal.botId });
    assert.equal(original.threadId, personal.threadId);
    assert.deepEqual(
      original.messages.map((m) => m.id),
      personal.ids,
    );
    if (action === "invite") {
      const credentials = {
        email: `owner${code}@example.test`,
        password: randomBytes(16).toString("hex"),
      };
      await save("private/owner", credentials);
      owner = await provisionNativeAccount({ ...services, ...credentials }, "Owner");
      const { id: spaceId } = await owner.call("spaces/create", { name: `Shared ${code}` });
      const { url } = await owner.call("spaces/invites/create", { spaceId });
      await member.call("spaces/invites/accept", { token: new URL(url).pathname.split("/").pop() });
      const name = `Access${code}`,
        text = `Shared${code}`;
      const { id: botId } = await owner.call(
        "bots/create",
        { name, description: "", computerMode: "team" },
        spaceId,
      );
      await owner.call("threads/send", { botId, text }, spaceId);
      const { members } = await owner.call("spaces/members/list", { spaceId });
      assert.equal(members.length, 2);
      assert.ok(members.some((m) => m.userId === userId));
      const shared = await member.call("threads/get", { botId }, spaceId);
      assert.equal(shared.botId, botId);
      assert.ok(
        shared.messages.some(
          (m) => m.role === "user" && m.blocks.some((b) => b.kind === "text" && b.text === text),
        ),
      );
      await save("shared", {
        spaceId,
        botId,
        name,
        text,
        threadId: shared.threadId,
        members: members.length,
      });
    } else {
      assert.equal(action, "remove");
      const shared = await read("shared");
      const { spaceId, botId } = shared;
      const credentials = await read("private/owner");
      assert.equal(credentials.email, `owner${code}@example.test`);
      owner = await fixtureSession({ ...services, ...credentials });
      assert.equal(
        (await member.call("threads/get", { botId }, spaceId)).threadId,
        shared.threadId,
      );
      assert.equal((await owner.call("spaces/members/remove", { spaceId, userId })).ok, true);
      const denied = await member.request("threads/get", { botId }, spaceId);
      assert.equal(denied.status, 401);
      assert.equal((await denied.json()).json?.messages, undefined);
      const { members } = await owner.call("spaces/members/list", { spaceId });
      assert.equal(members.length, 1);
      assert.ok(!members.some((m) => m.userId === userId));
      assert.equal((await owner.call("threads/get", { botId }, spaceId)).threadId, shared.threadId);
      const retained = await member.call("threads/get", { botId: personal.botId });
      assert.deepEqual(
        retained.messages.map((m) => m.id),
        personal.ids,
      );
      await save("permissions", {
        members: 1,
        memberRead: denied.status,
        ownerRead: 200,
        retained: retained.messages.length,
      });
    }
  } finally {
    await Promise.all([member.logout(), owner?.logout()]);
  }
}

if (import.meta.main) await relayAccess(await realpath(process.argv[2]), process.argv[3]);
