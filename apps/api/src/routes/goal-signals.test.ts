import { createRouterClient } from "@orpc/server";
import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { goalChangesTopic } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "user@rakazo.test",
  isDeploymentOwner: true,
};

const memberB: Actor = { ...actor, userId: "user-2", email: "other@rakazo.test" };

type SubscribeInput = {
  desktopAlerts?: true;
  capabilities?: { version: number; goals?: boolean };
};

const topicFor = (memberId: string) => goalChangesTopic({ spaceId: actor.spaceId, memberId });

/** A recording `RealtimeFanout`: one listener set per topic, like `PostgresRealtimeFanout`. */
function goalEnv(options: { members?: Map<string, string>; noRealtime?: boolean } = {}) {
  const members = options.members ?? new Map([["user-1", "member-a"]]);
  const lookups: { spaceId: string; userId: string }[] = [];
  const subscribed: string[] = [];
  const listeners = new Map<string, Set<(payload: string) => void>>();
  const fanout: RealtimeFanout = {
    describe: () => ({
      id: "test-fanout",
      contractVersion: "0",
      adapterVersion: "0",
      capabilities: { distributed: true, push: true },
    }),
    subscribe: async (topic, onMessage) => {
      subscribed.push(topic);
      let set = listeners.get(topic);
      if (!set) {
        set = new Set();
        listeners.set(topic, set);
      }
      set.add(onMessage);
      return async () => {
        set.delete(onMessage);
        if (!set.size) listeners.delete(topic);
      };
    },
    publish: async (topic, payload) => {
      for (const onMessage of [...(listeners.get(topic) ?? [])]) onMessage(payload);
    },
    close: async () => {},
  };
  const deps = {
    prisma: {
      space: { findUnique: async () => null },
      spaceMember: {
        findUnique: async (args: {
          where: { spaceId_userId: { spaceId: string; userId: string } };
        }) => {
          const { spaceId, userId } = args.where.spaceId_userId;
          lookups.push({ spaceId, userId });
          const memberId = members.get(userId);
          return memberId ? { id: memberId } : null;
        },
      },
    },
    events: {
      followChatAlerts: async function* (_userId: string, _spaceId: string, signal: AbortSignal) {
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
      },
    },
    ...(options.noRealtime ? {} : { realtime: fanout }),
  };
  return {
    deps,
    lookups,
    subscribed,
    publish: fanout.publish,
    listenerCount: (topic: string) => listeners.get(topic)?.size ?? 0,
  };
}

/** Collects every frame the stream yields, and any error that ends it. */
function readStream(stream: AsyncIterable<unknown>) {
  const iterator = stream[Symbol.asyncIterator]();
  const frames: Record<string, unknown>[] = [];
  let failure: unknown;
  void (async () => {
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        frames.push(next.value as Record<string, unknown>);
      }
    } catch (error) {
      failure = error;
    }
  })();
  return { frames, failure: () => failure };
}

async function open(
  deps: unknown,
  who: Actor,
  controller: AbortController,
  stillAuthorized: () => Promise<boolean>,
  input?: SubscribeInput,
  context: Record<string, unknown> = {},
) {
  const client = createRouterClient(createRouter(deps as unknown as RouterDeps), {
    context: { actor: who, signal: controller.signal, stillAuthorized, ...context },
  });
  return readStream(await client.notifications.subscribe(input));
}

const negotiated: SubscribeInput = { capabilities: { version: 1, goals: true } };

