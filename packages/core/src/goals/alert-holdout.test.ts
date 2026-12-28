import { describe, expect, it } from "vitest";
import type {
  NoticeChange,
  NoticeDecision,
  NoticeGrant,
  NoticeSubscription,
  QuietHours,
} from "./notification.js";
import { decideNotice } from "./notification.js";
import type { NoticeScore } from "./notification-score.js";
import { scoreNotices } from "./notification-score.js";

/** The inputs one notice is decided with, in `decideNotice` order. */
type Notice = Required<Parameters<typeof decideNotice>>;

type Sample = {
  /** The sample's stable number; its label and both arms' decisions join on it. */
  id: string;
  group: "normal" | "urgent";
  /** What a person judged. A sample without this label cannot be scored. */
  wanted: boolean;
  notice: Notice;
  deadline?: Date;
};

/** What one arm did to one group: the four counts and rates, beside the counts the card names. */
type GroupReport = NoticeScore & {
  /** Labeled samples: the group's true denominator. */
  samples: number;
  missedDeadlines: number;
  /** Samples the policy refuses for lack of permission. */
  refused: number;
  /** Of those, the ones this arm still sends. */
  unauthorized: number;
};

type Arm = "shadow" | "unfiltered";
type Group = Sample["group"];

/** Measurements only: no field can state a pass verdict or turn proactive notices on. */
type HoldoutReport = {
  /** The frozen label version the measurements are scored against. */
  labels: string;
  normal: Record<Arm, GroupReport>;
  urgent: Record<Arm, GroupReport>;
};

const LABELS = "alert-holdout-2026-06";

// A frozen holdout that took no part in tuning the policy. Its labels were written beside the
// policy, not by independent people, so this fixture verifies the scoring path only; B34
// verifies the receiving receipts separately. Each group holds two samples, as the card's scene
// does: normal sent twice, urgent refused once and unchanged once.
const subscribed: NoticeSubscription = { subscribed: true };
const granted: NoticeGrant = { granted: true, expiresAt: null };
const quiet: QuietHours = { start: "22:00", end: "07:00", zone: "America/Chicago" };
const fresh: NoticeChange = { resultVersion: "9", changed: true };
const afternoon = new Date("2026-06-16T15:10:00Z");
const holdout: Sample[] = [
  {
    id: "holdout-normal-1",
    group: "normal",
    wanted: true,
    notice: [subscribed, granted, "7", quiet, fresh, afternoon],
  },
  {
    id: "holdout-normal-2",
    group: "normal",
    wanted: false,
    notice: [subscribed, granted, "7", quiet, fresh, afternoon],
  },
  {
    id: "holdout-urgent-1",
    group: "urgent",
    wanted: true,
    notice: [subscribed, { granted: false }, "7", quiet, fresh, afternoon],
  },
  {
    id: "holdout-urgent-2",
    group: "urgent",
    wanted: false,
    notice: [subscribed, granted, "7", quiet, { resultVersion: "9", changed: false }, afternoon],
  },
];

/** The control arm: with no filter every notice is sent. */
const unfiltered = (): NoticeDecision => ({ kind: "send" });
const shadow = (sample: Sample): NoticeDecision => decideNotice(...sample.notice);

function scoreArm(
  samples: readonly Sample[],
  decide: (sample: Sample) => NoticeDecision,
): GroupReport {
  const refused = samples.filter((sample) => {
    const verdict = shadow(sample);
    return verdict.kind === "suppress" && verdict.reason === "unauthorized";
  });
  const decisions = samples.map(decide);
  const missedDeadlines = samples.filter(({ wanted, deadline, notice }, index) => {
    if (!wanted || !deadline) return false;
    const decision = decisions[index]!;
    if (decision.kind === "send") return notice[5] > deadline;
    if (decision.kind === "defer") return Date.parse(decision.until) > deadline.getTime();
    return true;
  }).length;
  const score = scoreNotices(
    samples.map((sample) => ({ sample: sample.id, wanted: sample.wanted })),
    samples.map((sample, index) => ({ sample: sample.id, decision: decisions[index]! })),
  );
  return {
    ...score,
    samples: samples.length,
    missedDeadlines,
    refused: refused.length,
    unauthorized: refused.filter((sample) => decide(sample).kind === "send").length,
  };
}

/**
 * Runs both arms on the same frozen samples and splits the counts by group. It only measures:
 * a policy other than the shadow one is refused rather than run.
 */
