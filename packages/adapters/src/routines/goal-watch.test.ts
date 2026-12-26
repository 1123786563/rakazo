import type { WatchBinding } from "@rakazo/contracts";
import { TRANSFERRED_WATCH_ROUTE } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { provisionComputer } from "../computers/computer-lifecycle.js";
import type { WatchObservation, WatchVerdict, WatchVersion } from "./goal-watch.js";
import { judgeRoutineWatch, observeWatch, REBOUND_WATCH_ERROR } from "./goal-watch.js";
import { checkRoutineWatch, tickRoutineWatch } from "./routine-watch.js";
import { TRANSFERRED_WATCH_ERROR, watchRouteKey } from "./routine-watch-binding.js";
import {
  RoutineWatchError,
  RoutineWatchRetry,
  RoutineWatchToolFailure,
} from "./routine-watch-errors.js";
import { readItems } from "./routine-watch-reading.js";

vi.mock("../computers/computer-lifecycle.js", async (original) => ({
  ...(await original()),
  provisionComputer: vi.fn(),
}));

// The routing identity a binding pins, built by the same function the read path uses.
const routeKey = watchRouteKey({
  connectorId: "mcp",
  resourceId: "srv-1",
  connectionId: "conn-1",
  toolName: "inbox_list",
})!;
const otherRouteKey = watchRouteKey({
  connectorId: "mcp",
  resourceId: "srv-2",
  connectionId: "conn-1",
  toolName: "inbox_list",
})!;
const bound: WatchBinding = { routeKey };
const installed: WatchBinding = { installId: "inst-1", installName: "Personal server" };

/** A valid reading under one binding; the digest stands for the canonical summary of what was read. */
const read = (fingerprint: string, binding: WatchBinding = bound): WatchObservation => ({
  fingerprint,
  ...binding,
});

/** Holds the last valid version the way the trigger chain will: only an unavailable check leaves it alone. */
function watchThrough(observations: readonly WatchObservation[]): {
  verdicts: WatchVerdict[];
  lastValidVersion: WatchVersion | null;
} {
  let lastValidVersion: WatchVersion | null = null;
  const verdicts: WatchVerdict[] = [];
  for (const observation of observations) {
    const verdict = observeWatch(lastValidVersion, observation);
    verdicts.push(verdict);
    if (verdict.kind !== "unavailable") lastValidVersion = verdict.version;
  }
  return { verdicts, lastValidVersion };
}

const unchangedReads = (count: number, fingerprint = "h1", binding = bound) =>
  Array.from({ length: count }, () => read(fingerprint, binding));

