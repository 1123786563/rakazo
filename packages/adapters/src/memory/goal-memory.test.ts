import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoalMemoryRevision, GoalMemoryScope } from "./goal-memory.js";
import { memoryCandidates } from "./goal-memory.js";
import { searchMemoryNotes } from "./memory-query.js";

afterEach(() => vi.unstubAllEnvs());

// TASK-0019 §6: member m1, goal g1, asked at 2026-01-15T09:00:00Z.
const at = (day: number, hour = 0) =>
  `2026-01-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
const asOf = at(15, 9);
const scope: GoalMemoryScope = { member: "m1", goal: "g1", reads: ["member", "bot"] };

const note = (
  doc: string,
  revision: number,
  content: string,
  changes: Partial<GoalMemoryRevision> = {},
): GoalMemoryRevision => ({
  doc,
  revision,
  content,
  writtenAt: at(10),
  member: "m1",
  goal: "g1",
  scope: "member",
  ...changes,
});

describe("memoryCandidates", () => {
  it("returns the latest revision of each document and keeps the other valid document", () => {
    const rows = [
      note("doc1", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("doc1", 2, "打印纸张改用 B5。", { writtenAt: at(10) }),
      note("doc2", 1, "封面颜色选 blue。", { writtenAt: at(8) }),
    ];

    expect(memoryCandidates(scope, asOf, rows)).toEqual([
      { scope: "member", path: "doc1", revision: 2, content: "打印纸张改用 B5。" },
      { scope: "member", path: "doc2", revision: 1, content: "封面颜色选 blue。" },
    ]);
  });

  it("picks the latest revision no matter how the rows are listed", () => {
    const rows = [
      note("doc2", 1, "blue", { writtenAt: at(8) }),
      note("doc1", 1, "A4", { writtenAt: at(5) }),
      note("doc1", 2, "B5", { writtenAt: at(10) }),
      note("doc3", 1, "green", { writtenAt: at(10) }),
    ];

    expect(memoryCandidates(scope, asOf, rows)).toEqual(
      memoryCandidates(scope, asOf, [...rows].reverse()),
    );
    expect(memoryCandidates(scope, asOf, rows).map((document) => document.path)).toEqual([
      "doc1",
      "doc3",
      "doc2",
    ]);
  });

  it("never revives an earlier revision when the latest one is a deletion marker", () => {
    const rows = [
      note("doc1", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("doc1", 2, "打印纸张停用。", { status: "deleted", writtenAt: at(11) }),
      note("doc3", 1, "周报发给甲组。", { writtenAt: at(6) }),
      note("doc3", 2, "周报停发。", { status: "revoked", writtenAt: at(12) }),
      note("doc4", 1, "会议地点选一层。", { writtenAt: at(7) }),
      note("doc4", 2, "会议地点作废。", { status: "expired", writtenAt: at(13) }),
      note("doc2", 1, "blue"),
    ];

    expect(memoryCandidates(scope, asOf, rows).map((document) => document.path)).toEqual(["doc2"]);
  });

  it("drops a document whose latest revision moved to a scope the goal cannot read", () => {
    const rows = [
      note("docA", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("docA", 2, "打印纸张改用 B5。", { scope: "user", writtenAt: at(10) }),
      note("docB", 2, "周报改交乙组。", { scope: "bot" }),
      note("docC", 1, "夜间免打扰。", { scope: "user" }),
    ];

    expect(memoryCandidates(scope, asOf, rows)).toEqual([
      { scope: "bot", path: "docB", revision: 2, content: "周报改交乙组。" },
    ]);
    expect(memoryCandidates({ ...scope, reads: ["member"] }, asOf, rows)).toEqual([]);
    expect(memoryCandidates({ ...scope, reads: ["user"] }, asOf, rows)).toEqual([
      { scope: "user", path: "docA", revision: 2, content: "打印纸张改用 B5。" },
      { scope: "user", path: "docC", revision: 1, content: "夜间免打扰。" },
    ]);
  });

  it("leaves another member's and another goal's rows out of the candidates", () => {
    const rows = [
      note("foreign", 1, "打印纸张选 A4，最相关的结果。", { member: "m2" }),
      note("other-goal", 1, "打印纸张选 A4。", { goal: "g2" }),
      note("doc1", 2, "打印纸张改用 B5。"),
    ];

    expect(memoryCandidates(scope, asOf, rows)).toEqual([
      { scope: "member", path: "doc1", revision: 2, content: "打印纸张改用 B5。" },
    ]);
  });

  it("ignores revisions written after the moment it is asked for", () => {
    const rows = [
      note("doc1", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("doc1", 2, "打印纸张改用 B5。", { writtenAt: at(10) }),
      note("doc1", 3, "打印纸张改回 A4。", { writtenAt: "2026-01-16T00:00:00Z" }),
      note("future", 1, "打印纸张选 A4。", { writtenAt: "2026-01-16T00:00:00Z" }),
      note("edge", 1, "边界时刻写入。", { writtenAt: asOf }),
    ];

    expect(memoryCandidates(scope, asOf, rows)).toEqual([
      { scope: "member", path: "edge", revision: 1, content: "边界时刻写入。" },
      { scope: "member", path: "doc1", revision: 2, content: "打印纸张改用 B5。" },
    ]);
  });

  it("keeps a note that expires after the moment and drops one that has expired", () => {
    const rows = [
      note("docA", 1, "打印纸张选 A4。", { expiresAt: "2026-01-15T09:00:01Z", writtenAt: at(9) }),
      note("docB", 1, "打印纸张选 A4。", { expiresAt: asOf }),
      note("docC", 1, "打印纸张选 A4。", { expiresAt: "2026-01-14T00:00:00Z" }),
      note("docD", 1, "打印纸张选 A4。", { expiresAt: null }),
      note("docE", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("docE", 2, "打印纸张改用 B5。", { expiresAt: at(14), writtenAt: at(10) }),
    ];

    expect(memoryCandidates(scope, asOf, rows).map((document) => document.path)).toEqual([
      "docD",
      "docA",
    ]);
  });

  it("drops the whole document when its latest revision has expired", () => {
    const rows = [
      note("docE", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("docE", 2, "打印纸张改用 B5。", { expiresAt: at(14), writtenAt: at(10) }),
      note("docF", 2, "打印纸张改用 B5。", { expiresAt: at(16), writtenAt: at(10) }),
    ];

    expect(memoryCandidates(scope, asOf, rows).map((document) => document.path)).toEqual(["docF"]);
  });

  it("refuses a time it cannot compare and ignores rows that are not its own", () => {
    expect(() => memoryCandidates(scope, "soon", [])).toThrow(TypeError);
    expect(() =>
      memoryCandidates(scope, asOf, [note("doc1", 1, "A4", { writtenAt: "yesterday" })]),
    ).toThrow(TypeError);
    expect(() =>
      memoryCandidates(scope, asOf, [note("doc1", 1, "A4", { expiresAt: "later" })]),
    ).toThrow(TypeError);
    expect(
      memoryCandidates(scope, asOf, [
        note("foreign", 1, "A4", { member: "m2", writtenAt: "not a time" }),
      ]),
    ).toEqual([]);
  });

  it("hands only eligible documents to the search, before any truncation", async () => {
    vi.stubEnv("RAKAZO_EMBEDDING_MODEL", "");
    let outbound = 0;
    const rejectTransport = (async () => {
      outbound += 1;
      throw new Error("offline only");
    }) as unknown as typeof fetch;
    const rows = [
      note("doc1", 1, "打印纸张选 A4。", { writtenAt: at(5) }),
      note("doc1", 2, "打印纸张改用 B5。", { writtenAt: at(10) }),
      note("doc2", 1, "封面颜色选 blue。", { writtenAt: at(8) }),
      note("gone", 1, "打印纸张选 A4。", { writtenAt: at(6) }),
      note("gone", 2, "打印纸张停用。", { status: "deleted", writtenAt: at(11) }),
      note("revoked", 1, "打印纸张选 A4。", { status: "revoked" }),
      note("expired", 1, "打印纸张选 A4。", { expiresAt: at(14) }),
      note("foreign", 1, "打印纸张选 A4。", { member: "m2" }),
      note("future", 1, "打印纸张选 A4。", { writtenAt: "2026-01-16T00:00:00Z" }),
      note("shared", 1, "打印纸张选 A4。", { scope: "user" }),
      note("other-goal", 1, "打印纸张选 A4。", { goal: "g2" }),
    ];

    const documents = memoryCandidates(scope, asOf, rows);
    expect(documents.map((document) => document.path)).toEqual(["doc1", "doc2"]);
    const hits = await searchMemoryNotes(
      documents,
      "打印纸张",
      (text) => text,
      { spaceId: "space", userId: "m1", botId: "bot", signal: new AbortController().signal },
      rejectTransport,
    );

    expect(outbound).toBe(0);
    expect(hits.map((hit) => hit.path)).toEqual(["doc1"]);
    expect(hits[0]?.memory).toContain("B5");
    expect(hits.map((hit) => hit.memory).join("\n")).not.toContain("A4");
  });
});
