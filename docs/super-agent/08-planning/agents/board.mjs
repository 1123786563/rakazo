// A read-only view of an externally recorded Super Agent progress snapshot.
// Reuse the upstream DAG and eligibility functions, never its claim/write API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { next } from "../../always-on/plan/ledger.mjs";
import { graph } from "../../always-on/plan/plan.mjs";
import { live, sources } from "./handoff.mjs";

const book = JSON.parse(readFileSync(new URL("../backlog.json", import.meta.url)));
const aliases = book.agents.actors;
const members = new Map(Object.entries(aliases).map(([key, role]) => [key, [role]]));
const slots = book.allocation.increment.slots;
const cards = book.tasks
  .filter((t) => t.scope === "increment")
  .map((t) => ({
    id: t.id,
    lane: t.owner,
    files: t.allowed_files,
    minutes: t.estimated_minutes,
    test: t.test_path,
    deps: t.depends_on.filter((k) => Object.hasOwn(slots, k)),
  }));
const plan = graph(cards);
assert.deepEqual([...plan.map.keys()].sort(), Object.keys(slots).sort());
plan.ordered.sort((a, b) => slots[a.id] - slots[b.id] || a.id.localeCompare(b.id));
plan.order = plan.ordered;
const actorFor = (role) => Object.keys(aliases).find((k) => aliases[k] === role);
function actor(key) {
  const value = members.has(key) ? key : actorFor(key);
  assert(value, "使用 A–J 或对应的 D01–D10");
  return value;
}

export function project(progress, gate) {
  if (gate.status !== "READY") return { status: gate.status, ready: {}, gate };
  assert(progress.base === gate.base, "交接基线不一致");
  assert(!Object.hasOwn(progress, "transferred"), "禁止接管上游卡");
  const { accepted, in_flight: flight } = progress;
  assert(Array.isArray(accepted) && flight && typeof flight === "object" && !Array.isArray(flight));
  const signed = new Set(accepted),
    writing = new Set(),
    files = new Set(),
    state = new Map();
  assert(signed.size === accepted.length, "重复签收");
  for (const id of [...accepted, ...Object.keys(flight)]) {
    const c = plan.map.get(id);
    assert(c && !state.has(id), "重复、未知或只读编号 " + id);
    assert(
      c.deps.every((k) => signed.has(k)),
      "前置未签收 " + id,
    );
    const owner = actorFor(c.lane);
    if (signed.has(id)) {
      // Only signed IDs from the trusted downstream snapshot count. No upstream event is synthesized.
      state.set(id, { id, owner, status: "accepted", proof: { head: id } });
      continue;
    }
    const step = flight[id];
    assert(["coding", "review", "changes", "ci", "signoff", "blocked"].includes(step), "未知状态");
    for (const f of c.files) {
      assert(!files.has(f.toLowerCase()), "写权冲突");
      files.add(f.toLowerCase());
    }
    if (step === "coding") {
      assert(!writing.has(owner), "同一开发者重复领取");
      writing.add(owner);
    }
    const status = { coding: "claimed", changes: "ready", blocked: "blocked" }[step] ?? "review";
    state.set(id, { id, owner, status });
  }
  const ready = {};
  for (const [key, [role]] of members) {
    // Always-on can offer a predecessor's author another lane. Here ownership is fixed.
    const choices = next(plan, state, key, members).ready.filter(
      (id) => plan.map.get(id).lane === role,
    );
    ready[key] = choices.sort(
      (a, b) =>
        Number(flight[b] === "changes") - Number(flight[a] === "changes") ||
        slots[a] - slots[b] ||
        a.localeCompare(b),
    );
  }
  return { status: "READY", gate, accepted: accepted.length, in_flight: flight, ready };
}

if (import.meta.main) {
  const [op = "team", owner, file, ...rest] = process.argv.slice(2);
  assert(
    !rest.length && ((op === "team" && !file) || (op === "next" && owner && file)),
    "team [STATE_JSON] 或 next A STATE_JSON",
  );
  const state = JSON.parse(
    readFileSync((op === "team" ? owner : file) ?? new URL("initial.json", import.meta.url)),
  );
  const result = project(state, live(sources(), state.base, book));
  if (op === "team") console.log(JSON.stringify(result, null, 2));
  else {
    if (result.status !== "READY") console.error(result.status);
    console.log(JSON.stringify(result.ready[actor(owner)] ?? []));
  }
}
