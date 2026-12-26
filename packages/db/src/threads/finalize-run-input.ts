import type { MessageBlock } from "@rakazo/contracts";
import type { Prisma } from "../database/client.js";
import type { StepReceipt } from "../goals/checkpoint.js";
import type { RoutineItemNote } from "../runs/routine-items.js";

export interface FinalizeRunResult {
  continuationRunId: string | null;
  messageId?: string;
}

interface FinalizeRunBase {
  spaceId: string;
  threadId: string;
  botId: string;
  runId: string;
  taskId: string;
  attemptId: string;
  leaseOwner: string;
  leaseFence: number;
  /** The goal step's evidence, when this run is the coordinator of an open goal batch. */
  goalReceipt?: StepReceipt;
}

export type FinalizeRunInput = FinalizeRunBase &
  (
    | {
        outcome: "completed";
        /** Steps may carry their tool and kept calls; they are stored apart from the blocks. */
        blocks: MessageBlock[];
        markUnread?: boolean;
        /** Only an explicit false permits team-chat files. Older completions lack this decision. */
        explicitSilence?: boolean;
        enqueueWorkspaceSave?: (tx: Prisma.TransactionClient) => Promise<void>;
        routineScript?: string;
        routineItemNotes?: readonly RoutineItemNote[];
        /** The runtime's record of the turn as sent, kept with the reply's tool history. */
        transcript?: string;
      }
    | {
        outcome: "failed";
        error: string;
        retryable?: boolean;
        /** Reply text the user saw streaming before the failure, kept as a bot message. */
        partialReply?: MessageBlock[];
      }
  );
