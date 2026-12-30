import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { books, comparable, renderCard, writeBook } from "./books.mjs";
import { manualClaimBase, verifyCheckout, workspace } from "./checkout.mjs";
import { checkBaseline } from "./claim.mjs";
import { checkDraft } from "./draft-check.mjs";
import { git, verify, verifyChanges, verifyRevision } from "./evidence.mjs";
import { onDisk, publish } from "./extensions.mjs";
import { handoff, restartProgram, waitForChange } from "./handoff.mjs";
import { integrate } from "./integrate.mjs";
import { integratedSource, revalidatedSource, verifySourceTip } from "./integrated-source.mjs";
import {
  current,
  missingDependencies,
  next,
  openLedger,
  remainingWork,
  teamPreview,
  validateReview,
  validateSubmission,
} from "./ledger.mjs";
import { activePreparation, preparation, verifyPlanUnchanged, workCard } from "./parallel.mjs";
import {
  bookPath,
  compile,
  dir,
  extend,
  hash,
  loadPlan,
  lookup,
  preflight,
  read,
  root,
  schedule,
  simulate,
  taskName,
} from "./plan.mjs";
import {
  assertSourcePrerequisites,
  prepareSourceReview,
  sourceBrief,
} from "./source-revalidation.mjs";
import { draftHint, sprint } from "./sprint.mjs";
import { take } from "./take.mjs";
import { expansion, reviewerFor, tenPersonSchedule } from "./team.mjs";

