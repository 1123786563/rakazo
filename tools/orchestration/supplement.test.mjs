// Offline fixtures for native registrations beyond the frozen historical manifest.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { effective, manifest } from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import { extend, loadPlan } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { read } from "./native.mjs";
import { replayBase, SUPPLEMENTS, supplementImports, supplements, unpinned } from "./reconcile.mjs";

const script = fileURLToPath(new URL("./native.mjs", import.meta.url));
const home = process.cwd();
const published = new URL("../../docs/super-agent/always-on/08-tasks/extensions/", import.meta.url);
const backlog = new URL("../../docs/super-agent/08-planning/backlog.json", import.meta.url);
const registrations = new URL(
  "../../docs/projects/super-agent/registrations.json",
  import.meta.url,
);
const supplementFile = new URL("../../docs/projects/super-agent/supplements.json", import.meta.url);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const specOf = (id) => JSON.parse(readFileSync(new URL(`${id}/spec.json`, published), "utf8"));
const real = readdirSync(published, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => specOf(entry.name))
  .sort((a, b) => a.number - b.number);
// The published manifest bridges the real successors that are already on disk.
// Fixtures model the same shape with synthetic cards, so the real bridged cards
// stay out of the fixture history and their manifest is checked on its own.
const publishedSupplements = existsSync(supplementFile)
  ? JSON.parse(readFileSync(supplementFile, "utf8")).cards
  : {};
const historical = real.filter((spec) => !Object.hasOwn(publishedSupplements, spec.id));

function extra(id, number, deps, test, title, mutation) {
  return {
    ...specOf("X0262"),
    id,
    number,
    deps,
    costs: [10, 15, 35, 20, 10],
    title,
    writes: [],
    existingTest: true,
    test,
    deliver: `只整理 ${deps[0]} 既有测试的参数化写法，不改变实现或断言范围。`,
    good: `原有正例与拒绝用例全部保留，${id} 的新标签在报告中唯一可辨。`,
    bad: `任一拒绝用例被漏跑或合并时，${id} 的套件必须失败并指出对应输入。`,
    method: `直接调用既有函数，逐个确认拒绝错误与标题唯一性，保留全部原有断言完成 ${id}。`,
    mutation,
    limit: `只改 ${deps[0]} 的原有测试文件，不改生产实现、错误类型或共享测试工具。`,
  };
}

const c35 = extra(
  "X0263",
  263,
  ["C35"],
  "packages/testkit/src/goals/timed-recovery.postgres.test.ts",
  "让暂存失败停止后续子进程并保留清理",
  "移除提前退出后的停止守卫，启动数反例必须失败。",
);
const follow = extra(
  "X0264",
  264,
  ["X0263"],
  "packages/testkit/src/goals/timed-recovery-cleanup.test.ts",
  "让清理调用覆盖全部已创建子进程",
  "删去失败后的清理调用，清理数反例必须失败。",
);
const added = [...historical, c35, follow];

function model(additions) {
  const plan = effective(extend(loadPlan(), additions), new Map());
  return { plan, hashes: manifest(plan) };
}
const m = model(added);

function bookText(spec) {
  return `# TASK-${String(spec.number).padStart(4, "0")} ${spec.title}\n\n## 1. 任务目标\n\n${spec.deliver}\n`;
}

function entriesFor(list, mutate = () => {}) {
  const cards = {};
  for (const spec of list) {
    const row = m.hashes[spec.id];
    const entry = {
      specHash: row.specHash,
      title: row.title,
      minutes: row.minutes,
      test: row.test,
      writes: row.writes,
      dependencyCodes: row.dependencyCodes,
      book: row.path,
      bookHash: digest(bookText(spec)),
      ...mutate(spec),
    };
    cards[spec.id] = entry;
  }
  return { version: 1, cards };
}

