import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const sessions = { created: 5, removed: 5, ios: 4, android: 3, desktop: 2, web: 1 };

// One session belongs to the operator of the disposable API. Each real client owns another.
export async function auditRelay(prisma, root, stage) {
  assert.ok(Object.hasOwn(sessions, stage));
  const read = async (file) => JSON.parse(await readFile(path.join(root, `${file}.json`), "utf8"));
  const { code, renamed } = await read("plan");
  const { email } = await read("private/account");
  const original = await read("history");
  const shared = await read("shared");
  const file = await read("desktop/file");
  assert.match(email, /^qa[a-f0-9]{16}@example[.]test$/);
  assert.equal(original.name, renamed);
  const { id: userId } = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const personal = await prisma.bot.findUniqueOrThrow({
    where: { id: original.botId },
    select: { name: true, userId: true, spaceId: true },
  });
  assert.equal(personal.userId, userId);
  assert.equal(personal.name, renamed);
  const { spaceId } = personal;
  const records = await prisma.message.findMany({
    where: { threadId: original.threadId },
    select: { id: true },
    orderBy: { seq: "asc" },
  });
  assert.deepEqual(
    records.map((row) => row.id),
    original.ids,
  );
  const attachments = await prisma.artifact.findMany({
    where: { userId, spaceId, name: `Proof${code}.txt` },
    select: { id: true, size: true, mimeType: true },
  });
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].id, file.artifactId);
  assert.equal(Number(attachments[0].size), Buffer.byteLength(`Sample${code}`));
  assert.equal(attachments[0].mimeType, "text/plain");
  const membership = await prisma.spaceMember.count({ where: { spaceId: shared.spaceId, userId } });
  assert.equal(membership, 0);
  const count = await prisma.session.count({ where: { userId, expiresAt: { gt: new Date() } } });
  assert.equal(count, sessions[stage], "Unexpected sessions in isolated test account");
  const name = `Clean${code}`;
  if (stage === "created") {
    const extra = await prisma.bot.findMany({
      where: { name, userId, spaceId },
      select: { id: true },
    });
    assert.equal(extra.length, 1);
    const botId = extra[0].id;
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { botId },
      select: { id: true },
    });
    const sent = await prisma.message.count({
      where: { threadId: thread.id, role: "user", authorUserId: userId },
    });
    assert.equal(sent, 1);
    await writeFile(
      path.join(root, "remove.json"),
      `${JSON.stringify({ spaceId, botId, threadId: thread.id })}\n`,
    );
  }
  const target = await read("remove");
  assert.equal(target.spaceId, spaceId);
  const bots = await prisma.bot.count({
    where: { OR: [{ id: target.botId }, { name, userId, spaceId }] },
  });
  const threads = await prisma.thread.count({
    where: { OR: [{ botId: target.botId }, { id: target.threadId }] },
  });
  const expected = stage === "created" ? 1 : 0;
  assert.equal(bots, expected);
  assert.equal(threads, expected);
  const receipt = {
    stage,
    bots,
    threads,
    sharedMembership: membership,
    retained: records.length,
    attachments: attachments.length,
    activeSessions: count,
    clientSessions: count - 1,
  };
  await writeFile(path.join(root, `db-${stage}.json`), `${JSON.stringify(receipt, null, 2)}\n`, {
    flag: "wx",
  });
  return receipt;
}
