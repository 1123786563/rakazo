// Read one consistent snapshot. Never initialize or mutate the production ledger.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  effective,
  inspect,
  manifest,
  publishedBook,
  registered,
  snapshot,
} from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import {
  current,
  developmentHead,
  validateReview,
  validateRun,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import { extend, loadPlan } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { supplementImports, supplements, unpinned } from "./reconcile.mjs";

const dir = "docs/super-agent/always-on/08-tasks/extensions";
const commit = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
// A lane letter or an independent review identity, never a handle or other free text.
const actor = (value) =>
  typeof value !== "string"
    ? null
    : /^[A-Z]$/.test(value)
      ? value
      : value.startsWith("review-")
        ? "async"
        : "other";

// snapshot() keeps only each card's latest event. The rest needs a second
// read-only transaction; read() proves that both saw the same ledger position.
function eventsAt(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; BEGIN");
    const events = new Map();
    for (const { card, rev, data, recorded } of db
      .prepare("SELECT card,rev,data,recorded FROM events ORDER BY card,rev")
      .all()) {
      const event = JSON.parse(data);
      assert(event.id === card && event.rev === rev, "台账版本不符");
      const at = Date.parse(`${recorded.replace(" ", "T")}Z`);
      const entry = {
        op: event.op,
        rev,
        status: event.status,
        at: Number.isFinite(at) ? Math.floor(at / 1000) : null,
        head: commit(event.proof?.head) ? event.proof.head : null,
      };
      if (!events.has(card)) events.set(card, []);
      events.get(card).push({ event, entry });
    }
    return events;
  } finally {
    db.close();
  }
}

