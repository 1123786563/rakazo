import type { MemoryPromptDocument } from "./memory-context.prompt.js";
import { withoutStamp } from "./memory-expiry.js";
import { memoryQueryTokens } from "./memory-query.js";

/** Who the candidates are for and what the goal may read. */
export type GoalMemoryScope = {
  /** The member the goal works for. Rows written for another member never qualify. */
  readonly member: string;
  /** The goal the notes belong to. Rows of another goal never qualify. */
  readonly goal: string;
  /** The memory scopes the goal is authorized to read. */
  readonly reads: readonly MemoryPromptDocument["scope"][];
};

/** One stored revision of a memory note a goal can draw on. */
export type GoalMemoryRevision = {
  /** Stable document id shared by every revision of one note; it becomes the prompt path. */
  readonly doc: string;
  /** Revision number. Among revisions written by `asOf` the highest one is current, whatever its write time; a document lists each revision once. */
  readonly revision: number;
  /** When this revision was written (ISO instant). Later revisions are invisible. */
  readonly writtenAt: string;
  readonly content: string;
  /** The member and goal the note belongs to. */
  readonly member: string;
  readonly goal: string;
  /** The memory scope the note is stored under; it must be one the goal may read. */
  readonly scope: MemoryPromptDocument["scope"];
  /** A later revision may be a deletion marker, a revocation or an expiry; none falls back. */
  readonly status?: "active" | "deleted" | "revoked" | "expired";
  /** When the note ends (ISO instant). At and after it the note is out. */
  readonly expiresAt?: string | null;
};

function instant(value: string, field: string): number {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(at)) throw new TypeError(`${field} must be an ISO instant`);
  return at;
}

type CurrentRevision = { row: GoalMemoryRevision; written: number };

/**
 * The current revision of each document the goal holds at `asOf`, before usability is judged.
 * Rows of another member or goal and revisions written after `asOf` do not qualify. For each
 * document the highest qualifying revision number is the current one, whatever its write time;
 * a qualifying document that lists one revision twice cannot say which content is current and
 * is refused.
 */
function currentAt(
  scope: GoalMemoryScope,
  asOf: string,
  revisions: readonly GoalMemoryRevision[],
): { cutoff: number; current: Map<string, CurrentRevision> } {
  const cutoff = instant(asOf, "asOf");
  const listed = new Set<string>();
  const current = new Map<string, CurrentRevision>();
  for (const row of revisions) {
    if (row.member !== scope.member || row.goal !== scope.goal) continue;
    const written = instant(row.writtenAt, "writtenAt");
    if (written > cutoff) continue;
    const id = JSON.stringify([row.doc, row.revision]);
    if (listed.has(id))
      throw new TypeError(`Revision ${row.revision} of ${row.doc} is listed twice`);
    listed.add(id);
    const seen = current.get(row.doc);
    if (seen === undefined || row.revision > seen.row.revision)
      current.set(row.doc, { row, written });
  }
  return { cutoff, current };
}

type ReferenceLoss =
  | "reference_deleted"
  | "reference_revoked"
  | "reference_expired"
  | "reference_not_readable";

/** Why the current revision of a document cannot be used, or undefined when it can. */
function unusable(
  row: GoalMemoryRevision,
  scope: GoalMemoryScope,
  cutoff: number,
): ReferenceLoss | undefined {
  const status = row.status ?? "active";
  if (status !== "active")
    return status === "revoked"
      ? "reference_revoked"
      : status === "expired"
        ? "reference_expired"
        : "reference_deleted";
  if (!scope.reads.includes(row.scope)) return "reference_not_readable";
  if (row.expiresAt != null && instant(row.expiresAt, "expiresAt") <= cutoff)
    return "reference_expired";
  return undefined;
}

/**
 * The notes a goal may retrieve from at `asOf`, ready for the memory search to rank and cut.
 * Rows of another member or goal and revisions written after `asOf` do not qualify. For each
 * document the highest qualifying revision number is the current one, whatever its write time;
 * if it is deleted, revoked, expired or stored under a scope the goal cannot read, the whole
 * document is out and an earlier revision never takes its place. Filtering here, before the
 * search truncates, keeps a stale or foreign note from using relevance to enter the
 * candidates. The search breaks equal scores toward the later note, so candidates run oldest
 * first and its cut drops the oldest, not the newest.
 */
export function memoryCandidates(
  scope: GoalMemoryScope,
  asOf: string,
  revisions: readonly GoalMemoryRevision[],
): MemoryPromptDocument[] {
  const { cutoff, current } = currentAt(scope, asOf, revisions);
  const documents: { written: number; document: MemoryPromptDocument }[] = [];
  for (const [doc, { row, written }] of current) {
    if (unusable(row, scope, cutoff) !== undefined) continue;
    documents.push({
      written,
      document: { scope: row.scope, path: doc, revision: row.revision, content: row.content },
    });
  }
  return documents
    .sort((a, b) => a.written - b.written || (a.document.path < b.document.path ? -1 : 1))
    .map(({ document }) => document);
}

/** A deterministic citation: the document it names, the revision cited and the page inside it. */
export type GoalFactReference = {
  /** Stable document id the citation names. */
  readonly document: string;
  /** Revision number the citation was taken from; it must still be the current one. */
  readonly revision: number;
  /** Page inside that revision: the nth non-empty line, counted from one. */
  readonly page: number;
};