function fixture(t, { additions = added, supplementsJson = entriesFor([c35, follow]) } = {}) {
  const env = process.env;
  const repo = mkdtempSync(join(tmpdir(), "supplement-"));
  t.after(() => {
    process.env = env;
    process.chdir(home);
    rmSync(repo, { recursive: true, force: true });
  });
  process.env = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
  process.chdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    }).trim();
  git("init", "-q", "--template=", "-b", "main");
  for (const spec of additions) {
    const path = join(repo, "docs/super-agent/always-on/08-tasks/extensions", spec.id);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "spec.json"), JSON.stringify(spec));
    writeFileSync(join(path, `TASK-${String(spec.number).padStart(4, "0")}.md`), bookText(spec));
  }
  if (supplementsJson !== null) {
    mkdirSync(join(repo, "docs/projects/super-agent"), { recursive: true });
    writeFileSync(join(repo, SUPPLEMENTS), JSON.stringify(supplementsJson, null, 2) + "\n");
  }
  // The ordinary card books referenced by frozen mapping rows are not read here.
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "registered");
  const root = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "delivered");
  const delivered = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "integration");
  const base = git("rev-parse", "HEAD");
  let n = 0;
  return {
    repo,
    base,
    git,
    commits: { root, delivered },
    ledger(rows, listed = additions) {
      const file = join(repo, `ledger-${++n}.sqlite`);
      const db = new DatabaseSync(file);
      db.exec(`
        CREATE TABLE events(
         card TEXT NOT NULL,rev INTEGER NOT NULL,data TEXT NOT NULL,
         recorded TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(card,rev)
        ) STRICT;
        CREATE TABLE additions(
         number INTEGER PRIMARY KEY,spec TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) STRICT;`);
      const event = db.prepare("INSERT INTO events VALUES(?,?,?,?)");
      for (const e of rows) event.run(e.id, e.rev, JSON.stringify(e), "2026-01-02 03:04:05");
      const addition = db.prepare("INSERT INTO additions(number,spec) VALUES(?,?)");
      for (const spec of listed) addition.run(spec.number, JSON.stringify(spec));
      db.close();
      return file;
    },
  };
}

function chain(id, c, at, head) {
  const proof = {
    base: at,
    head,
    normal: "正例描述",
    fault: "反例描述",
    control: "故障对照",
    observed: "复验观察记录",
    minutes: [1, 2, 3, 1, 1],
  };
  const run = {
    command: c.command,
    exit: 0,
    skipped: 0,
    passed: 2,
    files: digest(`files ${c.test}`),
    output: digest(`output ${c.test}`),
  };
  const hash = m.hashes[id].specHash;
  const events = [
    {
      id,
      actor: "A",
      op: "claim",
      rev: 1,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: at,
      inputs: {},
      status: "claimed",
    },
    {
      id,
      actor: "A",
      op: "submit",
      rev: 2,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: at,
      inputs: {},
      status: "review",
      proof,
      run,
    },
    {
      id,
      actor: "C",
      op: "review-local",
      rev: 3,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: at,
      inputs: {},
      status: "review",
      proof,
      run,
      local: { ...proof, context: "fresh" },
      localRun: run,
    },
  ];
  return events;
}

const cli = (file, base) =>
  execFileSync(process.execPath, [script, file, base], { encoding: "utf8" });

test("keeps the frozen 698-row history and replays only 234 upstream cards", () => {
  const recorded = supplements();
  assert.equal(recorded.constructor, Object);
  const frozen = JSON.parse(readFileSync(backlog, "utf8")).imports;
  const receipts = JSON.parse(readFileSync(registrations, "utf8"));
  const bridged = real
    .filter((spec) => !frozen[spec.id] && !receipts[spec.id])
    .map((spec) => spec.id)
    .sort();
  assert.deepEqual(Object.keys(recorded).sort(), bridged);
  const rows = manifest(effective(extend(loadPlan(), real), new Map()));
  for (const id of bridged)
    assert.deepEqual(
      recorded[id],
      {
        specHash: rows[id].specHash,
        title: rows[id].title,
        minutes: rows[id].minutes,
        test: rows[id].test,
        writes: rows[id].writes,
        dependencyCodes: rows[id].dependencyCodes,
        book: rows[id].path,
        bookHash: digest(readFileSync(new URL(`../../${rows[id].path}`, import.meta.url), "utf8")),
      },
      id,
    );
  const plan = extend(loadPlan(), real);
  const replayed = replayBase(plan);
  assert.deepEqual(Object.keys(manifest(effective(replayed))).sort(), Object.keys(frozen).sort());
  // The frozen mapping keeps its original draft count.
  const table = readFileSync(
    new URL("../../docs/super-agent/08-planning/unified/mapping.tsv", import.meta.url),
    "utf8",
  ).trimEnd();
  assert.equal(table.split("\n").length - 1, 698);
});

