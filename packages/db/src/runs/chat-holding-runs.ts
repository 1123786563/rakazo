import type { Prisma } from "../database/client.js";

/**
 * A routine that runs alongside its chat, and a delegated goal, are their own runs: neither
 * makes a message, a follow-up turn or a routine that runs in the chat wait for it. Every other
 * active run does.
 */
export const HOLDS_CHAT: Prisma.RunWhereInput = {
  trigger: { not: "goal" },
  NOT: { trigger: "routine", routine: { is: { inChat: false } } },
};

/** The same rule for a run already read with its routine's `inChat`. */
export function runHoldsChat(run: {
  trigger: string | null;
  routine?: { inChat: boolean } | null;
}): boolean {
  return (
    run.trigger !== "goal" && !(run.trigger === "routine" && run.routine && !run.routine.inChat)
  );
}
