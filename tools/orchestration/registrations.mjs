// Verify each published native identity before rebasing new candidate numbers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash, root } from "../../docs/super-agent/always-on/plan/plan.mjs";

const read = (path) => readFileSync(join(root, path), "utf8");
const planning = "docs/super-agent/08-planning/";
export const pins = JSON.parse(read("docs/projects/super-agent/registrations.json"));
const rows = new Map(
  read(`${planning}unified/mapping.tsv`)
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => {
      const parts = line.split("\t");
      return [parts[1], parts];
    }),
);

export function registrationManifest(plan, book, materialize, receipts = pins) {
  assert.deepEqual(
    new Set([...Object.keys(book.imports), ...Object.keys(receipts)]),
    new Set(plan.cards.map((c) => c.id)),
    "存在未核对的新卡或丢失登记",
  );
  const disk = materialize();
  const imports = { ...book.imports };
  const alias = new Map(Object.entries(receipts).map(([id, r]) => [r.candidate, id]));
  assert.equal(alias.size, Object.keys(receipts).length, "重复登记来源");
  for (const [id, receipt] of Object.entries(receipts)) {
    const row = rows.get(receipt.candidate),
      spec = disk[id];
    assert(row && spec && !imports[id] && plan.map.get(id).extension, id);
    const [source, , title, , , deps, , paths, minutes] = row;
    const task = book.tasks.find((t) => t.id === source);
    assert(
      task?.scope === "increment" &&
        source === receipt.source &&
        plan.map.get(id).spec.deliver.startsWith(`${source} · `),
      id,
    );
    assert.equal(hash(read(row[11])), receipt.bookHash, id);
    assert.equal(spec.specHash, receipt.specHash, id);
    assert.equal(spec.title, title, id);
    assert.equal(spec.minutes, Number(minutes), id);
    assert(paths.split(" ").includes(spec.test), id);
    assert.deepEqual(new Set([spec.test, ...spec.writes]), new Set(paths.split(" ")), id);
    const required = deps === "—" ? [] : deps.split(" ").map((k) => alias.get(k) ?? k);
    assert.deepEqual(new Set(spec.dependencyCodes), new Set(required), id);
    imports[id] = { ...spec, cards: [] };
  }
  return imports;
}
