import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkBaseline } from "../../docs/super-agent/always-on/plan/claim.mjs";
import {
  validateNeverRemoteAddition,
  validateScope,
} from "../../docs/super-agent/always-on/plan/evidence.mjs";
import { onDisk } from "../../docs/super-agent/always-on/plan/extensions.mjs";
import {
  handoff,
  trackProgram,
  waitForChange,
} from "../../docs/super-agent/always-on/plan/handoff.mjs";
import { teamPreview } from "../../docs/super-agent/always-on/plan/ledger.mjs";
import { preparation, preparationHash } from "../../docs/super-agent/always-on/plan/parallel.mjs";
import {
  extend,
  hash,
  livePlan,
  loadPlan,
  preparationRules,
} from "../../docs/super-agent/always-on/plan/plan.mjs";
import { draftHint, sprint } from "../../docs/super-agent/always-on/plan/sprint.mjs";
import { expansion, initialMembers } from "../../docs/super-agent/always-on/plan/team.mjs";

const base = loadPlan();
const plan = livePlan(extend(base, onDisk(base)));
const ref = "a".repeat(40);
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rakazo-agenda-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    file: join(dir, "plan.sqlite"),
    snapshot: { plan, state: new Map(), members: new Map([...initialMembers(), ...expansion]) },
  };
}

test("all unfinished work has one contact, including new work, even after changing the roster", (t) => {
  const { file, snapshot } = fixture(t);
  snapshot.state.set("A01", { id: "A01", status: "accepted", proof: { head: ref }, owner: "A" });
  snapshot.state.set("A12", { id: "A12", status: "claimed", owner: "J" });
  snapshot.members.delete("H");
  snapshot.members.set("Dev11", ["A", "B"]);
  const initial = structuredClone(snapshot.state);
  const all = sprint(snapshot, file);
  assert.deepEqual(
    Object.values(all.members)
      .flatMap((r) => r.assigned)
      .sort(),
    plan.cards
      .map((c) => c.id)
      .filter((id) => id !== "A01")
      .sort(),
  );
  assert.equal(all.remaining, plan.cards.length - 1);
  assert.equal(all.members.J.claimed, "A12");
  for (const id of ["A12", "D07", "X0189", "E01"]) {
    const c = sprint(snapshot, file, id);
    if (id === "A12") assert.equal(c.contact, "J");
    assert(all.members[c.contact].assigned.includes(id));
    assert(sprint(snapshot, file, c.contact).some((item) => item.id === id));
  }
  assert.deepEqual(snapshot.state, initial);
});

test("a draft neither frees a dependent nor discloses patch contents, paths or linked files", (t) => {
  const { dir, file, snapshot } = fixture(t);
  const before = teamPreview(snapshot);
  const folder = join(dir, "always-on-drafts", "A12");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "notes.md"), "private-note");
  const patch = join(folder, "change.patch");
  symlinkSync("notes.md", patch);
  assert.equal(draftHint(file, "A12").patch, false);
  rmSync(patch);
  writeFileSync(patch, "private-diff");
  symlinkSync("A12", join(dir, "always-on-drafts", "A13"), "dir");
  assert.equal(draftHint(file, "A13"), undefined);
  assert.equal(draftHint(file, "../A12"), undefined);
  const card = sprint(snapshot, file, "A12");
  assert.equal(card.stage, "handoff");
  assert(card.waitingFor.includes("A11"));
  assert(!JSON.stringify(card).includes(dir));
  assert.doesNotMatch(JSON.stringify(card), /private-(note|diff)/);
  assert.deepEqual(teamPreview(snapshot), before);
  assert.equal(sprint(snapshot, file).remaining, plan.cards.length);
});

test("publication integration waits on the new schema while the claimed slice stays narrow", (t) => {
  const { file, snapshot } = fixture(t);
  const old = preparation(base, base.map.get("C19"));
  const row = {
    id: "C19",
    status: "claimed",
    owner: "H",
    preparing: true,
    preparationHash: preparationHash(old),
    inputs: Object.fromEntries(old.needs.map((id) => [id, ref])),
  };
  snapshot.state.set("C19", row);
  const active = sprint(snapshot, file, "C19");
  assert.equal(active.stage, "claimed");
  assert.deepEqual(active.preparation, old);
  assert.deepEqual(active.implementation.files, old.files.slice(0, -1));
  for (const id of ["C19", "E19"]) assert(sprint(snapshot, file, id).waitingFor.includes("X0189"));
  row.preparationHash = "0".repeat(64);
  const obsolete = sprint(snapshot, file, "C19");
  assert.equal(obsolete.stage, "refresh-plan");
  assert.deepEqual(obsolete.implementation.files, []);
});

test("only an actual code change wakes an idle worker for reload before the stale reader runs", {
  timeout: 30000,
}, async (t) => {
  const { dir, file, snapshot } = fixture(t);
  mkdirSync(join(dir, "specs"));
  const path = join(dir, "parallel.mjs");
  writeFileSync(path, "export const revision = 1;");
  const outdated = trackProgram(dir);
  const before = handoff(snapshot, "F");
  const pending = waitForChange(
    file,
    () => {
      assert.equal(outdated(), false);
      return before;
    },
    before.token,
    undefined,
    dir,
    outdated,
  );
  writeFileSync(path, "export const revision = 1;");
  assert.equal(outdated(), false);
  writeFileSync(path + ".new", "export const revision = 2;");
  renameSync(path + ".new", path);
  assert.deepEqual(await pending, { reload: true });
  assert.deepEqual(
    await waitForChange(file, () => assert.fail("stale"), before.token, undefined, dir, outdated),
    { reload: true },
  );
});

