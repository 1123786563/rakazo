// This reader must never call openLedger(), which also initializes the upstream schema.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { registrationManifest } from "../../../../tools/orchestration/registrations.mjs";
import { validateReview, validateRun } from "../../always-on/plan/ledger.mjs";
import {
  bookPath,
  dir,
  extend,
  hash,
  livePlan,
  loadPlan,
  readSignalEntry,
  root,
} from "../../always-on/plan/plan.mjs";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const ancestor = (a, b) =>
  spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root, stdio: "ignore" }).status ===
  0;
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

export function sources() {
  const extensions = globSync("../08-tasks/extensions/*/spec.json", { cwd: dir })
    .sort()
    .map((f) => read(join(dir, f)));
  return extend(loadPlan(), extensions);
}
// Match openLedger's handling of a new claim. Only the historical X0195 receipt
// can select the older scope, which must then fail the frozen manifest check.
export function effective(plan, state) {
  return livePlan(plan, state?.get(readSignalEntry.id) ?? null);
}
export function manifest(plan) {
  return Object.fromEntries(
    plan.cards.map((c) => [
      c.id,
      {
        number: c.number,
        title: c.title,
        stage: c.stage,
        minutes: c.minutes,
        path: `docs/super-agent/always-on/08-tasks/${bookPath(c)}`,
        dependencyCodes: c.deps,
        specHash: hash(c.text),
        test: c.test,
        writes: c.scope.map(({ file }) => file),
        regression: c.regression ?? null,
        companions: (c.companionSuites ?? []).map((suite) => suite.test),
      },
    ]),
  );
}

export function snapshot(file) {
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; BEGIN");
    const extensions = db
      .prepare("SELECT spec FROM additions ORDER BY number")
      .all()
      .map((x) => JSON.parse(x.spec));
    const state = new Map();
    const submission = db.prepare(
      "SELECT data FROM events WHERE card=? AND rev<? AND json_extract(data,'$.op')='submit' ORDER BY rev DESC LIMIT 1",
    );
    for (const row of db
      .prepare(
        "SELECT card,rev,data,recorded FROM events JOIN (SELECT card,max(rev) rev FROM events GROUP BY card) USING(card,rev)",
      )
      .all()) {
      const event = JSON.parse(row.data);
      assert(event.id === row.card && event.rev === row.rev, "台账版本不符");
      if (event.status === "accepted" && event.proof?.source) {
        const prior = submission.get(row.card, row.rev);
        if (prior) event.submitted = JSON.parse(prior.data).proof;
      }
      state.set(row.card, { ...event, at: Date.parse(`${row.recorded.replace(" ", "T")}Z`) });
    }
    return { extensions, state };
  } finally {
    db.close();
  }
}

