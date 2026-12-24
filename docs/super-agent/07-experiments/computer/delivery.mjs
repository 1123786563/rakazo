import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachmentTool, fromWorkspace } from "../workspace.mjs";

const { fileTools } = await attachmentTool();
const { LocalArtifactStore } = await fromWorkspace("@rakazo/adapters");

// 容器退出后，只接收 probe 输出的合成 CSV。真实文件存储，内存替代数据库和事件。
const { syntheticCsv } = JSON.parse(await readFile(process.argv[2], "utf8"));
const bytes = Buffer.from(syntheticCsv, "base64");
assert.equal(bytes.toString(), "step,status\n1,done\n");
const root = await mkdtemp(join(tmpdir(), "exp08-delivery-"));
const rows = [];
const signals = [];
const artifact = {
  findFirst: async () => null,
  async create({ data }) {
    const record = { id: "synthetic-file", ...data };
    rows.push(record);
    return record;
  },
};
const context = { spaceId: "fixture", userId: "member", signal: new AbortController().signal };
const deps = {
  prisma: {
    run: { findUnique: async () => null },
    artifact,
    $transaction: (work) => work({ artifact, $queryRaw: async () => [] }),
  },
  events: {
    append: async () => {},
    publishSpaceChange: async (space, topic) => signals.push({ space, topic }),
  },
  artifacts: new LocalArtifactStore(root),
  sandbox: {
    async readFile(_, path) {
      if (path !== "bots/helper/delivery.csv") throw new Error("不可读取");
      return bytes;
    },
  },
  maxUploadSizeBytes: bytes.length,
};
const ctx = {
  deps,
  context,
  source: {},
  thread: { id: "thread" },
  bot: { id: "helper" },
  secrets: [],
  runId: "run",
  run: { id: "run", spaceId: "fixture", userId: "member", trigger: "tickets" },
  computer: { mode: "team", get: async () => ({ id: "computer" }) },
};
const attach = (path) =>
  fileTools.attach_file(ctx, {
    executionId: "fixture",
    name: "attach_file",
    args: { path },
    finish: (value) => value,
  });
try {
  const saved = await attach("delivery.csv");
  assert.equal(saved.ok, true, saved.error);
  assert.equal(rows.length, 1);
  assert.equal(saved.artifactId, rows[0].id);
  assert.equal(rows[0].size, bytes.length);
  assert.equal(rows[0].hash, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(rows[0].name, "delivery.csv");
  assert.deepEqual(signals, [{ space: "fixture", topic: "artifacts" }]);
  const reopen = new LocalArtifactStore(root);
  const reread = await reopen.getBounded(rows[0].storageKey, context, bytes.length);
  assert.deepEqual(Buffer.from(reread), bytes);
  await assert.rejects(
    reopen.getBounded(rows[0].storageKey, { ...context, spaceId: "other" }, bytes.length),
    { code: "ENOENT" },
  );
  assert.ok((await attach("../outside.csv")).error);
  deps.maxUploadSizeBytes--;
  assert.match((await attach("delivery.csv")).error, /exceeds/);
  assert.equal(rows.length, 1);
  assert.equal(signals.length, 1);
  console.log(
    JSON.stringify(
      {
        trigger: "tickets",
        rows: rows.length,
        bytes: reread.length,
        sha256: rows[0].hash,
        name: rows[0].name,
        contentSignal: signals[0].topic,
        reopenedAfterGuestExit: true,
        otherSpace: "ENOENT",
        oversizeRejected: true,
        outsideRejected: true,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
