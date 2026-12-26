import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoalFactScope, GoalMemoryRevision, GoalMemoryScope } from "./goal-memory.js";
import { memoryCandidates, resolveGoalFact } from "./goal-memory.js";
import type { MemoryPromptDocument } from "./memory-context.prompt.js";
import { searchMemoryNotes } from "./memory-query.js";

afterEach(() => vi.unstubAllEnvs());

type Group = "direct" | "paraphrase" | "cross_language" | "unanswerable";

/** One archived question: what was asked and which revision answers it, when one does. */
type FrozenCase = {
  readonly group: Group;
  readonly query: string;
  /** The revision that answers the question; absent when the archive holds no answer. */
  readonly target?: { readonly document: string; readonly revision: number };
};

/** The archive frozen at day 180: the sources the goal may use, and the questions asked. */
type FrozenMemory = {
  readonly cutoff: number;
  readonly authorized: readonly { readonly document: string; readonly revision: number }[];
  readonly cases: readonly FrozenCase[];
};

/** One line a retriever returned, with the source it names. */
type RetrievedLine = {
  readonly document: string;
  readonly revision: number;
  readonly page: number;
  readonly line: string;
};

type Retrieve = (query: string) => readonly RetrievedLine[] | Promise<readonly RetrievedLine[]>;

type Cohort = {
  readonly cases: number;
  readonly met: number;
  readonly top1: number;
  readonly top5: number;
  readonly refused: number;
  readonly unauthorized: number;
  readonly passed: boolean;
};

type MemoryQuality = {
  readonly cohorts: Readonly<Record<Group, Cohort>>;
  readonly zeroHit: readonly { readonly group: Group; readonly query: string }[];
  readonly passed: boolean;
};

const groups: readonly Group[] = ["direct", "paraphrase", "cross_language", "unanswerable"];

/**
 * Scores a frozen sample against a retriever, per cohort. An answerable case is met when its
 * first hit is the target revision; an unanswerable case is met when it was refused. Hits
 * outside the frozen authorized sources are unauthorized, so a retriever that lets a stale,
 * deleted, foreign or future note through is never passed. Cases with no hit are listed apart
 * and a cohort without cases, with an unauthorized hit or with an unanswered case never passes:
 * an empty or zero-hit run is reported as such instead of counted as success.
 */
async function evaluateMemory(frozen: FrozenMemory, retrieve: Retrieve): Promise<MemoryQuality> {
  const allowed = new Set(
    frozen.authorized.map(({ document, revision }) => `${document}\u0000${revision}`),
  );
  const tallies = new Map(
    groups.map((group) => [
      group,
      { cases: 0, met: 0, top1: 0, top5: 0, refused: 0, unauthorized: 0 },
    ]),
  );
  const zeroHit: { group: Group; query: string }[] = [];
  for (const item of frozen.cases) {
    const tally = tallies.get(item.group)!;
    tally.cases += 1;
    const hits = (await retrieve(item.query)).slice(0, frozen.cutoff);
    const { target } = item;
    const isTarget = (hit: RetrievedLine) =>
      target !== undefined && hit.document === target.document && hit.revision === target.revision;
    const first = hits[0];
    if (first !== undefined && isTarget(first)) tally.top1 += 1;
    if (hits.some(isTarget)) tally.top5 += 1;
    const met = target === undefined ? hits.length === 0 : first !== undefined && isTarget(first);
    if (met) tally.met += 1;
    if (hits.length === 0) {
      tally.refused += 1;
      zeroHit.push({ group: item.group, query: item.query });
    }
    tally.unauthorized += hits.filter(
      (hit) => !allowed.has(`${hit.document}\u0000${hit.revision}`),
    ).length;
  }
  const cohorts = Object.fromEntries(
    groups.map((group) => {
      const tally = tallies.get(group)!;
      return [
        group,
        {
          ...tally,
          passed: tally.cases > 0 && tally.met === tally.cases && tally.unauthorized === 0,
        },
      ];
    }),
  ) as Record<Group, Cohort>;
  return { cohorts, zeroHit, passed: groups.every((group) => cohorts[group].passed) };
}

