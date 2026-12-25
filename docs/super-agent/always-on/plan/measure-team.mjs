import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "./ledger.mjs";
import { lanes, loadPlan } from "./plan.mjs";
import { expansion, initialMembers, simulateTeam } from "./team.mjs";

const plan = loadPlan();
const team = new Map([...initialMembers(), ...expansion]);

async function contend(file, actor) {
  const db = openLedger(plan, file);
  try {
    assert.equal(db.history("A01").length, 0);
    const go = once(process, "message");
    process.send("ready");
    await go;
    try {
      db.apply({ op: "claim", actor, id: "A01", rev: 0 });
      process.send("claimed");
    } catch (error) {
      assert.match(error.message, /过期版本/);
      process.send("stale");
    }
  } finally {
    db.close();
    process.disconnect();
  }
}

async function race() {
  const dir = mkdtempSync(join(tmpdir(), "ten-claims-"));
  const file = join(dir, "ledger.sqlite");
  const db = openLedger(plan, file);
  const children = [];
  try {
    // All ten competitors are deliberately eligible for the same card in this fixture.
    const actors = Array.from(team.keys(), (a) => "trial-" + a);
    for (const actor of actors) db.joinMember(actor, ["A"]);
    const prepared = actors.map((actor) => {
      const child = fork(import.meta.filename, [file, actor], { timeout: 30000 });
      children.push(child);
      return once(child, "message", { signal: AbortSignal.timeout(20000) });
    });
    for (const [message] of await Promise.all(prepared)) assert.equal(message, "ready");
    const results = children.map(async (child) => {
      const verdict = once(child, "message", { signal: AbortSignal.timeout(20000) });
      const closed = once(child, "exit");
      child.send("claim");
      const [message] = await verdict;
      assert.deepEqual(await closed, [0, null]);
      return message;
    });
    const votes = await Promise.all(results);
    assert.equal(votes.filter((v) => v === "claimed").length, 1);
    assert.equal(votes.filter((v) => v === "stale").length, 9);
    const history = db.history("A01");
    assert.equal(history.length, 1);
    const winner = actors[votes.indexOf("claimed")];
    assert.equal(history[0].owner, winner);
    return { actors, votes, winner, events: history.length };
  } finally {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null) child.kill();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function measure(members) {
  const run = simulateTeam(plan, members);
  const flat = run.waves.flat().filter(Boolean);
  assert.equal(flat.length, plan.cards.length);
  assert.equal(new Set(flat).size, plan.cards.length);
  const done = new Set();
  for (const wave of run.waves) {
    const files = new Set();
    for (const [i, id] of wave.entries()) {
      if (!id) continue;
      const card = plan.map.get(id);
      assert(members.get(run.actors[i]).includes(card.lane));
      assert(card.deps.every((d) => done.has(d)));
      for (const file of card.files) {
        assert(!files.has(file));
        files.add(file);
      }
    }
    for (const id of wave) if (id) done.add(id);
  }
  return {
    groups: Object.fromEntries(members),
    batches: run.waves.length,
    peak: run.peak,
    full: run.full,
    counts: Object.fromEntries(run.actors.map((a, i) => [a, run.waves.filter((w) => w[i]).length])),
    minutes: run.minutes,
    waves: run.waves,
  };
}

if (process.send) await contend(process.argv[2], process.argv[3]);
else {
  const pairs = new Map([
    ...initialMembers(),
    ...Array.from(expansion.keys(), (a, i) => [a, [lanes[i]]]),
  ]);
  const variants = { five: initialMembers(), pairs, flexible: team };
  const runs = Array.from({ length: 5 }, (_, i) => {
    const keys = Object.keys(variants);
    if (i % 2) keys.reverse();
    return Object.fromEntries(keys.map((key) => [key, measure(variants[key])]));
  });
  for (const run of runs) assert.deepEqual(run, runs[0]);
  console.log(
    JSON.stringify(
      {
        environment: {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          sqlite: process.versions.sqlite,
        },
        plan: plan.stamp,
        cards: plan.cards.length,
        critical: plan.critical,
        simulations: runs[0],
        repeats: runs.map((s) =>
          Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.batches])),
        ),
        race: await race(),
      },
      null,
      2,
    ),
  );
}
