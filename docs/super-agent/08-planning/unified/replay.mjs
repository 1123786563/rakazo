// A simulation clock only. The actual Always-on matcher decides who can work, including pre-work.
import assert from "node:assert/strict";
import { developmentHead, teamPreview } from "../../always-on/plan/ledger.mjs";
import { preparation, preparationHash, preparationInputs } from "../../always-on/plan/parallel.mjs";
import { hash } from "../../always-on/plan/plan.mjs";
import { pilot, rows, seeds } from "./convert.mjs";

const review = 15;
const head = (id) => hash("simulated/" + id).slice(0, 40);
const total = (xs) => xs.reduce((a, b) => a + b, 0);

export function simulate(snapshot, api, conversion, scenario, resolve = false, variant = 0) {
  const { members, plan: base } = snapshot,
    state = structuredClone(snapshot.state);
  const { specs, mapped } = conversion;
  const inverse = new Map([...mapped].flatMap(([k, ids]) => ids.map((id) => [id, k])));
  const parent = (id) => rows.get(inverse.get(id));
  const gate = mapped.get(pilot).at(-1);
  const pending = specs.filter(
    (c) =>
      parent(c.id).milestone === "M0" ||
      (!["serial", "pilot"].includes(scenario) && seeds.has(inverse.get(c.id))),
  );
  const batch =
    scenario === "serial"
      ? []
      : scenario === "firstTen"
        ? pending.filter((c) => seeds.has(inverse.get(c.id)))
        : scenario === "bounded"
          ? pending.filter((c) => !parent(c.id).preconditions)
          : pending;
  const first = api.extend(base, batch);
  const second = api.extend(base, pending);
  const combined = api.extend(base, specs);
  const gateStage = /^afterG([0-7])$/.exec(scenario)?.[1];
  let admittedAt = null;
  const work = Object.fromEntries([...members.keys()].map((k) => [k, 0]));
  const jobs = [],
    windows = [],
    reviewed = new Set();
  let now = 0,
    aoEnd = null,
    peak = 0,
    leader = 0,
    gateAt = null,
    codePeak = 0;
  const oldReady = () => base.cards.every((c) => developmentHead(state.get(c.id)));
  function start(id, actor, slice = false, remaining) {
    const c = combined.map.get(id);
    assert(!jobs.some((j) => j.id === id || (j.actor === actor && j.submit > now)));
    // Apply the same perturbation to each source task in every arm, regardless of generated X number.
    const factor = variant
      ? 0.8 + (parseInt(hash(variant + "/" + (inverse.get(id) ?? id)).slice(0, 6), 16) % 41) / 100
      : 1;
    const code = remaining ?? Math.round(c.minutes * factor);
    work[actor] += code;
    const submit = now + code;
    jobs.push({ actor, id, submit, end: submit + review, slice });
    if (code) windows.push({ actor, id, start: now, end: submit, slice });
    state.set(id, { id, status: "claimed", owner: actor, preparing: slice });
  }
  for (const row of [...state.values()]) {
    if (resolve && row.status === "blocked") {
      state.set(
        row.id,
        api.transition(
          base,
          state,
          {
            id: row.id,
            actor: row.owner,
            op: "resume",
            rev: row.rev,
            note: "isolated hypothetical recovery",
          },
          members,
        ),
      );
    }
    if (row.status === "claimed" || (row.status === "review" && !row.local))
      start(row.id, row.owner, !!row.preparing, row.status === "review" ? 0 : undefined);
  }
  const firstChoices = [];
  let plan;
  for (let iteration = 0; iteration < 6000; iteration++) {
    for (const j of jobs) {
      if (j.submit === now) {
        state.set(j.id, { id: j.id, owner: j.actor, status: "review", preparing: j.slice });
        if (parent(j.id)?.acceptance_role === "TL") {
          leader = Math.max(leader, j.end) + 15;
          j.end = leader;
        }
      }
    }
    for (const j of jobs.filter((j) => j.end === now)) {
      const c = combined.map.get(j.id);
      const proof = { head: head(j.id), context: "fresh", base: head("base") };
      if (j.slice) {
        const inputs = Object.fromEntries(
          preparationInputs(base, c).map((d) => [d, developmentHead(state.get(d))]),
        );
        state.set(j.id, {
          id: j.id,
          owner: j.actor,
          op: "review-local",
          status: "ready",
          prepared: proof,
          proof,
          base: proof.base,
          inputs,
          cardHash: hash(c.text),
          preparationHash: preparationHash(preparation(base, c)),
        });
      } else {
        state.set(j.id, { id: j.id, owner: j.actor, status: "review", local: proof, proof });
        reviewed.add(j.id);
      }
      jobs.splice(jobs.indexOf(j), 1);
    }
    if (aoEnd === null && oldReady()) aoEnd = now;
    if (gateAt === null && reviewed.has(gate)) gateAt = now;
    // The experiment assumes an immediate CI handoff and all external receipts when due.
    plan = !resolve
      ? first
      : aoEnd === null
        ? scenario === "eager" && gateAt !== null
          ? combined
          : first
        : gateAt === null
          ? second
          : combined;
    if (gateStage && admittedAt === null) {
      if (
        base.cards.every(
          (c) => Number(c.stage.slice(1)) > Number(gateStage) || developmentHead(state.get(c.id)),
        )
      )
        admittedAt = now;
      else plan = base;
    }
    if (combined.cards.every((c) => developmentHead(state.get(c.id)))) break;
    const t = teamPreview({ plan, state, members });
    if (!resolve && plan === first && batch.every((c) => reviewed.has(c.id)))
      return {
        scenario,
        stalled: true,
        minutes: now,
        blocked: t.blocked,
        incrementCompleted: batch.length,
        waitingFor: "external-receipts",
        firstChoices,
      };
    const entries = [...Object.entries(t.suggested), ...Object.entries(t.parallel.suggested)];
    for (const [actor, { id }] of entries) {
      if (now === 0) firstChoices.push([actor, inverse.get(id) ?? id]);
      start(id, actor, Boolean(t.parallel.suggested[actor]));
    }
    const coding = jobs.filter((j) => j.submit > now);
    const writes = coding.flatMap((j) =>
      j.slice ? preparation(plan, plan.map.get(j.id)).files : plan.map.get(j.id).files,
    );
    assert.equal(new Set(writes).size, writes.length, "并行写入冲突");
    peak = Math.max(peak, coding.length);
    codePeak = Math.max(codePeak, coding.filter((j) => inverse.has(j.id)).length);
    if (!jobs.length)
      return {
        scenario,
        stalled: true,
        minutes: now,
        blocked: t.blocked,
        waiting: t.flow.waiting,
        incrementCompleted: specs.filter((c) => reviewed.has(c.id)).length,
        firstChoices,
      };
    now = Math.min(...jobs.flatMap((j) => [j.submit, j.end]).filter((x) => x > now));
  }
  assert(specs.every((c) => reviewed.has(c.id)) && aoEnd !== null);
  const busy = total(Object.values(work));
  return {
    scenario,
    firstChoices,
    aoEnd,
    gateAt,
    admittedAt,
    minutes: now,
    busy,
    idle: members.size * now - busy,
    utilization: Number(((100 * busy) / now / members.size).toFixed(2)),
    mean: Number((busy / now).toFixed(2)),
    peak,
    codePeak,
    work,
    priorToAO: windows.filter((w) => inverse.has(w.id) && w.start < aoEnd).length,
    starts: windows.length,
    slices: windows.filter((w) => w.slice).length,
    completed: specs.length,
  };
}