const print = (value) => console.log(JSON.stringify(value, null, 2));
function input(file, max = 8192) {
  assert(file, "缺少证据文件或规格路径");
  const raw = readFileSync(file, "utf8");
  assert(Buffer.byteLength(raw) <= max, "只保存简短、脱敏的数据");
  return JSON.parse(raw);
}
function info(c) {
  return {
    id: c.id,
    number: taskName(c),
    lane: c.lane,
    title: c.title,
    minutes: c.minutes,
    file: "docs/super-agent/always-on/08-tasks/" + bookPath(c),
    ...(c.companionSuites ? { companionSuites: c.companionSuites } : {}),
    ...(c.regression
      ? { requiredRegression: c.regression, regressionCommand: c.regressionSuite.command }
      : {}),
  };
}
async function main([op = "status", actor, id, version, arg, ...extra]) {
  const base = loadPlan();
  if (op === "schedule" || (op === "check" && !actor)) {
    const stats = preflight(base);
    for (const [file, result] of [
      ["schedule.md", schedule(base)],
      ["ten.md", tenPersonSchedule(base)],
    ]) {
      if (
        op === "schedule" &&
        (!existsSync(join(dir, file)) || comparable(read(file)) !== comparable(result))
      )
        writeFileSync(join(dir, file), result);
      assert.equal(
        hash(comparable(read(file))),
        hash(comparable(result)),
        file + " 已过时，请运行 board.mjs schedule",
      );
    }
    books(base, op === "check");
    const extensions = onDisk(base);
    return print({
      ...stats,
      extensions: extensions.length,
      plan: base.stamp,
      waves: base.waves.length,
      byId: simulate(base, "id").length,
    });
  }
  if (op === "template") {
    const spec = { ...lookup(base, actor ?? "A01").spec };
    delete spec.id;
    delete spec.number;
    return print(spec);
  }
  const readOnly = [
    "status",
    "sprint",
    "draft-check",
    "team",
    "handoff",
    "review-brief",
    "source-brief",
    "wait",
    "next",
    "history",
    "list",
    "show",
    "check-changes",
    "verify",
    "check",
    "export",
  ].includes(op);
  assert(
    readOnly ||
      [
        "integrate",
        "take",
        "claim",
        "prepare",
        "join",
        "block",
        "resume",
        "release",
        "reject",
        "submit",
        "accept",
        "review-local",
        "review-source",
        "rebase-spec",
        "add",
        "sync",
      ].includes(op),
    "未知命令，请参阅 plan/README.md",
  );
  const location = resolve(
    root,
    git(root, "rev-parse", "--git-common-dir"),
    "always-on-plan.sqlite",
  );
  const refreshPlan = () => {
    try {
      return loadPlan();
    } catch (error) {
      throw Error(
        "计划变更后读取失败，请核对主工作区并重新执行 " +
          [op, actor, id].join(" ") +
          "。" +
          error.message,
        { cause: error },
      );
    }
  };
  if (op === "wait" || (op === "team" && actor === "wait")) {
    assert(actor && id && !arg, "用法 wait 人员 token 秒数");
    const readQueue = () => {
      const reader = openLedger(refreshPlan(), existsSync(location) ? location : ":memory:");
      try {
        const snapshot = reader.snapshot();
        return op === "team" ? teamPreview(snapshot) : handoff(snapshot, actor);
      } finally {
        reader.close();
      }
    };
    return print(await waitForChange(location, readQueue, id, Number(version ?? 300)));
  }
  const verifies = ["submit", "accept", "review-local", "review-source"].includes(op);
  const readOnlyBrief = op === "source-brief" && existsSync(location);
  const db = openLedger(
    verifies || (op === "take" && id === "--wait") ? refreshPlan : base,
    readOnlyBrief ? location : readOnly && !existsSync(location) ? ":memory:" : location,
    { readOnly: readOnlyBrief },
  );
  try {
    if (op === "integrate") {
      const snapshot = db.snapshot();
      const only = actor && actor !== "--apply" ? lookup(snapshot.plan, actor).id : undefined;
      assert(
        (!id || (only && id === "--apply")) && !version && !arg && !extra.length,
        "integrate [卡号] [--apply]",
      );
      return print(integrate(snapshot, (only ? id : actor) === "--apply", { only }));
    }
    if (op === "take") {
      assert(
        actor && (!id || id === "--wait") && !version && !arg && !extra.length,
        "用法 take 人员 [--wait]",
      );
      const primary = realpathSync(resolve(location, "../.."));
      assert.equal(
        realpathSync(resolve(dir, "../../../..")),
        primary,
        "请使用主工作区的 board.mjs",
      );
      assert.notEqual(
        realpathSync(root),
        primary,
        "请在本人独立工作树用 RAKAZO_BOARD_WORKTREE=1 调用主工作区的 board.mjs",
      );
      const task = await take(db, location, actor, root, id === "--wait");
      if (task.action === "reload") return task;
      return print(task.id ? { ...task, draft: draftHint(location, task.id) } : task);
    }
    if (op === "join") {
      const groups = id?.split(",") ?? expansion.get(actor);
      assert(actor && groups && !version, "用法 join F 至 J，其他代号用 join 人员代号 A,B");
      return print(db.joinMember(actor, groups));
    }
    if (op === "sync") return print({ imported: db.sync(onDisk(base)) });
    if (op === "add") {
      assert(actor && !id, "用法 add 规格.json");
      db.sync(onDisk(base));
      const saved = db.add(input(actor, 32768));
      const plan = db.plan(),
        card = lookup(plan, saved.id);
      try {
        publish(plan, card);
      } catch (error) {
        throw Error(saved.id + " 已入账。检查目录后执行 export " + saved.id + "。" + error.message);
      }
      return print({ ...info(card), added: saved.added, dependencies: card.deps });
    }
    const snapshot = db.snapshot();
    const { plan, state, members } = snapshot;
    if (op === "sprint") {
      assert(!id, "用法 sprint [人员或卡号]");
      return print(sprint(snapshot, location, actor));
    }
    if (op === "draft-check") {
      assert(actor && !id, "用法 draft-check 卡号");
      const card = lookup(plan, actor);
      const row = state.get(card.id);
      const target = workCard(plan, card, row?.status === "claimed" ? row : {});
      const patch = resolve(location, "..", "always-on-drafts", card.id, "change.patch");
      return print(checkDraft(root, target, patch));
    }
    if (op === "team") {
      assert(!id && (!actor || actor === "remaining"), "用法 team [remaining | wait token 秒数]");
      return print(actor ? remainingWork(snapshot) : teamPreview(snapshot));
    }
    if (op === "handoff")
      return print(
        actor ? handoff(snapshot, actor) : [...members.keys()].map((a) => handoff(snapshot, a)),
      );
    const live = (code) => lookup(plan, code);
    const pgOwner = (card) => state.get(card.id)?.owner ?? card.lane;
    if (op === "source-brief") {
      assert(
        actor && /^(0|[1-9]\d*)$/.test(id ?? "") && !version && !arg && !extra.length,
        "用法 source-brief 卡号 rev",
      );
      const card = live(actor);
      return print(
        sourceBrief({
          plan,
          state,
          history: db.history(card.id),
          cwd: root,
          id: card.id,
          rev: Number(id),
        }),
      );
    }
    if (op === "review-source") {
      assert(
        actor && id && /^(0|[1-9]\d*)$/.test(version ?? "") && arg && !extra.length,
        "用法 review-source 复核身份 卡号 rev 凭据.json",
      );
      const card = live(id);
      const before = current(state, card.id);
      const rev = Number(version);
      assert.equal(before.rev, rev, "过期版本，请先查看 history " + card.id);
      const prepared = prepareSourceReview({
        plan,
        state,
        history: db.history(card.id),
        cwd: root,
        card,
        row: before,
        actor,
        rev,
        proof: input(arg),
        pgOwner: pgOwner(card),
      });
      const request = {
        op: "review-source",
        id: card.id,
        actor,
        rev,
        sourceReview: prepared.sourceReview,
        run: prepared.run,
      };
      const result = db.apply(request, undefined, prepared.beforeInsert);
      const after = db.history(card.id).at(-1);
      assert(after.rev >= result.rev, "未能回读提交");
      let integration;
      if (!result.prepared && git(root, "branch", "--list", "always-on/integration")) {
        try {
          integration = integrate(db.snapshot(), true, { only: card.id });
        } catch (error) {
          integration = { retry: `integrate ${card.id} --apply`, error: error.message };
        }
      }
      return print({
        integration,
        saved: result,
        current: { status: after.status, rev: after.rev },
        next: next(plan, db.state(), result.owner, members).card?.id ?? null,
      });
    }
    if (op === "check") {
      const available = extend(base, onDisk(base));
      const c = lookup(available, actor);
      writeBook(available, c, true);
      return print({
        ...info(c),
        ...preflight(available, c),
        check: "specification only",
        ...(live(c.id).neverRemoteAddition
          ? { files: live(c.id).files, neverRemoteAddition: live(c.id).neverRemoteAddition }
          : {}),
        afterImplementation: c.command,
      });
    }
    if (op === "review-brief") {
      const card = live(id),
        row = current(state, card.id);
      assert(
        row.status === "review" &&
          !row.local &&
          (row.reviewer === actor || (row.fallback && row.owner === actor)) &&
          row.owner !== row.reviewer,
        "不在本人待复核队列",
      );
      assert(row.proof.head, "旧记录缺少提交号，请先核实并重新送验");
      const work = workCard(plan, card, row);
      return print({
        reviewer: row.reviewer,
        pgOwner: pgOwner(card),
        id: card.id,
        rev: row.rev,
        base: row.base,
        head: row.proof.head,
        ...(row.proof.source
          ? {
              source: row.proof.source,
              fault: row.proof.fault,
              control: row.proof.control,
              sourceInstruction:
                "逐项复核 source.base 到 source.head 的完整差量、排除路径、故障对照以及当前复验头。复核 JSON 中附 sourceHead。",
            }
          : {}),
        files: work.files,
        command: work.command,
        regression: work.regression,
        regressionCommand: work.regressionSuite?.command,
        companionSuites: work.companionSuites,
        task: renderCard(plan, work),
        ...(card.suppliedBy
          ? { suppliedBy: { [card.suppliedBy]: row.inputs[card.suppliedBy] } }
          : {}),
        ...(row.preparing ? { preparation: preparation(plan, card), inputs: row.inputs } : {}),
        instruction:
          (row.preparing
            ? "本次只审核预做范围与实际输入，缺少待集成前置属于预期。通过后仅保存独立结果，不解锁后继。"
            : "") +
          '仅审此版本。空白隔离检出先执行 node "$plan/agents/deps.mjs" "$checkout"，进入该树按需执行 pnpm --filter @rakazo/db generate，核实工作区包解析到本树及 HEAD 正确，再进入 PostgreSQL 包装器。数据库测试用主工作区 agents/pg.mjs 按 pgOwner 运行 run，每次新建临时库，禁止另起容器。在干净的送验提交读取 AGENTS.md，检查完整 diff 和调用方，独立设计反例，复跑指定测试。优先验证任务书正反例、故障对照、权限和真实调用链。对具体风险做针对性反例，证据充分即回填。额外全仓基线和全量变异无需作为派审前置。禁止改代码或读开发对话。若 reviewer 为 review- 开头，用该独立身份在干净送验提交按实际结果执行 review-local 或 reject。review-local 的末项是 JSON 文件路径，reject 的末项直接传入可复现输入、预期和实际结果的文字，不能仅传文件路径。缺环境则报告阻塞。其他身份只返回结果。返回卡号、版本、base、head、结论、实测命令、反例与观察、适用端证据和阻塞项。',
      });
    }
    if (op === "show") {
      const c = live(actor);
      console.log(renderCard(plan, c));
      console.log("并行拆分与交接　board.mjs sprint " + c.id + " · plan/sprint.md");
      console.log(
        "实时后继　" +
          (plan.children.get(c.id).join(" ") || "无") +
          "\n当前状态　" +
          JSON.stringify(current(state, c.id)),
      );
      return;
    }
    if (op === "export") {
      const card = live(actor);
      return print({ file: publish(plan, card.suppliedBy ? compile(card.spec, true) : card) });
    }
    if (op === "check-changes") {
      const card = live(actor);
      const row = current(state, card.id);
      const work = workCard(plan, card, row);
      const source = integratedSource(root, work, row);
      verifyChanges(work, row, root, source);
      return print({
        id: card.id,
        base: row.base,
        source,
        check:
          row.preparing || row.preparedHead || work.required
            ? "scope, max-file-lines, Biome and new unreferenced exports"
            : "scope, max-file-lines and new unreferenced exports",
      });
    }
    if (op === "verify") {
      const card = live(actor);
      return print(verify(workCard(plan, card, current(state, card.id)), root, pgOwner(card)));
    }
    if (op === "history") return print(db.history(live(actor).id));
    if (op === "list")
      return print(
        plan.order.map((c) => {
          const row = current(state, c.id);
          const stale = row.preparing && !activePreparation(plan, c, row);
          const requires = missingDependencies(plan, state, c, row.preparing && !stale);
          return {
            ...info(c),
            rev: row.rev,
            owner: row.owner,
            reviewer: row.reviewer,
            requires,
            status: stale
              ? "refresh-plan"
              : row.prepared && requires.length
                ? "await-integration"
                : requires.length
                  ? "waiting"
                  : row.status,
            ...(row.preparing ? { preparing: true } : {}),
            ...(row.prepared ? { preparedHead: row.prepared.head } : {}),
            pendingCI: Boolean(row.local),
            children: plan.children.get(c.id),
          };
        }),
      );
    const pick = (member) => {
      const choice = next(plan, state, member, members);
      const c = choice.card;
      return {
        ...choice,
        card: c
          ? {
              ...info(live(c.id)),
              status: c.status,
              rev: c.rev,
              owner: c.status === "ready" ? undefined : c.owner,
              reviewer:
                c.status === "ready" ? reviewerFor(live(c.id), member, members, c) : c.reviewer,
              note: c.note,
              ...(c.preparing ? { preparing: true } : {}),
            }
          : null,
      };
    };
    if (op === "next") return print(pick(actor));
    if (op === "status") {
      const accepted = [...state.values()].filter((c) => c.status === "accepted").length;
      return print({
        accepted,
        total: plan.cards.length,
        people: members.size,
        lanes: [...members.keys()].map(pick),
      });
    }
    assert(!extra.length && /^(0|[1-9]\d*)$/.test(version), "每次写入须携带当前 rev");
    const c = live(id),
      rev = Number(version),
      before = current(state, c.id);
    const request = { op, id: c.id, actor, rev };
    let beforeInsert;
    if (verifies) {
      assert.equal(actor, op === "submit" ? before.owner : before.reviewer, "非本卡指定人员");
      assert(
        before.rev === rev && before.status === (op === "submit" ? "claimed" : "review"),
        "版本或状态已变化，请先读 history",
      );
      assert.equal(before.cardHash, hash(c.text), "任务规格与领取时不同");
      const work = workCard(plan, c, before);
      request.proof = input(arg);
      assert(!Object.hasOwn(request.proof, "source"), "来源由计划核定");
      // Acceptance and its write transaction recheck every source-bearing prerequisite.
      const acceptancePrerequisites =
        op === "accept" &&
        (before.sourceReview || git(root, "branch", "--list", "always-on/integration"));
      if (acceptancePrerequisites) assertSourcePrerequisites({ plan, state, card: c, cwd: root });
      const source =
        op === "accept" && before.sourceReview
          ? revalidatedSource(root, work, before)
          : integratedSource(root, work, before, request.proof);
      if (source) {
        assert.equal(request.proof.head, git(root, "rev-parse", "HEAD"), "复验头必须是当前提交");
        assert.equal(request.proof.sourceHead, source.head, "请确认 check-changes 所列来源");
        if (op !== "submit") assert.deepEqual(source, before.proof.source);
        request.proof.source = source;
      } else {
        assert(!Object.hasOwn(request.proof, "sourceHead"), "没有匹配的复验来源");
        if (op !== "submit") assert(!before.proof.source, "复验来源不再匹配");
      }
      if (op === "submit") {
        if (before.checkout) verifyCheckout(root, before);
        request.asyncReview = true;
        validateSubmission(before, request);
        verifyChanges(work, before, root, source);
        if (request.proof.base !== undefined)
          assert.equal(request.proof.base, before.base, "送验基线不符");
        if (request.proof.suite !== undefined)
          assert.equal(request.proof.suite, c.test, "测试文件不符");
      } else {
        validateReview(c, request.proof, op === "review-local", source);
        assert.equal(request.proof.base, before.base, "验收基线与领取时不符");
        const pinned = before.sourceReview?.head ?? before.local?.head ?? before.proof.head;
        if (pinned) assert.equal(request.proof.head, pinned, "复核提交与送验不符");
        if (op === "review-local") assert(!before.local, "本版本已本地复核，等待真实 CI");
      }
      const committed =
        op !== "submit" || request.proof.head !== undefined
          ? verifyRevision(work, { ...request.proof, base: before.base }, root, source)
          : null;
      request.run = verify(work, root, pgOwner(c));
      if (committed) assert.equal(request.run.files, committed, "复验前后文件不一致");
      // Another writer may hold SQLite while the claim branch or integration ref moves.
      beforeInsert = (live) => {
        verifyPlanUnchanged(plan, live, c, before.preparing);
        if (acceptancePrerequisites) assertSourcePrerequisites({ plan, state, card: c, cwd: root });
        if (!committed) return;
        if (source) {
          assert.equal(
            git(root, "status", "--porcelain", "--untracked-files=normal"),
            "",
            "复验来源不再匹配",
          );
          verifySourceTip(root, before, source.files, undefined, c);
        }
        if (op === "submit" && before.checkout) verifyCheckout(root, before);
        assert.equal(git(root, "rev-parse", "HEAD"), request.proof.head, "测试期间提交已变化");
      };
    } else if (op === "claim" || op === "prepare") {
      request.base = manualClaimBase(root, plan, c, before, op);
      request.reviewer = arg;
      request.workspace = workspace(root).key;
      request.inputs = checkBaseline(snapshot, c, op, request.base, root);
    } else request.note = arg;
    const result = db.apply(request, undefined, beforeInsert);
    const after = db.history(c.id).at(-1);
    assert(after.rev >= result.rev, "未能回读提交");
    let integration;
    if (
      (op === "review-local" || op === "accept") &&
      !result.prepared &&
      git(root, "branch", "--list", "always-on/integration")
    ) {
      try {
        integration = integrate(db.snapshot(), true, { only: c.id });
      } catch (error) {
        integration = { retry: `integrate ${c.id} --apply`, error: error.message };
      }
    }
    print({
      integration,
      saved: result,
      current: { status: after.status, rev: after.rev },
      next: next(plan, db.state(), result.owner, members).card?.id ?? null,
    });
  } finally {
    db.close();
  }
}
try {
  const result = await main(process.argv.slice(2));
  if (result?.action === "reload") restartProgram();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
