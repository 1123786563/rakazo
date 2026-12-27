// @vitest-environment jsdom

import type { GoalRefreshScope, GoalRefreshTrigger } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { act, createElement, Fragment } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileGoalRefresh, MobileGoalSession, MobileGoalSignal } from "../api/api-live";
import { useGoalSignals, useLiveStream } from "../api/roster-signals";
import { currentMobileGoalSession, useMobileGoalSync } from "./sync";

// The first two groups run the negotiated stream and the policy for real. The wiring group scripts
// both, because what each decides on its own is tested where it lives, and ends with the real
// policy behind the hook.

// Slice B: the wiring between the hook, the live stream and the refresh policy.
// The policy and the server stream are scripted; what each decides on its own is tested where it lives.

const streams = vi.hoisted(
  () =>
    [] as Array<{
      roster: (chatOnly?: boolean) => void;
      goal: ((goal: MobileGoalSignal) => void) | undefined;
      connection: AbortSignal;
    }>,
);
const policy = vi.hoisted(() =>
  vi.fn<
    (
      session: MobileGoalSession,
      appState: string | null,
      signal: MobileGoalSignal | null,
    ) => MobileGoalRefresh
  >(),
);
const routing = vi.hoisted(() => ({ realPolicy: false }));
const selection = vi.hoisted(() => ({
  server: "https://example.test",
  space: "space-1" as string | null,
  generation: 7,
  spaces: new Set<() => void>(),
  sessions: new Set<() => void>(),
}));
const appState = vi.hoisted(() => {
  const state = {
    current: "active",
    listeners: new Set<() => void>(),
    set(next: string) {
      state.current = next;
      for (const listener of state.listeners) listener();
    },
    subscribe(listener: () => void) {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
  };
  return state;
});

const watch = vi.hoisted(() => ({ invalidateWatchChat: vi.fn() }));
vi.mock("../notifications/watch-chat", () => watch);
const computerUpdates = vi.hoisted(() => ({ signalled: vi.fn() }));
vi.mock("../computers/computer-updates", () => ({ computerUpdates }));
const organizations = vi.hoisted(() => ({
  refreshOrganizationReads: vi.fn(),
  refreshOrganizationUnread: vi.fn(),
}));
vi.mock("../spaces/organizations", () => organizations);
vi.mock("../settings/ai-consent", () => ({ promptAiConsent: vi.fn() }));
vi.mock("../api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../notifications/live-notifications", () => ({
  resumeLiveNotifications: vi.fn(async () => undefined),
  stopLiveNotifications: vi.fn(async () => undefined),
}));

// The stand-in for the app's foreground state, which the real module reads from react-native.
// As there, only a real background means the app is off screen.
vi.mock("../platform/app-foreground", async () => {
  const { useSyncExternalStore } = await import("react");
  const foreground = () => appState.current !== "background";
  return {
    useAppForeground: () => useSyncExternalStore(appState.subscribe, foreground),
    currentForeground: foreground,
  };
});

vi.mock("../api/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/api")>()),
  currentApiBase: () => selection.server,
  selectedSpaceId: () => selection.space,
  subscribeSpaceSelection: (listener: () => void) => {
    selection.spaces.add(listener);
    return () => selection.spaces.delete(listener);
  },
}));
vi.mock("../api/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/session")>()),
  currentSessionAccountGeneration: () => selection.generation,
  subscribeSessionGeneration: (listener: () => void) => {
    selection.sessions.add(listener);
    return () => selection.sessions.delete(listener);
  },
}));
vi.mock("../api/api-live", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/api-live")>();
  return {
    ...actual,
    subscribeRosterSignals: (
      roster: (chatOnly?: boolean) => void,
      connection: AbortSignal,
      _change: (kind: string) => void,
      _organizations: () => void,
      goal: (frame: MobileGoalSignal) => void,
    ) =>
      new Promise<void>((resolve) => {
        streams.push({ roster, goal, connection });
        connection.addEventListener("abort", () => resolve());
      }),
    // The wiring group scripts the policy; the last group runs the real one behind the hook.
    syncMobileGoals: (...args: Parameters<typeof actual.syncMobileGoals>) =>
      routing.realPolicy ? actual.syncMobileGoals(...args) : policy(...args),
  };
});

type Read = (scope: GoalRefreshScope, signal: AbortSignal) => Promise<unknown>;
type Clear = (scope: GoalRefreshScope) => void;

const SERVER = "https://example.test";
const SCOPE: GoalRefreshScope = [SERVER, "7", "space-1"];
const OTHER_SCOPE: GoalRefreshScope = [SERVER, "7", "space-2"];
const OPENING: MobileGoalSignal = { type: "goals", opening: true };
const FRAME: MobileGoalSignal = { type: "goals", opening: false };

