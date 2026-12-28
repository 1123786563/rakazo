import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareClaim } from "./checkout.mjs";
import { git } from "./evidence.mjs";
import { gitFixture } from "./git-fixture.mjs";
import { hash } from "./plan.mjs";

test("released host work uses integrated wiring and still requires reviewed inputs", (t) => {
  const cwd = gitFixture(t);
  const run = (...args) => git(cwd, ...args);
  function commit(message) {
    run("commit", "--no-gpg-sign", "--allow-empty", "-m", message);
    return run("rev-parse", "HEAD");
  }
  const input = commit("reviewed");
  run("switch", "-c", "always-on/integration");
  const host = commit("host wiring");
  run("switch", "main");
  const missing = commit("not integrated");
  const refs = () => run("for-each-ref", "--format=%(HEAD) %(refname) %(objectname)");
  const initialRefs = refs();
  for (const id of [
    "B26",
    "A33",
    "A34",
    "D29",
    "C34",
    "C35",
    "X0232",
    "X0230",
    "C28",
    "C33",
    "D33",
    "E34",
    "A31",
    "E17",
    "E18",
    "X0218",
    "B30",
    "B32",
    "D32",
    "E23",
    "E24",
    "D31",
    "E31",
    "B31",
    "A01",
    "E33",
    "X0227",
    "D34",
    "B35",
    "A35",
    "D35",
    "E35",
    "X0198",
  ]) {
    const plan = {
      map: new Map([
        [id, { id, deps: ["A"] }],
        ["A", { text: "input" }],
      ]),
    };
    const state = new Map([[id, { op: "release", base: input, status: "ready" }]]);
    if (
      [
        "A31",
        "C33",
        "D33",
        "E34",
        "E17",
        "E18",
        "X0218",
        "B30",
        "B32",
        "D32",
        "E23",
        "E24",
        "D31",
        "E31",
        "E33",
        "X0227",
        "D34",
        "B35",
        "A35",
        "D35",
        "E35",
        "X0198",
      ].includes(id)
    )
      state.clear();
    const claim = (head) => {
      state.set("A", { status: "accepted", proof: { head }, cardHash: hash("input") });
      return prepareClaim(
        cwd,
        null,
        { plan, state },
        "B",
        { id, rev: 3, prerequisites: [{ head }] },
        "claim",
        {},
      );
    };
    if (id === "A01") {
      assert.equal(claim(input).checkout.start, missing);
      continue;
    }
    const prepared = claim(input);
    assert.equal(prepared.base, host);
    assert.equal(prepared.checkout.start, host);
    assert.throws(() => claim(missing), /请先集成前置/);
    assert.equal(run("rev-parse", "HEAD"), missing);
    assert.equal(refs(), initialRefs);
  }
});
