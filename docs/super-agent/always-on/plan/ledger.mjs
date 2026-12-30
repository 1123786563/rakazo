import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  activePreparation,
  preparation,
  preparationAncestors,
  preparationHash,
  preparationInputs,
  workCard,
} from "./parallel.mjs";
import {
  compile,
  extend,
  hash,
  isDeveloper,
  lanes,
  livePlan,
  preflight,
  readSignalEntry,
  reviewer,
  root,
} from "./plan.mjs";
import { executionContext, validateExecution } from "./run-report.mjs";
import { expansion, initialMembers, matchCards, reviewerFor, simulateTeam } from "./team.mjs";

const own = (plan, id) => {
  const card = plan.map.get(id);
  assert(card, "没有这张卡 " + id);
  return card;
};
export const current = (state, id) => state.get(id) ?? { id, rev: 0, status: "ready" };
export const poolBranch = (actor, id, rev) => `always-on/pool-${actor}-${id}-r${rev}`;
export const detail = (s) => typeof s === "string" && s.trim().length >= 4 && s.length <= 500;
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const commit = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const execution = (head) => ({ head, suites: new Set(), reports: new Set() });
const listed = (v) => Array.isArray(v) && v.length > 0 && new Set(v).size === v.length;

// Temporary development gate. Formal acceptance always requires CI.
export function developmentHead(row) {
  if (row?.status === "accepted") return row.proof.head;
  if (row?.status !== "review" || !row.local) return;
  const legacy = !row.inputs && row.localRun && row.local.head === row.proof.head;
  if (row.local.context === "fresh" || legacy) return row.local.head;
}
export function missingDependencies(plan, state, c, preparing = false) {
  const dependencies = preparing ? preparationAncestors(plan, c) : plan.ancestors.get(c.id);
  return [...dependencies].filter(
    (d) =>
      !developmentHead(state.get(d)) ||
      Object.entries(state.get(d).inputs ?? {}).some(
        ([key, head]) => developmentHead(state.get(key)) !== head,
      ),
  );
}
function approvedSlice(plan, state, row) {
  const c = own(plan, row.id);
  return (
    row.prepared?.context === "fresh" &&
    row.prepared.head === row.proof?.head &&
    row.prepared.base === row.base &&
    commit(row.base) &&
    commit(row.prepared.head) &&
    row.cardHash === hash(c.text) &&
    row.inputs &&
    activePreparation(plan, c, row) &&
    Object.entries(row.inputs).every(([k, h]) => h && developmentHead(state.get(k)) === h)
  );
}

function assignments(plan, state, members) {
  const free = new Map(members);
  const minutes = new Map([...members.keys()].map((a) => [a, 0]));
  const reserved = new Map();
  for (const row of state.values()) {
    if (row.status === "claimed") free.delete(row.owner);
    if (row.op === "release") continue;
    if (row.status === "ready" && !row.prepared) reserved.set(row.id, row.owner);
    minutes.set(row.owner, (minutes.get(row.owner) ?? 0) + own(plan, row.id).minutes);
  }
  const ready = plan.ordered.filter((c) => {
    const row = current(state, c.id);
    const ok = row.status === "ready" && !missingDependencies(plan, state, c).length;
    return ok && (!row.prepared || approvedSlice(plan, state, row));
  });
  ready.sort((a, b) => Number(reserved.has(b.id)) - Number(reserved.has(a.id)));
  const normal = matchCards(ready, free, minutes, reserved);
  const assigned = new Set(normal.values());
  const continuations = new Map();
  // Only offer a continuation if ordinary matching could not cover this card.
  const pinned = new Map(reserved);
  for (const c of ready) {
    if (state.has(c.id) || assigned.has(c)) continue;
    for (const id of c.deps) {
      const author = state.get(id).owner;
      if (!free.has(author) || normal.has(author) || author === reviewer[c.lane]) continue;
      const prior = own(plan, id);
      if (prior.test !== c.test || !c.files.every((file) => prior.files.includes(file))) continue;
      normal.set(author, c);
      pinned.set(c.id, author);
      continuations.set(author, id);
      break;
    }
  }
  const parallel = plan.ordered.filter((c) => {
    const row = current(state, c.id);
    return (
      row.status === "ready" &&
      !row.prepared &&
      (!row.rev || row.op === "release" || row.preparing) &&
      preparation(plan, c) &&
      missingDependencies(plan, state, c).length &&
      !missingDependencies(plan, state, c, true).length
    );
  });
  // Familiarity affects order only. No unreviewed output becomes an input.
  const slices = new Map();
  for (const card of parallel) {
    const previous = card.deps
      .map((id) => state.get(id))
      .find(
        (row) =>
          (row?.prepared || (row?.preparing && row.status === "review")) &&
          free.get(row.owner)?.includes(card.lane) &&
          !normal.has(row.owner),
      );
    slices.set(card, previous?.owner);
  }
  parallel.sort(
    (a, b) =>
      Number(reserved.has(b.id)) - Number(reserved.has(a.id)) ||
      Number(Boolean(slices.get(b))) - Number(Boolean(slices.get(a))),
  );
  // An augmenting path may move a normal card to a specialist, never drop it for a slice.
  const picks = new Map();
  const parallelPicks = new Map();
  for (const [actor, c] of matchCards([...ready, ...parallel], free, minutes, pinned, slices)) {
    (slices.has(c) ? parallelPicks : picks).set(actor, c);
  }
  // A recommendation is a preference, never a reservation. Fill uncovered full
  // cards before spending the remaining seats on isolated work.
  function fill(cards, target) {
    const assigned = new Set(target.values());
    const unmatched = cards.filter((c) => !reserved.has(c.id) && !assigned.has(c));
    if (!unmatched.length) return;
    const seats = new Map();
    for (const actor of free.keys()) {
      if (picks.has(actor) || (target === parallelPicks && parallelPicks.has(actor))) continue;
      seats.set(actor, lanes);
    }
    const eligible = (actor, card) =>
      Boolean(reviewerFor(card, actor, members, state.get(card.id)));
    for (const [actor, card] of matchCards(
      unmatched,
      seats,
      minutes,
      undefined,
      undefined,
      eligible,
    )) {
      parallelPicks.delete(actor);
      target.set(actor, card);
    }
  }
  fill(ready, picks);
  fill(parallel, parallelPicks);
  return { ready, reserved, picks, continuations, parallel, parallelPicks };
}

