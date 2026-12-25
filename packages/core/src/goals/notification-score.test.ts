import { describe, expect, it } from "vitest";
import type { NoticeDecision } from "./notification.js";
import type { NoticeLabel, NoticeOutcome, NoticeScore } from "./notification-score.js";
import { scoreNotices } from "./notification-score.js";

const send: NoticeDecision = { kind: "send" };
const suppress: NoticeDecision = { kind: "suppress", reason: "read" };
const defer: NoticeDecision = { kind: "defer", until: "2026-01-16T07:00:00+08:00" };

const label = (sample: string, wanted: boolean): NoticeLabel => ({ sample, wanted });
const outcome = (sample: string, decision: NoticeDecision): NoticeOutcome => ({ sample, decision });

/** Runs a scoring that must be refused as unscorable, and returns the refusal. */
function refusal(run: () => unknown): TypeError {
  try {
    run();
  } catch (error) {
    if (error instanceof TypeError) return error;
    throw error;
  }
  throw new Error("The notices were scored");
}

describe("scoreNotices", () => {
  it("counts each label and decision pair once, and a repeated send as a duplicate", () => {
    // The card's scene. The lists are joined by sample number, not by position.
    const score: NoticeScore = scoreNotices(
      [label("n4", false), label("n1", true), label("n3", true), label("n2", false)],
      [
        outcome("n1", send),
        outcome("n1", send),
        outcome("n2", send),
        outcome("n3", suppress),
        outcome("n4", suppress),
      ],
    );

    expect(score).toStrictEqual({
      tp: 1,
      fp: 1,
      fn: 1,
      tn: 1,
      duplicates: 1,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it("reports no sample instead of a perfect rate when a rate has nothing to divide by", () => {
    const silent = [label("n1", false), label("n2", false)];
    const decisions = [outcome("n1", suppress), outcome("n2", suppress)];

    expect(scoreNotices(silent, decisions)).toStrictEqual({
      tp: 0,
      fp: 0,
      fn: 0,
      tn: 2,
      duplicates: 0,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: null,
      recall: null,
    });
    expect(scoreNotices([], [])).toStrictEqual({
      tp: 0,
      fp: 0,
      fn: 0,
      tn: 0,
      duplicates: 0,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: null,
      recall: null,
    });

    // One wanted notice that stayed silent is recall's only sample.
    const missed = scoreNotices(
      [...silent, label("n3", true)],
      [...decisions, outcome("n3", suppress)],
    );
    expect(missed).toMatchObject({ fn: 1, recall: 0, precision: null });
  });

  it("takes each rate from its own denominator", () => {
    const sentAndMissed = scoreNotices(
      [label("n1", true), label("n2", true), label("n3", false)],
      [outcome("n1", send), outcome("n2", suppress), outcome("n3", suppress)],
    );
    expect(sentAndMissed).toMatchObject({ tp: 1, fn: 1, precision: 1, recall: 0.5 });

    const wantedAndUnwantedSent = scoreNotices(
      [label("n1", true), label("n2", false), label("n3", false)],
      [outcome("n1", send), outcome("n2", send), outcome("n3", suppress)],
    );
    expect(wantedAndUnwantedSent).toMatchObject({ tp: 1, fp: 1, precision: 0.5, recall: 1 });
  });

  it("sets a deferred notice aside until the decision at its due time classifies it", () => {
    const labels = [label("n1", true), label("n2", false), label("n3", false)];

    const waiting = scoreNotices(labels, [
      outcome("n1", defer),
      outcome("n1", defer),
      outcome("n2", defer),
      outcome("n3", defer),
    ]);
    expect(waiting).toStrictEqual({
      tp: 0,
      fp: 0,
      fn: 0,
      tn: 0,
      duplicates: 0,
      deferred: 3,
      unknown: 0,
      unlabeled: 0,
      precision: null,
      recall: null,
    });

    // The decision that settles a deferral counts whichever order the two were recorded in.
    const judged = scoreNotices(labels, [
      outcome("n1", defer),
      outcome("n1", send),
      outcome("n2", defer),
      outcome("n2", suppress),
      outcome("n3", suppress),
      outcome("n3", defer),
    ]);
    expect(judged).toStrictEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      tn: 2,
      duplicates: 0,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: 1,
      recall: 1,
    });
  });

  it("keeps a sample sent once any decision sent it, and counts every later send", () => {
    const score = scoreNotices(
      [label("n1", true)],
      [outcome("n1", send), outcome("n1", send), outcome("n1", send), outcome("n1", suppress)],
    );

    expect(score).toStrictEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      tn: 0,
      duplicates: 2,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: 1,
      recall: 1,
    });
  });

  it("never counts a sample without a decision, or a decision without a label, as silence", () => {
    const score = scoreNotices(
      [label("n1", true), label("n2", false)],
      [
        outcome("n1", send),
        outcome("n9", send),
        outcome("n9", send),
        outcome("n8", defer),
        outcome("n8", defer),
      ],
    );

    expect(score).toStrictEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      tn: 0,
      duplicates: 1,
      deferred: 0,
      unknown: 1,
      unlabeled: 4,
      precision: 1,
      recall: 1,
    });
  });

  it("refuses a label or a decision that could pass as silence", () => {
    const unscorable: [NoticeLabel[], NoticeOutcome[]][] = [
      // A label with no judgment, or one that is not a yes or a no.
      [[{ sample: "n1" } as NoticeLabel], [outcome("n1", suppress)]],
      [[{ sample: "n1", wanted: "yes" } as unknown as NoticeLabel], []],
      [[label("n1", true), label("n1", false)], []],
      // A sample number that is empty or not text.
      [["" as unknown as NoticeLabel], []],
      [[{ sample: "", wanted: true }], []],
      [[{ sample: 7, wanted: true } as unknown as NoticeLabel], []],
      [[{ sample: ["n1"], wanted: true } as unknown as NoticeLabel], []],
      [[label("n1", false)], [{ sample: 7, decision: send } as unknown as NoticeOutcome]],
      [[label("n1", false)], [{ decision: suppress } as unknown as NoticeOutcome]],
      // A recorded decision that is not one of the three kinds, exactly.
      [
        [label("n1", false)],
        [{ sample: "n1", decision: { kind: "delivered" } } as unknown as NoticeOutcome],
      ],
      [
        [label("n1", false)],
        [{ sample: "n1", decision: { kind: "Send" } } as unknown as NoticeOutcome],
      ],
      [
        [label("n1", false)],
        [{ sample: "n1", decision: { kind: " send " } } as unknown as NoticeOutcome],
      ],
    ];

    for (const [labels, outcomes] of unscorable) {
      expect(refusal(() => scoreNotices(labels, outcomes))).toBeInstanceOf(TypeError);
    }
  });
});
