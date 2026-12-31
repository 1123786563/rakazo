// Registered private modules have already landed. The rehearsal candidate stays
// a candidate; these cases pin when files on a private path belong to it.
// Fixtures are the real receipt and files, changed in memory only.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { replayBase } from "../../../../tools/orchestration/reconcile.mjs";
import { pins } from "../../../../tools/orchestration/registrations.mjs";
import { root } from "../../always-on/plan/plan.mjs";
import { effective } from "../agents/handoff.mjs";
import { checkPrivateSpec, convert, early, landing, rows } from "./convert.mjs";

const source = "TASK-1001";
const receipt = Object.entries(pins).find(([, r]) => r.source === source);
const [nativeId, pin] = receipt;
const task = rows.get(source);
const specPath = `docs/super-agent/always-on/08-tasks/extensions/${nativeId}/spec.json`;
const bookPath = `docs/super-agent/09-tasks/${task.owner}/${source}.md`;

function files(change = {}) {
  const paths = [specPath, bookPath, ...task.allowed_files];
  const disk = new Map(paths.map((p) => [p, readFileSync(join(root, p), "utf8")]));
  for (const [p, text] of Object.entries(change))
    if (text === null) disk.delete(p);
    else disk.set(p, text);
  return disk;
}
const io = (disk) => ({ exists: (p) => disk.has(p), read: (p) => disk.get(p) });
const rejects = (t, disk, pattern) => assert.throws(() => landing(t, io(disk)), pattern);

test("a registered root returns its candidate and native spec", () => {
  assert(early.has(source));
  const result = landing(task, io(files()));
  assert.deepEqual(result, {
    candidate: pin.candidate,
    native: nativeId,
    landed: true,
    spec: JSON.parse(files().get(specPath)),
  });
});

test("unregistered files on a private path fail", () => {
  const stranger = { ...task, id: "TASK-9999" };
  rejects(stranger, files(), /未登记却有文件/);
  const absent = files();
  for (const f of task.allowed_files) absent.delete(f);
  assert.equal(landing(stranger, io(absent)), null);
});

test("a tampered or missing producer fails", () => {
  rejects(
    task,
    files({ [specPath]: files().get(specPath).replace("约束步骤", "手工占位") }),
    /登记规格哈希不符/,
  );
  rejects(task, files({ [specPath]: null }), /ENOENT|undefined|Unexpected/);
});

test("a tampered or missing book fails", () => {
  rejects(task, files({ [bookPath]: files().get(bookPath) + "\n占位\n" }), /与登记不符/);
  rejects(task, files({ [bookPath]: null }), /缺失/);
});

test("registration may precede both files but cannot leave a partial module", () => {
  const empty = files();
  for (const file of task.allowed_files) empty.delete(file);
  const registration = landing(task, io(empty));
  assert.equal(registration.landed, false);
  assert.equal(registration.candidate, pin.candidate);
  assert.equal(registration.native, nativeId);
  rejects(task, new Map(empty).set(bookPath, "modified"), /与登记不符/);
  rejects(task, files({ [task.allowed_files[0]]: null }), /已登记但缺失/);
  const unknown = {
    ...task,
    allowed_files: [...task.allowed_files, "packages/unknown/src/foreign.ts"],
  };
  rejects(unknown, files(), /已登记但缺失/);
});

test("native numbering can differ without accepting a different candidate or spec", () => {
  const { spec } = landing(task, io(files()));
  const registration = { native: nativeId, spec, candidate: "X0996" };
  const generated = { ...spec, id: "X0996", number: 996 };
  checkPrivateSpec(registration, generated);
  assert.throws(() => checkPrivateSpec(registration, spec), /登记候选不符/);
  assert.throws(
    () => checkPrivateSpec(registration, { ...generated, deps: ["X0001"] }),
    /再生结果不符/,
  );
  assert.throws(
    () => checkPrivateSpec({ ...registration, native: "X0995" }, generated),
    /登记编号不符/,
  );
  assert.throws(
    () => checkPrivateSpec({ ...registration, spec: { ...spec, number: 995 } }, generated),
    /登记序号不符/,
  );
});

test("the conversion reproduces every registered private root", () => {
  const disk = replayBase();
  const { audit, mapped, specs } = convert(effective(disk), true, disk);
  const registered = audit.filter((a) => a.landed || a.pendingLanding);
  for (const [native, receipt] of Object.entries(pins))
    if (early.has(receipt.source)) {
      const row = registered.find((a) => a.source === receipt.source);
      assert.deepEqual(row.targets, [receipt.candidate]);
      const paths = rows.get(receipt.source).allowed_files;
      assert.equal(
        row.landed,
        paths.every((p) => existsSync(join(root, p))),
      );
      assert.equal(row.pendingLanding, !row.landed);
      const disk = JSON.parse(
        readFileSync(
          join(root, `docs/super-agent/always-on/08-tasks/extensions/${native}/spec.json`),
          "utf8",
        ),
      );
      const { id, number, ...card } = specs.find((c) => c.id === mapped.get(receipt.source)[0]);
      assert.deepEqual(card, (({ id: _i, number: _n, ...rest }) => rest)(disk), native);
    }
});

test("another published card on a private path is foreign", () => {
  const upstream = effective(replayBase());
  const file = task.allowed_files[0];
  const foreign = { ...upstream, writes: new Map([...upstream.writes, [file, ["X0001"]]]) };
  assert.throws(() => convert(upstream, true, foreign), new RegExp(file));
  assert.throws(() => convert(foreign, true, upstream), new RegExp(file));
  const own = { ...upstream, writes: new Map([...upstream.writes, [file, [nativeId]]]) };
  assert.doesNotThrow(() => convert(upstream, true, own));
});
