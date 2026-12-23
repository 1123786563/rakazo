// Isolated integration check. All edits, identities and the database live in a disposable tree.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deliveryHash, parseCheck, requirePassingTargets } from "./checks.mjs";
import { compilePlan } from "./plan.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const payload = JSON.parse(
  readFileSync(join(base, "board.html"), "utf8").match(
    /<script id="data" type="application\/json">(.+?)<\/script>/s,
  )[1],
);
const plan = compilePlan(payload);
const owners = [...plan.lanes.keys()];
assert.equal(owners.length, 10);
for (const o of owners) {
  const prompt = readFileSync(join(base, "dispatch", `${o}.txt`), "utf8");
  assert.equal(payload.prompts[o], prompt);
  for (const command of [
    "take --wait 120",
    "finish ID VERSION",
    "status ID",
    "block ID VERSION",
    "resume ID VERSION",
  ])
    assert(prompt.includes(`agent.mjs ${o} ${command}`));
  assert.deepEqual([...new Set(prompt.match(/(?<=agent\.mjs )D\d\d/g))], [o]);
}
// Run the scheduling rules over every row without crediting any real task.
const simulated = {},
  available = new Set();
while (Object.keys(simulated).length < payload.rows.length) {
  const batch = owners
    .map((o) => plan.next(o, simulated))
    .filter((t) => t.state === "ready")
    .map((t) => plan.tasks.get(t.id));
  assert(batch.length > 0, "dependency cycle");
  assert.equal(new Set(batch.map((t) => t.file)).size, batch.length);
  for (const task of batch) {
    parseCheck(task);
    assert(!plan.pending(task, simulated).length);
    assert(available.has(task.read) || readFileSync(join(base, "../..", task.read)).length);
  }
  for (const t of batch) {
    simulated[t.id] = "done";
    available.add(t.file);
  }
}
assert(owners.every((o) => plan.next(o, simulated).state === "end"));
console.log(
  "PASS: prompt bindings, checks, dependency and file order for",
  payload.rows.length,
  "cards",
);

const web = "apps/web/src/pages/shell/super-agent";
const desktop = "apps/desktop/src/main/ipc/super-agent";
const sampleResult = (path) => ({
  name: resolve(path),
  status: "passed",
  assertionResults: [{ status: "passed" }],
});
const suites = [sampleResult(desktop + "/picker.test.ts"), sampleResult(web + "-other/test.ts")];
assert.throws(() => requirePassingTargets([desktop, web], suites), /没有实际通过/);
suites.push(sampleResult(web + "/schedule.test.ts"));
requirePassingTargets([desktop, web], suites);
requirePassingTargets([web + "/schedule.test.ts"], suites);

const partial = Object.fromEntries(
  plan.lanes
    .get("D01")
    .slice(0, 4)
    .map((r) => [r.id, "done"]),
);
assert.deepEqual(plan.next("D01", { ...partial, "D03-001": "blocked" }).blocked, ["D03-001"]);

const root = mkdtempSync(join(tmpdir(), "rakazo-agent-"));
const env = {
  ...process.env,
  BOARD_HOME: join(root, "private"),
  BOARD_HOST: "127.0.0.1",
  BOARD_PORT: "0",
  BOARD_CERT: "",
  BOARD_KEY: "",
};
delete env.BOARD_CODE_FILE;
const client = join(root, "docs/super-agent/dispatch/agent.mjs");
const exec = promisify(execFile);
async function cli(...args) {
  const result = await exec(process.execPath, [client, ...args.map(String)], {
    env,
    timeout: 30000,
  });
  return JSON.parse(result.stdout);
}
let server;
async function start() {
  server = spawn(process.execPath, [join(base, "live/server.mjs")], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [port] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) });
  env.BOARD_URL = `http://127.0.0.1:${String(port).trim().split(" ").at(-1)}`;
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  server.kill();
  await once(server, "exit");
}
const note = "隔离验证样例。回读文件与交付摘要，拒绝未验收变更。";
async function finish(ticket) {
  const { owner, id, version, card } = ticket;
  assert.equal(ticket.claimed, true);
  const file = join(root, card.file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    "# " +
      id +
      "\n" +
      card.anchor +
      "\n" +
      card.input +
      "\n" +
      card.expected +
      "\n" +
      card.negative +
      "\n",
  );
  const result = await cli(owner, "finish", id, version, "--accepted", "--note", note);
  assert.equal(result.proof.attempt, version);
  assert.equal(result.state, "done");
  assert.deepEqual((await cli(owner, "status", id)).proof, result.proof);
  return result;
}

