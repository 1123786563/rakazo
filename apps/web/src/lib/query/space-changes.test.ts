import type { GoalRefreshScope, GoalRefreshTrigger } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import type { QueryKey } from "@tanstack/react-query";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

vi.mock("./query", () => ({ queryClient: new QueryClient() }));

import {
  applyGoalSignal,
  isReadChangeKind,
  refreshOnboardingChecklist,
  spaceChanged,
} from "./space-changes";

const key = (...procedure: string[]) => [
  ["user:user-1", "space:space-1", ...procedure],
  { type: "query" },
];

it("refreshes only an open inventory when its counts change", async () => {
  const client = new QueryClient();
  const queryKey = key("organizations", "integrations");
  client.setQueryData(queryKey, []);
  const observer = new QueryObserver(client, {
    queryKey,
    staleTime: Infinity,
    queryFn: async () => [{ name: "Slack" }],
  });
  const unsubscribe = observer.subscribe(() => {});
  const billing = key("billing", "status");
  client.setQueryData(billing, {});
  await spaceChanged("integrationInventory", client);
  expect(client.getQueryState(billing)?.isInvalidated).toBe(false);
  expect(observer.getCurrentResult().data).toEqual([{ name: "Slack" }]);
  unsubscribe();
  client.clear();
});

it("marks only the reads a change kind covers as stale", async () => {
  const client = new QueryClient();
  const keys = {
    runs: key("runs", "list"),
    history: key("routines", "history"),
    usage: key("usage", "breakdown"),
    generation: key("botAvatars", "generation"),
    routines: key("routines", "list"),
    routineMentions: key("routines", "listForMentions"),
    bots: key("bots", "list"),
  };
  for (const queryKey of Object.values(keys)) client.setQueryData(queryKey, []);
  const invalidated = () =>
    Object.entries(keys)
      .filter(([, queryKey]) => client.getQueryState(queryKey)?.isInvalidated)
      .map(([name]) => name);

  await spaceChanged("runs", client);
  expect(invalidated()).toEqual(["runs", "history", "usage"]);
  await spaceChanged("routines", client);
  expect(invalidated()).toEqual(["runs", "history", "usage", "routines", "routineMentions"]);
  await spaceChanged("capabilities", client);
  expect(invalidated()).toEqual([
    "runs",
    "history",
    "usage",
    "generation",
    "routines",
    "routineMentions",
  ]);
});

it("marks applied main-role reads stale after a preferences signal, but not scoped ones", async () => {
  const client = new QueryClient();
  const role = (input: Record<string, unknown>) => [
    ["user:user-1", "space:space-1", "models", "role"],
    { type: "query", input },
  ];
  const applied = role({ role: "main", expectedUserId: "user-1" });
  const scoped = role({ role: "main", expectedUserId: "user-1", scope: "account" });
  const bots = key("bots", "list");
  const generation = key("botAvatars", "generation");
  for (const queryKey of [applied, scoped, bots, generation]) client.setQueryData(queryKey, {});

  await spaceChanged("preferences", client);

  expect(client.getQueryState(applied)?.isInvalidated).toBe(true);
  expect(client.getQueryState(generation)?.isInvalidated).toBe(true);
  expect(client.getQueryState(scoped)?.isInvalidated).toBe(false);
  expect(client.getQueryState(bots)?.isInvalidated).toBe(false);
});

it("marks the MCP server list and Space access stale after a capabilities signal", async () => {
  const client = new QueryClient();
  const servers = key("mcp", "servers", "list");
  const access = key("mcp", "servers", "spaceAccess");
  client.setQueryData(access, {});
  const tools = key("mcp", "servers", "tools");
  client.setQueryData(servers, []);
  client.setQueryData(tools, []);

  await spaceChanged("capabilities", client);

  expect(client.getQueryState(servers)?.isInvalidated).toBe(true);
  expect(client.getQueryState(access)?.isInvalidated).toBe(true);
  expect(client.getQueryState(tools)?.isInvalidated).toBe(false);
});

