// Keep the historical 234-card manifest intact. Only an explicit, independently
// checked registration or supplement may bridge a native card beyond it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  publishedBook as book,
  effective,
  inspect,
  manifest,
  registered,
  snapshot,
  sources,
} from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import { extend, loadPlan, root } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { pins } from "./registrations.mjs";

export { registered };

export const SUPPLEMENTS = "docs/projects/super-agent/supplements.json";
const fields = [
  "book",
  "bookHash",
  "dependencyCodes",
  "minutes",
  "specHash",
  "test",
  "title",
  "writes",
];

function top() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return root;
  }
}

export function supplements() {
  const file = join(top(), SUPPLEMENTS);
  if (!existsSync(file)) return {};
  const data = JSON.parse(readFileSync(file, "utf8"));
  assert(
    data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      isDeepStrictEqual(Object.keys(data).sort(), ["cards", "version"]) &&
      data.version === 1 &&
      data.cards &&
      typeof data.cards === "object" &&
      !Array.isArray(data.cards),
    "增补清单格式不符",
  );
  for (const [id, entry] of Object.entries(data.cards)) {
    assert(/^X\d{4,}$/.test(id), `增补清单编号无效 ${id}`);
    assert(
      entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        isDeepStrictEqual(Object.keys(entry).sort(), fields) &&
        typeof entry.title === "string" &&
        typeof entry.test === "string" &&
        typeof entry.book === "string" &&
        Number.isSafeInteger(entry.minutes) &&
        typeof entry.specHash === "string" &&
        /^[0-9a-f]{64}$/.test(entry.specHash) &&
        typeof entry.bookHash === "string" &&
        /^[0-9a-f]{64}$/.test(entry.bookHash) &&
        Array.isArray(entry.writes) &&
        entry.writes.every((item) => typeof item === "string") &&
        Array.isArray(entry.dependencyCodes) &&
        entry.dependencyCodes.every((item) => typeof item === "string"),
      `${id} 增补登记字段不符`,
    );
    assert.equal(new Set(entry.writes).size, entry.writes.length, `${id} 写权重复`);
    assert.equal(
      new Set(entry.dependencyCodes).size,
      entry.dependencyCodes.length,
      `${id} 依赖重复`,
    );
  }
  return data.cards;
}

// A supplement is evidence-backed only when the published native spec, its
// version, test, write scope, dependencies and committed task book all agree.
export function supplementImports(
  plan,
  disk,
  { history, receipts = pins, base = null, git = null } = {},
) {
  const imports = {};
  for (const [id, entry] of Object.entries(supplements())) {
    const card = plan.map.get(id);
    const spec = disk[id];
    assert(card?.extension && spec, `${id} 缺少原生增补规格`);
    assert(!history[id], `${id} 已在历史清单`);
    assert(!receipts[id], `${id} 已有候选登记`);
    assert.equal(entry.specHash, spec.specHash, `${id} 规格摘要不符`);
    assert.equal(entry.title, spec.title, `${id} 标题不符`);
    assert.equal(entry.minutes, spec.minutes, `${id} 工时不符`);
    assert.equal(entry.test, spec.test, `${id} 测试路径不符`);
    assert.deepEqual([...entry.writes].sort(), [...spec.writes].sort(), `${id} 写权不符`);
    assert.deepEqual(
      [...entry.dependencyCodes].sort(),
      [...spec.dependencyCodes].sort(),
      `${id} 依赖不符`,
    );
    assert.equal(entry.book, spec.path, `${id} 任务书路径不符`);
    let bytes;
    try {
      bytes =
        base && git
          ? git("show", `${base}:${entry.book}`)
          : readFileSync(join(top(), entry.book));
    } catch {
      assert.fail(`${id} 缺少已提交的原生增补任务书`);
    }
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      entry.bookHash,
      `${id} 任务书摘要不符`,
    );
    imports[id] = { ...spec, cards: [] };
  }
  return imports;
}

export function unpinned(plan, ids) {
  if (!ids.size) return plan;
  return {
    ...plan,
    cards: plan.cards.filter((card) => !ids.has(card.id)),
    map: new Map([...plan.map].filter(([id]) => !ids.has(id))),
  };
}

// Reproduce the 234-card planning graph only after checking *all* later
// registrations and supplements. Only this historical simulation excludes them.
export function replayBase(plan = sources()) {
  const ids = new Set(Object.keys(supplements()));
  registered(unpinned(plan, ids), null);
  const extras = supplementImports(plan, manifest(effective(plan)), {
    history: book.imports,
  });
  return extend(
    loadPlan(),
    plan.cards
      .filter(
        (card) => card.extension && !pins[card.id] && !Object.hasOwn(extras, card.id),
      )
      .map((card) => card.spec),
  );
}

if (import.meta.main && process.argv[2] === "--baseline") {
  console.log(JSON.stringify(manifest(effective(replayBase()))));
} else if (import.meta.main && process.argv[2] === "--manifest") {
  const plan = sources();
  replayBase(plan);
  console.log(JSON.stringify(manifest(effective(plan))));
} else if (import.meta.main) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const text = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const head = git("rev-parse", "refs/heads/always-on/integration");
  const file = join(
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    "always-on-plan.sqlite",
  );
  const log = snapshot(file),
    plan = sources();
  const contains = (a, b) =>
    spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root, stdio: "ignore" })
      .status === 0;
  const base = { head, at: 1000 * Number(git("show", "-s", "--format=%ct", head)) };
  const ids = new Set(Object.keys(supplements()));
  const pinned = registered(unpinned(plan, ids), log);
  const extras = supplementImports(plan, manifest(effective(plan, log?.state)), {
    history: book.imports,
    base: base.head,
    git: text,
  });
  const imports = { ...pinned, ...extras };
  const legacy = inspect(plan, book.imports, log, base, contains, book.tasks);
  const result = inspect(plan, imports, log, base, contains, book.tasks);
  const delta = Object.keys(pins).length + Object.keys(extras).length;
  console.log(JSON.stringify({ historical: legacy.status, registrations: delta, ...result }));
  if (!["WAITING", "READY"].includes(result.status)) process.exitCode = 2;
}
