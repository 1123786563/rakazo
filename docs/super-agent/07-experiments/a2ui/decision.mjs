import { isDeepStrictEqual } from "node:util";
import { SurfaceAnswer } from "../../05-contracts/surface.ts";

// A transaction stand-in for the ordinary, single-choice thread question only.
export function pending(facts) {
  let current = structuredClone(facts);
  const receipts = new Map();
  const commands = [];
  return {
    commands,
    read: () => structuredClone(current),
    revoke() {
      current.visible = false;
    },
    answer(actor, raw) {
      const parsed = SurfaceAnswer.safeParse(raw);
      if (!parsed.success) return { status: 400, reason: "invalid" };
      const { target, nonce, action } = parsed.data;
      if (
        actor !== "owner" ||
        !current.visible ||
        !isDeepStrictEqual({ ...target, revision: current.target.revision }, current.target)
      )
        return { status: 404, reason: "hidden" };
      const selected = action.sourceComponentId;
      const receipt = receipts.get(nonce);
      if (receipt)
        return receipt.selected === selected && receipt.revision === target.revision
          ? { status: 200, selected, replayed: true }
          : { status: 409, reason: "conflict" };
      if (
        target.revision !== current.target.revision ||
        !current.ordinaryQuestion ||
        current.selected
      )
        return { status: 409, reason: "stale" };
      commands.push({
        botId: "reporter",
        runId: target.runId,
        messageId: target.messageId,
        expectedThreadId: target.threadId,
        answer: { selectedIds: [selected] },
        clientNonce: nonce,
      });
      receipts.set(nonce, { selected, revision: target.revision });
      current = {
        ...current,
        selected,
        ordinaryQuestion: false,
        target: { ...target, revision: target.revision + 1 },
      };
      return { status: 200, selected, replayed: false };
    },
  };
}