test("admits a registered supplement through its explicit manifest and book digest", (t) => {
  const f = fixture(t);
  const plan = extend(loadPlan(), added);
  const rows = chain("X0263", plan.map.get("X0263"), f.base, f.commits.delivered);
  const out = JSON.parse(cli(f.ledger(rows), f.base));
  assert.equal(Object.keys(out).length, 264);
  assert.deepEqual(
    [out.X0263.status, out.X0263.rev, out.X0263.evidence.specChanged],
    ["pendingCI", 3, true],
  );
  assert.deepEqual([out.X0264.status, out.X0264.rev], ["ready", 0]);
  // The frozen historical cards stay unchanged: no dependency or spec drift.
  assert.equal(out.C18.evidence.specChanged, false);
  assert.equal(out.X0201.evidence.specChanged, false);

  const extras = supplementImports(plan, manifest(effective(plan)), {
    history: JSON.parse(readFileSync(backlog, "utf8")).imports,
  });
  assert.deepEqual(Object.keys(extras).sort(), ["X0263", "X0264"]);
  assert.deepEqual(extras.X0263.cards, []);
  assert.equal(extras.X0263.specHash, m.hashes.X0263.specHash);

  const replayed = replayBase(plan);
  assert.equal(Object.keys(manifest(effective(replayed))).length, 234);
  assert.equal(manifest(effective(replayed)).X0263, undefined);
});

test("rejects a registered extension without an explicit supplement entry", (t) => {
  const f = fixture(t, { supplementsJson: { version: 1, cards: {} } });
  assert.throws(() => replayBase(extend(loadPlan(), added)), /未核对/);
  assert.throws(() => cli(f.ledger([]), f.base), /未核对/);
  const missing = fixture(t, { supplementsJson: entriesFor([c35]) });
  assert.throws(() => replayBase(extend(loadPlan(), added)), /未核对/);
});

test("rejects a supplement entry without a matching published native spec", (t) => {
  const absent = entriesFor([c35, follow], (spec) => ({}));
  const f = fixture(t, {
    additions: historical,
    supplementsJson: { version: 1, cards: { X0263: absent.cards.X0263 } },
  });
  assert.throws(() => replayBase(extend(loadPlan(), historical)), /缺少原生增补规格/);
  assert.throws(() => replayBase(extend(loadPlan(), historical)), /缺少原生增补规格/);
});

test("rejects manifest fields that drift from the committed native spec or book", (t) => {
  const fields = [
    ["specHash", "0".repeat(64), /规格摘要不符/],
    ["title", "漂移标题", /标题不符/],
    ["minutes", 1, /工时不符/],
    ["test", "packages/testkit/src/goals/other.test.ts", /测试路径不符/],
    ["writes", ["packages/testkit/src/goals/x.ts"], /写权不符/],
    ["dependencyCodes", ["C32"], /依赖不符/],
    ["book", "docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-9999.md", /任务书路径不符/],
    ["bookHash", "0".repeat(64), /任务书摘要不符/],
  ];
  for (const [field, value, message] of fields) {
    const f = fixture(t, {
      supplementsJson: entriesFor([c35, follow], (spec) =>
        spec.id === "X0263" ? { [field]: value } : {},
      ),
    });
    assert.throws(() => replayBase(extend(loadPlan(), added)), message, field);
  }
  const f = fixture(t);
  const corrupted = entriesFor([c35, follow]);
  unlinkSync(join(f.repo, "docs/projects/super-agent/supplements.json"));
  writeFileSync(
    join(f.repo, "docs/projects/super-agent/supplements.json"),
    JSON.stringify({
      ...corrupted,
      cards: { ...corrupted.cards, X0263: { ...corrupted.cards.X0263, extra: 1 } },
    }),
  );
  assert.throws(() => supplements(), /增补登记字段不符/);
});