// Count each waiting card once per unresolved root, even across diamond dependencies.
function dependencyFlow(plan, state) {
  const missing = new Map(plan.order.map((c) => [c.id, missingDependencies(plan, state, c)]));
  const roots = new Map();
  let waiting = 0;
  for (const [id, deps] of missing) {
    if (!deps.length || current(state, id).status !== "ready") continue;
    waiting++;
    for (const key of deps) {
      if (missing.get(key).length) continue;
      const row = current(state, key);
      if (!roots.has(key)) {
        roots.set(key, {
          id: key,
          status: developmentHead(row) ? "stale" : row.status,
          owner: row.op === "release" ? undefined : row.owner,
          affected: 0,
          waitingOnlyOnThis: [],
        });
      }
      const gate = roots.get(key);
      gate.affected++;
      if (deps.length === 1 && own(plan, id).deps.includes(key)) gate.waitingOnlyOnThis.push(id);
    }
  }
  const bottlenecks = [...roots.values()].sort(
    (a, b) =>
      b.affected - a.affected ||
      b.waitingOnlyOnThis.length - a.waitingOnlyOnThis.length ||
      a.id.localeCompare(b.id),
  );
  return { waiting, bottlenecks };
}

export function teamPreview({ plan, state, members, standby = [] }) {
  const rows = [...state.values()];
  const live = assignments(plan, state, members);
  const expanded = new Map(members);
  let preview = live;
  for (const [actor, roles] of expansion) {
    if (expanded.has(actor) || preview.picks.size === live.ready.length) continue;
    expanded.set(actor, roles);
    const trial = assignments(plan, state, expanded);
    if (trial.picks.size > preview.picks.size) preview = trial;
    else expanded.delete(actor);
  }
  const describe = (picks) =>
    Object.fromEntries(
      [...picks].map(([actor, c]) => [actor, { id: c.id, rev: current(state, c.id).rev }]),
    );
  const claimed = Object.fromEntries(
    rows.filter((r) => r.status === "claimed").map((r) => [r.owner, r.id]),
  );
  const flow = dependencyFlow(plan, state);
  const offers = new Map([...live.picks, ...live.parallelPicks]);
  const covered = new Set(offers.values());
  const uncovered = [...live.ready, ...live.parallel]
    .filter((card) => !covered.has(card))
    .map((card) => {
      const reserved = live.reserved.get(card.id);
      const candidates = [...members]
        .filter(([actor]) =>
          reserved ? actor === reserved : reviewerFor(card, actor, members, state.get(card.id)),
        )
        .map(([actor]) => ({
          actor,
          ...(claimed[actor] ? { claimed: claimed[actor] } : {}),
          ...(offers.has(actor) ? { suggested: offers.get(actor).id } : {}),
        }));
      return { id: card.id, preparing: live.parallel.includes(card), candidates };
    });
  const refresh = new Set(
    rows
      .filter(
        (r) =>
          (r.preparing && !activePreparation(plan, own(plan, r.id), r)) ||
          (r.prepared && !approvedSlice(plan, state, r)),
      )
      .map((r) => r.id),
  );
  const free = [...members.keys()].filter((actor) => !Object.hasOwn(claimed, actor));
  const attention = rows
    .filter(
      (r) =>
        r.status === "blocked" ||
        refresh.has(r.id) ||
        (live.reserved.has(r.id) && !r.prepared) ||
        (r.status === "review" && !r.local),
    )
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || a.id.localeCompare(b.id))
    .map(({ id, owner, reviewer, rev, status, at, op, preparing }) => ({
      id,
      rev,
      owner,
      reviewer,
      status,
      op,
      sinceUTC: at,
      occupiedBy: claimed[owner] === id ? undefined : claimed[owner],
      ...(refresh.has(id) ? { refreshPlan: true } : {}),
      ...(preparing ? { preparing: true } : {}),
      waitingOnlyOnThis: preparing
        ? []
        : (flow.bottlenecks.find((item) => item.id === id)?.waitingOnlyOnThis ?? []),
    }));
  return {
    token: hash(
      JSON.stringify([
        plan.stamp,
        live.parallel.map((c) => c.id),
        plan.cards.length,
        [...members],
        standby,
        rows.map((r) => [r.id, r.rev]).sort(),
      ]),
    ),
    total: plan.cards.length,
    registered: Object.fromEntries(members),
    claimed,
    flow: {
      ...flow,
      uncovered,
      free,
      standby: standby.filter((a) => free.includes(a)),
      unassigned: free.filter((actor) => !offers.has(actor)),
    },
    attention,
    blocked: rows.filter((r) => r.status === "blocked").map((r) => r.id),
    inReview: rows.filter((r) => r.status === "review" && !r.local).map((r) => r.id),
    pendingCI: rows.filter((r) => r.local).length,
    accepted: rows.filter((r) => r.status === "accepted").length,
    ready: live.ready.map((c) => c.id),
    suggested: describe(live.picks),
    parallel: {
      ready: live.parallel.map((c) => c.id),
      suggested: describe(live.parallelPicks),
      active: rows
        .filter((r) => r.preparing && (r.status === "claimed" || r.status === "review"))
        .map((r) => r.id),
      prepared: rows
        .filter((r) => r.prepared)
        .map((r) => ({
          id: r.id,
          owner: r.owner,
          rev: r.rev,
          waitingFor: own(plan, r.id).deps.filter((d) => !developmentHead(state.get(d))),
        })),
    },
    continuations: Object.fromEntries(live.continuations),
    projected: describe(preview.picks),
    extra: preview.picks.size - live.picks.size,
    invite: [...expanded.keys()].filter((a) => !members.has(a)),
  };
}