/** Who asks, what the goal may read, and the stored revisions it asks about at a moment. */
export type GoalFactScope = GoalMemoryScope & {
  /** The moment the goal asks about. Revisions written later do not exist yet. */
  readonly asOf: string;
  /** Every stored revision the caller holds; rows of another member or goal never qualify. */
  readonly revisions: readonly GoalMemoryRevision[];
};

type GoalFactEvidence = {
  /** Stable document id the line comes from. */
  readonly document: string;
  /** The revision the line was read from; always the current one. */
  readonly revision: number;
  /** The nth non-empty line of that revision, counted from one; blank lines are not pages. */
  readonly page: number;
  /** The stored line as written. */
  readonly line: string;
};

/** What a goal may treat as known: a re-read citation, sourced candidates, or why neither holds. */
export type GoalFact =
  | { readonly kind: "fact"; readonly evidence: readonly [GoalFactEvidence, ...GoalFactEvidence[]] }
  | {
      readonly kind: "candidates";
      readonly evidence: readonly [GoalFactEvidence, ...GoalFactEvidence[]];
    }
  | {
      readonly kind: "unknown";
      readonly reason:
        | "no_evidence"
        | "reference_missing"
        | "reference_superseded"
        | ReferenceLoss
        | "reference_page_missing";
    };

function whole(value: number, field: string, least: number): number {
  if (!Number.isSafeInteger(value) || value < least)
    throw new TypeError(`A ${field} must be a whole number of at least ${least}`);
  return value;
}

// The memory search's cut: at most this many candidates.
const maxCandidates = 5;

// Pages are the note's non-empty lines, the unit the memory search matches on.
function pagesOf(content: string): string[] {
  return content.split("\n").filter((line) => line.trim() !== "");
}

type CandidateRow = {
  document: string;
  revision: number;
  page: number;
  line: string;
  fact: string;
};

/**
 * The keyword half of the memory search (memory-query.ts): the search's own query terms, rarer
 * matched terms weighing more, equal scores going to the later row, cut at five. Resolving a
 * fact stays in-process, so no note line is sent to an embedding service, and a question that
 * shares no term with the notes has no evidence. Each hit keeps the source it came from.
 */
function keywordMatches(rows: readonly CandidateRow[], query: string): CandidateRow[] {
  const terms = new Set(memoryQueryTokens(query));
  const frequency = new Map<string, number>();
  const hits = rows.map((row) => memoryQueryTokens(row.fact).filter((term) => terms.has(term)));
  for (const matched of hits)
    for (const term of matched) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  return rows
    .map((row, index) => ({
      row,
      index,
      score: hits[index]!.reduce((sum, term) => sum + 1 / frequency.get(term)!, 0),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, maxCandidates)
    .map(({ row }) => row);
}

/**
 * What a goal may treat as known about a fact: a citation re-read from the store, candidates
 * that each name their source, or an explicit unknown with the reason.
 *
 * A reference is deterministic. Its document must be the goal's own, the cited revision must
 * still be the current one and the page must exist; the stored page is returned as written,
 * whatever the question's language. When a newer revision is current, or the current revision
 * was deleted, revoked, expired or stored under a scope the goal cannot read, the reference is
 * unknown with that reason: an older or merely similar revision never takes its place.
 *
 * A query is assisted retrieval over the authorized candidates with the memory search's
 * keyword rule. Every hit is a candidate naming its document, revision and page, newest first
 * and at most five. A hit is never a fact: relevance cannot prove that something was decided
 * or done, and a same-topic question in another language shares no term with the notes, so it
 * has no evidence and is unknown.
 */
export function resolveGoalFact(
  scope: GoalFactScope,
  reference?: GoalFactReference,
  query?: string,
): GoalFact {
  if (reference !== undefined) {
    const document = reference.document;
    if (typeof document !== "string" || document.length === 0)
      throw new TypeError("A fact reference needs a document");
    const revision = whole(reference.revision, "reference revision", 0);
    const page = whole(reference.page, "reference page", 1);
    const { cutoff, current } = currentAt(scope, scope.asOf, scope.revisions);
    const held = current.get(document);
    if (held === undefined || held.row.revision !== revision)
      return {
        kind: "unknown",
        reason:
          held !== undefined && held.row.revision > revision
            ? "reference_superseded"
            : "reference_missing",
      };
    const loss = unusable(held.row, scope, cutoff);
    if (loss !== undefined) return { kind: "unknown", reason: loss };
    const line = pagesOf(held.row.content)[page - 1];
    if (line === undefined) return { kind: "unknown", reason: "reference_page_missing" };
    return { kind: "fact", evidence: [{ document, revision, page, line }] };
  }
  if (typeof query !== "string") throw new TypeError("A goal fact needs a reference or a query");
  const rows = memoryCandidates(scope, scope.asOf, scope.revisions).flatMap((document) =>
    pagesOf(document.content).map((line, index) => ({
      document: document.path,
      revision: document.revision,
      page: index + 1,
      line,
      fact: withoutStamp(line),
    })),
  );
  const [first, ...rest] = keywordMatches(rows, query).map(
    ({ document, revision, page, line }) => ({
      document,
      revision,
      page,
      line,
    }),
  );
  if (first === undefined) return { kind: "unknown", reason: "no_evidence" };
  return { kind: "candidates", evidence: [first, ...rest] };
}
