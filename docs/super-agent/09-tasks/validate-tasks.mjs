import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const specsDir = path.join(root, 'specs');
const files = fs.readdirSync(specsDir).filter((f) => /^[A-J]\.json$/.test(f)).sort();
const tasks = files.flatMap((file) => JSON.parse(fs.readFileSync(path.join(specsDir, file), 'utf8')));
const failures = [];
const required = ['id','line','owner','milestone','area','title','minutes','deps','ref','symbol','writes','test','contract','input','deliver','steps','good','bad','mutation'];
const ids = new Set();
for (const task of tasks) {
  for (const key of required) if (!(key in task)) failures.push(`${task.id ?? '?'} missing ${key}`);
  if (ids.has(task.id)) failures.push(`duplicate id ${task.id}`);
  ids.add(task.id);
  if (task.minutes > 60 || task.minutes < 35) failures.push(`${task.id} minutes outside 35..60`);
  if (!/^Dev [A-J]$/.test(task.owner)) failures.push(`${task.id} invalid owner`);
  if (!Array.isArray(task.writes) || task.writes.length === 0) failures.push(`${task.id} has no writes`);
  if (!Array.isArray(task.steps) || task.steps.length < 2) failures.push(`${task.id} needs steps`);
  for (const key of ['good','bad','mutation','test']) if (!task[key]) failures.push(`${task.id} missing ${key}`);
}
for (const task of tasks) for (const dep of task.deps) if (!ids.has(dep)) failures.push(`${task.id} missing dependency ${dep}`);
const byId = new Map(tasks.map((t) => [t.id, t]));
const state = new Map();
function visit(id, stack = []) {
  if (state.get(id) === 'visiting') { failures.push(`dependency cycle ${[...stack, id].join(' -> ')}`); return; }
  if (state.get(id) === 'done') return;
  state.set(id, 'visiting');
  for (const dep of byId.get(id)?.deps ?? []) visit(dep, [...stack, id]);
  state.set(id, 'done');
}
for (const id of byId.keys()) visit(id);
const ancestors = new Map();
function collect(id, out = new Set()) {
  for (const dep of byId.get(id).deps) if (!out.has(dep)) { out.add(dep); collect(dep, out); }
  return out;
}
for (const id of byId.keys()) ancestors.set(id, collect(id));
const writers = new Map();
for (const task of tasks) for (const file of task.writes) (writers.get(file) ?? writers.set(file, []).get(file)).push(task.id);
for (const [file, idsForFile] of writers) for (let i = 0; i < idsForFile.length; i++) for (let j = i + 1; j < idsForFile.length; j++) {
  const a = idsForFile[i], b = idsForFile[j];
  if (!ancestors.get(a).has(b) && !ancestors.get(b).has(a)) failures.push(`unordered write conflict ${file}: ${a}, ${b}`);
}
const lines = new Set(tasks.map((t) => t.line));
for (const line of 'ABCDEFGHIJ') if (!lines.has(line)) failures.push(`missing line ${line}`);
const expectedAreas = ['contracts','database','orchestration','runtime','execution','events','conversation','computer','connector','web-electron','mobile'];
const areas = new Set(tasks.map((t) => t.area));
for (const area of expectedAreas) if (!areas.has(area)) failures.push(`missing architecture coverage ${area}`);
const milestoneTasks = new Set(tasks.map((t) => t.milestone));
for (const m of ['M0','M1','M2','M3','M4','M5','M6','M7']) if (!milestoneTasks.has(m)) failures.push(`missing milestone ${m}`);
const unified = path.join(root, 'tasks.json');
if (fs.existsSync(unified)) {
  const u = JSON.parse(fs.readFileSync(unified, 'utf8'));
  if (u.length !== tasks.length) failures.push(`tasks.json count ${u.length} != specs ${tasks.length}`);
}
const indexPath = path.join(root, 'index.md');
if (fs.existsSync(indexPath)) {
  const rows = fs.readFileSync(indexPath, 'utf8').split('\n').filter((line) => /^\| [A-J]\d+ \|/.test(line));
  if (rows.length !== tasks.length) failures.push(`index.md rows ${rows.length} != tasks ${tasks.length}`);
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({ok:true,tasks:tasks.length,lines:[...lines].sort(),milestones:[...milestoneTasks].sort(),areas:[...areas].sort(),owners:[...new Set(tasks.map(t=>t.owner))].sort()}));