it("marks the vault and the credential provider reads stale after a vault signal", async () => {
  const client = new QueryClient();
  const vault = key("vault", "list");
  const providers = [["user:user-1", "space:space-1"], {}, "credential-providers", "status"];
  const bots = key("bots", "list");
  for (const queryKey of [vault, providers, bots]) client.setQueryData(queryKey, []);

  await spaceChanged("vault", client);

  expect(client.getQueryState(vault)?.isInvalidated).toBe(true);
  expect(client.getQueryState(providers)?.isInvalidated).toBe(true);
  expect(client.getQueryState(bots)?.isInvalidated).toBe(false);
});

it("invalidates memory settings, notes, budgets and suggestions after a memory change", async () => {
  const client = new QueryClient();
  const reads = [
    key("memory", "providerConfig"),
    key("memory", "list"),
    key("memory", "budget"),
    key("memory", "suggestions"),
  ];
  const unrelated = key("bots", "list");
  for (const queryKey of [...reads, unrelated]) client.setQueryData(queryKey, []);

  await spaceChanged("memory", client);

  expect(reads.every((queryKey) => client.getQueryState(queryKey)?.isInvalidated)).toBe(true);
  expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
});

it("knows which frames are read changes", () => {
  expect(isReadChangeKind("runs")).toBe(true);
  expect(isReadChangeKind("routines")).toBe(true);
  expect(isReadChangeKind("computerUpdates")).toBe(false);
  expect(isReadChangeKind("toString")).toBe(false);
});

it("re-reads a completed run when its signal arrives during the first Activity read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(["completed"]);
  const queryKey = key("runs", "list");
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const changed = spaceChanged("runs", client);
    first.resolve(["running"]);
    await changed;
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual(["completed"]));
  } finally {
    stop();
    client.clear();
  }
});

it("lets a Space policy read in flight finish, then reads the policy again", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<{ model: null }>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue({ model: "locked" });
  const queryKey = key("spacePolicy", "get");
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const signal = read.mock.calls[0]?.[0]?.signal as AbortSignal;
    const changed = spaceChanged("capabilities", client);
    first.resolve({ model: null });
    await changed;
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual({ model: "locked" }));
    expect(signal.aborted).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    client.clear();
  }
});

it("keeps a saved page edit when cancelling an older read and the refresh fails", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<{ title: string }>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockRejectedValue(new Error("offline"));
  const queryKey = key("pages", "get");
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: read,
    initialData: { title: "Before" },
  });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    client.setQueriesData({ queryKey }, { title: "Saved edit" });
    const changed = spaceChanged("pages", client);
    first.resolve({ title: "Before" });
    await changed;
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(client.getQueryData(queryKey)).toEqual({ title: "Saved edit" });
  } finally {
    stop();
    client.clear();
  }
});

it("does not cancel an unobserved routine read owned by chat synchronization", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = client.fetchQuery({
    queryKey: key("routines", "list"),
    queryFn: () => first.promise,
  });
  const result = read.then(
    (data) => ({ data }),
    (error: unknown) => ({ error }),
  );
  await spaceChanged("routines", client);
  first.resolve(["updated routine"]);
  expect(await result).toEqual({ data: ["updated routine"] });
  client.clear();
});

it("invalidates an incomplete onboarding checklist on app, capability, and roster changes only", async () => {
  const client = new QueryClient();
  const incomplete = key("onboarding", "checklist");
  client.setQueryData(incomplete, {
    eligible: true,
    creditsEnabled: false,
    totalRewardCents: 0,
    earnedRewardCents: 0,
    steps: [
      { id: "first_message", completed: true, rewardCents: 0 },
      { id: "connect_app", completed: false, rewardCents: 0 },
    ],
  });

  await spaceChanged("capabilities", client);
  expect(client.getQueryState(incomplete)?.isInvalidated).toBe(true);

  client.setQueryData(incomplete, {
    eligible: true,
    creditsEnabled: false,
    totalRewardCents: 0,
    earnedRewardCents: 0,
    steps: [
      { id: "first_message", completed: true, rewardCents: 0 },
      { id: "connect_app", completed: true, rewardCents: 0 },
    ],
  });
  await spaceChanged("integrations", client);
  await refreshOnboardingChecklist(client);
  expect(client.getQueryState(incomplete)?.isInvalidated).toBe(false);
});

