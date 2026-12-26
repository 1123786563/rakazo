import type { JobPublisher } from "@rakazo/adapter-kit";
import type { NoWorkReason, PrismaClient } from "@rakazo/db";
import type { PageProtection, VerifiedPage } from "./fanout.js";

/** What takes a target's work over once the page's transaction has committed. */
export type Takeover =
  /** The run this process woke: its attempt backup covers it. */
  | { readonly kind: "run"; readonly runId: string; readonly backupKey: string }
  /** A batch of the goal is open and holds the continuation. */
  | { readonly kind: "open_batch"; readonly runId: string }
  /** An event of the page waits behind a gap: the page's backup re-reads the source. */
  | { readonly kind: "page_backup"; readonly key: string }
  /** Nothing is to wake: the goal waits or is stopped, or its Space takes no work. */
  | { readonly kind: "none" };

/** How one target of the page stands once the transaction has committed. */
export interface TargetReceipt {
  readonly goalId: string;
  /** `started` when this call opened the target's batch; otherwise why no batch was opened. */
  readonly disposition: "started" | NoWorkReason;
  readonly takeover: Takeover;
}

/**
 * The page's receipt. The same page sent again hands the same receipt back: the page stored
 * nothing new and opened no second batch.
 */
export interface PageReceipt {
  readonly sourceId: string;
  /** How far every target that holds the page has received its source without a gap. */
  readonly committed: bigint;
  /** The targets that hold the page, in goal order. */
  readonly targets: readonly TargetReceipt[];
}

/** The page's receipt and the runs this process woke after the transaction committed. */
export interface IngestResult {
  readonly receipt: PageReceipt;
  readonly wakeups: readonly string[];
}

/**
 * Takes one verified page of a shared source into every target bound to it, in one transaction:
 * the page is matched to its targets, each target receives the page, and every target that may
 * work has its next batch opened in the same transaction. After the transaction commits, each
 * newly opened run is woken in this process, whether or not a backup consumer is running.
 */
export function createPageIngest(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">,
  protection: PageProtection,
  now: () => Date = () => new Date(),
): { ingest(verifiedPage: VerifiedPage): Promise<IngestResult> } {
  void prisma;
  void jobs;
  void protection;
  void now;
  return {
    async ingest(_verifiedPage: VerifiedPage): Promise<IngestResult> {
      throw new Error("ingest is not implemented");
    },
  };
}
