import assert from "node:assert/strict";
import { activate, idleTree, prepareClaim, verifyCheckout } from "./checkout.mjs";
import { git } from "./evidence.mjs";
import { handoff, trackProgram, waitForChange } from "./handoff.mjs";
import { developmentHead, missingDependencies } from "./ledger.mjs";
import { bookPath, hash } from "./plan.mjs";

export function offers(snapshot, queue) {
  const result = [];
  for (const [op, options] of [
    ["claim", queue],
    ["prepare", queue.parallel],
  ]) {
    const rank = ({ id }) => {
      const row = snapshot.state.get(id);
      if (row && row.op !== "release" && row.owner === queue.actor) return 0;
      return id === options.suggested ? 1 : 2;
    };
    for (const offer of options.ready.toSorted((a, b) => rank(a) - rank(b)))
      result.push({ op, offer });
  }
  return result;
}

function resume(snapshot, row, cwd, claimed, skipped) {
  const { plan, state } = snapshot;
  const card = plan.map.get(row.id);
  const task = handoff(snapshot, row.owner).items.find((c) => c.id === row.id);
  assert.equal(task?.action, "implement", "请先核对本卡的预做范围");
  assert.equal(hash(card.text), row.cardHash, "领取后任务书已变化");
  assert(!missingDependencies(plan, state, card, row.preparing).length, "前置已退回，保留在办卡");
  for (const [id, head] of Object.entries(row.inputs ?? {})) {
    const parent = state.get(id);
    const prerequisite = plan.map.get(id);
    assert.equal(developmentHead(parent), head, "前置已更新，请先核对 " + id);
    assert(prerequisite && parent?.cardHash === hash(prerequisite.text), `前置规格已变 ${id}`);
  }
  if (row.checkout) activate(cwd, row);
  else verifyCheckout(cwd, row);
  return {
    ...task,
    claimed,
    branch: row.checkout?.branch ?? git(cwd, "branch", "--show-current"),
    start: row.checkout?.start,
    file: "docs/super-agent/always-on/08-tasks/" + bookPath(card),
    title: card.title,
    skipped,
  };
}

export async function take(db, location, actor, cwd, wait = false) {
  let tree, stop;
  const outdated = wait ? trackProgram() : undefined;
  const read = () => handoff(db.snapshot(), actor);
  try {
    for (;;) {
      const snapshot = db.snapshot();
      const queue = handoff(snapshot, actor);
      const active = [...snapshot.state.values()].find(
        (r) => r.owner === actor && r.status === "claimed",
      );
      if (active) return resume(snapshot, active, cwd, false, []);
      if (queue.check.length) return { action: "review", actor, check: queue.check };
      tree ??= idleTree(cwd);
      const skipped = [];
      let race = false;
      for (const { op, offer } of offers(snapshot, queue)) {
        let request;
        try {
          request = prepareClaim(cwd, db, snapshot, actor, offer, op, tree);
        } catch (error) {
          skipped.push({ id: offer.id, error: error.message.split("\n")[0] });
          continue;
        }
        assert.deepEqual(idleTree(cwd), tree, "等待期间工作树已变化，本次未领取");
        let saved;
        try {
          saved = db.apply(
            { ...request, skipped: skipped.map((item) => item.id) },
            snapshot.plan.stamp,
          );
        } catch (error) {
          const latest = db.snapshot();
          if (
            latest.plan.stamp === snapshot.plan.stamp &&
            handoff(latest, actor).token === queue.token
          )
            throw error;
          race = true;
          break;
        }
        const fresh = db.snapshot();
        const current = fresh.state.get(saved.id);
        assert.equal(current?.rev, saved.rev, "领取后状态已变，请重新读取交接");
        try {
          return resume(fresh, current, cwd, true, skipped);
        } catch (error) {
          throw Error(
            saved.id +
              " 已领取，保留分支和台账。核对工作树后重跑 take " +
              actor +
              "。 " +
              error.message,
          );
        }
      }
      if (race) continue;
      if (skipped.length) return { action: "resolve", actor, skipped };
      if (snapshot.plan.cards.every((card) => developmentHead(snapshot.state.get(card.id))))
        return { action: "development-complete", actor };
      if (!wait) return { action: "idle", actor, depends: queue.depends };
      stop ??= db.standBy(actor, tree.workspace);
      const update = await waitForChange(
        location,
        read,
        queue.token,
        undefined,
        undefined,
        outdated,
      );
      if (update.reload) {
        assert.deepEqual(idleTree(cwd), tree, "等待期间工作树已变化，停止重载");
        return { action: "reload" };
      }
    }
  } finally {
    stop?.();
  }
}