const live = await vi.importActual<typeof import("../api/api-live")>("../api/api-live");
const subscribe = live.subscribeRosterSignals;
const sync = live.syncMobileGoals;

const miss = FRAME;
const opening = OPENING;

const sse = (events: unknown[]) =>
  events.map((json) => `data: ${JSON.stringify({ json })}\n\n`).join("");

/** One read as the policy hands it out: the controller it aborts and the refresh it returns. */
function reading(
  scope: GoalRefreshScope = SCOPE,
  replaces: GoalRefreshScope | null = scope,
  trigger: GoalRefreshTrigger = "initial",
  done: () => MobileGoalRefresh = () => null,
) {
  const controller = new AbortController();
  const refresh: MobileGoalRefresh = {
    kind: "read",
    scope,
    trigger,
    replaces,
    signal: controller.signal,
    done,
  };
  return { controller, refresh };
}

function GoalSync({ read, clear, enabled }: { read: Read; clear: Clear; enabled?: boolean }) {
  // Without the option the hook decides itself whether it is enabled.
  useMobileGoalSync(enabled === undefined ? { read, clear } : { read, clear, enabled });
  return null;
}
function GoalSignals({
  onSignal,
  enabled = true,
}: {
  onSignal: (goal: MobileGoalSignal) => void;
  enabled?: boolean;
}) {
  useGoalSignals(onSignal, enabled);
  return null;
}
/** Another screen holding the shared stream open. */
function Stream() {
  useLiveStream(true);
  return null;
}

// The transport checks that the server did not change between capturing its context and sending,
// so the wiring's server stand-in has to name the real one while the real transport runs.
const realApi = await vi.importActual<typeof import("../api/api")>("../api/api");

describe("roster signal subscription", () => {
  beforeEach(() => {
    selection.server = realApi.currentApiBase();
  });

  it("asks for goal signals and forwards them with the opening frame of each connection", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(
      async () => new Response(sse([{ type: "goals" }, { type: "goals" }]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onGoalSignal = vi.fn();

    await subscribe(vi.fn(), new AbortController().signal, vi.fn(), vi.fn(), onGoalSignal);
    await subscribe(vi.fn(), new AbortController().signal, vi.fn(), vi.fn(), onGoalSignal);

    const subscriptions = fetchMock.mock.calls.map(([, init]) => init?.body);
    expect(subscriptions).toEqual([
      JSON.stringify({ json: { capabilities: { version: 1, goals: true } } }),
      JSON.stringify({ json: { capabilities: { version: 1, goals: true } } }),
    ]);
    expect(onGoalSignal.mock.calls).toEqual([
      [{ type: "goals", opening: true }],
      [{ type: "goals", opening: false }],
      [{ type: "goals", opening: true }],
      [{ type: "goals", opening: false }],
    ]);
  });

  it("keeps the roster, organizations and Space change signals and skips unknown kinds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            sse([
              { type: "roster", chatOnly: true },
              { type: "organizations" },
              { type: "runs" },
              { type: "goal.started" },
              { type: "roster" },
            ]),
            { status: 200 },
          ),
      ),
    );
    const onSignal = vi.fn();
    const onSpaceChange = vi.fn();
    const onOrganizationsChange = vi.fn();

    await subscribe(onSignal, new AbortController().signal, onSpaceChange, onOrganizationsChange);

    expect(onSignal.mock.calls).toEqual([[true], [false]]);
    expect(onOrganizationsChange).toHaveBeenCalledOnce();
    expect(onSpaceChange.mock.calls).toEqual([["runs"]]);
  });

  it("works without the goal callback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(sse([{ type: "goals" }, { type: "roster" }]))),
    );
    const onSignal = vi.fn();

    await subscribe(onSignal, new AbortController().signal);

    expect(onSignal).toHaveBeenCalledOnce();
  });
});

