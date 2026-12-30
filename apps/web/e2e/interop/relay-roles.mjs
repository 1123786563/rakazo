import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { provisionNativeAccount } from "./native-flow.mjs";

// A first-focus choice can arrive before the first user message. It never belongs to a run.
export async function verifyPersonal(sql, { threadId, ids }) {
  const messages = await sql.message.findMany({
    where: { threadId },
    orderBy: { seq: "asc" },
    select: { id: true, role: true, runId: true, blocks: true },
  });
  assert.deepEqual(
    messages.map((m) => m.id),
    ids,
  );
  let introduction = null;
  if (messages.length === 3) {
    const first = messages.shift();
    assert.equal(first.role, "bot");
    assert.equal(first.runId, null);
    assert.deepEqual(
      first.blocks.map((block) => block.kind),
      ["choice"],
    );
    introduction = first.id;
  }
  assert.deepEqual(
    messages.map((m) => m.role),
    ["user", "bot"],
  );
  const [sent, reply] = messages;
  assert.ok(sent.runId && reply.runId === sent.runId);
  assert.deepEqual(
    await sql.run.findMany({
      where: { threadId },
      select: { id: true, sourceMessageId: true, status: true },
    }),
    [{ id: sent.runId, sourceMessageId: sent.id, status: "completed" }],
  );
  return introduction;
}

export function roleJourney({ api, origin, email, code, me, call, request, sql, save }) {
  const name = "Studio" + code;
  const marker = "Review" + code;
  const userId = me.userId;
  const audit = "audit/events";
  const inventory = "organizations/integrations";
  const steps = ["invite", "member", "admin", "demote", "remove", "finish"];
  let owner, organizationId, home, memberSpace, filter;
  return async (step) => {
    const started = Date.now();
    assert.equal(step, steps.shift());
    if (step === "invite") {
      owner = await provisionNativeAccount(
        {
          api,
          origin,
          email: "owner" + code + "@example.test",
          password: randomBytes(16).toString("hex"),
        },
        "Owner",
      );
      const org = await owner.call("organizations/create", { name });
      organizationId = org.id;
      home = org.defaultSpaceId;
      assert.ok(organizationId && home);
      const { url } = await owner.call(
        "organizations/invitations/create",
        { organizationId, email },
        home,
      );
      const { spaceId } = await call("organizations/invitations/accept", {
        invitationId: new URL(url).pathname.split("/").at(-1),
      });
      memberSpace = spaceId;
      assert.notEqual(memberSpace, home);
      assert.equal(
        await sql.space.count({ where: { organizationId, id: { in: [memberSpace, home] } } }),
        2,
      );
      const { connectionId } = await owner.call(
        "connections/begin",
        {
          provider: "SLACK",
          displayName: "Shared inventory",
        },
        home,
      );
      await owner.call("connections/complete", { connectionId }, home);
      const created = await owner.call("spaces/create", { name: marker }, home);
      filter = { limit: 50, spaceId: created.id };
    }
    if (step === "finish") {
      await owner.logout();
      assert.equal(await sql.session.count({ where: { userId: owner.me.userId } }), 0);
      return;
    }
    const admin = step === "invite" || step === "admin";
    const removed = step === "remove";
    const role = admin ? "admin" : "member";
    if (removed) await owner.call("organizations/members/remove", { organizationId, userId }, home);
    else await owner.call("organizations/members/setRole", { organizationId, userId, role }, home);
    const member = await sql.member.findFirst({
      where: { organizationId, userId },
      select: { role: true },
    });
    assert.deepEqual(member, removed ? null : { role });

    const entries = await request(audit, filter, memberSpace);
    const apps = await request(inventory, {}, memberSpace);
    assert.equal(entries.status, removed ? 401 : 200);
    assert.equal(apps.status, removed ? 401 : admin ? 200 : 403);
    const { events } = await owner.call(audit, filter, home);
    const known = await owner.call(inventory, {}, home);
    assert.ok(events.some((e) => e.action === "space.created" && e.spaceName === marker));
    assert.ok(known.some((app) => app.kind === "app" && app.connectedMembers === 1));
    if (!removed) assert.deepEqual((await entries.json()).json.events, admin ? events : []);
    if (admin) assert.deepEqual((await apps.json()).json, known);
    assert.equal((await call("me")).userId, userId);
    await save("role-" + step + ".json", {
      started,
      name,
      marker,
      role: member?.role ?? null,
      log: entries.status,
      inventory: apps.status,
      ownerEvent: true,
      ownerApp: true,
      personal: true,
    });
    console.log("Permission verified", step, entries.status, apps.status);
  };
}
