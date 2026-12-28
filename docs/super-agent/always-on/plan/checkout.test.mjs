import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareClaim } from "./checkout.mjs";
import { git } from "./evidence.mjs";
import { hash } from "./plan.mjs";

test("released host work uses integrated wiring and still requires reviewed inputs", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "goal-claim-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...args) => git(cwd, ...args);
  run("init", "-b", "main");
  function commit(message) {
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "--allow-empty",
      "-m",
      message,
    );
    return run("rev-parse", "HEAD");
  }
  const input = commit("reviewed");
  run("switch", "-c", "always-on/integration");
  const host = commit("host wiring");
  run("switch", "main");
  const missing = commit("not integrated");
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
    assert.equal(claim(input).checkout.start, host);
    assert.throws(() => claim(missing), /请先集成前置/);
    assert.equal(run("rev-parse", "HEAD"), missing);
  }
});
