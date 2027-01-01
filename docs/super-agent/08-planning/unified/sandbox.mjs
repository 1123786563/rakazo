// The only open of the working repository's database is SQLite read-only backup.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { compile, dir, hash, root } from "../../always-on/plan/plan.mjs";

export async function isolated(run) {
  for (const key of [
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_WORK_TREE",
    "RAKAZO_BOARD_WORKTREE",
  ])
    assert(!process.env[key], "请在未指定 " + key + " 的主仓终端运行");
  const work = mkdtempSync(join(tmpdir(), "sa-rehearsal-"));
  try {
    return await run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function withSnapshot(run) {
  return isolated(async (work) => {
    const shared = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: root, encoding: "utf8" },
    ).trim();
    const source = join(shared, "always-on-plan.sqlite");
    assert(existsSync(source), "缺少本机台账，不得以空库代替");
    const db = new DatabaseSync(source, { readOnly: true });
    const capturedAt = new Date().toISOString();
    const copy = join(work, "snapshot.sqlite");
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2500");
      await backup(db, copy);
    } finally {
      db.close();
    }
    return await run({ work, copy, capturedAt });
  });
}
export function fingerprint(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const digest = {};
    for (const table of ["events", "members", "standby", "additions"]) {
      const rows = db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
      digest[table] = { rows: rows.length, sha256: hash(JSON.stringify(rows)) };
    }
    return digest;
  } finally {
    db.close();
  }
}
// Additions recorded in the private snapshot, in ledger number order.
export function additions(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT spec FROM additions ORDER BY number")
      .all()
      .map((r) => JSON.parse(r.spec));
  } finally {
    db.close();
  }
}
// The part of a plan that only the kept cards own. Used for the frozen upstream.
export function restrict(plan, keep) {
  const cut = (value) =>
    Array.isArray(value)
      ? value.filter((id) => keep.has(id))
      : new Set([...value].filter((id) => keep.has(id)));
  const own = (table) =>
    new Map([...table].filter(([id]) => keep.has(id)).map(([id, value]) => [id, cut(value)]));
  const only = (list) => list.filter((x) => keep.has(typeof x === "string" ? x : x.id));
  return {
    ...plan,
    cards: plan.cards.filter((c) => keep.has(c.id)),
    map: new Map([...plan.map].filter(([id]) => keep.has(id))),
    ancestors: own(plan.ancestors),
    children: own(plan.children),
    preparations: new Map([...plan.preparations].filter(([id]) => keep.has(id))),
    writes: new Map(
      [...plan.writes].map(([file, ids]) => [file, cut(ids)]).filter(([, ids]) => ids.length),
    ),
    ordered: only(plan.ordered),
    critical: only(plan.critical),
    order: only(plan.order),
    waves: plan.waves.map((wave) => only(wave.filter(Boolean))),
  };
}

// Write paths outside the native rule. Input anchors, tests, commands and the number
// of writable files keep their existing rules.
export const extraPaths = [
  "pnpm-lock.yaml",
  "infra/sandboxes/cubesandbox/template.Dockerfile",
  "apps/mobile/app/(settings)/integrations.tsx",
];
export const gated = (spec) => spec.writes.some((f) => extraPaths.includes(f.slice(1)));

// Ask the working tree's compiler which of the paths it already accepts for extension
// cards. Any other refusal, a pass outside these paths, or a partial pass stops the run.
export function nativeSupport(spec) {
  compile(spec, true);
  const accepts = (file) => {
    try {
      compile({ ...spec, writes: ["=" + file] }, true);
      return true;
    } catch (e) {
      if (/限定实现文件路径/.test(e.message)) return false;
      throw e;
    }
  };
  assert(!accepts("README.md"), "原生编译器放行了精确路径以外的写入，重新核查路径规则");
  const native = extraPaths.filter(accepts);
  assert(
    native.length === 0 || native.length === extraPaths.length,
    "原生编译器只放行部分精确路径，无法判定：" + JSON.stringify(native),
  );
  return native;
}

// An empty `native` patches write paths in a temporary copy of the native compiler.
// Otherwise the copy stays byte-identical to the working tree.
export async function staging(work, plan, extra, native = []) {
  const mirror = join(work, "mirror"),
    folder = join(mirror, "docs/super-agent/always-on/plan");
  mkdirSync(folder, { recursive: true });
  // Legacy entry-point claims use merge-base. Give only the disposable Git directory
  // access to the existing object store. No worktree or refs in the source repo.
  const objects = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  execFileSync("git", ["init", "-q", "--template="], { cwd: mirror });
  writeFileSync(join(mirror, ".git/objects/info/alternates"), objects + "\n");
  for (const path of [
    "plan.mjs",
    "preparations.json",
    "ledger.mjs",
    "run-report.mjs",
    "parallel.mjs",
    "team.mjs",
    "books.mjs",
    "extensions.mjs",
    "specs",
    "../mechanisms.md",
    "../rollout.md",
    "../08-tasks/extensions",
  ]) {
    cpSync(join(dir, path), join(folder, path), { recursive: true });
  }
  const compiler = join(folder, "plan.mjs");
  if (native.length) assert.deepEqual([...native].toSorted(), [...extraPaths].toSorted());
  else {
    const before = readFileSync(compiler, "utf8"),
      needle = "filePath.test(value.slice(1))";
    assert.equal(before.split(needle).length, 2);
    writeFileSync(
      compiler,
      before.replace(
        needle,
        "(" +
          needle +
          " || (extension && " +
          JSON.stringify(extraPaths) +
          ".includes(value.slice(1))))",
      ),
    );
  }
  for (const c of [...plan.cards, ...extra]) {
    for (const file of [c.path, ...(c.files ?? [...c.writes.map((s) => s.slice(1)), c.test])]) {
      assert(
        (/^(?:apps|packages|infra)\/|^pnpm-lock\.yaml$/.test(file) ||
          (c.id === "A10" && file === "scripts/checks/no-hand-rolled-leases.test.mjs")) &&
          !file.includes(".."),
      );
      if (existsSync(join(root, file)) && !existsSync(join(mirror, file))) {
        mkdirSync(dirname(join(mirror, file)), { recursive: true });
        cpSync(join(root, file), join(mirror, file));
      }
    }
    assert(/^[\w-]+$/.test(c.evidence));
    const evidence = "../results/" + c.evidence + ".json";
    cpSync(join(dir, evidence), join(folder, evidence));
  }
  const modules = await Promise.all(
    ["plan", "ledger", "books", "extensions"].map(
      (n) => import(pathToFileURL(join(folder, n + ".mjs"))),
    ),
  );
  const api = Object.assign({}, ...modules);
  assert.equal(api.root, realpathSync(mirror));
  for (const file of extraPaths) api.compile({ ...extra[0], writes: ["=" + file] }, true);
  return api;
}