test("a sleeping developer picks up a newly published scope without a ledger write", {
  timeout: 30000,
}, async (t) => {
  const { dir, file, snapshot } = fixture(t);
  mkdirSync(join(dir, "specs"));
  const path = join(dir, "preparations.json");
  const rule = plan.preparations.get("D18");
  const card = plan.map.get(rule.id);
  const available = [...plan.ancestors.get(rule.id)].filter((k) => !card.deps.includes(k));
  for (const id of available)
    snapshot.state.set(id, { id, status: "accepted", proof: { head: ref } });
  const state = structuredClone(snapshot.state);
  writeFileSync(path, "[]");
  const read = () => {
    const preparations = preparationRules(readFileSync(path, "utf8"));
    return handoff({ ...snapshot, plan: { ...plan, preparations } }, "F");
  };
  const before = read();
  assert(!before.parallel.ready.some((c) => c.id === rule.id));
  const pending = waitForChange(file, read, before.token, undefined, dir);
  writeFileSync(path + ".new", JSON.stringify([rule]));
  renameSync(path + ".new", path);
  const after = await pending;
  assert(after.changed);
  assert(after.parallel.ready.some((c) => c.id === rule.id));
  assert(!after.ready.some((c) => c.id === rule.id));
  assert.deepEqual(snapshot.state, state);
  assert.throws(() => preparationRules(JSON.stringify([rule, rule])), /重复/);
  for (const invalid of [
    { kind: "unrestricted" },
    { needs: [] },
    { needs: ["D13", "D13"] },
    { scope: " " },
  ]) {
    assert.throws(() => preparationRules(JSON.stringify([{ ...rule, ...invalid }])));
  }
});

test("preparations distinguish a new suite from an exclusive existing one, and detect later drift", (t) => {
  const { dir, snapshot } = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Claim Fixture");
  git("config", "user.email", "fixture@example.test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", join(dir, "disabled-hooks"));
  const save = (file) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "fixture\n");
  };
  const claim = (id, base) => {
    const card = plan.map.get(id);
    const slice = preparation(plan, card);
    const inputs = Object.fromEntries(slice.needs.map((k) => [k, base]));
    for (const key of slice.needs)
      snapshot.state.set(key, {
        id: key,
        status: "accepted",
        proof: { head: base },
        cardHash: hash(plan.map.get(key).text),
      });
    assert.deepEqual(checkBaseline(snapshot, card, "prepare", base, dir), inputs);
  };
  const attempt = plan.map.get("C14");
  // X0233 also writes B24's implementation. Only D18 still has an exclusive receipt slice.
  assert.equal(preparation(plan, plan.map.get("B24")), undefined);
  const receipt = plan.map.get("D18");
  save(attempt.scope[0].file);
  save(receipt.scope[0].file);
  git("add", ".");
  git("commit", "-qm", "initial");
  const first = git("rev-parse", "HEAD");
  claim("C14", first);
  assert.throws(() => claim("D18", first), /缺少已有文件/);
  save(receipt.test);
  save(attempt.test);
  git("add", ".");
  git("commit", "-qm", "add test files");
  const second = git("rev-parse", "HEAD");
  claim("D18", second);
  assert.throws(() => claim("C14", second), /干净新基线/);
  snapshot.state.set(receipt.id, { id: receipt.id, prepared: { head: ref }, base: second });
  writeFileSync(join(dir, receipt.test), "changed\n");
  git("commit", "-qam", "amend existing test");
  assert.throws(
    () => checkBaseline(snapshot, receipt, "claim", git("rev-parse", "HEAD"), dir),
    /预做基线文件已变/,
  );
});

test("the sealed title supplement requires exactly its neverRemote registration", () => {
  const card = plan.map.get("X0193");
  const published = extend(base, onDisk(base)).map.get(card.id);
  const { file, column } = card.neverRemoteAddition;
  assert.deepEqual(card.spec, published.spec);
  assert.deepEqual(card.files, [...published.files, file]);
  assert.throws(() => validateScope(card, published.files), /缺少密封列登记/);
  validateScope(card, card.files);

  const prior = { checked: ["checked.ciphertext"], neverRemote: ["other.ciphertext"] };
  const valid = { ...prior, neverRemote: [...prior.neverRemote, column] };
  const check = (next) =>
    validateNeverRemoteAddition(card, JSON.stringify(prior), JSON.stringify(next));
  check(valid);
  assert.throws(() => check(prior), /密封列须仅登记一次/);
  assert.throws(
    () => check({ ...valid, neverRemote: [...valid.neverRemote, column] }),
    /密封列须仅登记一次/,
  );
  assert.throws(() => check({ ...valid, checked: [] }), /只允许在 neverRemote 新增/);
  assert.throws(() => check({ ...valid, neverRemote: [column] }), /只允许在 neverRemote 新增/);
});