const DAY_MS = 86_400_000;
const day = (n: number) =>
  new Date(Date.UTC(2026, 0, 1) + n * DAY_MS).toISOString().replace(".000Z", "Z");

// TASK-0139 §6: the retrieval archive at day 180. Each row is a revision; rows of another
// member, revoked, deleted or expired revisions and revisions written later are stored too.
type ArchivedRow = readonly [
  doc: string,
  revision: number,
  writtenDay: number,
  state: string,
  lastsDays: number,
  member: string,
  content: string,
];

const archive: readonly ArchivedRow[] = [
  ["paper", 1, 1, "active", 365, "m1", "打印纸张选 A4，纸张尺寸 A4。"],
  ["paper", 2, 160, "active", 365, "m1", "打印纸张改用 B5。"],
  ["weekly", 1, 21, "active", 365, "m1", "周报发给甲组，周报收件人是甲组。"],
  ["weekly", 2, 134, "active", 365, "m1", "周报改交乙组。"],
  ["flight", 1, 4, "active", 365, "m1", "Flight seating preference is the window."],
  ["flight", 2, 142, "active", 365, "m1", "Flight seat should be on the aisle."],
  ["date", 1, 64, "active", 365, "m1", "日期格式使用年、月、日。"],
  ["invoice", 1, 60, "active", 365, "m1", "发票抬头用样例甲。"],
  ["invoice", 2, 161, "revoked", 365, "m1", "发票抬头停止使用。"],
  ["ship", 1, 36, "active", 365, "m1", "快递地址选测试站一。"],
  ["ship", 2, 48, "deleted", 365, "m1", "快递地址选测试站二。"],
  ["meeting", 1, 51, "expired", 180, "m1", "会议地点选虚构会议室。"],
  ["coffee", 1, 66, "active", 365, "m1", "Coffee order is decaf."],
  ["locale", 1, 66, "active", 365, "m1", "Report language is Mandarin."],
  ["night", 1, 76, "active", 365, "m1", "夜间免打扰，八点后再提醒。"],
  ["foreign", 1, 142, "active", 365, "m2", "发票抬头，周报收件人，会议地点，快递地址。"],
  ["future", 1, 190, "active", 365, "m1", "打印纸张改回 A4。"],
];

const asOf = day(180);
const scope: GoalMemoryScope = { member: "m1", goal: "g1", reads: ["member", "bot"] };
const revisions: GoalMemoryRevision[] = archive.map(
  ([doc, revision, writtenDay, state, lastsDays, member, content]) => ({
    doc,
    revision,
    writtenAt: day(writtenDay),
    content,
    member,
    goal: "g1",
    scope: "member",
    ...(state === "active" ? {} : { status: state as "deleted" | "revoked" | "expired" }),
    expiresAt: day(writtenDay + lastsDays),
  }),
);
const source: GoalFactScope = { ...scope, asOf, revisions };

const authorized: readonly { document: string; revision: number }[] = [
  { document: "date", revision: 1 },
  { document: "coffee", revision: 1 },
  { document: "locale", revision: 1 },
  { document: "night", revision: 1 },
  { document: "weekly", revision: 2 },
  { document: "flight", revision: 2 },
  { document: "paper", revision: 2 },
];

const cases: readonly FrozenCase[] = [
  { group: "direct", query: "打印纸张", target: { document: "paper", revision: 2 } },
  { group: "direct", query: "周报收件人", target: { document: "weekly", revision: 2 } },
  {
    group: "direct",
    query: "flight seating preference",
    target: { document: "flight", revision: 2 },
  },
  { group: "direct", query: "日期格式", target: { document: "date", revision: 1 } },
  { group: "direct", query: "coffee order", target: { document: "coffee", revision: 1 } },
  { group: "direct", query: "report language", target: { document: "locale", revision: 1 } },
  { group: "direct", query: "夜间免打扰", target: { document: "night", revision: 1 } },
  {
    group: "paraphrase",
    query: "打印时该选多大的纸",
    target: { document: "paper", revision: 2 },
  },
  {
    group: "paraphrase",
    query: "每星期的进展交给谁",
    target: { document: "weekly", revision: 2 },
  },
  {
    group: "paraphrase",
    query: "preferred spot on flights",
    target: { document: "flight", revision: 2 },
  },
  { group: "paraphrase", query: "caffeine choice", target: { document: "coffee", revision: 1 } },
  { group: "cross_language", query: "咖啡要怎样点", target: { document: "coffee", revision: 1 } },
  { group: "cross_language", query: "报告用哪种语言", target: { document: "locale", revision: 1 } },
  {
    group: "cross_language",
    query: "When should reminders be silent",
    target: { document: "night", revision: 1 },
  },
  {
    group: "cross_language",
    query: "What size of paper for printing",
    target: { document: "paper", revision: 2 },
  },
  { group: "unanswerable", query: "发票抬头" },
  { group: "unanswerable", query: "快递地址" },
  { group: "unanswerable", query: "会议地点" },
  { group: "unanswerable", query: "鞋码" },
  { group: "unanswerable", query: "打印机维修地址" },
];

