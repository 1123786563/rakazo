import { expect, it } from "vitest";
import type { GoalScope, GoalSnapshot, GoalSnapshotDecision } from "./revision.js";
import { chooseGoalSnapshot } from "./revision.js";

const activeScope: GoalScope = ["server1", "u1", "s1", "g1"];

interface HeldSnapshot extends GoalSnapshot {
  title: string;
}

function snapshot(scope: GoalScope, revision: string, title = `rev-${revision}`): HeldSnapshot {
  return { scope, revision, title };
}

function applyDecision(
  current: HeldSnapshot | null,
  incoming: HeldSnapshot,
  decision: GoalSnapshotDecision,
): HeldSnapshot | null {
  if (decision === "accept") return incoming;
  if (decision === "clear") return null;
  return current;
}

it("keeps revision 10 after 9, 10, 9 and keeps revisions as strings", () => {
  let held: HeldSnapshot | null = null;
  const decisions: GoalSnapshotDecision[] = [];
  for (const revision of ["9", "10", "9"]) {
    const incoming = snapshot(activeScope, revision);
    const decision = chooseGoalSnapshot(activeScope, held, incoming);
    held = applyDecision(held, incoming, decision);
    decisions.push(decision);
  }
  expect(decisions).toEqual(["accept", "accept", "discard"]);
  expect(held?.revision).toBe("10");
  expect(typeof held?.revision).toBe("string");
  expect(held?.title).toBe("rev-10");
  expect(
    chooseGoalSnapshot(activeScope, snapshot(activeScope, "10"), snapshot(activeScope, "9")),
  ).toBe("discard");
});

it("distinguishes adjacent revisions above 2^53 and keeps the larger", () => {
  const lower = "9007199254740992";
  const higher = "9007199254740993";

  expect(
    chooseGoalSnapshot(activeScope, snapshot(activeScope, lower), snapshot(activeScope, higher)),
  ).toBe("accept");
  expect(
    chooseGoalSnapshot(activeScope, snapshot(activeScope, higher), snapshot(activeScope, lower)),
  ).toBe("discard");

  let held: HeldSnapshot | null = null;
  for (const revision of [lower, higher, lower]) {
    const incoming = snapshot(activeScope, revision);
    held = applyDecision(held, incoming, chooseGoalSnapshot(activeScope, held, incoming));
  }
  expect(held?.revision).toBe(higher);
  expect(
    chooseGoalSnapshot(activeScope, snapshot(activeScope, lower), snapshot(activeScope, lower)),
  ).toBe("discard");
});

it("accepts a valid first snapshot for the active scope up to the 64-bit limit", () => {
  expect(chooseGoalSnapshot(activeScope, null, snapshot(activeScope, "1"))).toBe("accept");
  expect(
    chooseGoalSnapshot(activeScope, undefined, snapshot(activeScope, "9223372036854775807")),
  ).toBe("accept");
  expect(
    chooseGoalSnapshot(
      activeScope,
      snapshot(activeScope, "9223372036854775806"),
      snapshot(activeScope, "9223372036854775807"),
    ),
  ).toBe("accept");
});

it("refuses invalid revisions whether the cache is empty or already holds a newer value", () => {
  const invalid = [
    "",
    "0",
    "00",
    "-1",
    "+9",
    "09",
    "9.0",
    "1e2",
    "0x10",
    " 10",
    "10 ",
    "1_0",
    "abc",
    "NaN",
    "Infinity",
    "１２",
    "١٠",
    "9223372036854775808",
    "99999999999999999999999999",
  ];
  const current = snapshot(activeScope, "5");
  for (const revision of invalid) {
    const incoming = snapshot(activeScope, revision);
    expect(chooseGoalSnapshot(activeScope, null, incoming), revision).toBe("discard");
    expect(chooseGoalSnapshot(activeScope, current, incoming), revision).toBe("discard");
  }
});

it("never lets a higher revision from another server, login, space or goal overwrite the active cache", () => {
  const current = snapshot(activeScope, "9");
  const foreignScopes: GoalScope[] = [
    ["server2", "u1", "s1", "g1"],
    ["server1", "u2", "s1", "g1"],
    ["server1", "u1", "s2", "g1"],
    ["server1", "u1", "s1", "g2"],
  ];
  for (const scope of foreignScopes) {
    for (const revision of ["9", "10", "999999999999999999"]) {
      expect(chooseGoalSnapshot(activeScope, current, snapshot(scope, revision))).toBe("discard");
    }
  }
});

it("clears a held projection once the active scope changes, even at the same revision", () => {
  const held = snapshot(activeScope, "9", "u1 title");
  const otherLogin: GoalScope = ["server1", "u2", "s1", "g1"];

  expect(chooseGoalSnapshot(otherLogin, held, snapshot(activeScope, "9", "u1 old"))).toBe("clear");
  expect(chooseGoalSnapshot(otherLogin, held, snapshot(activeScope, "12", "u1 late"))).toBe(
    "clear",
  );
  expect(chooseGoalSnapshot(otherLogin, held, snapshot(otherLogin, "9", "u2 title"))).toBe(
    "accept",
  );
  expect(chooseGoalSnapshot(otherLogin, held, snapshot(otherLogin, "0", "u2 invalid"))).toBe(
    "clear",
  );

  const fresh = snapshot(otherLogin, "9", "u2 title");
  expect(applyDecision(held, fresh, chooseGoalSnapshot(otherLogin, held, fresh))).toEqual(fresh);
});

it("drops a late in-flight reply released after switching logins and never shows the old title", () => {
  const oldScope: GoalScope = ["server1", "u1", "s1", "g1"];
  const newScope: GoalScope = ["server1", "u2", "s1", "g1"];
  const cached = snapshot(oldScope, "4", "u1 cached title");
  const lateReply = snapshot(oldScope, "5", "u1 late title");

  const decision = chooseGoalSnapshot(newScope, cached, lateReply);
  const after = applyDecision(cached, lateReply, decision);
  expect(after).toBeNull();

  const emptyAfterDiscard = applyDecision(
    null,
    lateReply,
    chooseGoalSnapshot(newScope, null, lateReply),
  );
  expect(emptyAfterDiscard).toBeNull();

  const freshNewScope = snapshot(newScope, "1", "u2 title");
  const accepted = chooseGoalSnapshot(newScope, cached, freshNewScope);
  const shown = applyDecision(cached, freshNewScope, accepted);
  expect(shown?.title).toBe("u2 title");
});

it("treats a corrupt cached revision as unusable instead of blocking a valid in-scope snapshot", () => {
  const corrupt = snapshot(activeScope, "not-a-revision", "corrupt");
  expect(chooseGoalSnapshot(activeScope, corrupt, snapshot(activeScope, "1"))).toBe("accept");
});
