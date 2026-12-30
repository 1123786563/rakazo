import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export const sessionCounts = { registered: 1, active: 4, changed: 1, resumed: 4, signedOut: 0 };

// Registration and the password change happen in Web. This observer never signs in.
export async function sessionJourney({ cli, sql, code, bot, email, save, textOf }) {
  const replacement = { email, password: randomBytes(16).toString("hex") };
  await save("private/replacement.json", replacement);
  const stages = Object.keys(sessionCounts);
  let original, previous;
  const initial = new Set();
  console.log("Register in Web, create", bot, "and send", `Browser${code}`);
  console.log("Verify in order", stages.join(" | "), "| quit");
  for await (const line of cli) {
    const stage = line.trim();
    if (stage === "quit") break;
    if (stage !== stages[0]) {
      console.log("Expected", stages[0]);
      continue;
    }
    const { id: userId } = await sql.user.findUniqueOrThrow({
      where: { email },
      select: { id: true },
    });
    const bots = await sql.bot.findMany({ where: { userId, name: bot }, select: { id: true } });
    assert.equal(bots.length, 1);
    const botId = bots[0].id;
    const { id: threadId } = await sql.thread.findUniqueOrThrow({
      where: { botId },
      select: { id: true },
    });
    const messages = await sql.message.findMany({
      where: { threadId },
      orderBy: { seq: "asc" },
      select: { id: true, role: true, blocks: true, authorUserId: true, runId: true },
    });
    const users = messages.filter((m) => m.role === "user");
    assert.deepEqual(users.map(textOf), [`Browser${code}`]);
    assert.equal(users[0].authorUserId, userId);
    const reply = messages.at(-1);
    assert.equal(reply.role, "bot");
    assert.ok(reply.runId && reply.runId === users[0].runId);
    const runs = await sql.run.findMany({
      where: { threadId },
      select: { id: true, status: true },
    });
    assert.deepEqual(runs, [{ id: reply.runId, status: "completed" }]);
    assert.ok(textOf(reply).includes(`Browser${code}`));
    const history = {
      botId,
      threadId,
      name: bot,
      ids: messages.map((m) => m.id),
      users: users.map(textOf),
    };
    const sessions = await sql.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    const ids = sessions.map((s) => s.id);
    assert.equal(ids.length, sessionCounts[stage], "Unexpected number of active sessions");
    if (stage === "registered") {
      original = history;
      await save("history.json", history);
    }
    assert.deepEqual(history, original);
    if (stage === "active" || stage === "resumed") {
      assert.ok(ids.includes(previous[0]), "Web session was not preserved during client sign-ins");
    }
    if (stage === "active") for (const id of ids) initial.add(id);
    const oldSessions = ids.filter((id) => initial.has(id)).length;
    if (stage === "changed" || stage === "resumed") {
      assert.equal(oldSessions, 0, "Old sessions still active after password change");
    }
    if (stage === "changed") await save("private/account.json", replacement);
    await save(`account-${stage}.json`, { history, count: ids.length, oldSessions });
    console.log("Verified", stage, "sessions", ids.length, "messages", history.ids.length);
    previous = ids;
    stages.shift();
    if (!stages.length) return;
  }
  throw new Error("Session journey ended before all clients signed out");
}