test("rejects a supplement whose committed task book is missing", (t) => {
  const spec = c35;
  const f = fixture(t, { additions: [...historical, spec, follow] });
  f.git("rm", "-q", `docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-0263.md`);
  f.git("commit", "-q", "-m", "drop book");
  assert.throws(() => cli(f.ledger([]), f.git("rev-parse", "HEAD")), /缺少已提交的原生增补任务书/);
});

test("rejects malformed manifests and identities already bridged elsewhere", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.repo, SUPPLEMENTS), JSON.stringify({ version: 2, cards: {} }));
  assert.throws(() => supplements(), /增补清单格式不符/);
  writeFileSync(
    join(f.repo, SUPPLEMENTS),
    JSON.stringify({ version: 1, cards: { A01: entriesFor([c35]).cards.X0263 } }),
  );
  assert.throws(() => supplements(), /增补清单编号无效/);
  writeFileSync(join(f.repo, SUPPLEMENTS), JSON.stringify(entriesFor([c35, follow])));
  const plan = extend(loadPlan(), added);
  const extras = entriesFor([c35, follow]);
  assert.throws(
    () =>
      supplementImports(plan, manifest(effective(plan)), {
        history: { X0263: {} },
      }),
    /已在历史清单/,
  );
  assert.throws(
    () =>
      supplementImports(plan, manifest(effective(plan)), {
        history: {},
        receipts: { X0263: { candidate: "X0001" } },
      }),
    /已有候选登记/,
  );
});

test("binds supplement evidence to the shared native commit, run and dependency checks", (t) => {
  const f = fixture(t);
  const plan = extend(loadPlan(), added);
  const rows = chain("X0263", plan.map.get("X0263"), f.base, f.commits.delivered);
  const run = (events) => read(f.ledger(events), f.base);
  // A review run for another test path is not accepted for the supplement.
  const wrongCommand = rows.map((e) =>
    e.op === "review-local"
      ? { ...e, run: { ...e.run, command: "pnpm exec vitest run packages/other.test.ts" } }
      : e,
  );
  assert.throws(() => run(wrongCommand), /本地复核证据无效 X0263/);
  const missingObserved = rows.map((e) =>
    e.op === "review-local" ? { ...e, local: { ...e.local, observed: "" } } : e,
  );
  assert.throws(() => run(missingObserved), /本地复核证据无效 X0263/);
  // Formal acceptance cannot stand on an unaccepted native dependency.
  const c = plan.map.get("X0263");
  const proof = {
    base: f.base,
    head: f.commits.delivered,
    normal: "正例描述",
    fault: "反例描述",
    control: "故障对照",
    observed: "复验观察记录",
    minutes: [1, 2, 3, 1, 1],
    ci: "passed",
    run: "CI 通过记录",
  };
  const runBody = {
    command: c.command,
    exit: 0,
    skipped: 0,
    passed: 2,
    files: digest(`files ${c.test}`),
    output: digest(`output ${c.test}`),
  };
  const hash = m.hashes.X0263.specHash;
  const formal = [
    {
      id: "X0263",
      actor: "A",
      op: "claim",
      rev: 1,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: f.base,
      inputs: {},
      status: "claimed",
    },
    {
      id: "X0263",
      actor: "A",
      op: "submit",
      rev: 2,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: f.base,
      inputs: {},
      status: "review",
      proof,
      run: runBody,
    },
    {
      id: "X0263",
      actor: "C",
      op: "accept",
      rev: 3,
      cardHash: hash,
      owner: "A",
      reviewer: "C",
      base: f.base,
      inputs: {},
      status: "accepted",
      proof,
      run: runBody,
    },
  ];
  assert.throws(() => run(formal), /原生签收证据无效 X0263/);
});
