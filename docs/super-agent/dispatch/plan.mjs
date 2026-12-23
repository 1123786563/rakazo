import { createHash } from "node:crypto";

export const digest = (data) => createHash("sha256").update(data).digest("hex");
const split = (names) => (names ? names.split(",") : []);

// Only execution data participates. Rebuilding the board's presentation preserves claims.
export function compilePlan({ rows, details, scenarios }) {
  const key = digest(JSON.stringify({ rows, details, scenarios }));
  const tasks = new Map(rows.map((r) => [r.id, r]));
  const lanes = new Map();
  for (const r of rows) {
    if (!lanes.has(r.owner)) lanes.set(r.owner, []);
    lanes.get(r.owner).push(r);
  }
  for (const lane of lanes.values())
    lane.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const inputs = (r) => [...new Set([...split(r.depends), details[r.id].previous].filter(Boolean))];
  const pending = (r, marks) => inputs(r).filter((id) => marks[id] !== "done");
  function next(owner, marks) {
    const lane = lanes.get(owner);
    const active = lane.find((r) => ["active", "blocked"].includes(marks[r.id]));
    if (active) return { state: marks[active.id], id: active.id };
    const todo = lane.filter((r) => !marks[r.id]);
    if (!todo.length) return { state: "end" };
    const ready = todo.find((r) => !pending(r, marks).length);
    if (ready) return { state: "ready", id: ready.id };
    const needs = pending(todo[0], marks);
    // A blocking task can be several edges behind a shared milestone.
    const ancestors = new Set(needs);
    for (const id of ancestors) {
      for (const upstream of pending(tasks.get(id), marks)) ancestors.add(upstream);
    }
    return {
      state: "wait",
      id: todo[0].id,
      needs,
      blocked: [...ancestors].filter((id) => marks[id] === "blocked"),
    };
  }
  return { key, tasks, next, pending, inputs, lanes };
}
