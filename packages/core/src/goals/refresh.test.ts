import { describe, expect, it } from "vitest";
import type {
  GoalRefreshAction,
  GoalRefreshEvent,
  GoalRefreshFlight,
  GoalRefreshScope,
  GoalRefreshTrigger,
} from "./refresh.js";
import { refreshAfterSignal } from "./refresh.js";
import type { GoalScope, GoalSnapshot } from "./revision.js";
import { chooseGoalSnapshot } from "./revision.js";

interface HeldSnapshot extends GoalSnapshot {
  title: string;
}

const u1: GoalRefreshScope = ["server1", "u1", "s1"];
const u2: GoalRefreshScope = ["server1", "u2", "s1"];
const s2: GoalRefreshScope = ["server1", "u1", "s2"];
const otherServer: GoalRefreshScope = ["server2", "u1", "s1"];
const triggers: readonly GoalRefreshTrigger[] = [
  "initial",
  "signal",
  "reconnect",
  "focus",
  "foreground",
];

const trigger = (kind: GoalRefreshTrigger, scope: GoalRefreshScope = u1): GoalRefreshEvent => ({
  kind,
  scope,
});
const reply = (scope: GoalRefreshScope = u1): GoalRefreshEvent => ({ kind: "reply", scope });
const flight = (scope: GoalRefreshScope = u1, dirty = false): GoalRefreshFlight => ({
  scope,
  dirty,
});
const sameScope = (a: GoalRefreshScope, b: GoalRefreshScope) =>
  a.length === b.length && a.every((part, index) => part === b[index]);

/** A caller holding one login's flight, request log and latest admitted snapshot. */
function createClient(initial: GoalRefreshScope) {
  let active = initial;
  let state: GoalRefreshFlight = null;
  let cached: HeldSnapshot | null = null;
  const reads: GoalRefreshScope[] = [];
  const actions: GoalRefreshAction[] = [];
  const goalScope = (scope: GoalRefreshScope): GoalScope => [...scope, "g1"];

  return {
    reads,
    actions,
    get active() {
      return active;
    },
    get state() {
      return state;
    },
    get cached() {
      return cached;
    },
    switchTo(scope: GoalRefreshScope) {
      active = scope;
    },
    send(event: GoalRefreshEvent): GoalRefreshAction {
      const action = refreshAfterSignal(active, event, state);
      actions.push(action);
      if (event.kind === "reply" && state && sameScope(state.scope, event.scope)) state = null;
      if (action === "read") {
        reads.push(active);
        state = flight(active);
      } else if (action === "markDirty") {
        state = state ? { ...state, dirty: true } : flight(active, true);
      }
      return action;
    },
    admit(scope: GoalRefreshScope, revision: string, title: string) {
      const snapshot: HeldSnapshot = { scope: goalScope(scope), revision, title };
      const decision = chooseGoalSnapshot(goalScope(active), cached, snapshot);
      if (decision === "accept") cached = snapshot;
      else if (decision === "clear") cached = null;
      return decision;
    },
  };
}