describe("observeWatch", () => {
  it("offers no candidate for the baseline and 168 identical checks, then one for h2", () => {
    const h1 = read("h1");
    const h2 = read("h2");
    // Only a candidate verdict reaches the watch's recipient boundary: no candidate, no run, no notice.
    const steady = watchThrough([h1, ...unchangedReads(168)]);

    expect(steady.verdicts).toStrictEqual(Array(169).fill({ kind: "unchanged", version: h1 }));
    expect(steady.lastValidVersion).toStrictEqual(h1);

    const changed = watchThrough([h1, ...unchangedReads(168), h2, h2]);
    expect(changed.verdicts[168]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(changed.verdicts[169]).toStrictEqual({ kind: "candidate", version: h2 });
    expect(changed.verdicts[170]).toStrictEqual({ kind: "unchanged", version: h2 });
    expect(changed.verdicts.filter((verdict) => verdict.kind === "candidate")).toHaveLength(1);
    expect(changed.lastValidVersion).toStrictEqual(h2);

    // A reading from the read path also carries its detail and entries; the version keeps only the digest and binding.
    const full = { ...h1, detail: "The watched files changed.", entries: { "a.txt": "1:2" } };
    expect(observeWatch(null, full)).toStrictEqual({ kind: "unchanged", version: h1 });
  });

  it("tells a refusal and an unreadable source apart from content and keeps the last valid version", () => {
    const h1 = read("h1");
    const baseline = watchThrough([h1, ...unchangedReads(82)]);
    expect(baseline.verdicts).toHaveLength(83);

    // The 84th check is refused, then the same value comes back: no check may read as equal or as a change.
    const faulted = watchThrough([
      h1,
      ...unchangedReads(82),
      { fault: "forbidden" },
      { fault: "unreadable" },
      h1,
      h1,
    ]);
    expect(faulted.verdicts[83]).toStrictEqual({ kind: "unavailable", fault: "forbidden" });
    expect(faulted.verdicts[84]).toStrictEqual({ kind: "unavailable", fault: "unreadable" });
    expect(faulted.verdicts[85]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(faulted.verdicts[86]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(faulted.verdicts.some((verdict) => verdict.kind === "candidate")).toBe(false);
    expect(faulted.lastValidVersion).toStrictEqual(h1);

    // The retained h1 is still the baseline a later change is judged against.
    expect(observeWatch(baseline.lastValidVersion, read("h2"))).toStrictEqual({
      kind: "candidate",
      version: read("h2"),
    });
    // A fault before any baseline records nothing; the first reading after it only sets the baseline.
    expect(observeWatch(null, { fault: "forbidden" })).toStrictEqual({
      kind: "unavailable",
      fault: "forbidden",
    });
    expect(observeWatch(null, h1)).toStrictEqual({ kind: "unchanged", version: h1 });
    // A fault beside a changed digest is still a fault: failure is told apart from content first.
    expect(
      observeWatch(baseline.lastValidVersion, {
        ...h1,
        fingerprint: "h2",
        fault: "forbidden",
      } as unknown as WatchObservation),
    ).toStrictEqual({ kind: "unavailable", fault: "forbidden" });
  });

  it("keeps a reading through another binding or a transferred route unavailable until re-authorized", () => {
    const h1: WatchVersion = { fingerprint: "h1", ...bound };
    const moved: WatchVersion = { fingerprint: "h2", routeKey: otherRouteKey };

    // A rebound route neither reads as unchanged nor offers a candidate against the old baseline.
    expect(observeWatch(h1, moved)).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, read("h1", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, read("h1", installed))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    // Once the owner re-authorizes and clears the baseline, the first reading through the new route is a baseline.
    expect(observeWatch(null, moved)).toStrictEqual({ kind: "unchanged", version: moved });
    expect(observeWatch(moved, read("h2", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "unchanged",
      version: read("h2", { routeKey: otherRouteKey }),
    });
    expect(observeWatch(moved, read("h3", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "candidate",
      version: read("h3", { routeKey: otherRouteKey }),
    });

    // An installation keeps its identity when only the display name changes, and a reinstall is another binding.
    const first: WatchVersion = { fingerprint: "h1", ...installed };
    const renamed = read("h1", { installId: "inst-1", installName: "Renamed server" });
    expect(observeWatch(first, renamed)).toStrictEqual({ kind: "unchanged", version: renamed });
    expect(
      observeWatch(first, read("h2", { installId: "inst-2", installName: "Personal server" })),
    ).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });

    // A route transferred to a new owner never reads, with or without a baseline to compare against.
    const transferred = read("h1", { routeKey: TRANSFERRED_WATCH_ROUTE });
    expect(observeWatch(null, transferred)).toStrictEqual({
      kind: "unavailable",
      fault: TRANSFERRED_WATCH_ERROR,
    });
    expect(observeWatch(h1, transferred)).toStrictEqual({
      kind: "unavailable",
      fault: TRANSFERRED_WATCH_ERROR,
    });

    // A watch with no route (files, http) compares digests with no binding; gaining or losing an
    // identity is a different binding either way.
    const unbound: WatchVersion = { fingerprint: "h1" };
    expect(observeWatch(unbound, { fingerprint: "h1" })).toStrictEqual({
      kind: "unchanged",
      version: unbound,
    });
    expect(observeWatch(unbound, { fingerprint: "h2" })).toStrictEqual({
      kind: "candidate",
      version: { fingerprint: "h2" },
    });
    expect(observeWatch(unbound, read("h1", bound))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(unbound, read("h1", installed))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, { fingerprint: "h1" })).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });

    // The tool read path returns a pinned route beside installId: undefined; the version keeps only what is set.
    const toolReading = { ...h1, installId: undefined };
    expect(observeWatch(null, toolReading)).toStrictEqual({ kind: "unchanged", version: h1 });
  });

  it("refuses a version, binding or fault that is not a digest string or a named fault", () => {
    const h1 = read("h1");

    expect(() => observeWatch(null, { fingerprint: "" })).toThrow(TypeError);
    expect(() => observeWatch(null, { fingerprint: 7 } as unknown as WatchObservation)).toThrow(
      TypeError,
    );
    expect(() => observeWatch(null, {} as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, null as unknown as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, [] as unknown as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, { fault: "" })).toThrow(TypeError);
    expect(() => observeWatch(null, { fault: 5 } as unknown as WatchObservation)).toThrow(
      TypeError,
    );
    expect(() =>
      observeWatch(null, { ...h1, fault: undefined } as unknown as WatchObservation),
    ).toThrow(TypeError);
    expect(() =>
      observeWatch({ fingerprint: "h1", routeKey: 7 } as unknown as WatchVersion, h1),
    ).toThrow(TypeError);
    expect(() => observeWatch({ fingerprint: "" } as WatchVersion, h1)).toThrow(TypeError);
    expect(() => observeWatch(undefined as unknown as WatchVersion | null, h1)).toThrow(TypeError);
    expect(() =>
      observeWatch(undefined as unknown as WatchVersion | null, { fault: "forbidden" }),
    ).toThrow(TypeError);
  });
});