it("lets an in-flight onboarding checklist read finish without aborting on rapid signals", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const incomplete = {
    eligible: true,
    creditsEnabled: false,
    totalRewardCents: 0,
    earnedRewardCents: 0,
    steps: [{ id: "connect_app", completed: false, rewardCents: 0 }],
  };
  const complete = {
    ...incomplete,
    steps: [{ id: "connect_app", completed: true, rewardCents: 0 }],
  };
  const first = deferred<typeof incomplete>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(complete);
  const queryKey = key("onboarding", "checklist");
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const signal = read.mock.calls[0]?.[0]?.signal as AbortSignal;
    const changed = spaceChanged("runs", client);
    first.resolve(incomplete);
    await changed;
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual(complete));
    expect(signal.aborted).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    client.clear();
  }
});

/** A goal read's query key: the identity it belongs to, the procedure and its input. */
function goalKey(login: string, space: string, procedure: string, input?: Record<string, unknown>) {
  return [
    [`user:${login}`, `space:${space}`, "goals", procedure],
    input ? { type: "query", input } : { type: "query" },
  ];
}

const scope: GoalRefreshScope = ["server1", "u1", "s1"];
const listKey = goalKey("u1", "s1", "list");
const openKey = goalKey("u1", "s1", "get", { goalId: "g1" });

/** Another read of the same identity in the same Space. */
const sameScopeKey = (procedure: string[]): QueryKey => [
  ["user:u1", "space:s1", ...procedure],
  { type: "query" },
];

/** A read on screen: an observer that counts every read of `queryKey` and answers with `data`. */
function showing(client: QueryClient, queryKey: QueryKey, data: unknown) {
  const read = vi.fn().mockResolvedValue(data);
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  return { client, queryKey, data, read, stop: observer.subscribe(() => {}) };
}

/** Waits until each read on screen has read once and shows its data. */
function readOnce(...onScreen: ReturnType<typeof showing>[]) {
  return Promise.all(
    onScreen.map(({ client, queryKey, data }) =>
      vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual(data)),
    ),
  );
}

it.each(["web", "electron"])(
  "reads the current login's goal list and the open detail once after a reconnect on %s, then idles",
  async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const list = showing(client, listKey, [{ id: "g1" }]);
    const open = showing(client, openKey, { id: "g1" });
    try {
      await readOnce(list, open);
      await expect(applyGoalSignal(client, scope, "g1", "reconnect")).resolves.toEqual([
        listKey,
        openKey,
      ]);
      await vi.waitFor(() => {
        expect(list.read).toHaveBeenCalledTimes(2);
        expect(open.read).toHaveBeenCalledTimes(2);
      });
      // Five idle minutes: nothing reads again on a timer.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(list.read).toHaveBeenCalledTimes(2);
      expect(open.read).toHaveBeenCalledTimes(2);
    } finally {
      list.stop();
      open.stop();
      client.clear();
      vi.useRealTimers();
    }
  },
);

it("refreshes only the current login's goal list and the named goal, whatever else is cached", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = showing(client, listKey, [{ id: "g1" }]);
  const open = showing(client, openKey, { id: "g1" });
  const otherSpace = showing(client, goalKey("u1", "s2", "list"), []);
  const otherLogin = showing(client, goalKey("u2", "s1", "list"), []);
  const runs = showing(client, key("runs", "list"), []);
  // Other reads of the same identity, including a goal read that is neither list nor detail.
  const sameScopeRuns = showing(client, sameScopeKey(["runs", "list"]), []);
  const history = showing(client, sameScopeKey(["goals", "history"]), []);
  const untouched = [otherSpace, otherLogin, runs, sameScopeRuns, history];
  const closed = [
    goalKey("u1", "s1", "get", { goalId: "g2" }),
    goalKey("u1", "s2", "get", { goalId: "g1" }),
  ];
  for (const queryKey of closed) client.setQueryData(queryKey, []);
  try {
    await readOnce(list, open);
    await expect(applyGoalSignal(client, scope, "g1")).resolves.toEqual([listKey, openKey]);
    await vi.waitFor(() => {
      expect(list.read).toHaveBeenCalledTimes(2);
      expect(open.read).toHaveBeenCalledTimes(2);
    });
    for (const { read } of untouched) expect(read).toHaveBeenCalledTimes(1);
    expect(
      [...closed, ...untouched.map(({ queryKey }) => queryKey)].map(
        (queryKey) => client.getQueryState(queryKey)?.isInvalidated,
      ),
    ).toEqual([...closed, ...untouched].map(() => false));
  } finally {
    for (const { stop } of [list, open, ...untouched]) stop();
    client.clear();
  }
});