describe("mobile goal sync", () => {
  type SignedIn = Exclude<MobileGoalSession, null>;
  type Read = Extract<MobileGoalRefresh, { kind: "read" }>;
  let nextServer = 0;
  const scopeOf = (session: SignedIn): GoalRefreshScope => [
    session.server,
    session.login,
    session.space,
  ];
  const readOf = (refresh: MobileGoalRefresh): Read => {
    if (refresh?.kind !== "read")
      throw new Error(`expected a read, got ${JSON.stringify(refresh)}`);
    return refresh;
  };
  /** Signs out, then opens a session no earlier test used and returns its initial read. */
  const open = (appState: string | null = "active") => {
    sync(null, "active", null);
    nextServer += 1;
    const session: SignedIn = {
      server: `https://server-${nextServer}.example`,
      login: "login-a",
      space: "space-a",
    };
    const scope = scopeOf(session);
    const read = readOf(sync(session, appState, null));
    expect(read).toMatchObject({ trigger: "initial", scope, replaces: scope });
    expect(read.signal.aborted).toBe(false);
    return { session, scope, read };
  };

  it("reads once on return after two missed goal signals, and nothing else", () => {
    // The §6 fixture. Push permission is not an input of the sync, so a disabled push changes nothing.
    const { session, scope, read } = open();
    expect(read.done()).toBeNull();

    expect(sync(session, "background", null)).toBeNull();
    expect(sync(session, "background", miss)).toBeNull();
    expect(sync(session, "background", miss)).toBeNull();

    const catchUp = readOf(sync(session, "active", null));
    expect(catchUp).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    expect(sync(session, "active", null)).toBeNull();
    expect(catchUp.done()).toBeNull();
  });

  it("starts no second read for a repeated active state", () => {
    const { session, read } = open();

    expect(sync(session, "active", null)).toBeNull();
    expect(sync(session, "active", null)).toBeNull();
    expect(read.done()).toBeNull();
    expect(sync(session, "active", null)).toBeNull();
  });

  it("reads once for a signal in the foreground", () => {
    const { session, scope, read } = open();
    expect(read.done()).toBeNull();

    const refreshed = readOf(sync(session, "active", miss));
    expect(refreshed).toMatchObject({ trigger: "signal", scope, replaces: null });
    expect(refreshed.done()).toBeNull();
  });

  it("reads again after a signal that arrives during a clean read", () => {
    const { session, scope, read } = open();

    expect(sync(session, "active", miss)).toBeNull();
    const trailing = readOf(read.done());
    expect(trailing).toMatchObject({ trigger: "signal", scope, replaces: null });
    expect(trailing.signal).not.toBe(read.signal);

    expect(trailing.done()).toBeNull();
    expect(read.done()).toBeNull();
  });

  it("ignores signals while the read in flight is already dirty", () => {
    const { session, read } = open();

    expect(sync(session, "active", miss)).toBeNull();
    expect(sync(session, "active", miss)).toBeNull();
    expect(sync(session, "active", opening)).toBeNull();
    const trailing = readOf(read.done());
    expect(trailing).toMatchObject({ trigger: "signal" });

    expect(trailing.done()).toBeNull();
  });

  it("absorbs a connection's opening frame into a fresh read", () => {
    const { session, scope, read } = open();

    expect(sync(session, "active", opening)).toBeNull();
    expect(read.done()).toBeNull();

    expect(sync(session, "background", null)).toBeNull();
    const returned = readOf(sync(session, "active", opening));
    expect(returned).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    expect(returned.done()).toBeNull();
  });

  it("reads on a connection's opening frame while idle and again for the next connection", () => {
    const { session, scope, read } = open();
    expect(read.done()).toBeNull();

    const reconnected = readOf(sync(session, "active", opening));
    expect(reconnected).toMatchObject({ trigger: "reconnect", scope, replaces: null });
    // Only a read begun by an initial or foreground trigger stands for a connection's opening.
    expect(sync(session, "active", opening)).toBeNull();
    const trailing = readOf(reconnected.done());
    expect(trailing).toMatchObject({ trigger: "signal", scope, replaces: null });
    expect(trailing.done()).toBeNull();
  });

  it.each(["server", "login", "space"] as const)(
    "abandons the read when the %s changes and clears its projection first",
    (part) => {
      const { session, scope, read } = open();
      const moved: SignedIn = { ...session, [part]: `other-${part}` };

      const next = readOf(sync(moved, "active", null));
      expect(next).toMatchObject({ trigger: "initial", scope: scopeOf(moved), replaces: scope });
      expect(read.signal.aborted).toBe(true);
      expect(read.done()).toBeNull();
      expect(next.signal.aborted).toBe(false);
      expect(next.done()).toBeNull();
    },
  );

  it("only clears for a Space switch in the background, then reads the new Space on return", () => {
    const { session, scope, read } = open();

    expect(sync(session, "background", null)).toBeNull();
    const moved: SignedIn = { ...session, space: "space-b" };
    expect(sync(moved, "background", null)).toEqual({ kind: "clear", scope });
    expect(read.signal.aborted).toBe(true);
    expect(sync(moved, "background", opening)).toBeNull();
    expect(read.done()).toBeNull();

    const next = readOf(sync(moved, "active", null));
    expect(next).toMatchObject({ trigger: "foreground", scope: scopeOf(moved) });
    expect(next.done()).toBeNull();
  });

  it("reads on return for an identity that first arrives while the app is away", () => {
    // A Space picked while the app is away can be the first call that carries the app state; the
    // state seen for the previous identity says nothing about this one.
    const { session, scope, read } = open();
    const moved: SignedIn = { ...session, space: "space-c" };

    expect(sync(moved, "background", null)).toEqual({ kind: "clear", scope });
    expect(read.signal.aborted).toBe(true);

    const next = readOf(sync(moved, "active", null));
    expect(next).toMatchObject({ trigger: "foreground", scope: scopeOf(moved) });
    expect(next.done()).toBeNull();
  });

  it("lets a read in flight finish when the app leaves, and abandons it only on return", () => {
    const { session, read } = open();

    expect(sync(session, "background", null)).toBeNull();
    expect(read.signal.aborted).toBe(false);

    const next = readOf(sync(session, "active", null));
    expect(next.trigger).toBe("foreground");
    expect(read.signal.aborted).toBe(true);
    expect(next.done()).toBeNull();
  });

  it("starts nothing when the reply to a read left behind arrives", () => {
    // A change asked for one more read before the sign-out; it must not outlive the account.
    const { session, scope, read } = open();

    expect(sync(session, "active", miss)).toBeNull();
    expect(sync(null, "active", null)).toEqual({ kind: "clear", scope });
    expect(read.signal.aborted).toBe(true);
    expect(read.done()).toBeNull();
    expect(sync(null, "active", opening)).toBeNull();
  });

  it("clears on sign-out and ignores the abandoned read", () => {
    const { scope, read } = open();

    expect(sync(null, "active", null)).toEqual({ kind: "clear", scope });
    expect(read.signal.aborted).toBe(true);
    expect(sync(null, "active", miss)).toBeNull();
    expect(sync(null, "background", null)).toBeNull();
    expect(sync(null, "active", null)).toBeNull();
    expect(read.done()).toBeNull();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "agent"],
    ["a number", 7],
    ["an array", []],
    ["an empty server", { server: "", login: "login-a", space: "space-a" }],
    ["an empty login", { server: "https://server.example", login: "", space: "space-a" }],
    ["an empty Space", { server: "https://server.example", login: "login-a", space: "" }],
    ["a missing Space", { server: "https://server.example", login: "login-a" }],
  ] as const)("counts %s as signed out", (_, malformed) => {
    const { scope, read } = open();

    expect(sync(malformed as MobileGoalSession, "active", miss)).toEqual({ kind: "clear", scope });
    expect(read.signal.aborted).toBe(true);
    expect(sync(malformed as MobileGoalSession, "active", miss)).toBeNull();
    expect(read.done()).toBeNull();
  });

  it("treats inactive and unknown app states as foreground", () => {
    const { session, scope, read } = open("inactive");
    expect(sync(session, "inactive", null)).toBeNull();
    expect(read.done()).toBeNull();

    const refreshed = readOf(sync(session, null, miss));
    expect(refreshed).toMatchObject({ trigger: "signal", scope, replaces: null });
    expect(refreshed.done()).toBeNull();

    expect(sync(session, "background", null)).toBeNull();
    const returned = readOf(sync(session, null, null));
    expect(returned).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    expect(returned.done()).toBeNull();
  });

  it("ignores signals that are not goal signals", () => {
    const { session, read } = open();
    expect(read.done()).toBeNull();

    const unreadable: unknown[] = [undefined, "goals", 7, [], {}, { type: "roster" }];
    for (const signal of unreadable)
      expect(sync(session, "active", signal as MobileGoalSignal)).toBeNull();
  });

  it("aborts a read begun before the background and ignores its late reply", () => {
    const { session, scope, read } = open();

    expect(sync(session, "background", null)).toBeNull();
    const returned = readOf(sync(session, "active", null));
    expect(returned).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    expect(read.signal.aborted).toBe(true);
    expect(read.done()).toBeNull();
    expect(returned.done()).toBeNull();
  });

  it("holds no trailing read while backgrounded", () => {
    const { session, scope, read } = open();

    expect(sync(session, "active", miss)).toBeNull();
    expect(sync(session, "background", null)).toBeNull();
    expect(read.done()).toBeNull();

    const returned = readOf(sync(session, "active", null));
    expect(returned).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    expect(returned.done()).toBeNull();
  });

  it("returns one read when the return to the foreground carries a signal", () => {
    const { session, scope, read } = open();
    expect(read.done()).toBeNull();

    expect(sync(session, "background", null)).toBeNull();
    const returned = readOf(sync(session, "active", miss));
    expect(returned).toMatchObject({ trigger: "foreground", scope, replaces: scope });
    const trailing = readOf(returned.done());
    expect(trailing).toMatchObject({ trigger: "signal", replaces: null });
    expect(trailing.done()).toBeNull();

    expect(sync(session, "background", null)).toBeNull();
    const absorbed = readOf(sync(session, "active", opening));
    expect(absorbed).toMatchObject({ trigger: "foreground", scope });
    expect(absorbed.done()).toBeNull();
  });
});