describe("refreshing goals after a signal", () => {
  it("routes first read, signal, reconnect, focus and foreground through the same policy", () => {
    for (const kind of triggers) {
      expect(refreshAfterSignal(u1, trigger(kind), null), kind).toBe("read");
      expect(refreshAfterSignal(u1, trigger(kind), flight(u2)), kind).toBe("read");
      expect(refreshAfterSignal(u1, trigger(kind), flight(u1, false)), kind).toBe("markDirty");
      expect(refreshAfterSignal(u1, trigger(kind), flight(u1, true)), kind).toBe("ignore");
      expect(refreshAfterSignal(u1, trigger(kind, u2), null), kind).toBe("ignore");
      expect(refreshAfterSignal(u1, trigger(kind, u2), flight(u1, false)), kind).toBe("ignore");
    }
  });

  it("coalesces three signals during one read into a single trailing refresh", () => {
    const client = createClient(u1);
    expect(client.send(trigger("initial"))).toBe("read");
    expect(client.send(trigger("signal"))).toBe("markDirty");
    expect(client.send(trigger("signal"))).toBe("ignore");
    expect(client.send(trigger("signal"))).toBe("ignore");
    expect(client.state).toEqual(flight(u1, true));
    expect(client.reads).toEqual([u1]);

    expect(client.send(reply(u1))).toBe("read");
    expect(client.reads).toEqual([u1, u1]);
    expect(client.state).toEqual(flight(u1, false));
    expect(client.send(reply(u1))).toBe("ignore");
    expect(client.reads).toEqual([u1, u1]);
    expect(client.actions).toEqual(["read", "markDirty", "ignore", "ignore", "read", "ignore"]);
  });

  it("keeps one dirty bit in flight and reads once when the read ends", () => {
    expect(refreshAfterSignal(u1, reply(u1), flight(u1, false))).toBe("ignore");
    expect(refreshAfterSignal(u1, reply(u1), null)).toBe("ignore");
    expect(refreshAfterSignal(u1, reply(u1), flight(u1, true))).toBe("read");
    expect(refreshAfterSignal(u1, trigger("signal"), flight(u1, false))).toBe("markDirty");
    for (let i = 0; i < 5; i++) {
      expect(refreshAfterSignal(u1, trigger("signal"), flight(u1, true))).toBe("ignore");
      expect(refreshAfterSignal(u1, trigger("focus"), flight(u1, true))).toBe("ignore");
    }
    // Once the trailing read has run there is nothing pending until a new trigger or reply.
    expect(refreshAfterSignal(u1, reply(u1), flight(u1, false))).toBe("ignore");
  });

  it("does not poll during an idle hour", () => {
    const client = createClient(u1);
    expect(client.send(trigger("initial"))).toBe("read");
    expect(client.send(reply(u1))).toBe("ignore");
    expect(client.send(trigger("signal"))).toBe("read");
    expect(client.send(trigger("signal"))).toBe("markDirty");

    const idleKinds = ["tick", "poll", "timer", "idle", "interval", "timeout", "visibility"];
    for (let second = 0; second < 3600; second++) {
      const event = { kind: idleKinds[second % idleKinds.length], scope: u1, idleSeconds: second };
      const tick = event as unknown as GoalRefreshEvent;
      // Idle with no read in flight, with a clean read and with a dirty one: time alone reads nothing.
      expect(refreshAfterSignal(u1, tick, null)).toBe("ignore");
      expect(refreshAfterSignal(u1, tick, flight(u1))).toBe("ignore");
      expect(refreshAfterSignal(u1, tick, client.state)).toBe("ignore");
    }
    expect(client.reads).toEqual([u1, u1]);
    expect(client.state).toEqual(flight(u1, true));
    const quiet = createClient(otherServer);
    expect(quiet.reads).toEqual([]);
    expect(quiet.actions).toEqual([]);
  });

  it("ignores triggers and replies for another server, login or space", () => {
    const foreign = [u2, s2, otherServer];
    for (const scope of foreign) {
      expect(refreshAfterSignal(u1, trigger("signal", scope), null)).toBe("ignore");
      expect(refreshAfterSignal(u1, trigger("reconnect", scope), flight(u1, false))).toBe("ignore");
      expect(refreshAfterSignal(u1, reply(scope), flight(u1, true))).toBe("ignore");
    }
    const client = createClient(u1);
    client.send(trigger("initial"));
    client.send(trigger("signal"));
    for (const scope of foreign) {
      expect(client.send(trigger("signal", scope))).toBe("ignore");
      expect(client.send(reply(scope))).toBe("ignore");
    }
    expect(client.state).toEqual(flight(u1, true));
    expect(client.send(reply(u1))).toBe("read");
  });

  it("drops a late reply from a previous login after the new login has read", () => {
    const client = createClient(u1);
    expect(client.send(trigger("initial"))).toBe("read");
    expect(client.reads).toEqual([u1]);

    client.switchTo(u2);
    expect(client.send(trigger("initial", u2))).toBe("read");
    expect(client.reads).toEqual([u1, u2]);
    expect(client.admit(u2, "1", "u2 title")).toBe("accept");

    expect(client.send(reply(u1))).toBe("ignore");
    expect(client.admit(u1, "9", "u1 late title")).toBe("discard");
    expect(client.cached?.scope).toEqual(["server1", "u2", "s1", "g1"]);
    expect(client.cached?.title).toBe("u2 title");

    expect(client.send(reply(u2))).toBe("ignore");
    for (let i = 0; i < 3; i++) expect(client.send(trigger("signal", u1))).toBe("ignore");
    expect(client.reads).toEqual([u1, u2]);
    expect(client.actions.slice(-5)).toEqual(["ignore", "ignore", "ignore", "ignore", "ignore"]);
  });

  it("never carries a previous login's pending re-read into the current login", () => {
    const client = createClient(u2);
    expect(refreshAfterSignal(u2, trigger("signal", u2), flight(u1, true))).toBe("read");
    expect(client.send(trigger("signal", u2))).toBe("read");
    expect(client.send(reply(u2))).toBe("ignore");
    expect(client.send(reply(u1))).toBe("ignore");
    expect(client.reads).toEqual([u2]);
    expect(client.state).toBeNull();
  });

  it("ignores malformed events and scopes instead of guessing", () => {
    expect(refreshAfterSignal(u1, { kind: "reply" } as unknown as GoalRefreshEvent, null)).toBe(
      "ignore",
    );
    expect(refreshAfterSignal(null as unknown as GoalRefreshScope, trigger("signal"), null)).toBe(
      "ignore",
    );
    const badEvents: unknown[] = [
      null,
      undefined,
      "signal",
      {},
      { kind: "signal" },
      { kind: "signal", scope: null },
      { kind: "signal", scope: "server1" },
      { kind: "signal", scope: ["server1", "u1"] },
      { kind: "signal", scope: ["server1", "u1", "s1", "g1"] },
      { kind: "signal", scope: ["server1", "", "s1"] },
      { kind: "signal", scope: ["server1", 1, "s1"] },
      { kind: "SIGNAL", scope: u1 },
      { kind: "Signal", scope: u1 },
    ];
    for (const event of badEvents) {
      expect(refreshAfterSignal(u1, event as GoalRefreshEvent, null), String(event)).toBe("ignore");
      expect(
        refreshAfterSignal(u1, event as GoalRefreshEvent, flight(u1, false)),
        String(event),
      ).toBe("ignore");
    }
    const saved = { scope: ["server1", "u1"], dirty: false } as unknown as GoalRefreshFlight;
    expect(refreshAfterSignal(u1, trigger("signal"), saved)).toBe("read");
    expect(
      refreshAfterSignal(u1, trigger("signal"), "in flight" as unknown as GoalRefreshFlight),
    ).toBe("read");
  });

  it("does not read for a reply that matches no current flight", () => {
    expect(refreshAfterSignal(u1, reply(u1), null)).toBe("ignore");
    expect(refreshAfterSignal(u1, reply(u1), flight(u2, true))).toBe("ignore");
    expect(refreshAfterSignal(u1, reply(u2), flight(u1, true))).toBe("ignore");
  });
});