try {
  for (const name of [
    "dispatch/agent.mjs",
    "dispatch/checks.mjs",
    "dispatch/plan.mjs",
    "planning/check-card.mjs",
    "planning/backlog.json",
    "planning/cases/D01.json",
    "planning/cases/D05.json",
    payload.details["D01-001"].cardPath,
    payload.details["D01-004"].cardPath,
    payload.details["D05-013"].cardPath,
    "planning/walkthroughs.json",
    "planning/acceptance.txt",
  ]) {
    const target = join(root, "docs/super-agent", name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(base, name), target);
  }
  for (const o of owners) {
    const sources = new Set();
    for (const task of plan.lanes.get(o).slice(0, 5)) {
      sources.add(task.read);
      sources.add(payload.details[task.id].anchor.split(":")[0]);
    }
    for (const source of sources) {
      mkdirSync(dirname(join(root, source)), { recursive: true });
      copyFileSync(join(base, "../..", source), join(root, source));
    }
  }
  const main = "docs/super-agent/implementation/current.md";
  const side = "docs/super-agent/implementation/related.md";
  mkdirSync(dirname(join(root, main)), { recursive: true });
  writeFileSync(join(root, main), "main");
  writeFileSync(join(root, side), "first");
  const origin = process.cwd();
  try {
    process.chdir(root);
    const stamp = () => deliveryHash({ file: main }, { companions: [side] });
    const before = stamp();
    writeFileSync(side, "second");
    assert.notEqual(stamp(), before);
  } finally {
    process.chdir(origin);
  }
  const planner = join(root, "docs/super-agent/planning");
  const inspect = (...args) =>
    exec(process.execPath, [join(planner, "check-card.mjs"), ...args], { env });
  const source = payload.details["D05-013"].anchor.split(":")[0];
  mkdirSync(dirname(join(root, source)), { recursive: true });
  copyFileSync(join(base, "../..", source), join(root, source));
  assert.match((await inspect("D05-013")).stdout, /等待前置文件 D05-012/);
  await assert.rejects(inspect("D05-013", "--implementation"), /文件/);
  await assert.rejects(inspect("D01-001", "--implementation"), /文件/);
  const samples = join(planner, "cases/D01.json");
  const cases = JSON.parse(readFileSync(samples, "utf8"));
  const probe = payload.details["D01-004"].focus.split(".")[1];
  await inspect("D01-004");
  cases[probe].expect = cases[probe].reject;
  writeFileSync(samples, JSON.stringify(cases));
  await assert.rejects(inspect("D01-004"));
  copyFileSync(join(base, "planning/cases/D01.json"), samples);
  await start();
  const first = await Promise.all(owners.map((o) => cli(o, "take", "--wait", "10")));
  assert(first.every((t, i) => t.claimed && t.id === `${owners[i]}-001`));
  for (const t of first) {
    const guide = payload.details[t.id];
    assert.deepEqual(t.card.chunks, guide.chunks);
    assert.equal(t.card.cardPath, guide.cardPath);
    assert.equal(t.card.budget, guide.budget);
  }
  const a = first[0];
  const manual = await fetch(`${env.BOARD_URL}/change`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${readFileSync(join(env.BOARD_HOME, "D01.txt"), "utf8").trim()}`,
    },
    body: JSON.stringify({ id: a.id, action: "finish", version: a.version }),
  });
  assert.equal(manual.status, 409);

  assert.equal((await cli("D01", "take")).claimed, undefined);
  await assert.rejects(cli("D01", "finish", a.id, a.version, "--accepted", "--note", note), /文件/);
  await assert.rejects(cli("D01", "finish", a.id, a.version, "--note", note), /accepted/);
  await assert.rejects(cli("D02", "finish", a.id, a.version, "--accepted", "--note", note));
  const b = await cli("D01", "block", a.id, a.version, "--note", note);
  assert.equal((await cli("D01", "take")).state, "blocked");
  await stop();
  await start();
  assert.equal((await cli("D02", "status", a.id)).note, note);
  const resumed = await cli("D01", "resume", a.id, b.version, "--resolved", "--note", note);
  assert.equal(resumed.state, "active");
  await assert.rejects(cli("D01", "finish", a.id, a.version, "--accepted", "--note", note), /版本/);
  first[0] = { ...resumed, claimed: true };
  const receipts = await Promise.all(first.map(finish));
  await inspect("D01-001", "--implementation");
  assert.deepEqual((await cli("D01", "status", a.id)).proof, receipts[0].proof);
  console.log(
    "PASS: planned inputs, missing outputs, changed samples, local verification without receipt changes",
  );
  const replay = await cli("D01", "finish", a.id, resumed.version, "--accepted", "--note", note);
  assert.equal(receipts[0].version, replay.version);
  console.log(
    "PASS: ten concurrent CLI claims, missing files, block, restart, resume, stale attempt, confirmed write and replay",
  );
  const race = await Promise.allSettled([cli("D01", "take"), cli("D01", "take")]);
  const winners = race.filter((r) => r.value?.claimed);
  assert.equal(winners.length, 1);
  await finish(winners[0].value);
  await Promise.all(owners.slice(1).map(async (o) => finish(await cli(o, "take"))));
  await Promise.all(owners.map(async (o) => finish(await cli(o, "take"))));
  const fourth = await Promise.all(owners.map((o) => cli(o, "take")));
  const last = fourth.pop();
  await Promise.all(fourth.map(finish));
  assert.deepEqual((await cli("D01", "next", "--wait", "1")).needs, [last.id]);
  const waiting = owners.slice(0, -1).map((o) => cli(o, "take", "--wait", "15"));
  const delayed = await cli("D10", "next");
  assert.equal(delayed.id, last.id);
  await finish(last);
  const fifth = await Promise.all([...waiting, cli("D10", "take")]);
  assert(fifth.every((t, i) => t.claimed && t.id === `${owners[i]}-005`));
  console.log(
    "PASS: 40 fixture deliveries, duplicate claim race and 10 unlocked roles after final cross-team dependency",
  );
} finally {
  await stop();
  rmSync(root, { recursive: true, force: true });
}