describe("goal signals and sync wiring", () => {
  let root: Root;
  let read: Mock<Read>;
  let clear: Mock<Clear>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    streams.length = 0;
    policy.mockReset();
    policy.mockReturnValue(null);
    appState.current = "active";
    selection.server = SERVER;
    selection.space = "space-1";
    selection.generation = 7;
    selection.spaces.clear();
    selection.sessions.clear();
    read = vi.fn<Read>(async () => undefined);
    clear = vi.fn<Clear>();
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const show = (enabled = true) =>
    act(async () => {
      root.render(createElement(GoalSync, { read, clear, enabled }));
    });
  const announce = (listeners: Set<() => void>) =>
    act(async () => {
      for (const listener of listeners) listener();
    });
  const settle = () =>
    act(async () => {
      await flush();
    });
  const frames = () => policy.mock.calls.filter(([, , signal]) => signal !== null);

  describe("useMobileGoalSync", () => {
    it("asks for the selected Space, server and account when shown in the foreground", async () => {
      await show();
      expect(policy).toHaveBeenCalledTimes(1);
      expect(policy).toHaveBeenCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        null,
      );
      expect(currentMobileGoalSession()).toEqual({
        server: SERVER,
        login: "7",
        space: "space-1",
      });
      expect(read).not.toHaveBeenCalled();
      // A roster frame is not a goal signal.
      await act(async () => streams[0]!.roster(true));
      expect(policy).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
    });

    it("clears what the policy asks for while no Space is selected and reads nothing", async () => {
      selection.space = null;
      policy.mockReturnValue({ kind: "clear", scope: SCOPE });
      await show();
      expect(currentMobileGoalSession()).toBeNull();
      expect(policy).toHaveBeenCalledTimes(1);
      expect(policy).toHaveBeenCalledWith(null, "active", null);
      expect(clear).toHaveBeenCalledExactlyOnceWith(SCOPE);
      expect(read).not.toHaveBeenCalled();
    });

    it("asks again when the app returns to the foreground and reads nothing in the background", async () => {
      await show();
      await act(async () => appState.set("background"));
      expect(policy).toHaveBeenCalledTimes(2);
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "background",
        null,
      );
      expect(read).not.toHaveBeenCalled();
      await act(async () => appState.set("active"));
      expect(policy).toHaveBeenCalledTimes(3);
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        null,
      );
      expect(read).not.toHaveBeenCalled();
    });

    it("keeps one stream and one ask across a repeated active", async () => {
      await show();
      await act(async () => appState.set("active"));
      await act(async () => appState.set("inactive"));
      // A parent rendering again on the AppState change changes nothing either.
      await show();
      expect(streams).toHaveLength(1);
      expect(policy).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        "Space",
        () => {
          selection.space = "space-2";
          return selection.spaces;
        },
        { server: SERVER, login: "7", space: "space-2" },
      ],
      [
        "account",
        () => {
          selection.generation = 8;
          return selection.sessions;
        },
        { server: SERVER, login: "8", space: "space-1" },
      ],
      // The session announces a server change as well, for an account and Space that look alike.
      [
        "server",
        () => {
          selection.server = "https://other.test";
          return selection.sessions;
        },
        { server: "https://other.test", login: "7", space: "space-1" },
      ],
    ] as const)(
      "asks under the new identity when the %s changes",
      async (_what, change, session) => {
        await show();
        await announce(change());
        expect(policy).toHaveBeenCalledTimes(2);
        expect(policy).toHaveBeenLastCalledWith(session, "active", null);
        expect(currentMobileGoalSession()).toEqual(session);
      },
    );

    it("clears the old projection before reading a new identity and drops the old read", async () => {
      const first = reading();
      const firstRead = deferred();
      const secondRead = deferred();
      let second: ReturnType<typeof reading> | undefined;
      policy.mockImplementation((session) => {
        if (session?.space !== "space-2") return first.refresh;
        first.controller.abort();
        second = reading(OTHER_SCOPE, SCOPE);
        return second.refresh;
      });
      read
        .mockImplementationOnce(() => firstRead.promise)
        .mockImplementationOnce(() => secondRead.promise);
      await show();
      expect(clear).toHaveBeenCalledExactlyOnceWith(SCOPE);
      expect(read).toHaveBeenCalledExactlyOnceWith(SCOPE, first.controller.signal);

      selection.space = "space-2";
      await announce(selection.spaces);
      expect(clear.mock.calls[1]).toEqual([SCOPE]);
      expect(read.mock.calls[1]).toEqual([OTHER_SCOPE, second!.controller.signal]);
      expect(clear.mock.invocationCallOrder[1]!).toBeLessThan(read.mock.invocationCallOrder[1]!);

      // The old read settling after its identity was left neither trails nor renders.
      firstRead.resolve();
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(clear).toHaveBeenCalledTimes(2);
    });

    it("clears what a read replaces, waits for it, then performs the trailing read it asks for", async () => {
      const trailingDone = vi.fn<() => MobileGoalRefresh>(() => null);
      const firstDone = vi.fn<() => MobileGoalRefresh>();
      const first = reading(SCOPE, SCOPE, "initial", firstDone);
      const firstRead = deferred();
      const trailing = reading(SCOPE, null, "signal", trailingDone);
      const trailingRead = deferred();
      firstDone.mockReturnValue(trailing.refresh);
      policy.mockReturnValue(first.refresh);
      read
        .mockImplementationOnce(() => firstRead.promise)
        .mockImplementationOnce(() => trailingRead.promise);
      await show();
      expect(clear).toHaveBeenCalledExactlyOnceWith(SCOPE);
      expect(read).toHaveBeenCalledExactlyOnceWith(SCOPE, first.controller.signal);
      expect(clear.mock.invocationCallOrder[0]!).toBeLessThan(read.mock.invocationCallOrder[0]!);
      expect(firstDone).not.toHaveBeenCalled();

      firstRead.resolve();
      await settle();
      expect(firstDone).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith(SCOPE, trailing.controller.signal);
      // A trailing read replaces nothing on screen.
      expect(clear).toHaveBeenCalledTimes(1);

      trailingRead.resolve();
      await settle();
      expect(trailingDone).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("ends a rejected read through done as well", async () => {
      const firstDone = vi.fn<() => MobileGoalRefresh>(() => null);
      const first = reading(SCOPE, SCOPE, "initial", firstDone);
      const failed = deferred();
      policy.mockReturnValue(first.refresh);
      read.mockReturnValue(failed.promise);
      await show();
      failed.reject(new Error("read failed"));
      await settle();
      expect(firstDone).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
    });

    it("performs no trailing read for a read whose signal was aborted", async () => {
      const trailing = reading(SCOPE, null, "signal");
      const first = reading(SCOPE, SCOPE, "initial", () => trailing.refresh);
      const firstRead = deferred();
      policy.mockReturnValue(first.refresh);
      read.mockReturnValue(firstRead.promise);
      await show();
      first.controller.abort();
      firstRead.resolve();
      await settle();
      expect(read).toHaveBeenCalledOnce();
      expect(clear).toHaveBeenCalledTimes(1);
    });

    it("hands each goals frame, with its opening flag, to the policy", async () => {
      await show();
      await act(async () => streams[0]!.goal?.(OPENING));
      expect(frames()).toHaveLength(1);
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        OPENING,
      );
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(frames()).toHaveLength(2);
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        FRAME,
      );
      expect(read).not.toHaveBeenCalled();
    });

    it("delivers no goals frame while the app is in the background", async () => {
      await show();
      const backgrounded = streams[0]!;
      await act(async () => appState.set("background"));
      expect(backgrounded.connection.aborted).toBe(true);
      await act(async () => backgrounded.goal?.(FRAME));
      expect(frames()).toHaveLength(0);
      await act(async () => appState.set("active"));
      await act(async () => streams[1]!.goal?.(FRAME));
      expect(frames()).toEqual([
        [{ server: SERVER, login: "7", space: "space-1" }, "active", FRAME],
      ]);
    });

    it("listens again on return after being enabled while the app was away", async () => {
      await show(false);
      await act(async () => appState.set("background"));
      await show(true);
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "background",
        null,
      );
      expect(streams).toHaveLength(0);
      await act(async () => appState.set("active"));
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(policy).toHaveBeenLastCalledWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        FRAME,
      );
    });

    it("syncs unless it is disabled", async () => {
      await act(async () => {
        root.render(createElement(GoalSync, { read, clear }));
      });
      expect(policy).toHaveBeenCalledExactlyOnceWith(
        { server: SERVER, login: "7", space: "space-1" },
        "active",
        null,
      );
      expect(streams).toHaveLength(1);
    });

    it("asks with no session and holds no stream while disabled", async () => {
      await show(false);
      expect(policy).toHaveBeenCalledTimes(1);
      expect(policy).toHaveBeenCalledWith(null, "active", null);
      expect(read).not.toHaveBeenCalled();
      expect(streams).toHaveLength(0);
      await act(async () => appState.set("background"));
      await act(async () => appState.set("active"));
      expect(policy).toHaveBeenCalledTimes(1);
      expect(streams).toHaveLength(0);
    });

    it("takes no goals frame from a stream another screen holds open while disabled", async () => {
      await act(async () => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(Stream),
            createElement(GoalSync, { read, clear, enabled: false }),
          ),
        );
      });
      expect(streams).toHaveLength(1);
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(frames()).toHaveLength(0);
      expect(policy).toHaveBeenCalledTimes(1);
    });

    it("cancels the read in flight and closes the stream when disabled", async () => {
      const first = reading(SCOPE, SCOPE);
      const firstRead = deferred();
      policy.mockImplementation((session) =>
        session ? first.refresh : { kind: "clear", scope: SCOPE },
      );
      read.mockReturnValue(firstRead.promise);
      await show();
      expect(read).toHaveBeenCalledOnce();

      await show(false);
      expect(policy).toHaveBeenLastCalledWith(null, "active", null);
      expect(clear).toHaveBeenCalledTimes(2);
      expect(clear).toHaveBeenLastCalledWith(SCOPE);
      expect(read).toHaveBeenCalledOnce();
      expect(streams).toHaveLength(1);
      expect(streams[0]!.connection.aborted).toBe(true);
    });

    it("keeps its work across a render that changes the callbacks and uses the latest", async () => {
      policy.mockReturnValueOnce(reading().refresh);
      await show();
      expect(read).toHaveBeenCalledOnce();
      expect(clear).toHaveBeenCalledOnce();
      const nextRead = vi.fn<Read>(async () => undefined);
      const nextClear = vi.fn<Clear>();
      await act(async () => {
        root.render(createElement(GoalSync, { read: nextRead, clear: nextClear }));
      });
      expect(policy).toHaveBeenCalledTimes(1);
      expect(streams).toHaveLength(1);
      expect(read).toHaveBeenCalledOnce();
      expect(clear).toHaveBeenCalledOnce();

      policy.mockReturnValueOnce(reading(SCOPE, SCOPE, "signal").refresh);
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(nextClear).toHaveBeenCalledExactlyOnceWith(SCOPE);
      expect(clear).toHaveBeenCalledOnce();
      expect(nextRead).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
    });

    it("cancels the read in flight when unmounted", async () => {
      const first = reading(SCOPE, SCOPE);
      const firstRead = deferred();
      policy.mockImplementation((session) =>
        session ? first.refresh : { kind: "clear", scope: SCOPE },
      );
      read.mockReturnValue(firstRead.promise);
      await show();
      expect(read).toHaveBeenCalledOnce();

      await act(async () => root.unmount());
      expect(policy).toHaveBeenLastCalledWith(null, "active", null);
      expect(clear).toHaveBeenCalledTimes(2);
      firstRead.resolve();
      await settle();
      expect(read).toHaveBeenCalledOnce();
    });
  });

  describe("with the real policy behind the hook", () => {
    let nextServer = 0;
    const scopeOf = (space: string): GoalRefreshScope => [selection.server, "7", space];

    beforeEach(() => {
      // A server no earlier case used: another identity makes the policy start over.
      nextServer += 1;
      selection.server = `https://real-${nextServer}.test`;
      routing.realPolicy = true;
    });
    afterEach(() => {
      routing.realPolicy = false;
    });

    // Push permission is no input of the sync, so a disabled push changes nothing here.
    it("reads once on return from the background and nothing for a repeated active", async () => {
      await show();
      await settle();
      expect(read).toHaveBeenCalledOnce();
      await act(async () => appState.set("background"));
      expect(read).toHaveBeenCalledOnce();
      // Two goal changes happen while the app is away; its closed stream delivers neither.
      await act(async () => appState.set("active"));
      expect(read).toHaveBeenCalledTimes(2);
      await settle();
      await act(async () => appState.set("active"));
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      // One subscription per stay in the foreground, none for the repeated active.
      expect(streams).toHaveLength(2);
    });

    it("reads on return for a Space picked while away, when both changes arrive together", async () => {
      const shown: string[] = [];
      // What a screen does with a read: it shows the result unless the read was cancelled.
      read.mockImplementation((scope, signal) =>
        Promise.resolve(scope[2]).then((space) => {
          if (!signal.aborted) shown.push(space);
        }),
      );
      await show();
      await settle();
      expect(shown).toEqual(["space-1"]);

      await act(async () => {
        appState.set("background");
        selection.space = "space-2";
        for (const listener of selection.spaces) listener();
      });
      await settle();
      expect(read).toHaveBeenCalledOnce();

      await act(async () => appState.set("active"));
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(shown).toEqual(["space-1", "space-2"]);
      expect(clear).toHaveBeenLastCalledWith(scopeOf("space-2"));
    });

    it("adds no read for the opening frame of the connection a return opens", async () => {
      const first = deferred();
      const second = deferred();
      read.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
      await show();
      await act(async () => appState.set("background"));
      await act(async () => appState.set("active"));
      expect(read).toHaveBeenCalledTimes(2);

      await act(async () => streams[1]!.goal?.(OPENING));
      expect(read).toHaveBeenCalledTimes(2);
      second.resolve();
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("reads once more after a change that arrives during a clean read", async () => {
      const first = deferred();
      read.mockImplementationOnce(() => first.promise);
      await show();
      await act(async () => streams[0]!.goal?.(OPENING));
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(read).toHaveBeenCalledOnce();
      first.resolve();
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("shows nothing of a Space left in the background when its late result arrives", async () => {
      const shown: [string, unknown][] = [];
      const gates = [deferred<unknown>(), deferred<unknown>()];
      let calls = 0;
      // What a screen does with a read: it shows the result unless the read was cancelled.
      read.mockImplementation((scope, signal) =>
        gates[calls++]!.promise.then((goals) => {
          if (!signal.aborted) shown.push([scope[2], goals]);
        }),
      );
      await show();
      await act(async () => appState.set("background"));
      selection.space = "space-2";
      await announce(selection.spaces);
      // The read that opened the session cleared the same projection first.
      expect(clear).toHaveBeenCalledTimes(2);
      expect(clear).toHaveBeenLastCalledWith(scopeOf("space-1"));

      await act(async () => appState.set("active"));
      expect(read).toHaveBeenCalledTimes(2);
      expect(clear).toHaveBeenCalledTimes(3);
      expect(clear).toHaveBeenLastCalledWith(scopeOf("space-2"));

      // The request sent for the first Space comes back now.
      gates[0]!.resolve(["old"]);
      await settle();
      expect(shown).toEqual([]);
      gates[1]!.resolve(["new"]);
      await settle();
      expect(shown).toEqual([["space-2", ["new"]]]);
    });
  });

  describe("useGoalSignals", () => {
    it("forwards each goals frame while enabled and in the foreground", async () => {
      const onSignal = vi.fn();
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal }));
      });
      expect(streams).toHaveLength(1);
      expect(streams[0]!.goal).toBeTypeOf("function");
      await act(async () => streams[0]!.goal?.(OPENING));
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(onSignal.mock.calls).toEqual([[OPENING], [FRAME]]);

      const latest = vi.fn();
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal: latest }));
      });
      expect(streams).toHaveLength(1);
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(latest).toHaveBeenCalledExactlyOnceWith(FRAME);
      expect(onSignal).toHaveBeenCalledTimes(2);
    });

    it("delivers no goals frame from a closed connection", async () => {
      const onSignal = vi.fn();
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal }));
      });
      const closed = streams[0]!;
      await announce(selection.spaces);
      expect(closed.connection.aborted).toBe(true);
      await act(async () => closed.goal?.(FRAME));
      expect(onSignal).not.toHaveBeenCalled();
      await act(async () => streams[1]!.goal?.(FRAME));
      expect(onSignal).toHaveBeenCalledExactlyOnceWith(FRAME);
    });

    it("delivers nothing while the app is away and each frame again once it is back", async () => {
      const onSignal = vi.fn();
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal }));
      });
      const closed = streams[0]!;
      await act(async () => appState.set("background"));
      expect(closed.connection.aborted).toBe(true);
      await act(async () => closed.goal?.(FRAME));
      expect(onSignal).not.toHaveBeenCalled();

      await act(async () => appState.set("active"));
      await act(async () => streams[1]!.goal?.(OPENING));
      await act(async () => streams[1]!.goal?.(FRAME));
      expect(onSignal.mock.calls).toEqual([[OPENING], [FRAME]]);
    });

    it("stays closed while disabled and delivers once enabled", async () => {
      const onSignal = vi.fn();
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal, enabled: false }));
      });
      expect(streams).toHaveLength(0);
      await act(async () => {
        root.render(createElement(GoalSignals, { onSignal, enabled: true }));
      });
      expect(streams).toHaveLength(1);
      await act(async () => streams[0]!.goal?.(FRAME));
      expect(onSignal).toHaveBeenCalledExactlyOnceWith(FRAME);
    });
  });
});