export function remainingWork({ plan, state, members }) {
  const roster = new Map([...initialMembers(), ...expansion, ...members]);
  const stops = new Set();
  for (const row of state.values()) {
    if (
      row.status === "blocked" ||
      (row.preparing && !activePreparation(plan, own(plan, row.id), row)) ||
      (row.status !== "ready" &&
        missingDependencies(plan, state, own(plan, row.id), row.preparing).length) ||
      (row.status !== "ready" &&
        Object.entries(row.inputs ?? {}).some(
          ([key, head]) => developmentHead(state.get(key)) !== head,
        ))
    )
      stops.add(row.id);
  }
  const withheld = new Set(
    plan.cards
      .filter((c) => stops.has(c.id) || [...plan.ancestors.get(c.id)].some((id) => stops.has(id)))
      .map((c) => c.id),
  );
  const pinned = new Map(),
    reserved = new Map(),
    assumePass = [];
  for (const row of state.values()) {
    if (row.op === "release" || withheld.has(row.id)) continue;
    if (row.prepared) continue;
    if (row.status === "ready" || row.preparing) reserved.set(row.id, row.owner);
    else {
      pinned.set(row.id, row.owner);
      if (!developmentHead(row)) assumePass.push(row.id);
    }
  }
  const { actors, waves } = simulateTeam(plan, roster, { pinned, reserved, withheld });
  const people = actors.map((actor, i) => {
    const ids = waves.map((w) => w[i]).filter(Boolean);
    return {
      actor,
      registered: members.has(actor),
      roles: roster.get(actor),
      minutes: ids.reduce((n, id) => n + own(plan, id).minutes, 0),
      ids,
    };
  });
  return {
    total: plan.cards.length,
    pinned: pinned.size,
    assumePass,
    stops: [...stops],
    withheld: [...withheld],
    batches: waves.length,
    people,
  };
}

