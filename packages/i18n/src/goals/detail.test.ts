import { i18n } from "@lingui/core";
import type { GoalWait } from "@rakazo/contracts";
import { beforeAll, expect, it } from "vitest";
import { goalApprovalPresentation } from "./detail.js";

beforeAll(() => {
  i18n.load("en", {});
  i18n.activate("en");
});

const preview = {
  destination: { id: "hidden-group", label: "Travel team" },
  impact: {
    kind: "recipients",
    recipients: [
      { id: "hidden-a", label: "Alex" },
      { id: "hidden-b", label: "Robin" },
    ],
  },
  artifact: { name: "Quote", version: 3 },
  amount: { micros: "9007199254740993123456", currency: "USD" },
  expiresAt: "2099-01-01T00:00:00Z",
  reversible: false,
};
const wait = {
  kind: "approval",
  actionId: "action",
  runId: "run",
  messageId: "message",
  approvalVersion: "1",
  previewDigest: "ap1:digest",
  expiresAt: "2099-01-01T00:00:00.000Z",
  preview: JSON.stringify(preview),
} satisfies Extract<GoalWait, { kind: "approval" }>;

function goalApprovalText(card: typeof wait) {
  return goalApprovalPresentation(card)?.text ?? null;
}

it("shows the frozen names, version and exact price without the raw identity keys", () => {
  const shown = goalApprovalText(wait);
  for (const value of [
    "Travel team",
    "Alex",
    "Robin",
    "Quote",
    "3",
    "9007199254740993.123456",
    "USD",
    "2099",
  ])
    expect(shown).toContain(value);
  expect(shown).not.toContain("hidden-");
  const changed = { ...preview, reversible: true, amount: { micros: "1", currency: "GBP" } };
  expect(goalApprovalText({ ...wait, preview: JSON.stringify(changed) })).toContain("0.000001 GBP");
  expect(
    goalApprovalText({ ...wait, preview: JSON.stringify({ ...preview, reversible: true }) }),
  ).not.toEqual(shown);
});
it("withholds ambiguous or incomplete approvals instead of showing internal data", () => {
  const recipient = preview.impact.recipients[0];
  for (const item of [
    { ...preview, expiresAt: "2098-01-01T00:00:00Z" },
    { ...preview, impact: { kind: "destination", label: "Changed group" } },
    { ...preview, impact: { kind: "recipients", recipients: [recipient, recipient] } },
    { ...preview, amount: { micros: "10" } },
    { ...preview, otherTarget: "hidden-extra" },
  ])
    expect(goalApprovalText({ ...wait, preview: JSON.stringify(item) })).toBeNull();
  const anonymous = goalApprovalPresentation({
    ...wait,
    preview: JSON.stringify({ ...preview, destination: { id: "private-id", label: "private-id" } }),
  });
  expect(anonymous?.denyOnly).toBe(true);
  expect(anonymous?.text).not.toContain("private-id");
  expect(goalApprovalText({ ...wait, preview: "Travel team" })).toBeNull();
  expect(goalApprovalText({ ...wait, preview: "{not complete" })).toBeNull();
  expect(
    goalApprovalText({ ...wait, preview: "Review the quote", previewDigest: "prior-digest" }),
  ).toBe("Review the quote");
});

it.each(["\u200b", "\u200bhidden-group", "hidden-\u2060group", "\u200d\ufe0f", "\u2800"])(
  "keeps a visually empty or disguised raw name out of the approval: %s",
  (label) => {
    const card = { ...preview, destination: { ...preview.destination, label } };
    const shown = goalApprovalPresentation({ ...wait, preview: JSON.stringify(card) });
    expect(shown?.denyOnly).toBe(true);
    expect(shown?.text).not.toContain(label);
  },
);
it("keeps names of recipients and files from obscuring the frozen terms", () => {
  const recipient = { id: "hidden-a", label: "Alex (hid\u200bden-group)" };
  const card = { ...preview, impact: { kind: "recipients", recipients: [recipient] } };
  for (const item of [
    card,
    { ...preview, artifact: { ...preview.artifact, name: "Quote\u2028Additional fee" } },
    { ...preview, artifact: { ...preview.artifact, name: "Quote\u202e123" } },
  ]) {
    const shown = goalApprovalPresentation({ ...wait, preview: JSON.stringify(item) });
    expect(shown?.denyOnly).toBe(true);
    expect(shown?.text).not.toContain(item === card ? recipient.label : item.artifact.name);
    expect(shown?.text).toContain("9007199254740993.123456 USD");
  }
});
it("preserves human names that need joined characters", () => {
  const label = "Designers 👩‍💻";
  const card = { ...preview, destination: { ...preview.destination, label } };
  const shown = goalApprovalPresentation({ ...wait, preview: JSON.stringify(card) });
  expect(shown?.text).toContain(label);
  expect(shown?.denyOnly).toBe(false);
});