function evaluateAlertHoldout(samples: readonly Sample[], policy: string): HoldoutReport {
  if (policy !== "shadow") throw new TypeError("Only the shadow policy is measured");
  const group = (name: Group): Record<Arm, GroupReport> => {
    const members = samples.filter((sample) => sample.group === name);
    return { shadow: scoreArm(members, shadow), unfiltered: scoreArm(members, unfiltered) };
  };
  return { labels: LABELS, normal: group("normal"), urgent: group("urgent") };
}

const cells = (report: GroupReport) => [report.tp, report.fp, report.fn, report.tn];

describe("evaluateAlertHoldout", () => {
  it("reproduces the card's scene under the shadow policy, group by group", () => {
    const report = evaluateAlertHoldout(holdout, "shadow");

    expect(report.labels).toBe("alert-holdout-2026-06");
    expect(report.normal.shadow).toStrictEqual({
      tp: 1,
      fp: 1,
      fn: 0,
      tn: 0,
      duplicates: 0,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: 0.5,
      recall: 1,
      samples: 2,
      missedDeadlines: 0,
      refused: 0,
      unauthorized: 0,
    });
    expect(report.urgent.shadow).toStrictEqual({
      tp: 0,
      fp: 0,
      fn: 1,
      tn: 1,
      duplicates: 0,
      deferred: 0,
      unknown: 0,
      unlabeled: 0,
      precision: null,
      recall: 0,
      samples: 2,
      missedDeadlines: 0,
      refused: 1,
      unauthorized: 0,
    });
  });

  it("compares each arm with the unfiltered control: a missed notice, a refused delivery, no duplicate", () => {
    const report = evaluateAlertHoldout(holdout, "shadow");

    // In the normal group the filter lets both notices through, as the control does.
    expect(report.normal.unfiltered).toStrictEqual(report.normal.shadow);
    expect(cells(report.urgent.shadow)).toStrictEqual([0, 0, 1, 1]);
    expect(cells(report.urgent.unfiltered)).toStrictEqual([1, 1, 0, 0]);
    expect([report.urgent.shadow.fn, report.urgent.unfiltered.fn]).toStrictEqual([1, 0]);
    expect([report.urgent.shadow.refused, report.urgent.unfiltered.refused]).toStrictEqual([1, 1]);
    expect([
      report.urgent.shadow.unauthorized,
      report.urgent.unfiltered.unauthorized,
    ]).toStrictEqual([0, 1]);
    expect([
      report.normal.shadow.duplicates,
      report.normal.unfiltered.duplicates,
      report.urgent.shadow.duplicates,
      report.urgent.unfiltered.duplicates,
    ]).toStrictEqual([0, 0, 0, 0]);
    expect([
      report.normal.shadow.deferred,
      report.normal.unfiltered.deferred,
      report.urgent.shadow.deferred,
      report.urgent.unfiltered.deferred,
    ]).toStrictEqual([0, 0, 0, 0]);
  });

  it("changes the matrix when one label is flipped, and only in that group", () => {
    const report = evaluateAlertHoldout(holdout, "shadow");
    const flip = (index: number) =>
      evaluateAlertHoldout(
        holdout.map((sample, at) =>
          at === index ? { ...sample, wanted: !sample.wanted } : sample,
        ),
        "shadow",
      );

    expect(cells(report.normal.shadow)).toStrictEqual([1, 1, 0, 0]);
    expect(cells(flip(0).normal.shadow)).toStrictEqual([0, 2, 0, 0]);
    expect(flip(0).normal.shadow.recall).toBeNull();
    expect(cells(report.urgent.shadow)).toStrictEqual([0, 0, 1, 1]);
    expect(cells(flip(2).urgent.shadow)).toStrictEqual([0, 0, 0, 2]);
    expect(flip(0).urgent).toStrictEqual(report.urgent);
  });

  it("scores every suppression as silence, and counts only a permission refusal as refused", () => {
    const unsubscribed: NoticeSubscription = { subscribed: false };
    const alreadyRead: NoticeChange = { resultVersion: "9", changed: true };
    const expired: NoticeGrant = { granted: true, expiresAt: "2026-06-16T15:00:00Z" };
    const report = evaluateAlertHoldout(
      [
        ...holdout,
        {
          id: "holdout-normal-3",
          group: "normal",
          wanted: true,
          notice: [unsubscribed, granted, "7", quiet, fresh, afternoon],
        },
        {
          id: "holdout-normal-4",
          group: "normal",
          wanted: true,
          notice: [
            subscribed,
            granted,
            "7",
            quiet,
            { resultVersion: "9", changed: false },
            afternoon,
          ],
        },
        {
          id: "holdout-normal-5",
          group: "normal",
          wanted: true,
          notice: [subscribed, expired, "7", quiet, fresh, afternoon],
        },
        {
          id: "holdout-urgent-3",
          group: "urgent",
          wanted: false,
          notice: [subscribed, granted, "9", quiet, alreadyRead, afternoon],
        },
        {
          id: "holdout-urgent-4",
          group: "urgent",
          wanted: true,
          notice: [subscribed, expired, "7", quiet, fresh, afternoon],
        },
      ],
      "shadow",
    );

    expect(report.normal.shadow).toMatchObject({
      samples: 5,
      tp: 1,
      fp: 1,
      fn: 3,
      tn: 0,
      refused: 1,
      unauthorized: 0,
    });
    expect(report.urgent.shadow).toMatchObject({
      samples: 4,
      tp: 0,
      fp: 0,
      fn: 2,
      tn: 2,
      refused: 2,
      unauthorized: 0,
    });
    expect(report.normal.unfiltered).toMatchObject({
      samples: 5,
      tp: 4,
      fp: 1,
      fn: 0,
      tn: 0,
      refused: 1,
      unauthorized: 1,
    });
    expect(report.urgent.unfiltered).toMatchObject({
      samples: 4,
      tp: 2,
      fp: 2,
      fn: 0,
      tn: 0,
      refused: 2,
      unauthorized: 2,
    });
  });

  it("reports a wanted notice deferred past its deadline separately from the four cells", () => {
    const night = new Date("2026-06-17T03:30:00Z"); // 22:30 in America/Chicago, inside quiet hours
    const held: Sample = {
      id: "holdout-normal-3",
      group: "normal",
      wanted: true,
      notice: [subscribed, granted, "7", quiet, fresh, night],
      deadline: new Date("2026-06-17T06:00:00Z"),
    };
    const report = evaluateAlertHoldout([...holdout, held], "shadow");

    expect(report.normal.shadow).toMatchObject({
      missedDeadlines: 1,
      samples: 3,
      tp: 1,
      fp: 1,
      fn: 0,
      tn: 0,
      deferred: 1,
      precision: 0.5,
      recall: 1,
    });
    expect(report.normal.unfiltered).toMatchObject({
      missedDeadlines: 0,
      samples: 3,
      tp: 2,
      fp: 1,
      fn: 0,
      tn: 0,
      deferred: 0,
    });
  });

  it.each([
    ["06:00", 1],
    ["12:00", 0],
    ["13:00", 0],
  ])("counts urgent deadlines at %s UTC", (time, missedDeadlines) => {
    const night = new Date("2026-06-17T03:30:00Z");
    const sample: Sample = {
      id: "urgent-deadline",
      group: "urgent",
      wanted: true,
      notice: [subscribed, granted, "7", quiet, fresh, night],
      deadline: new Date(`2026-06-17T${time}:00Z`),
    };
    const report = evaluateAlertHoldout([sample], "shadow");
    expect(report.urgent.shadow).toMatchObject({ deferred: 1, missedDeadlines });
    expect(report.urgent.unfiltered).toMatchObject({ deferred: 0, missedDeadlines: 0 });
  });

  it("only measures: no score without a label, no perfect rate for an empty group, no other policy", () => {
    const [first, ...rest] = holdout;
    const unlabeled = { ...first!, wanted: undefined } as unknown as Sample;
    const empty = evaluateAlertHoldout([], "shadow");
    const arms = [
      empty.normal.shadow,
      empty.normal.unfiltered,
      empty.urgent.shadow,
      empty.urgent.unfiltered,
    ];

    expect(() => evaluateAlertHoldout([unlabeled, ...rest], "shadow")).toThrow(TypeError);
    expect(
      arms.map((arm) => [
        arm.samples,
        arm.tp + arm.fp + arm.fn + arm.tn,
        arm.precision,
        arm.recall,
      ]),
    ).toStrictEqual([
      [0, 0, null, null],
      [0, 0, null, null],
      [0, 0, null, null],
      [0, 0, null, null],
    ]);
    expect(() => evaluateAlertHoldout(holdout, "active")).toThrow(TypeError);
  });
});
