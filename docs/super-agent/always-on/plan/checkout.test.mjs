import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareClaim } from "./checkout.mjs";
import { git } from "./evidence.mjs";
import { hash } from "./plan.mjs";

test("released host work uses integrated wiring and still requires reviewed inputs", (t) => {
  // Every fixture command, including those inside prepareClaim, must use the temporary repository.
  const env = process.env;
  process.env = {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  t.after(() => {
    process.env = env;
  });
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
    "X0232",
    "X0230",
    "C28",
    "A31",
    "E17",
    "E18",
    "X0218",
    "B30",
    "B32",
    "B31",
    "A01",
  ]) {
    const plan = {
      map: new Map([
        [id, { id, deps: ["A"] }],
        ["A", { text: "input" }],
      ]),
    };
    const state = new Map([[id, { op: "release", base: input, status: "ready" }]]);
    if (["A31", "E17", "E18", "X0218", "B30", "B32"].includes(id)) state.clear();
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
    assert.equal(claim(input).checkout.start, host);
    assert.throws(() => claim(missing), /请先集成前置/);
    assert.equal(run("rev-parse", "HEAD"), missing);
  }
});