it("refreshes a detail that is on screen, and leaves a closed or disabled one alone, when no goal is named", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = showing(client, listKey, [{ id: "g1" }]);
  const open = showing(client, openKey, { id: "g1" });
  const closed = goalKey("u1", "s1", "get", { goalId: "g2" });
  client.setQueryData(closed, { id: "g2" });
  const disabled = goalKey("u1", "s1", "get", { goalId: "g3" });
  const disabledRead = vi.fn().mockResolvedValue({ id: "g3" });
  const paused = new QueryObserver(client, {
    queryKey: disabled,
    queryFn: disabledRead,
    enabled: false,
  });
  const stopPaused = paused.subscribe(() => {});
  // On screen too, but neither the goal list nor a goal detail.
  const otherReads = [
    showing(client, sameScopeKey(["runs", "list"]), []),
    showing(client, sameScopeKey(["goals", "history"]), []),
  ];
  try {
    await readOnce(list, open);
    await expect(applyGoalSignal(client, scope, undefined)).resolves.toEqual([listKey, openKey]);
    await vi.waitFor(() => {
      expect(list.read).toHaveBeenCalledTimes(2);
      expect(open.read).toHaveBeenCalledTimes(2);
    });
    for (const queryKey of [closed, disabled]) {
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
    }
    for (const { read } of otherReads) expect(read).toHaveBeenCalledTimes(1);
    for (const { queryKey } of otherReads) {
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
    }
    expect(disabledRead).not.toHaveBeenCalled();
  } finally {
    stopPaused();
    for (const { stop } of otherReads) stop();
    list.stop();
    open.stop();
    client.clear();
  }
});

it("refreshes only the list when no goal is named and no detail is on screen", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = showing(client, listKey, [{ id: "g1" }]);
  client.setQueryData(openKey, { id: "g1" });
  try {
    await readOnce(list);
    await expect(applyGoalSignal(client, scope, undefined)).resolves.toEqual([listKey]);
    await vi.waitFor(() => expect(list.read).toHaveBeenCalledTimes(2));
    expect(client.getQueryState(openKey)?.isInvalidated).toBe(false);
  } finally {
    list.stop();
    client.clear();
  }
});

const refusals: Array<{
  name: string;
  scope: GoalRefreshScope | null;
  event?: GoalRefreshTrigger;
}> = [
  { name: "no active identity", scope: null },
  { name: "a scope with an empty part", scope: ["", "u1", "s1"] },
  {
    name: "a cause the shared policy does not know",
    scope,
    event: "timer" as unknown as GoalRefreshTrigger,
  },
];

it.each(refusals)(
  "reads nothing and invalidates nothing for $name",
  async ({ scope: active, event }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const list = showing(client, listKey, [{ id: "g1" }]);
    const open = showing(client, openKey, { id: "g1" });
    try {
      await readOnce(list, open);
      await flush();
      const announce = vi.fn();
      const stopAnnouncing = client.getQueryCache().subscribe(announce);
      await expect(applyGoalSignal(client, active, "g1", event)).resolves.toEqual([]);
      expect(announce).not.toHaveBeenCalled();
      expect(client.getQueryState(listKey)?.isInvalidated).toBe(false);
      expect(client.getQueryState(openKey)?.isInvalidated).toBe(false);
      expect(list.read).toHaveBeenCalledTimes(1);
      expect(open.read).toHaveBeenCalledTimes(1);
      stopAnnouncing();
    } finally {
      list.stop();
      open.stop();
      client.clear();
    }
  },
);