export function read(ledger, base, book = publishedBook) {
  assert(commit(base), "基线须为完整 40 位小写提交号");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const contains = (a, b) =>
    commit(a) &&
    commit(b) &&
    spawnSync("git", ["merge-base", "--is-ancestor", a, b], { stdio: "ignore" }).status === 0;
  assert.equal(
    spawnSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
      encoding: "utf8",
    }).stdout.trim(),
    base,
    "基线提交不存在",
  );
  const log = snapshot(ledger);
  assert(log, `读不到原生台账 ${ledger}`);
  const { extensions, state } = log;
  const events = eventsAt(ledger);
  // Another member may write between the two reads.
  assert.equal(events.size, state.size, "台账在读取期间有写入，请重试");
  for (const [id, row] of state) {
    const { at, submitted, ...recorded } = row;
    assert(
      isDeepStrictEqual(recorded, events.get(id).at(-1).event),
      `台账在读取期间有写入，请重试 ${id}`,
    );
  }
  const published = extend(loadPlan(), extensions);
  const plan = effective(published, state);
  const specs = manifest(plan);
  const files = git("ls-tree", "-r", "--name-only", base, dir)
    .split("\n")
    .filter((f) => f.endsWith("/spec.json"));
  assert.equal(files.length, extensions.length, "分支与台账的登记数量不同");
  const bodies = execFileSync("git", ["cat-file", "--batch"], {
    input: files.map((f) => `${base}:${f}\n`).join(""),
    maxBuffer: 20_000_000,
  });
  let offset = 0;
  for (const file of files) {
    const end = bodies.indexOf(10, offset);
    const size = Number(bodies.toString("ascii", offset, end).split(" ")[2]);
    const spec = JSON.parse(bodies.toString("utf8", end + 1, end + 1 + size));
    assert.equal(file, `${dir}/${spec.id}/spec.json`);
    assert.deepEqual(spec, plan.map.get(spec.id).spec, spec.id);
    offset = end + size + 2;
  }
  assert([...state.keys()].every((id) => plan.map.has(id)));
  assert(
    book?.imports &&
      typeof book.imports === "object" &&
      !Array.isArray(book.imports) &&
      Array.isArray(book.tasks),
    "旧清单格式不符",
  );
  const baseline = { head: base, at: 1000 * Number(git("show", "-s", "--format=%ct", base)) };
  const ids = new Set(Object.keys(supplements()));
  const pinned =
    book === publishedBook ? registered(unpinned(published, ids), log) : null;
  const extras = supplementImports(plan, specs, {
    history: book.imports,
    base,
    git,
  });
  // The native handoff reads the same old list twice. The historical comparison keeps
  // SPEC_CHANGED on the cards it names; a verified registration receipt lets the live
  // verdict read the evidence instead of counting those cards away.
  const native = (imports) => inspect(published, imports, log, baseline, contains, book.tasks);
  const legacy = native(book.imports);
  const verdict =
    book === publishedBook
      ? native({ ...pinned, ...extras })
      : legacy;
  const changed = new Set(legacy.changed);
  assert(
    [...changed].every((id) => specs[id]),
    `旧清单差异含未登记卡 ${[...changed].filter((id) => !specs[id]).join(" ")}`,
  );
  assert(!["NO_LEDGER", "LEDGER_MISMATCH"].includes(verdict.status), "台账与登记不一致");
  const ancestors = new Set(git("rev-list", base).split("\n"));
  const accepted = new Set(),
    pending = new Set(),
    invalid = [],
    unverified = [];
  for (const [id, card] of Object.entries(specs)) {
    const c = plan.map.get(id);
    const row = state.get(id);
    if (row) assert.equal(row.cardHash, card.specHash, id);
    // A registered card that nobody has claimed is ready at revision zero.
    const e = row ?? current(state, id);
    const history = (events.get(id) ?? []).map(({ entry }) => entry);
    const local = e.status === "review" && !!e.local;
    const done = e.status === "accepted";
    assert(!done || (e.op === "accept" && !e.local), id);
    if (local || done) {
      try {
        validateRun(c, e.run, e.proof.head);
        if (local) {
          // The first reviews predate recorded inputs and the fresh-context rule.
          const legacy =
            !e.local.context && !e.inputs && e.localRun && e.local.head === e.proof.head;
          validateReview(
            c,
            legacy ? { ...e.local, context: "fresh" } : e.local,
            true,
            e.proof.source,
          );
          assert.equal(e.local.head, e.proof.head);
        } else {
          assert(Number.isFinite(e.at), id);
          const source = e.proof.source;
          if (source) {
            assert.deepEqual(source, e.submitted?.source);
            assert.equal(e.proof.head, e.submitted.head);
            assert.equal(e.proof.sourceHead, source.head);
            assert(contains(source.base, source.head) && contains(source.head, e.base));
          }
          validateReview(c, e.proof, false, source);
          assert(c.deps.every((k) => state.get(k)?.status === "accepted"));
          const inputs = Object.fromEntries(c.deps.map((k) => [k, state.get(k).proof.head]));
          const recorded = { ...e.inputs };
          // An older claim predates the entry-point edge. Match the native ledger's
          // read-through only if its exact producer was in that base.
          if (c.entry && !Object.hasOwn(recorded, c.entry) && contains(inputs[c.entry], e.base))
            recorded[c.entry] = inputs[c.entry];
          assert.deepEqual(recorded, inputs);
        }
      } catch {
        (done ? invalid : unverified).push(id);
      }
    }
    const head = commit(e.proof?.head) ? e.proof.head : null;
    // The latest claim chain, ignoring source revalidations after the local review.
    const chain = history
      .filter((h) => h.op !== "review-source")
      .map((h) => h.op)
      .reverse();
    if (done) accepted.add(id);
    if (local) pending.add(id);
    Object.assign(card, {
      status: local ? "pendingCI" : e.status,
      head,
      source: c.spec?.deliver?.split(" ")[0],
      rev: e.rev,
      owner: actor(e.owner),
      reviewer: actor(e.reviewer),
      history,
      evidence: {
        accepted: done,
        localReview:
          chain[0] === "review-local" || (chain[0] === "accept" && chain[1] === "review-local"),
        ci: done,
        merged: ancestors.has(head),
        inputs: !e.inputs
          ? "none"
          : Object.entries(e.inputs).every(([k, h]) => developmentHead(state.get(k)) === h)
            ? "current"
            : "stale",
        specChanged: changed.has(id),
      },
    });
  }
  assert.deepEqual(unverified, [], `本地复核证据无效 ${unverified.join(" ")}`);
  assert.deepEqual(invalid, [], `原生签收证据无效 ${invalid.join(" ")}`);
  // inspect() returns at SPEC_CHANGED before reading evidence. Whenever it does read
  // the evidence, the per-card checks above must have cleared and counted the same cards.
  if (verdict.status !== "SPEC_CHANGED") {
    assert.deepEqual(verdict.invalid, [], "逐卡校验与原生交接检查不一致");
    assert.equal(verdict.accepted, accepted.size, "签收数与原生交接检查不一致");
    assert.equal(verdict.pendingCI, pending.size, "待 CI 数与原生交接检查不一致");
    if (["READY", "NOT_MERGED"].includes(verdict.status))
      assert.deepEqual(
        verdict.unmerged,
        [...accepted].filter((id) => !specs[id].evidence.merged),
        "未归集清单与原生交接检查不一致",
      );
  }
  return specs;
}

if (import.meta.main) {
  const [ledger, base, ...rest] = process.argv.slice(2);
  assert(ledger && base && !rest.length, "用法: native.mjs <台账> <完整基线提交>");
  console.log(JSON.stringify(read(ledger, base)));
}
