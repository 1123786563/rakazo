// Draft stack only (B33): the page entry and the replay entry, until the cards that own them
// export them through the package's exports map.
export type { PageEvent, PageProtection, VerifiedPage } from "./fanout.js";
export { PageConflictError, PageTooLargeError, PageUnboundError } from "./fanout.js";
export type {
  IngestResult,
  PageReceipt,
  ReceiptEvent,
  Takeover,
  TargetOutcome,
  TargetReceipt,
} from "./ingest.js";
export { createPageIngest } from "./ingest.js";
export type { CatchUpResult } from "./replay.js";
export { createReplay } from "./replay.js";
