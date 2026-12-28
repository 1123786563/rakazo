import type { NoticeDecision } from "./notification.js";

/** An independent person's judgment of one shadow notice sample. */
export type NoticeLabel = {
  /** The sample's stable number; it joins the label to the decisions recorded for it. */
  sample: string;
  /** Whether a person judged this notice worth sending. */
  wanted: boolean;
};

/** What the policy decided for one sample, recorded once per decision. Only `kind` is read. */
export type NoticeOutcome = {
  sample: string;
  decision: NoticeDecision;
};

/**
 * How one scored set came out. A rate is `null` when its denominator is zero: that reports
 * no sample, never a perfect score.
 */
export type NoticeScore = {
  /** Wanted notices that were sent. */
  tp: number;
  /** Sent notices nobody wanted. */
  fp: number;
  /** Wanted notices that stayed silent. */
  fn: number;
  /** Silent notices nobody wanted. */
  tn: number;
  /** Send decisions after the first for one sample: notices delivered again. */
  duplicates: number;
  /** Labeled samples whose recorded decisions only ever deferred them. */
  deferred: number;
  /** Labeled samples with no recorded decision; never read as correct silence. */
  unknown: number;
  /** Recorded decisions for samples nobody labeled, which cannot be scored. */
  unlabeled: number;
  /** Wanted share of the sent notices; `null` when nothing was sent. */
  precision: number | null;
  /** Sent share of the wanted notices that were judged; `null` when there was none. */
  recall: number | null;
};

type Counts = Omit<NoticeScore, "precision" | "recall">;

/** A send is final, and a suppression outlasts any deferral recorded for the same sample. */
type Recorded = { sends: number; state: "deferred" | "suppressed" };

function named(sample: unknown): sample is string {
  return typeof sample === "string" && sample.length > 0;
}

function rate(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

/**
 * Scores a shadow decision set by joining its labels and decisions on the sample number. Only
 * sent and suppressed notices fill the four counts: a deferral waits for the decision made at
 * its due time, and a sample without a recorded decision is never a correct silence.
 */
export function scoreNotices(
  labels: readonly NoticeLabel[],
  outcomes: readonly NoticeOutcome[],
): NoticeScore {
  const judgment = new Map<string, boolean>();
  for (const label of labels) {
    if (!named(label?.sample) || typeof label.wanted !== "boolean") {
      throw new TypeError("A label names its sample and says whether its notice was wanted");
    }
    if (judgment.has(label.sample)) throw new TypeError("A sample has one label");
    judgment.set(label.sample, label.wanted);
  }

  const counts: Counts = {
    tp: 0,
    fp: 0,
    fn: 0,
    tn: 0,
    duplicates: 0,
    deferred: 0,
    unknown: 0,
    unlabeled: 0,
  };
  const recorded = new Map<string, Recorded>();
  for (const outcome of outcomes) {
    const { sample } = outcome ?? {};
    const kind = outcome?.decision?.kind;
    if (!named(sample) || (kind !== "send" && kind !== "defer" && kind !== "suppress")) {
      throw new TypeError("An outcome names its sample and its send, defer or suppress decision");
    }
    const record = recorded.get(sample) ?? { sends: 0, state: "deferred" };
    if (kind === "send") record.sends += 1;
    else if (kind === "suppress") record.state = "suppressed";
    recorded.set(sample, record);
    if (!judgment.has(sample)) counts.unlabeled += 1;
  }

  for (const [sample, wanted] of judgment) {
    const record = recorded.get(sample);
    if (!record) counts.unknown += 1;
    else if (record.sends > 0) counts[wanted ? "tp" : "fp"] += 1;
    else if (record.state === "suppressed") counts[wanted ? "fn" : "tn"] += 1;
    else counts.deferred += 1;
  }
  for (const { sends } of recorded.values()) counts.duplicates += Math.max(0, sends - 1);

  return {
    ...counts,
    precision: rate(counts.tp, counts.tp + counts.fp),
    recall: rate(counts.tp, counts.tp + counts.fn),
  };
}