export function next(plan, state, actor, members = initialMembers()) {
  const roles = members.get(actor);
  assert(roles, "人员未登记，请先用 join 注册组别");
  const mine = [...state.values()].find((row) => row.owner === actor && row.status === "claimed");
  const pendingCI = [...state.values()]
    .filter((row) => row.local && (row.owner === actor || row.reviewer === actor))
    .map((row) => row.id);
  const check = [...state.values()]
    .filter((row) => row.reviewer === actor && row.status === "review" && !row.local)
    .map((row) => row.id);
  const waiting = [...state.values()]
    .filter((row) => row.owner === actor && row.status === "blocked")
    .map((row) => row.id);
  const {
    picks,
    ready: available,
    reserved,
    continuations,
    parallel,
    parallelPicks,
  } = assignments(plan, state, members);
  const eligible = (c) =>
    reserved.has(c.id)
      ? reserved.get(c.id) === actor
      : Boolean(reviewerFor(c, actor, members, state.get(c.id)));
  const ready = available.filter(eligible).map((c) => c.id);
  const suggested = picks.get(actor)?.id ?? null;
  if (suggested) ready.unshift(...ready.splice(ready.indexOf(suggested), 1));
  const item = mine ?? (suggested ? current(state, suggested) : null);
  const waitingOn =
    !item &&
    plan.order.find(
      (c) => roles.includes(c.lane) && eligible(c) && current(state, c.id).status === "ready",
    );
  return {
    actor,
    roles,
    check,
    pendingCI,
    waiting,
    suggested,
    continuation: continuations.get(actor),
    ready: mine ? [] : ready,
    parallel: {
      suggested: parallelPicks.get(actor)?.id ?? null,
      ready: mine ? [] : parallel.filter(eligible).map((c) => c.id),
    },
    card: item,
    requires: waitingOn ? missingDependencies(plan, state, waitingOn) : [],
  };
}
export function validateRun(card, run, head, execution = executionContext(run, head)) {
  assert(
    run &&
      run.command === card.command &&
      run.exit === 0 &&
      run.skipped === 0 &&
      Number.isInteger(run.passed) &&
      run.passed >= 2,
    "必须通过本卡正反例，失败、漏跑、跳过均不能交付",
  );
  assert(digest(run.files) && digest(run.output), "缺少文件或测试输出摘要");
  if (execution) validateExecution(card, run, execution);
  if (card.regression) validateRun(card.regressionSuite, run.regression, head, execution);
  if (card.companionSuites) {
    assert(Array.isArray(run.companions), "缺少配套回归结果");
    assert.equal(run.companions.length, card.companionSuites.length, "配套回归结果数量不符");
    for (const [index, entry] of card.companionSuites.entries())
      validateRun(entry, run.companions[index], head, execution);
  }
}

export function validateSubmission(prev, { proof, asyncReview }) {
  const preparedHead = prev.prepared?.head ?? prev.preparedHead;
  if (prev.preparing || preparedHead || prev.checkout)
    assert(
      asyncReview && commit(proof?.head),
      "预做、集成和自动领取须绑定提交并派出独立审核（head 填写完整 40 位小写提交号）",
    );
  if (preparedHead) assert.notEqual(proof.head, preparedHead, "集成须重新送验，不能复用预做提交");
  assert(
    proof &&
      detail(proof.normal) &&
      detail(proof.fault) &&
      proof.normal !== proof.fault &&
      detail(proof.control),
    "填写正例、反例与故障对照（normal、fault、control 去空白后至少 4 字，原文最多 500 字，normal 与 fault 不可相同）",
  );
  assert(
    Array.isArray(proof.minutes) &&
      proof.minutes.length === 5 &&
      proof.minutes.every((x) => Number.isInteger(x) && x >= 0) &&
      proof.minutes[2] > 0,
    "如实记录五段分钟数，测试用时不可为零",
  );
}

