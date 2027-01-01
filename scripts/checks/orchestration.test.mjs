import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import {
  effective,
  manifest,
  sources,
} from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import {
  registered,
  replayBase,
  supplementImports,
  supplements,
} from "../../tools/orchestration/reconcile.mjs";

const root = resolve(import.meta.dirname, "../..");
const read = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const backlog = read("docs/super-agent/08-planning/backlog.json");
const receipts = read("docs/projects/super-agent/registrations.json");

test("every native extension is in the initial manifest or one verified registration", () => {
  const plan = sources();
  const original = manifest(effective(replayBase(plan)));
  assert.deepEqual(Object.keys(original).sort(), Object.keys(backlog.imports).sort());
  for (const [id, spec] of Object.entries(original)) {
    const { cards: _cards, groupChecks: _checks, ...published } = backlog.imports[id];
    assert.deepEqual(spec, published, id);
  }
  const extra = supplementImports(plan, manifest(effective(plan)), {
    history: backlog.imports,
  });
  assert.deepEqual(Object.keys(extra).sort(), Object.keys(supplements()).sort());
  assert.equal(
    Object.keys(original).length + Object.keys(receipts).length + Object.keys(extra).length,
    plan.cards.length,
  );
  const bad = structuredClone(receipts);
  const [a, b] = Object.values(bad);
  [a.candidate, b.candidate] = [b.candidate, a.candidate];
  assert.throws(() => registered(plan, null, bad), assert.AssertionError);
  assert.throws(
    () => replayBase({ ...plan, cards: [...plan.cards, { id: "unexpected" }] }),
    /未核对/,
  );
});

test("registered projects have a named entry and no parallel definition of built-in tasks", () => {
  const required = new Map([
    ["billing-cny", "billing"],
    ["always-on", "native"],
    ["super-agent", "increment"],
  ]);
  const projects = new Set();
  for (const file of globSync("docs/projects/*/project.json", { cwd: root })) {
    const path = dirname(file),
      p = read(file);
    assert.equal(path, `docs/projects/${p.id}`);
    assert(!projects.has(p.id), p.id);
    projects.add(p.id);
    assert.equal(p.adapter, required.get(p.id) ?? "tasks", p.id);
    assert(existsSync(join(root, path, "README.md")), p.id);
    if (p.adapter !== "tasks")
      assert.equal(globSync(`${path}/tasks/*.json`, { cwd: root }).length, 0, p.id);
  }
  for (const name of required.keys()) assert(projects.has(name), name);
});