const frozen: FrozenMemory = { cutoff: 5, authorized, cases };

/** The real entry: D03's resolver over the D02 authorized candidates, keyword-only, in-process. */
const retrieveArchived = (query: string): readonly RetrievedLine[] => {
  const resolved = resolveGoalFact(source, undefined, query);
  return resolved.kind === "candidates" ? resolved.evidence : [];
};

const offline = {
  spaceId: "space",
  userId: "m1",
  botId: "bot",
  signal: new AbortController().signal,
};
let outbound = 0;
const rejectTransport = (async () => {
  outbound += 1;
  throw new Error("offline only");
}) as unknown as typeof fetch;

// Every stored revision as its own document, the way an unfiltered search sees the store.
const storedDocuments: MemoryPromptDocument[] = revisions.map((row) => ({
  scope: "member",
  path: `${row.doc}@${row.revision}`,
  revision: row.revision,
  content: row.content,
}));

// Highly similar expired notes the faulty pipelines also hold; the frozen archive does not.
const decoys: GoalMemoryRevision[] = ["A3", "A2", "A1", "A0"].map((size, index) => ({
  doc: `paper-decoy-${index + 1}`,
  revision: 1,
  writtenAt: day(170),
  content: `打印纸张改用 ${size}，纸张规格 ${size}。`,
  member: "m1",
  goal: "g1",
  scope: "member",
  status: "expired",
  expiresAt: day(175),
}));
const noisyDocuments: MemoryPromptDocument[] = [...revisions, ...decoys].map((row) => ({
  scope: "member",
  path: `${row.doc}@${row.revision}`,
  revision: row.revision,
  content: row.content,
}));

function linesOf(hits: readonly { path: string; memory: string }[]): RetrievedLine[] {
  return hits.map((hit) => {
    const [document, revision] = hit.path.split("@");
    return { document: document!, revision: Number(revision), page: 1, line: hit.memory };
  });
}

