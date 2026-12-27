// Routes one pending memory write before anything is stored: a step's progress stays in the step
// checkpoint, a member's confirmed preference goes to their own document, and everything else waits
// for a person. A preference lands only on the revision its writer read, as the memory store's own
// expected-revision check requires.

/** Who produced the write: the member, a page a run read, or a run step's own progress. */
export type MemoryWriteOrigin = "user" | "page" | "step";

/** Where the write asked to be stored. Personal memory only ever lands in the member's document. */
export type MemoryWriteScope = "member" | "shared";

/** What the server verified about the write. A page can supply none of it. */
export type MemoryWriteConsent = {
  readonly member: string;
  readonly document: string;
  readonly confirmed: boolean;
  readonly scope: MemoryWriteScope;
};

/** The revision the write is based on, and the member's document as stored right now. */
export type MemoryWriteRevision = {
  readonly expected: string;
  /** `null` when the document does not exist yet, which counts as revision 0. */
  readonly live: string | null;
};

/** Why a write waits for a person: `external` comes from a page, `shared` asks for a shared note,
 * `unconfirmed` lacks the member's confirmation, `stale` is not based on the current revision and
 * `invalid` could not be read. */
export type MemoryWriteReviewReason = "external" | "shared" | "unconfirmed" | "stale" | "invalid";

export type MemoryWriteDecision =
  | { readonly kind: "checkpoint" }
  | {
      readonly kind: "memberNote";
      readonly member: string;
      readonly document: string;
      /** The revision the document has after the write. */
      readonly revision: string;
    }
  | { readonly kind: "review"; readonly reason: MemoryWriteReviewReason };

const CHECKPOINT: MemoryWriteDecision = Object.freeze({ kind: "checkpoint" });

// A whole decimal without leading zeros. Fifteen digits keep expected + 1 exact as a number, far
// above any document revision.
const REVISION = /^(0|[1-9][0-9]{0,14})$/;

function review(reason: MemoryWriteReviewReason): MemoryWriteDecision {
  return Object.freeze({ kind: "review", reason });
}

function revisionNumber(value: unknown): number | null {
  if (typeof value !== "string" || !REVISION.test(value)) return null;
  return Number(value);
}

/** `null` when the caller passed no revision pair at all. */
function readRevision(
  value: unknown,
): { readonly expected: number | null; readonly live: number | null } | null {
  if (typeof value !== "object" || value === null) return null;
  if (!Object.hasOwn(value, "expected") || !Object.hasOwn(value, "live")) return null;
  const { expected, live } = value as { expected: unknown; live: unknown };
  return { expected: revisionNumber(expected), live: live === null ? 0 : revisionNumber(live) };
}

function readConsent(value: unknown): MemoryWriteConsent | null {
  if (typeof value !== "object" || value === null) return null;
  const { member, document, confirmed, scope } = value as Record<string, unknown>;
  if (typeof member !== "string" || member.length === 0) return null;
  if (typeof document !== "string" || document.length === 0) return null;
  if (typeof confirmed !== "boolean") return null;
  if (scope !== "member" && scope !== "shared") return null;
  return { member, document, confirmed, scope };
}

/**
 * Decides where a pending memory write goes. A step's progress and credentials are checkpoint
 * data and never memory. A page's instruction is only a suggestion for a person, whatever it claims.
 * A personal preference never enters shared notes directly. A member's confirmed preference is
 * written to their own document only while it is still at the revision the write read, so a replay
 * based on an old revision never overwrites a newer preference.
 */
export function classifyMemoryWrite(
  origin: MemoryWriteOrigin,
  consent: MemoryWriteConsent,
  expectedRevision: MemoryWriteRevision,
): MemoryWriteDecision {
  if (origin === "step") return CHECKPOINT;
  if (origin === "page") return review("external");
  if (origin !== "user") return review("invalid");
  const verified = readConsent(consent);
  if (verified === null) return review("invalid");
  if (verified.scope === "shared") return review("shared");
  if (!verified.confirmed) return review("unconfirmed");
  const revision = readRevision(expectedRevision);
  if (revision === null) return review("invalid");
  if (revision.expected === null || revision.expected !== revision.live) {
    return review("stale");
  }
  return Object.freeze({
    kind: "memberNote",
    member: verified.member,
    document: verified.document,
    revision: String(revision.expected + 1),
  });
}
