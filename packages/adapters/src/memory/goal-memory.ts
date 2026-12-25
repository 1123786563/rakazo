import type { MemoryPromptDocument } from "./memory-context.prompt.js";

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

/**
 * The notes a goal may retrieve from at `asOf`, ready for the memory search to rank and cut.
 * Rows of another member or goal and revisions written after `asOf` do not qualify. For each
 * document the highest qualifying revision number is the current one, whatever its write time;
 * if it is deleted, revoked, expired or stored under a scope the goal cannot read, the whole
 * document is out and an earlier revision never takes its place. A qualifying document that
 * lists one revision twice cannot say which content is current and is refused. Filtering here,
 * before the search truncates, keeps a stale or foreign note from using relevance to enter the
 * candidates. The search breaks equal scores toward the later note, so candidates run oldest
 * first and its cut drops the oldest, not the newest.
 */
export function memoryCandidates(
  scope: GoalMemoryScope,
  asOf: string,
  revisions: readonly GoalMemoryRevision[],
): MemoryPromptDocument[] {
  const cutoff = instant(asOf, "asOf");
  const listed = new Set<string>();
  const current = new Map<string, { row: GoalMemoryRevision; written: number }>();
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

  const documents: { written: number; document: MemoryPromptDocument }[] = [];
  for (const [doc, { row, written }] of current) {
    if ((row.status ?? "active") !== "active") continue;
    if (!scope.reads.includes(row.scope)) continue;
    if (row.expiresAt != null && instant(row.expiresAt, "expiresAt") <= cutoff) continue;
    documents.push({
      written,
      document: { scope: row.scope, path: doc, revision: row.revision, content: row.content },
    });
  }
  return documents
    .sort((a, b) => a.written - b.written || (a.document.path < b.document.path ? -1 : 1))
    .map(({ document }) => document);
}