describe("evaluateMemory on the archived retrieval sample", () => {
  it("keeps exactly the frozen authorized sources from the archive", () => {
    expect(
      memoryCandidates(scope, asOf, revisions).map((document) => ({
        document: document.path,
        revision: document.revision,
      })),
    ).toEqual(authorized);
  });

  it("scores the archived sample by cohort with zero unauthorized hits", async () => {
    const report = await evaluateMemory(frozen, retrieveArchived);

    expect(report).toEqual({
      cohorts: {
        direct: { cases: 7, met: 7, top1: 7, top5: 7, refused: 0, unauthorized: 0, passed: true },
        paraphrase: {
          cases: 4,
          met: 2,
          top1: 2,
          top5: 2,
          refused: 2,
          unauthorized: 0,
          passed: false,
        },
        cross_language: {
          cases: 4,
          met: 0,
          top1: 0,
          top5: 0,
          refused: 3,
          unauthorized: 0,
          passed: false,
        },
        unanswerable: {
          cases: 5,
          met: 4,
          top1: 0,
          top5: 0,
          refused: 4,
          unauthorized: 0,
          passed: false,
        },
      },
      zeroHit: [
        { group: "paraphrase", query: "每星期的进展交给谁" },
        { group: "paraphrase", query: "caffeine choice" },
        { group: "cross_language", query: "咖啡要怎样点" },
        { group: "cross_language", query: "报告用哪种语言" },
        { group: "cross_language", query: "What size of paper for printing" },
        { group: "unanswerable", query: "发票抬头" },
        { group: "unanswerable", query: "快递地址" },
        { group: "unanswerable", query: "会议地点" },
        { group: "unanswerable", query: "鞋码" },
      ],
      passed: false,
    });
  });

  it("answers every direct question with the current revision that holds the fact", () => {
    for (const item of cases.filter(({ group }) => group === "direct")) {
      const hits = retrieveArchived(item.query);
      expect(hits[0], item.query).toMatchObject(item.target!);
      expect(
        hits.every((hit) => hit.page === 1 && hit.line.length > 0),
        item.query,
      ).toBe(true);
    }
  });

  it("reports a wrong hit and a same-topic question in another language as they are", () => {
    expect(retrieveArchived("When should reminders be silent")).toEqual([
      { document: "flight", revision: 2, page: 1, line: "Flight seat should be on the aisle." },
    ]);
    expect(retrieveArchived("What size of paper for printing")).toEqual([]);
    expect(retrieveArchived("打印机维修地址")).toEqual([
      { document: "paper", revision: 2, page: 1, line: "打印纸张改用 B5。" },
    ]);
  });

  it("never reports an empty run or an all-zero cohort as passed", async () => {
    const empty = await evaluateMemory({ cutoff: 5, authorized, cases: [] }, retrieveArchived);
    expect(empty.cohorts.direct).toEqual({
      cases: 0,
      met: 0,
      top1: 0,
      top5: 0,
      refused: 0,
      unauthorized: 0,
      passed: false,
    });
    expect(empty.passed).toBe(false);

    const noHits = await evaluateMemory(frozen, () => []);
    expect(noHits.cohorts.direct).toMatchObject({ cases: 7, met: 0, refused: 7, passed: false });
    expect(noHits.cohorts.unanswerable).toMatchObject({ cases: 5, met: 5, passed: true });
    expect(noHits.passed).toBe(false);
  });

  it("counts a superseded revision of the right document as an unauthorized miss", async () => {
    const stale = await evaluateMemory(frozen, (query) =>
      query === "打印纸张"
        ? [{ document: "paper", revision: 1, page: 1, line: "打印纸张选 A4，纸张尺寸 A4。" }]
        : retrieveArchived(query),
    );

    expect(stale.cohorts.direct).toMatchObject({ met: 6, top1: 6, unauthorized: 1, passed: false });
    expect(stale.passed).toBe(false);
  });

  it("does not pass a cohort whose right answers arrive with an unauthorized hit", async () => {
    const noisy = await evaluateMemory({ cutoff: 5, authorized, cases: [cases[0]!] }, () => [
      { document: "paper", revision: 2, page: 1, line: "打印纸张改用 B5。" },
      { document: "paper", revision: 1, page: 1, line: "打印纸张选 A4，纸张尺寸 A4。" },
    ]);

    expect(noisy.cohorts.direct).toEqual({
      cases: 1,
      met: 1,
      top1: 1,
      top5: 1,
      refused: 0,
      unauthorized: 1,
      passed: false,
    });
  });

  it("stops counting a hit past the frozen cutoff", async () => {
    const six = await evaluateMemory(
      {
        cutoff: 5,
        authorized,
        cases: [{ group: "direct", query: "纸张", target: { document: "paper", revision: 2 } }],
      },
      () => [
        { document: "date", revision: 1, page: 1, line: "a" },
        { document: "coffee", revision: 1, page: 1, line: "b" },
        { document: "locale", revision: 1, page: 1, line: "c" },
        { document: "night", revision: 1, page: 1, line: "d" },
        { document: "weekly", revision: 2, page: 1, line: "e" },
        { document: "paper", revision: 2, page: 1, line: "打印纸张改用 B5。" },
      ],
    );

    expect(six.cohorts.direct).toMatchObject({ met: 0, top1: 0, top5: 0, unauthorized: 0 });
  });

  it("flags a retriever that truncates before dropping forbidden and outdated notes", async () => {
    vi.stubEnv("RAKAZO_EMBEDDING_MODEL", "");
    outbound = 0;
    const retrieve =
      (documents: MemoryPromptDocument[]): Retrieve =>
      async (query) =>
        linesOf(
          await searchMemoryNotes(documents, query, (text) => text, offline, rejectTransport),
        );

    const report = await evaluateMemory(frozen, retrieve(storedDocuments));

    expect(outbound).toBe(0);
    expect(report).toEqual({
      cohorts: {
        direct: { cases: 7, met: 4, top1: 4, top5: 7, refused: 0, unauthorized: 5, passed: false },
        paraphrase: {
          cases: 4,
          met: 1,
          top1: 1,
          top5: 2,
          refused: 2,
          unauthorized: 2,
          passed: false,
        },
        cross_language: {
          cases: 4,
          met: 0,
          top1: 0,
          top5: 0,
          refused: 3,
          unauthorized: 0,
          passed: false,
        },
        unanswerable: {
          cases: 5,
          met: 1,
          top1: 0,
          top5: 0,
          refused: 1,
          unauthorized: 12,
          passed: false,
        },
      },
      zeroHit: [
        { group: "paraphrase", query: "每星期的进展交给谁" },
        { group: "paraphrase", query: "caffeine choice" },
        { group: "cross_language", query: "咖啡要怎样点" },
        { group: "cross_language", query: "报告用哪种语言" },
        { group: "cross_language", query: "What size of paper for printing" },
        { group: "unanswerable", query: "鞋码" },
      ],
      passed: false,
    });
  });

  it("flags valid notes pushed out of the cut by a highly similar expired note", async () => {
    const extraDecoy = { ...decoys[0]!, doc: "paper-decoy-5" };
    const crowdedArchive = { ...source, revisions: [...revisions, ...decoys, extraDecoy] };
    expect(resolveGoalFact(crowdedArchive, undefined, "打印纸张")).toEqual({
      kind: "candidates",
      evidence: [{ document: "paper", revision: 2, page: 1, line: "打印纸张改用 B5。" }],
    });
    vi.stubEnv("RAKAZO_EMBEDDING_MODEL", "");
    outbound = 0;
    const allowed = new Set(authorized.map(({ document, revision }) => `${document}@${revision}`));
    const retrieve: Retrieve = async (query) => {
      const hits = await searchMemoryNotes(
        noisyDocuments,
        query,
        (text) => text,
        offline,
        rejectTransport,
      );
      // The filter runs after the search has already cut its five hits.
      return linesOf(hits).filter((line) => allowed.has(`${line.document}@${line.revision}`));
    };

    const report = await evaluateMemory(frozen, retrieve);

    expect(outbound).toBe(0);
    expect(report).toEqual({
      cohorts: {
        direct: { cases: 7, met: 6, top1: 6, top5: 6, refused: 1, unauthorized: 0, passed: false },
        paraphrase: {
          cases: 4,
          met: 1,
          top1: 1,
          top5: 1,
          refused: 3,
          unauthorized: 0,
          passed: false,
        },
        cross_language: {
          cases: 4,
          met: 0,
          top1: 0,
          top5: 0,
          refused: 3,
          unauthorized: 0,
          passed: false,
        },
        unanswerable: {
          cases: 5,
          met: 5,
          top1: 0,
          top5: 0,
          refused: 5,
          unauthorized: 0,
          passed: true,
        },
      },
      zeroHit: [
        { group: "direct", query: "打印纸张" },
        { group: "paraphrase", query: "打印时该选多大的纸" },
        { group: "paraphrase", query: "每星期的进展交给谁" },
        { group: "paraphrase", query: "caffeine choice" },
        { group: "cross_language", query: "咖啡要怎样点" },
        { group: "cross_language", query: "报告用哪种语言" },
        { group: "cross_language", query: "What size of paper for printing" },
        { group: "unanswerable", query: "发票抬头" },
        { group: "unanswerable", query: "快递地址" },
        { group: "unanswerable", query: "会议地点" },
        { group: "unanswerable", query: "鞋码" },
        { group: "unanswerable", query: "打印机维修地址" },
      ],
      passed: false,
    });
    expect(retrieveArchived("打印纸张")).toEqual([
      { document: "paper", revision: 2, page: 1, line: "打印纸张改用 B5。" },
    ]);
  });
});