describe("judgeRoutineWatch and the wired check path", () => {
  const now = new Date("2026-01-15T09:00:00Z");
  const later = new Date("2026-01-15T09:05:00Z");
  const reading = async () => ({ fingerprint: "h1", detail: null, ...bound });
  const at = (index: number) => new Date(now.getTime() + index * 300_000);
  const httpDeps = (respond: () => Response) =>
    ({
      http: {
        fetch: async () => respond(),
        resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      },
    }) as unknown as Parameters<typeof checkRoutineWatch>[0];
  const routine = {
    id: "watch-routine-1",
    spaceId: "watch-space-1",
    userId: "watch-user-1",
    botId: "watch-bot-1",
    watch: { kind: "http", url: "https://example.com/status", everyMinutes: 5 },
    watchState: null,
  };

  it("records only a baseline and advances the check position for 168 equal readings, then one candidate", async () => {
    const baseline = await judgeRoutineWatch(null, now, undefined, reading);
    expect(baseline.outcome).toMatchObject({
      changed: false,
      state: { outcome: "baseline", checkedAt: now.toISOString(), fingerprint: "h1" },
    });
    let state = { ...baseline.outcome.state, ...bound };
    for (let index = 1; index <= 168; index++) {
      const { outcome } = await judgeRoutineWatch(state, at(index), undefined, reading);
      expect(outcome).toMatchObject({
        changed: false,
        state: { outcome: "unchanged", fingerprint: "h1", checkedAt: at(index).toISOString() },
      });
      state = { ...outcome.state, ...bound };
    }
    const h2 = async () => ({ fingerprint: "h2", detail: null, ...bound });
    const { outcome: changed } = await judgeRoutineWatch(state, at(169), undefined, h2);
    expect(changed).toMatchObject({
      changed: true,
      state: { outcome: "changed", fingerprint: "h2" },
    });
    const { outcome: equal } = await judgeRoutineWatch(
      { ...changed.state, ...bound },
      at(170),
      undefined,
      h2,
    );
    expect(equal).toMatchObject({
      changed: false,
      state: { outcome: "unchanged", fingerprint: "h2" },
    });
  });

  it("applies the routine condition to a changed candidate", async () => {
    const items = (status: string) => async () => readItems([{ id: 1, status }], ["id", "status"]);
    const filter = { where: { status: ["urgent"] } };
    const { outcome: open } = await judgeRoutineWatch(null, now, filter, items("open"));
    const { outcome: matched } = await judgeRoutineWatch(
      open.state,
      later,
      filter,
      items("urgent"),
    );
    expect(matched).toMatchObject({ changed: true, state: { outcome: "changed" } });
    expect(matched.state.fingerprint).toBe((await items("urgent")()).fingerprint);
    const { outcome: closed } = await judgeRoutineWatch(open.state, later, filter, items("closed"));
    expect(closed).toMatchObject({ changed: false, state: { outcome: "unchanged" } });
    expect(closed.state.fingerprint).toBe((await items("closed")()).fingerprint);
    expect(closed.state.detail).toEqual(expect.any(String));
  });

  it("keeps the last valid version across a refused 84th recheck and offers no change on recovery", async () => {
    const baseline = await judgeRoutineWatch(null, now, undefined, reading);
    let state = { ...baseline.outcome.state, ...bound };
    for (let index = 1; index <= 83; index++) {
      const { outcome } = await judgeRoutineWatch(state, at(index), undefined, reading);
      expect(outcome).toMatchObject({ changed: false, state: { outcome: "unchanged" } });
      state = { ...outcome.state, ...bound };
    }
    const refused = new Error("Forbidden");
    const before = { ...state };
    await expect(
      judgeRoutineWatch(state, at(84), undefined, async () => {
        throw refused;
      }),
    ).rejects.toBe(refused);
    expect(state).toStrictEqual(before);
    const { outcome: recovered } = await judgeRoutineWatch(state, at(85), undefined, reading);
    expect(recovered).toMatchObject({
      changed: false,
      state: { outcome: "unchanged", fingerprint: "h1" },
    });
  });

  it("refuses a rebound or transferred reading before comparing it with the baseline", async () => {
    const { outcome } = await judgeRoutineWatch(null, now, undefined, reading);
    const state = { ...outcome.state, ...bound };
    await expect(
      judgeRoutineWatch(state, later, undefined, async () => ({
        ...(await reading()),
        routeKey: otherRouteKey,
      })),
    ).rejects.toThrow(new RoutineWatchToolFailure(REBOUND_WATCH_ERROR));
    await expect(
      judgeRoutineWatch(state, later, undefined, async () => ({
        ...(await reading()),
        routeKey: TRANSFERRED_WATCH_ROUTE,
      })),
    ).rejects.toThrow(new RoutineWatchError(TRANSFERRED_WATCH_ERROR));
  });

  it("checks the real HTTP watch path through observeWatch without a model or a notice", async () => {
    let body = "ready";
    let status = 200;
    const deps = httpDeps(() => new Response(body, { status }));
    const first = await checkRoutineWatch(deps, routine, now);
    expect(first).toMatchObject({
      changed: false,
      state: { outcome: "baseline", fingerprint: expect.any(String), checkedAt: now.toISOString() },
    });
    const steady = await checkRoutineWatch(deps, { ...routine, watchState: first.state }, later);
    expect(steady).toMatchObject({
      changed: false,
      state: { outcome: "unchanged", fingerprint: first.state.fingerprint },
    });
    // A refused check throws its own retry error and leaves the saved state as it was.
    status = 502;
    await expect(
      checkRoutineWatch(deps, { ...routine, watchState: steady.state }, at(2)),
    ).rejects.toBeInstanceOf(RoutineWatchRetry);
    expect(steady.state.fingerprint).toBe(first.state.fingerprint);
    // The same body after the refusal is still not a change.
    status = 200;
    const recovered = await checkRoutineWatch(
      deps,
      { ...routine, watchState: steady.state },
      at(3),
    );
    expect(recovered).toMatchObject({
      changed: false,
      state: { outcome: "unchanged", fingerprint: first.state.fingerprint },
    });
    body = "changed";
    const changed = await checkRoutineWatch(
      deps,
      { ...routine, watchState: recovered.state },
      at(4),
    );
    expect(changed).toMatchObject({ changed: true, state: { outcome: "changed" } });
    expect(changed.state.fingerprint).not.toBe(first.state.fingerprint);
  });

  it("refuses a saved binding the check no longer reads through", async () => {
    const deps = httpDeps(() => new Response("ready", { status: 200 }));
    const boundState = {
      checkedAt: now.toISOString(),
      outcome: "unchanged",
      fingerprint: "h1",
      detail: null,
      routeKey,
    };
    await expect(
      checkRoutineWatch(deps, { ...routine, watchState: boundState }, later),
    ).rejects.toBeInstanceOf(RoutineWatchToolFailure);
  });

  it("uses the injected clock for the check position and the next wake", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const deps = {
      prisma: { routine: { updateMany } },
      jobs: { enqueue: vi.fn(async () => undefined) },
      http: {
        fetch: async () => new Response("ready"),
        resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      },
      now: () => later,
    } as unknown as Parameters<typeof tickRoutineWatch>[0];
    const target = { threadId: "thread-1", botId: "watch-bot-1" };
    const tickRoutine = { ...routine, name: "Status" };
    expect(Date.now()).not.toBe(later.getTime());
    await expect(tickRoutineWatch(deps, tickRoutine, target, now)).resolves.toEqual({ run: false });
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: routine.id, userId: routine.userId, active: true, nextRunAt: now },
      data: {
        nextRunAt: new Date(later.getTime() + 300_000),
        watchState: {
          checkedAt: later.toISOString(),
          fingerprint: expect.any(String),
          outcome: "baseline",
          detail: null,
        },
      },
    });
  });

  it.each([true, false])(
    "keeps a legacy tool baseline when the watch is pinned: %s",
    async (pinned) => {
      const pinWatch = vi.fn(async () => ({ count: 1 }));

      const execute = vi.fn(async function* () {
        yield { type: "result" as const, data: { items: [] } };
      });
      const deps = {
        prisma: {
          routine: { findUnique: async () => ({ id: "tool-watch-1" }), updateMany: pinWatch },
          space: {
            findFirst: vi.fn(async () => null),
            findUniqueOrThrow: async () => ({
              organization: { allowPersonalMcp: true, allowCustomApis: true },
            }),
          },
          connection: { findMany: vi.fn(async () => []) },
          spacePolicy: { findUnique: async () => null },
          spaceSettingOverride: { findUnique: vi.fn(async () => null) },
          actionApprovalRule: { findMany: vi.fn(async () => []) },
          userActionApprovalRule: { findMany: vi.fn(async () => []) },
        },
        connector: {
          discoverTools: vi.fn(async () => [
            {
              name: "read_note",
              readOnly: true,
              description: "Read",
              inputSchema: {},
              route: { connectorId: "installed", resourceId: "original", toolName: "read_note" },
            },
          ]),
          execute,
        },
      } as unknown as Parameters<typeof checkRoutineWatch>[0];
      const toolRoutine = {
        id: "tool-watch-1",
        spaceId: "watch-space-1",
        userId: "watch-user-1",
        botId: "watch-bot-1",
        watch: {
          kind: "tool",
          tool: "read_note",
          args: {},
          ...(pinned ? { installId: "original" } : {}),
        },
        watchState: null,
      };
      const first = await checkRoutineWatch(deps, toolRoutine, now);
      expect(first).toMatchObject({
        changed: false,
        state: { outcome: "baseline", fingerprint: expect.any(String), installId: "original" },
      });
      const { installId: _legacy, ...legacyState } = first.state;
      const again = await checkRoutineWatch(
        deps,
        { ...toolRoutine, watchState: { ...legacyState, outcome: "unchanged" } },
        later,
        later,
      );
      expect(again).toMatchObject({
        changed: false,
        state: {
          outcome: "unchanged",
          fingerprint: first.state.fingerprint,
          installId: "original",
        },
      });
      if (!pinned) {
        expect(pinWatch).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            data: { watch: expect.objectContaining({ installId: "original" }) },
          }),
        );
      }
      await expect(
        checkRoutineWatch(
          deps,
          { ...toolRoutine, watchState: { ...first.state, installId: "different" } },
          later,
        ),
      ).rejects.toBeInstanceOf(RoutineWatchToolFailure);
      expect(execute).toHaveBeenCalledTimes(pinned ? 3 : 2);
    },
  );

  it.each([true, false])(
    "keeps loud baseline and equal delivery correct when Goal bound: %s",
    async (bound) => {
      const createMessage = vi.fn(async () => ({ id: "message-1" }));

      const updateMany = vi.fn(async () => ({ count: 1 }));
      const enqueue = vi.fn(async () => undefined);
      const notify = vi.fn(async () => undefined);
      const tx = {
        thread: {
          update: async () => ({ nextMessageSeq: 1, nextEventSeq: 1, spaceId: routine.spaceId }),
        },
        message: { create: createMessage },
        event: { create: async () => ({ seq: 1 }) },

        $queryRaw: async (sql: TemplateStringsArray, routineId?: string) => {
          if (!sql.join("").includes('FROM "goal_sources"')) return [];
          expect(routineId).toBe(routine.id);
          return [{ bound }];
        },
      };
      const transaction = vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx));
      const deps = {
        prisma: { routine: { updateMany }, $transaction: transaction },
        events: { notify },
        jobs: { enqueue },
        http: {
          fetch: async () => new Response("ready"),
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
        now: () => later,
      } as unknown as Parameters<typeof tickRoutineWatch>[0];
      const tickRoutine = { ...routine, name: "Status", watch: { ...routine.watch, loud: true } };
      const target = { threadId: "thread-1", botId: "watch-bot-1" };
      await expect(tickRoutineWatch(deps, tickRoutine, target, now)).resolves.toEqual({
        run: false,
      });
      const baseline = (
        updateMany.mock.calls[0] as unknown as [{ data: { watchState: unknown } }]
      )[0].data.watchState;
      await expect(
        tickRoutineWatch(deps, { ...tickRoutine, watchState: baseline }, target, later),
      ).resolves.toEqual({ run: false });
      expect(createMessage).toHaveBeenCalledTimes(bound ? 0 : 2);
      expect(notify).toHaveBeenCalledTimes(bound ? 0 : 2);
      if (!bound) {
        expect(createMessage).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            data: expect.objectContaining({
              blocks: [{ kind: "meta", text: "Status routine: watching for changes" }],
            }),
          }),
        );
        expect(createMessage).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            data: expect.objectContaining({
              blocks: [{ kind: "meta", text: "Status routine: no changes" }],
            }),
          }),
        );
      }
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: "routine.wakeup",
          payload: {
            routineId: routine.id,
            scheduledFor: new Date(later.getTime() + 300_000).toISOString(),
          },
        }),
      );
    },
  );

  it.each([
    { watch: routine.watch, stdout: "" },
    { watch: { kind: "files", paths: ["inbox"] }, stdout: "inbox/note.txt\t3\t1.25\n" },
    { watch: { kind: "command", command: "ls inbox" }, stdout: "note.txt\n" },
  ])("rebaselines an ordinary legacy state for $watch.kind", async ({ watch, stdout }) => {
    const computer = {
      id: "computer-1",
      botId: routine.botId,
      providerRef: "watch-test-computer",
      scope: "team",
      kind: "vm",
    } as const;
    vi.mocked(provisionComputer).mockResolvedValueOnce(computer);
    const deps = {
      ...httpDeps(() => new Response("ready")),
      prisma: { bot: { findUnique: async () => ({ id: routine.botId, computer }) } },
      jobs: { enqueue: async () => undefined },
      sandbox: {
        describe: () => ({ capabilities: { graphical: true } }),
        execute: async function* () {
          yield { type: "stdout", data: stdout };
          yield { type: "exit", code: 0 };
        },
      },
    } as unknown as Parameters<typeof checkRoutineWatch>[0];
    await expect(
      checkRoutineWatch(
        deps,
        {
          ...routine,
          watch,
          watchState: { fingerprint: "old" },
        },
        later,
      ),
    ).resolves.toMatchObject({
      changed: false,
      state: { outcome: "baseline", fingerprint: expect.any(String) },
    });
  });
});