describe("notifications.subscribe goal signals", () => {
  it("sends the opening frame and one frame per change to the negotiated member", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, async () => true, negotiated);
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }]);
      expect(env.subscribed).toEqual([topic]);
      expect(env.lookups).toEqual([{ spaceId: actor.spaceId, userId: actor.userId }]);
      await env.publish(topic, JSON.stringify({ type: "goals" }));
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
    } finally {
      controller.abort();
      await flush();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("keeps A's goal changes off member B and off a client that did not ask", async () => {
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const controllerOld = new AbortController();
    const env = goalEnv({
      members: new Map([
        ["user-1", "member-a"],
        ["user-2", "member-b"],
      ]),
    });
    const topicA = topicFor("member-a");
    const topicB = goalChangesTopic({ spaceId: memberB.spaceId, memberId: "member-b" });
    try {
      const a = await open(env.deps, actor, controllerA, async () => true, negotiated);
      const b = await open(env.deps, memberB, controllerB, async () => true, negotiated);
      // The same member on a client that never asked for goals.
      const old = await open(env.deps, actor, controllerOld, async () => true);
      await flush();
      expect(env.subscribed).toEqual([topicA, topicB]);
      expect(env.lookups).toEqual([
        { spaceId: actor.spaceId, userId: "user-1" },
        { spaceId: memberB.spaceId, userId: "user-2" },
      ]);
      await env.publish(topicA, "{}");
      await flush();
      expect(a.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(b.frames).toEqual([{ type: "goals" }]);
      expect(old.frames).toEqual([]);
      await env.publish(topicB, "{}");
      await flush();
      expect(a.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(b.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(old.frames).toEqual([]);
      expect(env.subscribed).toEqual([topicA, topicB]);
    } finally {
      controllerA.abort();
      controllerB.abort();
      controllerOld.abort();
      await flush();
    }
    expect(env.listenerCount(topicA)).toBe(0);
    expect(env.listenerCount(topicB)).toBe(0);
  });

  const noNegotiation: [string, SubscribeInput | undefined][] = [
    ["no input", undefined],
    ["an empty input", {}],
    ["only desktop alerts", { desktopAlerts: true }],
    ["a version without goals", { capabilities: { version: 1 } }],
    ["goals declined", { capabilities: { version: 1, goals: false } }],
    ["an older capability version", { capabilities: { version: 0, goals: true } }],
  ];

  it.each(noNegotiation)(
    "opens no goal listener or member read for a client with %s",
    async (_label, input) => {
      const controller = new AbortController();
      const env = goalEnv();
      try {
        const stream = await open(env.deps, actor, controller, async () => true, input);
        await flush();
        await env.publish(topicFor("member-a"), "{}");
        await flush();
        expect(stream.frames).toEqual([]);
        expect(env.subscribed).toEqual([]);
        expect(env.lookups).toEqual([]);
        expect(stream.failure()).toBeUndefined();
      } finally {
        controller.abort();
        await flush();
      }
    },
  );

  it("cancels the listener on disconnect so a reconnect does not double-subscribe", async () => {
    const env = goalEnv();
    const topic = topicFor("member-a");
    const firstController = new AbortController();
    const first = await open(env.deps, actor, firstController, async () => true, negotiated);
    await flush();
    expect(env.listenerCount(topic)).toBe(1);
    firstController.abort();
    await flush();
    expect(env.listenerCount(topic)).toBe(0);
    const secondController = new AbortController();
    try {
      const second = await open(env.deps, actor, secondController, async () => true, negotiated);
      await flush();
      expect(env.subscribed).toEqual([topic, topic]);
      expect(env.listenerCount(topic)).toBe(1);
      await env.publish(topic, "{}");
      await flush();
      expect(second.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(first.frames).toEqual([{ type: "goals" }]);
    } finally {
      secondController.abort();
      await flush();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("ends the stream with UNAUTHORIZED when the session dies", async () => {
    let authorized = true;
    const controller = new AbortController();
    const env = goalEnv();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, async () => authorized, negotiated);
      await flush();
      await env.publish(topic, "{}");
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      authorized = false;
      await env.publish(topic, "{}");
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(stream.failure()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(env.listenerCount(topic)).toBe(0);
    } finally {
      controller.abort();
      await flush();
    }
  });

  it("lets a new login keep the topic while an expired session's stream ends", async () => {
    let oldAuthorized = true;
    const env = goalEnv();
    const topic = topicFor("member-a");
    const oldController = new AbortController();
    const newController = new AbortController();
    try {
      const old = await open(env.deps, actor, oldController, async () => oldAuthorized, negotiated);
      const fresh = await open(env.deps, actor, newController, async () => true, negotiated);
      await flush();
      expect(env.listenerCount(topic)).toBe(2);
      oldAuthorized = false;
      await env.publish(topic, "{}");
      await flush();
      expect(old.frames).toEqual([{ type: "goals" }]);
      expect(old.failure()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(fresh.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
      expect(env.listenerCount(topic)).toBe(1);
    } finally {
      oldController.abort();
      newController.abort();
      await flush();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("counts the fanout's empty catch-up as one change", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, async () => true, negotiated);
      await flush();
      await env.publish(topic, "");
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }, { type: "goals" }]);
    } finally {
      controller.abort();
      await flush();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("stays silent while no change arrives, past heartbeats and the idle wait", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const env = goalEnv();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, async () => true, negotiated);
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.frames).toEqual([{ type: "goals" }]);
      await vi.advanceTimersByTimeAsync(125_000);
      expect(stream.frames.filter((frame) => frame.type === "goals")).toEqual([{ type: "goals" }]);
      await env.publish(topic, "{}");
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.frames.filter((frame) => frame.type === "goals")).toHaveLength(2);
    } finally {
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("ends the stream before its opening signal when the session is already invalid", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, async () => false, negotiated);
      await flush();
      expect(stream.frames).toEqual([]);
      expect(stream.failure()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(env.listenerCount(topic)).toBe(0);
    } finally {
      controller.abort();
      await flush();
    }
  });

  /** A session whose re-check for the first change stays pending until the test releases it. */
  function slowRecheck() {
    const started = deferred();
    const release = deferred();
    let checks = 0;
    const stillAuthorized = async () => {
      checks += 1;
      if (checks === 2) {
        started.resolve();
        await release.promise;
      }
      return true;
    };
    return { started, release, stillAuthorized };
  }

  it("does not lose a change that lands while the session is being re-checked", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    const session = slowRecheck();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, session.stillAuthorized, negotiated);
      await flush();
      await env.publish(topic, "{}");
      await session.started.promise;
      await env.publish(topic, "{}");
      session.release.resolve();
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }, { type: "goals" }, { type: "goals" }]);
    } finally {
      session.release.resolve();
      controller.abort();
      await flush();
    }
    expect(env.listenerCount(topic)).toBe(0);
  });

  it("removes the listener when the client disconnects during a session re-check", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    const session = slowRecheck();
    const topic = topicFor("member-a");
    try {
      const stream = await open(env.deps, actor, controller, session.stillAuthorized, negotiated);
      await flush();
      await env.publish(topic, "{}");
      await session.started.promise;
      controller.abort();
      session.release.resolve();
      await flush();
      expect(stream.frames).toEqual([{ type: "goals" }]);
      expect(stream.failure()).toBeUndefined();
      expect(env.listenerCount(topic)).toBe(0);
    } finally {
      session.release.resolve();
      controller.abort();
      await flush();
    }
  });

  it("opens no goal listener for a paused Space", async () => {
    const controller = new AbortController();
    const env = goalEnv();
    try {
      const stream = await open(env.deps, actor, controller, async () => true, negotiated, {
        spacePaused: true,
      });
      await flush();
      expect(env.subscribed).toEqual([]);
      expect(stream.failure()).toBeUndefined();
      await env.publish(topicFor("member-a"), "{}");
      await flush();
      expect(stream.frames).toEqual([]);
    } finally {
      controller.abort();
      await flush();
    }
  });

  const noSignalSources: [string, { members?: Map<string, string>; noRealtime?: boolean }][] = [
    ["no fanout is configured", { noRealtime: true }],
    ["the member row is missing", { members: new Map() }],
  ];

  it.each(noSignalSources)("yields no goals frame when %s", async (_label, options) => {
    const controller = new AbortController();
    const env = goalEnv(options);
    try {
      const stream = await open(env.deps, actor, controller, async () => true, negotiated);
      await flush();
      await env.publish(topicFor("member-a"), "{}");
      await flush();
      expect(stream.frames).toEqual([]);
      expect(env.subscribed).toEqual([]);
      expect(stream.failure()).toBeUndefined();
    } finally {
      controller.abort();
      await flush();
    }
  });
});