export function inspect(published, imports, log, base, contains, tasks) {
  const plan = effective(published, log?.state);
  const disk = manifest(plan);
  const mapped = Map.groupBy(
    tasks.filter((t) => t.upstream),
    (t) => t.upstream,
  );
  const ids = new Set([...Object.keys(disk), ...Object.keys(imports), ...mapped.keys()]);
  const changed = [...ids].filter((id) => {
    const spec = disk[id],
      row = imports[id],
      parts = mapped.get(id);
    if (!spec || !row) return true;
    if (Object.entries(spec).some(([key, value]) => !isDeepStrictEqual(row[key], value)))
      return true;
    if (!parts) return !(plan.map.get(id).extension && isDeepStrictEqual(row.cards, []));
    if (
      !isDeepStrictEqual(
        row.cards,
        parts.map((t) => t.id),
      )
    )
      return true;
    const allowed = new Set([spec.test, ...spec.writes]);
    return !isDeepStrictEqual(allowed, new Set(parts.flatMap((t) => t.allowed_files)));
  });
  const result = {
    status: "WAITING",
    total: plan.cards.length,
    accepted: 0,
    pendingCI: 0,
    changed,
    invalid: [],
    unmerged: [],
    handoffDate: null,
  };
  if (changed.length) return { ...result, status: "SPEC_CHANGED" };
  if (!log) return { ...result, status: "NO_LEDGER" };
  const { state, extensions } = log;
  const extra = plan.cards.filter((c) => c.extension);
  if (
    extensions.length !== extra.length ||
    extensions.some(
      (s, i) => s.id !== extra[i].id || !isDeepStrictEqual(s, published.map.get(s.id).spec),
    ) ||
    [...state.keys()].some((id) => !plan.map.has(id))
  )
    return { ...result, status: "LEDGER_MISMATCH" };
  let latest = 0;
  for (const c of plan.cards) {
    const row = state.get(c.id);
    if (row?.local) result.pendingCI++;
    if (row?.status !== "accepted") continue;
    try {
      assert(
        row.op === "accept" &&
          !row.local &&
          row.cardHash === disk[c.id].specHash &&
          Number.isFinite(row.at),
      );
      validateRun(c, row.run, row.proof.head);
      const source = row.proof.source;
      if (source) {
        assert.deepEqual(source, row.submitted?.source);
        assert.equal(row.proof.head, row.submitted.head);
        assert.equal(row.proof.sourceHead, source.head);
        assert(contains(source.base, source.head) && contains(source.head, row.base));
      }
      validateReview(c, row.proof, false, source);
      assert(c.deps.every((k) => state.get(k)?.status === "accepted"));
      const inputs = Object.fromEntries(c.deps.map((k) => [k, state.get(k).proof.head]));
      const recorded = { ...row.inputs };
      // An older claim predates the entry-point edge. Match the native
      // ledger's read-through only if its exact producer was in that base.
      if (c.entry && !Object.hasOwn(recorded, c.entry) && contains(inputs[c.entry], row.base))
        recorded[c.entry] = inputs[c.entry];
      assert.deepEqual(recorded, inputs);
      latest = Math.max(latest, row.at);
      result.accepted++;
    } catch {
      result.invalid.push(c.id);
    }
  }
  if (result.invalid.length) return { ...result, status: "INVALID_EVIDENCE" };
  if (result.accepted !== result.total) return result;
  if (!base) return { ...result, status: "NEEDS_BASE" };
  for (const c of plan.cards)
    if (!contains(state.get(c.id).proof.head, base.head)) result.unmerged.push(c.id);
  if (result.unmerged.length) return { ...result, status: "NOT_MERGED" };
  return {
    ...result,
    status: "READY",
    base: base.head,
    handoffDate: day.format(Math.max(latest, base.at)),
  };
}

export const publishedBook = read(new URL("../backlog.json", import.meta.url));

export function registered(plan, log, receipts) {
  return registrationManifest(
    plan,
    publishedBook,
    () => manifest(effective(plan, log?.state)),
    receipts,
  );
}

export function live(plan, head, book = publishedBook) {
  const path = join(
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    "always-on-plan.sqlite",
  );
  let base;
  if (head) {
    assert(
      /^[0-9a-f]{40}$/.test(head) && ancestor(head, "HEAD"),
      "交接基线须为当前分支已纳入的完整提交",
    );
    base = { head, at: Number(git("show", "-s", "--format=%ct", head)) * 1000 };
  }
  const log = snapshot(path);
  const imports = book === publishedBook ? registered(plan, log) : book.imports;
  return inspect(plan, imports, log, base, ancestor, book.tasks);
}
if (import.meta.main) {
  const [arg, ...rest] = process.argv.slice(2);
  assert(!rest.length, "只接受一个完整基线提交或 --manifest");
  const plan = sources();
  const result = arg === "--manifest" ? manifest(effective(plan)) : live(plan, arg);
  console.log(JSON.stringify(result, null, 2));
  if (arg && arg !== "--manifest" && result.status !== "READY") process.exitCode = 2;
}