export function validateReview(card, review, local = false, source) {
  assert(
    review &&
      commit(review.base) &&
      commit(review.head) &&
      (review.base !== review.head ||
        (source && review.sourceHead === source.head && source.base !== review.head)),
    "提供不同的基线与被验收提交",
  );
  assert(detail(review.observed), "缺少复验观察");
  if (local) assert.equal(review.context, "fresh", "请使用 review-brief 在独立新上下文复核");
  if (local) assert(!("ci" in review || "run" in review), "本地复核不能登记 CI");
  else assert(review.ci === "passed" && detail(review.run), "缺少 CI 通过记录");
  if (
    card.stage === "G7" ||
    card.files.some((f) => f.endsWith(".tsx") || /^apps\/(desktop|mobile|web)\//.test(f))
  )
    assert(detail(review.surface), "本卡需要对应端或联合演练的证据");
}

export function transition(plan, state, request, members = initialMembers()) {
  const { id, actor, op, rev, proof, run, note } = request;
  const card = own(plan, id);
  const prev = current(state, id);
  assert.equal(prev.rev, rev, "过期版本，请先查看 history " + id);
  const cardHash = hash(card.text);
  const claiming = op === "claim" || op === "prepare";
  const preparing = claiming ? op === "prepare" : prev.preparing && op !== "release";
  const integrating = op === "claim" && (prev.preparing || prev.prepared);
  const preparedHead = op === "release" ? undefined : (prev.prepared?.head ?? prev.preparedHead);
  if (prev.fallback) assert(op !== "accept", "独立审核只负责本地复核");
  if (op === "rebase-spec") {
    assert.equal(actor, "PLAN", "规格重基线只能由计划协调者执行");
    assert.equal(prev.status, "blocked", "只有阻塞卡可以重基线");
    assert(detail(note), "规格重基线必须说明原因");
    return { ...prev, actor, op, rev: rev + 1, cardHash, note, at: undefined };
  }
  if (["submit", "review-local", "accept", "review-source"].includes(op)) {
    if (preparing) {
      assert(op !== "accept", "预做不能正式验收");
      assert(activePreparation(plan, card, prev), "预做范围已失效，请核对规则后重新领取");
    }
    assert(!missingDependencies(plan, state, card, preparing).length, "前置已退回或提交变化");
    for (const key of preparing ? preparationAncestors(plan, card) : plan.ancestors.get(id)) {
      const parent = state.get(key);
      assert(developmentHead(parent), "前置已退回 " + key);
      if (op === "accept") assert.equal(parent.status, "accepted", "前置尚未正式验收 " + key);
    }
    for (const [key, head] of Object.entries(prev.inputs ?? {}))
      assert.equal(developmentHead(state.get(key)), head, "前置提交变化，需重新集成 " + key);
  }
  if (!claiming && op !== "rebase-spec") {
    assert.equal(prev.cardHash, cardHash, id + " 卡片已变，请用原规格核对");
    const reviewing = ["accept", "review-local", "reject", "release"].includes(op);
    const source = op === "review-source" && `review-${id}-source-r${rev + 1}`;
    if (source) assert.equal(actor, source, "非本版本的新复核身份");
    else assert.equal(actor, reviewing ? prev.reviewer : prev.owner, "非本卡指定人员");
  }
  const owner = claiming ? actor : prev.owner;
  const claimBranch = op === "submit" ? prev.checkout?.branch : prev.claimBranch;
  const inspector = claiming
    ? (request.reviewer ??
      (prev.op === "release" || prev.prepared ? undefined : prev.reviewer) ??
      reviewerFor(card, owner, members, prev))
    : prev.reviewer;
  const inputs = claiming && preparing ? preparationInputs(plan, card) : card.deps;
  const event = {
    id,
    actor,
    op,
    rev: rev + 1,
    cardHash,
    ...(preparing && {
      preparing: true,
      preparationHash:
        claiming || op === "submit"
          ? preparationHash(preparation(plan, card))
          : prev.preparationHash,
    }),
    ...(preparedHead && { preparedHead, preparedBy: prev.prepared ? prev.owner : prev.preparedBy }),
    inputs: claiming
      ? Object.fromEntries(inputs.map((key) => [key, developmentHead(state.get(key))]))
      : prev.inputs,
    owner,
    reviewer: inspector,
    ...(claimBranch && ["submit", "review-local", "accept", "review-source"].includes(op)
      ? { claimBranch }
      : {}),
    // A retry may already contain a commit from the first attempt.
    base:
      claiming && (integrating || !prev.base || prev.op === "release") ? request.base : prev.base,
  };
  switch (op) {
    case "prepare":
    case "claim": {
      const options = next(plan, state, actor, members);
      assert(
        (preparing ? options.parallel : options).ready.includes(id),
        "非当前就绪卡，已有在办卡、原作者保留或缺独立复核人",
      );
      if (preparing || integrating) assert(commit(request.base), "预做或集成须绑定提交基线");
      if (op === "claim" && !integrating && prev.base && prev.op !== "release" && request.base) {
        assert.equal(request.base, prev.base, "请先交还再刷新领取基线");
      }
      if (card.suppliedBy) assert(request.inputs?.[card.suppliedBy], "缺少已兑现前置的领取证据");
      if (request.inputs) assert.deepEqual(request.inputs, event.inputs, "领取期间前置提交变化");
      assert(
        owner !== inspector &&
          event.preparedBy !== inspector &&
          members.get(inspector)?.includes(reviewer[card.lane]),
        "复核者须独立且已登记对应复核组",
      );
      const workspace = request.checkout?.workspace ?? request.workspace;
      if (workspace) {
        assert(digest(workspace), "无效工作树");
        assert(
          ![...state.values()].some((r) => r.status === "claimed" && r.workspace === workspace),
          "此工作树已有在办卡",
        );
        event.workspace = workspace;
      }
      if (request.checkout) {
        const { branch, prior, start } = request.checkout;
        assert(
          commit(start) && digest(prior) && workspace && commit(request.base),
          "缺少工作树交接信息",
        );
        assert.equal(branch, poolBranch(actor, id, rev + 1), "任务分支不符");
        if (preparing)
          assert(
            options.ready.every((id) => request.skipped?.includes(id)),
            "已有完整任务可领",
          );
        event.checkout = request.checkout;
      }
      const continuation = options.suggested === id ? options.continuation : undefined;
      return { ...event, status: "claimed", ...(continuation ? { continuation } : {}) };
    }
    case "block":
    case "release":
    case "resume":
    case "reject": {
      const expected = {
        block: ["claimed"],
        release: [
          "claimed",
          "blocked",
          ...(["reject", "resume"].includes(prev.op) || prev.prepared ? ["ready"] : []),
        ],
        resume: ["blocked"],
        reject: ["review"],
      };
      assert(expected[op].includes(prev.status), "当前状态不能执行 " + op);
      assert(detail(note), "说明具体阻塞、退回或恢复依据");
      if (op === "reject") {
        assert(
          !/^(?:\S+[/\\])?[^/\\\s]+\.json$/i.test(note.trim()),
          "reject 需要直接传入复现步骤、预期和实际结果，不能仅传凭据文件路径",
        );
      }
      return {
        ...event,
        reviewer: prev.fallback ?? inspector,
        status: op === "block" ? "blocked" : "ready",
        note,
      };
    }
    case "submit":
      assert.equal(prev.status, "claimed", "需先领取");
      validateSubmission(prev, request);
      validateRun(workCard(plan, card, prev), run, proof.head);
      return {
        ...event,
        status: "review",
        proof,
        run,
        ...(request.asyncReview && proof.head
          ? { reviewer: "review-" + id + "-r" + event.rev, fallback: inspector }
          : {}),
      };
    case "review-source": {
      const rv = request.sourceReview;
      const prior = prev.sourceReview;
      const ready = prev.status === "review" && !preparing && !prev.prepared;
      const fresh = prev.local?.context === "fresh" && rv?.context === "fresh";
      assert(ready && fresh, "须为待 CI 本地复核");
      assert(rv.reviewer === actor && rv.rev === rev + 1, "须使用简报给出的新复核身份");
      assert(
        commit(rv.head) && rv.head !== prev.local.head && rv.head !== prior?.head,
        "核定提交无效或重复",
      );
      // A replay may sit on a newer commit as long as its protected files did not change.
      assert(!prior || rv.files !== prior.files, "与最近一次核定相比来源未变化，不能重复登记");
      assert(listed(rv.changed), "缺少已核定的来源变化");
      assert.deepEqual(rv.source, prev.proof?.source, "核定的原始来源不符");
      validateRun(workCard(plan, card, prev), request.run, rv.head, execution(rv.head));
      assert.deepEqual(rv.run, request.run, "核定测试结果须来自本次运行");
      return {
        ...event,
        proof: prev.proof,
        local: prev.local,
        run: prev.run,
        localRun: prev.localRun,
        status: "review",
        sourceReview: rv,
      };
    }
    case "review-local":
    case "accept": {
      assert.equal(prev.status, "review", "需先提交复核");
      const work = workCard(plan, card, prev);
      const rv = prev.sourceReview;
      const pinnedRun = rv?.run ?? prev.run;
      validateRun(work, run, rv?.head ?? proof?.head, rv ? execution(rv.head) : undefined);
      assert.equal(run.files, pinnedRun.files, "文件已变，退回重验");
      assert.equal(run.passed, pinnedRun.passed, "复验用例数量变化，退回重验");
      const extras = (run.companions ?? []).map((n, i) => [n, pinnedRun.companions[i]]);
      if (work.regression) extras.unshift([run.regression, pinnedRun.regression]);
      for (const [next, old] of extras) {
        assert.equal(next.passed, old?.passed, "配套回归用例数已变化");
        assert.equal(next.files, old?.files, "配套回归文件已变化");
      }
      const local = op === "review-local";
      validateReview(card, proof, local, prev.proof.source);
      if (prev.base) assert.equal(proof.base, prev.base, "验收基线与领取时不符");
      const head = rv?.head ?? prev.local?.head ?? prev.proof.head;
      if (head) assert.equal(proof.head, head, "复核提交与送验不符");
      if (local) {
        assert(!prev.local, "本版本已本地复核，等待真实 CI");
        if (preparing) {
          // An independently reviewed patch can travel. It cannot satisfy a dependency.
          return {
            ...event,
            preparing: undefined,
            preparationHash: prev.preparationHash,
            status: "ready",
            reviewer: prev.fallback,
            prepared: proof,
            run,
            proof: prev.proof,
          };
        }
        return {
          ...event,
          status: "review",
          run: prev.run,
          proof: prev.proof,
          reviewer: prev.fallback ?? inspector,
          local: proof,
          localRun: run,
        };
      }
      if (!rv) return { ...event, status: "accepted", run, proof };
      // CI must name the revalidated commit; the delivery keeps its submitted identity.
      assert.deepEqual(proof.source, prev.proof.source, "验收来源与原始来源不符");
      assert.equal(proof.sourceHead, prev.proof.source.head, "验收来源头与原始来源不符");
      const accepted = { ...proof, head: prev.proof.head };
      validateReview(card, accepted, false, prev.proof.source);
      const acceptance = { rev: event.rev, actor, ci: proof, run };
      return {
        ...event,
        status: "accepted",
        run: prev.run,
        proof: accepted,
        localRun: prev.localRun,
        sourceReview: { ...rv, acceptance },
      };
    }
    default:
      throw Error("未知操作 " + op);
  }
}

export function openLedger(baseOrLoad, file, { readOnly = false } = {}) {
  const loadBase = typeof baseOrLoad === "function" ? baseOrLoad : () => baseOrLoad;
  const db = new DatabaseSync(file, { readOnly });
  db.exec("PRAGMA busy_timeout=10000");
  if (!readOnly)
    db.exec(`
 CREATE TABLE IF NOT EXISTS events(
 card TEXT NOT NULL,rev INTEGER NOT NULL,data TEXT NOT NULL,
 recorded TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(card,rev)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS members(
 actor TEXT PRIMARY KEY,roles TEXT NOT NULL,joined TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 ) STRICT;
 CREATE TABLE IF NOT EXISTS standby(
 actor TEXT PRIMARY KEY,workspace TEXT UNIQUE NOT NULL,pid INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS additions(
 number INTEGER PRIMARY KEY,spec TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 ) STRICT;`);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  // Presence is ephemeral, unlike a claim. A killed waiter must never strand a card.
  function waiters() {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='standby'").get())
      return [];
    return db
      .prepare("SELECT actor,workspace,pid FROM standby ORDER BY actor")
      .all()
      .filter(({ pid }) => {
        if (!Number.isSafeInteger(pid) || pid < 1) return false;
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          return error.code !== "ESRCH";
        }
      });
  }
  function standBy(actor, workspace) {
    assert(digest(workspace) && members().has(actor), "等待须绑定人员和工作树");
    atomic(() => {
      assert(
        !waiters().some((w) => w.actor === actor || w.workspace === workspace),
        "该人员或工作树已有自动领取命令，请沿用原命令",
      );
      db.prepare("DELETE FROM standby WHERE actor=? OR workspace=?").run(actor, workspace);
      db.prepare("INSERT INTO standby(actor,workspace,pid) VALUES(?,?,?)").run(
        actor,
        workspace,
        process.pid,
      );
    });
    const release = db.prepare("DELETE FROM standby WHERE actor=? AND workspace=? AND pid=?");
    return () => release.run(actor, workspace, process.pid);
  }
  function members() {
    const result = initialMembers();
    for (const row of db.prepare("SELECT actor,roles FROM members ORDER BY actor").all())
      result.set(row.actor, JSON.parse(row.roles));
    return result;
  }
  function joinMember(actor, groups) {
    assert(isDeveloper(actor), "使用简短人员代号");
    assert(
      Array.isArray(groups) && groups.length && groups.every((g) => lanes.includes(g)),
      "指定一个或多个 A 至 E 工作组",
    );
    const roles = [...new Set(groups)].sort();
    return atomic(() => {
      const old = members().get(actor);
      if (old) assert.deepEqual(old, roles, "不能覆盖已登记的人员");
      else
        db.prepare("INSERT INTO members(actor,roles) VALUES(?,?)").run(
          actor,
          JSON.stringify(roles),
        );
      return { actor, roles, added: !old };
    });
  }
  const specs = () =>
    db
      .prepare("SELECT spec FROM additions ORDER BY number")
      .all()
      .map((r) => JSON.parse(r.spec));
  const lastReadSignal = db.prepare(
    "SELECT data FROM events WHERE card=? ORDER BY rev DESC LIMIT 1",
  );
  const plan = () => {
    const latest = lastReadSignal.get(readSignalEntry.id);
    return livePlan(extend(loadBase(), specs()), latest ? JSON.parse(latest.data) : null);
  };
  const insertSql = "INSERT INTO additions(number,spec) VALUES(?,?)";
  const insert = (spec) => db.prepare(insertSql).run(spec.number, JSON.stringify(spec));
  function sync(incoming) {
    return atomic(() => {
      const rows = specs(),
        byNumber = new Map(rows.map((s) => [s.number, s]));
      const pending = [];
      for (const s of incoming) {
        const prev = byNumber.get(s.number);
        if (prev) assert.deepEqual(s, prev, "同号规格冲突 " + s.id);
        else {
          byNumber.set(s.number, s);
          pending.push(s);
        }
      }
      const draft = livePlan(extend(loadBase(), [...rows, ...pending]));
      for (const s of pending) {
        preflight(draft, own(draft, s.id), { allowPlannedSource: true });
        insert(s);
      }
      return pending.map((s) => s.id);
    });
  }
  function add(input) {
    assert(
      input &&
        typeof input === "object" &&
        !Object.hasOwn(input, "id") &&
        !Object.hasOwn(input, "number"),
      "由台账分配编号，不允许覆盖既有卡",
    );
    return atomic(() => {
      const base = loadBase(),
        rows = specs();
      const number = 1 + Math.max(...base.cards.map((c) => c.number), ...rows.map((c) => c.number));
      const id = "X" + String(number).padStart(4, "0");
      const candidate = compile({ ...input, number, id }, true);
      const { spec } = candidate;
      for (const existing of rows)
        if (isDeepStrictEqual({ ...spec, id: existing.id, number: existing.number }, existing))
          return { id: existing.id, added: false };
      const draft = livePlan(extend(base, [...rows, spec]));
      preflight(draft, candidate);
      insert(spec);
      return { id, added: true };
    });
  }
  function rowsByCard() {
    const rows = db
      .prepare(`SELECT e.data,e.recorded FROM events e
    JOIN (SELECT card,max(rev) rev FROM events GROUP BY card) AS latest USING(card,rev)`)
      .all();
    return new Map(
      rows.map((r) => {
        const item = JSON.parse(r.data);
        return [item.id, { ...item, at: r.recorded }];
      }),
    );
  }
  // Read-through only for legacy claims. Verify once outside write transactions
  // and never silently bind a newer version of the producer to an old base.
  const legacy = new Map();
  if (db.prepare("SELECT 1 FROM additions LIMIT 1").get()) {
    const old = rowsByCard();
    for (const { id, entry } of plan().cards) {
      const row = old.get(id);
      if (!entry || !row?.base || row.inputs?.[entry] || row.op === "release") continue;
      const head = developmentHead(old.get(entry));
      const included =
        commit(head) &&
        commit(row.base) &&
        (head === row.base ||
          spawnSync("git", ["merge-base", "--is-ancestor", head, row.base], { cwd: root })
            .status === 0);
      legacy.set(id, { base: row.base, entry, head: included ? head : null });
    }
  }
  function state() {
    const rows = rowsByCard();
    for (const [id, { base, entry, head }] of legacy) {
      const row = rows.get(id);
      if (row?.base === base && !Object.hasOwn(row.inputs ?? {}, entry))
        row.inputs = { ...row.inputs, [entry]: head };
    }
    return rows;
  }
  function history(id) {
    own(plan(), id);
    return db
      .prepare("SELECT data,recorded FROM events WHERE card=? ORDER BY rev")
      .all(id)
      .map((row) => ({ ...JSON.parse(row.data), at: row.recorded }));
  }
  function apply(request, expectedPlanStamp, beforeInsert) {
    return atomic(() => {
      const live = plan();
      if (expectedPlanStamp !== undefined)
        assert.equal(live.stamp, expectedPlanStamp, "领取期间任务规格已变");
      const event = transition(live, state(), request, members());
      if (event.status === "claimed" && event.workspace) {
        for (const w of waiters()) {
          if (w.actor === event.owner || w.workspace === event.workspace)
            assert(
              w.pid === process.pid && w.actor === event.owner && w.workspace === event.workspace,
              "该人员或工作树正在自动领取，请先结束原等待",
            );
        }
        db.prepare("DELETE FROM standby WHERE actor=? OR workspace=?").run(
          event.owner,
          event.workspace,
        );
      }
      beforeInsert?.(live);
      db.prepare("INSERT INTO events(card,rev,data) VALUES(?,?,?)").run(
        event.id,
        event.rev,
        JSON.stringify(event),
      );
      return event;
    });
  }
  function snapshot() {
    db.exec("BEGIN");
    try {
      return {
        plan: plan(),
        state: state(),
        members: members(),
        standby: waiters().map((w) => w.actor),
      };
    } finally {
      db.exec("ROLLBACK");
    }
  }
  return {
    state,
    history,
    apply,
    plan,
    members,
    joinMember,
    standBy,
    add,
    sync,
    snapshot,
    close: () => db.close(),
  };
}