it("lets a goal list read in flight finish, then reads once more after two triggers during it", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(["g1", "g2"]);
  const observer = new QueryObserver(client, { queryKey: listKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const signal = read.mock.calls[0]?.[0]?.signal as AbortSignal;
    const reconnect = applyGoalSignal(client, scope, "g1", "reconnect");
    const focus = applyGoalSignal(client, scope, "g1", "focus");
    await flush();
    first.resolve(["g1"]);
    await Promise.all([reconnect, focus]);
    await vi.waitFor(() => expect(client.getQueryData(listKey)).toEqual(["g1", "g2"]));
    expect(signal.aborted).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    client.clear();
  }
});

it("keeps a Space change and a goal signal apart", async () => {
  const client = new QueryClient();
  const goals = [listKey, goalKey("u1", "s1", "list", { status: "active" }), openKey];
  const runs = key("runs", "list");
  for (const queryKey of [...goals, runs]) client.setQueryData(queryKey, []);
  const invalidated = (queryKey: QueryKey) => client.getQueryState(queryKey)?.isInvalidated;

  await spaceChanged("runs", client);
  expect(goals.map(invalidated)).toEqual([false, false, false]);
  expect(invalidated(runs)).toBe(true);

  client.setQueryData(runs, []);
  await expect(applyGoalSignal(client, scope, "g1")).resolves.toEqual(goals);
  expect(goals.map(invalidated)).toEqual([true, true, true]);
  expect(invalidated(runs)).toBe(false);
  client.clear();
});

it("keeps s2 clean when the user switches Spaces while s1's goal list is being read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const s2List = goalKey("u1", "s2", "list");
  const first = deferred<string[]>();
  const s1Read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(["s1 again"]);
  const s1 = new QueryObserver(client, { queryKey: listKey, queryFn: s1Read });
  const stopS1 = s1.subscribe(() => {});
  const s2Read = vi.fn().mockResolvedValue(["s2 again"]);
  const s2 = new QueryObserver(client, {
    queryKey: s2List,
    queryFn: s2Read,
    initialData: ["s2 kept"],
    staleTime: Infinity,
  });
  const stopS2 = s2.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(s1Read).toHaveBeenCalledTimes(1));
    const reconnect = applyGoalSignal(client, scope, undefined, "reconnect");
    // The user switches to s2 while s1's list is still being read; s2 shows the data it already has.
    stopS1();
    first.resolve(["s1 goal"]);
    await reconnect;
    await vi.waitFor(() => expect(client.getQueryData(listKey)).toEqual(["s1 goal"]));
    expect(s1Read).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(s2List)).toEqual(["s2 kept"]);
    expect(s2Read).not.toHaveBeenCalled();

    // A signal that is late for s1 only marks s1's list stale: nothing shows it, and s2 is not s1.
    await expect(applyGoalSignal(client, scope, undefined)).resolves.toEqual([listKey]);
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(s1Read).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(s2List)?.isInvalidated).toBe(false);
    expect(client.getQueryData(s2List)).toEqual(["s2 kept"]);
    expect(s2Read).not.toHaveBeenCalled();
  } finally {
    stopS1();
    stopS2();
    client.clear();
  }
});

it("reads nothing and rebuilds nothing for the old identity after sign-out", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = showing(client, listKey, [{ id: "g1" }]);
  const open = showing(client, openKey, { id: "g1" });
  try {
    await readOnce(list, open);
    // Sign-out closes the screens and empties the cache; an event for that identity arrives late.
    list.stop();
    open.stop();
    client.clear();
    await expect(applyGoalSignal(client, scope, "g1")).resolves.toEqual([]);
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(list.read).toHaveBeenCalledTimes(1);
    expect(open.read).toHaveBeenCalledTimes(1);
  } finally {
    client.clear();
  }
});

it("reports nothing as stale when sign-out clears the cache while a read is in flight", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(["g1"]);
  const observer = new QueryObserver(client, { queryKey: listKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const refreshed = applyGoalSignal(client, scope, undefined, "reconnect");
    // The person signs out while the list is still being read, then the old read lands.
    stop();
    client.clear();
    first.resolve(["g1"]);
    await expect(refreshed).resolves.toEqual([]);
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    client.clear();
  }
});
