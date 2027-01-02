import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxRateLimitError } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import {
  SandboxPausedError,
  SandboxUnsafeStopError,
} from "../../../computers/sandbox/sandbox-errors.js";
import { createSandboxProvider } from "../../../computers/sandbox/sandbox-factory.js";
import { sandboxProviderOptionsFromEnv } from "../../../computers/sandbox/sandbox-provider-env.js";
import {
  fakeDeadlineSignals,
  MachineRecords,
} from "../../../computers/sandbox/sandbox-test-support.js";
import { CubeSandboxProvider } from "./cubesandbox-sandbox.js";
import { cubeOptions, emulatedCube } from "./cubesandbox-sandbox.test-support.js";

const ctx = {
  operationId: "op",
  traceId: "tr",
  spaceId: "ws",
  userId: "user",
  signal: new AbortController().signal,
};
const request = { botId: "home-a", homePath: "/unused" };
const resume = { ...request, providerKind: "cubesandbox", providerRef: "cube-1" };

async function collectEvents<T>(stream: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("CubeSandbox computer", () => {
  it("uses the configured private template, converts idle times to seconds and keeps the SDK key off the guest", async () => {
    const { cloud } = emulatedCube();
    vi.stubEnv("SANDBOX_IDLE_MS", "60123");
    try {
      const provider = await createSandboxProvider(
        "cubesandbox",
        sandboxProviderOptionsFromEnv({
          CUBE_API_URL: cubeOptions.apiUrl,
          CUBE_API_KEY: cubeOptions.apiKey,
          CUBE_SANDBOX_DOMAIN: cubeOptions.domain,
          CUBE_TEMPLATE_ID: "custom-desktop",
          E2B_API_KEY: "unrelated-key",
        }),
      );
      expect(provider.describe()).toMatchObject({
        id: "cubesandbox",
        capabilities: { graphical: true, pty: true, multiScreen: true },
      });
      const computer = await provider.provision(request, ctx);
      expect(computer).toMatchObject({ kind: "cubesandbox", providerRef: "cube-1", fresh: true });
      expect(provider.billsWhileRunning?.(computer)).toBe(false);
      await provider.keepAlive!(computer);
      expect(cloud.payloads).toEqual([
        {
          templateID: "custom-desktop",
          metadata: { botId: request.botId, rakazo: "computer" },
          allow_internet_access: false,
          network: { allowPublicTraffic: false },
          timeout: 61,
          lifecycle: { onTimeout: "pause", autoResume: false },
        },
        { timeout: 61 },
      ]);
      expect(cloud.requests).toEqual(["POST /sandboxes", "POST /sandboxes/cube-1/timeout"]);
      const output = await collectEvents(
        provider.execute(
          computer,
          {
            argv: ["printenv", "GREETING"],
            env: { GREETING: "你好" },
            cwd: "notes",
          },
          ctx,
        ),
      );
      expect(output).toEqual([
        { type: "stdout", data: "你好\n" },
        { type: "exit", code: 0 },
      ]);
      expect(cloud.commands[0]?.cwd).toBe("/home/user/rakazo-home/notes");
      expect(JSON.stringify(cloud.commands)).not.toContain(cubeOptions.apiKey);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reopens a private screen after a restart when connect omits the create-only token", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "cube-reconnect-"));
    try {
      const { cloud, provider } = emulatedCube(dataDir);
      const computer = await provider.provision(request, ctx);
      await provider.stop(computer, ctx);
      cloud.omitReconnectToken = true;
      const fresh = new CubeSandboxProvider({ ...cubeOptions, dataDir });
      const restored = await fresh.provision(resume, ctx);
      expect((await fresh.connectScreen(restored, { view: "stream" }, ctx)).headers).toEqual({
        "e2b-traffic-access-token": cloud.token,
      });
      await expect(new CubeSandboxProvider(cubeOptions).provision(resume, ctx)).rejects.toThrow(
        /credential unavailable/,
      );
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps a paused workspace asleep for probes, then reconnects and rotates screen and terminal credentials", async () => {
    const { cloud, provider } = emulatedCube();
    const computer = await provider.provision(request, ctx);
    await provider.writeFile(computer, { path: "a.bin", content: Uint8Array.of(1, 255, 0) }, ctx);
    const initial = await provider.connectScreen(computer, { view: "stream" }, ctx);
    expect(initial.headers).toEqual({ "e2b-traffic-access-token": "test-traffic" });
    await provider.stop(computer, ctx);
    const restarted = new CubeSandboxProvider(cubeOptions);
    expect(await restarted.isRunning(computer, ctx)).toBe(false);
    expect(await restarted.isStopped(computer, ctx)).toBe(true);
    await expect(restarted.readFile(computer, "a.bin", ctx)).rejects.toThrow(SandboxPausedError);
    expect(cloud.requests).not.toContain("POST /sandboxes/cube-1/connect");
    cloud.token = "rotated-token";
    const restored = await restarted.provision(resume, ctx);
    expect(restored).toMatchObject({ fresh: false, providerRef: computer.id });
    expect(await restarted.readFile(restored, "a.bin", ctx)).toEqual(Uint8Array.of(1, 255, 0));
    const view = await restarted.connectScreen(restored, { view: "stream" }, ctx);
    const terminal = await restarted.connectTerminal(
      restored,
      { controlToken: "test-control" },
      ctx,
    );
    for (const session of [view, terminal]) {
      expect(session.url).toContain("https://6100-cube-1.computers.example.test/");
      expect(session.url).not.toContain(cloud.token);
      expect(session.headers).toEqual({ "e2b-traffic-access-token": cloud.token });
    }
    await restarted.stop(restored, ctx);
    await restarted.stop(restored, ctx);
    await restarted.destroy(restored, ctx);
    await restarted.destroy(restored, ctx);
    expect(await restarted.isRunning(restored, ctx)).toBe(false);
    expect(await restarted.isStopped(restored, ctx)).toBe(false);
    expect(cloud.requests.filter((x) => x.endsWith("/connect"))).toHaveLength(1);
    expect(cloud.requests.filter((x) => x.endsWith("/pause"))).toHaveLength(2);
  });

  it.each(["token", "domain"] as const)(
    "deletes a newly allocated computer with an unsafe %s before any guest request",
    async (field) => {
      const { cloud } = emulatedCube();
      cloud[field] = field === "token" ? "" : "foreign.example.test";
      const records = new MachineRecords();
      const provider = new CubeSandboxProvider({ ...cubeOptions, unreferencedMachines: records });
      await expect(provider.provision(request, ctx)).rejects.toThrow(/traffic token|proxy domain/);
      expect(cloud.requests).toEqual(["POST /sandboxes", "DELETE /sandboxes/cube-1"]);
      expect(records.due.size).toBe(0);
    },
  );

  it("preserves a saved computer on a failed reconnect and replaces only a confirmed missing one", async () => {
    const { cloud, provider } = emulatedCube();
    cloud.state = "paused";
    cloud.connectStatus = 503;
    await expect(provider.provision(resume, ctx)).rejects.toThrow();
    expect(cloud.requests).toEqual(["POST /sandboxes/cube-1/connect"]);
    cloud.state = "gone";
    expect(await provider.provision(resume, ctx)).toMatchObject({ fresh: true });
    expect(cloud.payloads.at(-1)).toMatchObject({ templateID: "rakazo-computer" });
  });

  it("refuses a mismatched proxy on reconnect without destroying the saved computer", async () => {
    const { cloud, provider } = emulatedCube();
    cloud.state = "paused";
    cloud.domain = "unexpected.example.test";
    await expect(provider.provision(resume, ctx)).rejects.toThrow(/proxy domain/);
    expect(cloud.requests).toEqual(["POST /sandboxes/cube-1/connect"]);
  });

  it("records new machines for recovery and removes an orphan by id without waking it", async () => {
    const { cloud } = emulatedCube();
    const records = new MachineRecords();
    const provider = new CubeSandboxProvider({ ...cubeOptions, unreferencedMachines: records });
    const computer = await provider.provision(request, ctx);
    const machine = records.due.get(computer.id)!.machine;
    expect(machine).toEqual({
      provider: "cubesandbox",
      machineId: computer.id,
      homeKey: request.botId,
    });
    cloud.state = "paused";
    await provider.deleteMachine(machine, ctx.signal);
    await provider.deleteMachine(machine, ctx.signal);
    expect(cloud.state).toBe("gone");
    expect(cloud.requests).toEqual([
      "POST /sandboxes",
      "DELETE /sandboxes/cube-1",
      "DELETE /sandboxes/cube-1",
    ]);
  });

  it("does not retry a rate-limited create", async () => {
    const { cloud, provider } = emulatedCube();
    cloud.createStatus = 429;
    await expect(provider.provision(request, ctx)).rejects.toThrow(SandboxRateLimitError);
    expect(cloud.requests).toEqual(["POST /sandboxes"]);
  });

  it("does not allocate a blank replacement when the original disk is the only copy", async () => {
    const { cloud, provider } = emulatedCube();
    await expect(provider.provision({ ...resume, resumeOnly: true }, ctx)).rejects.toMatchObject({
      name: "SandboxNotFoundError",
    });
    await expect(provider.provision({ ...request, resumeOnly: true }, ctx)).rejects.toMatchObject({
      name: "SandboxNotFoundError",
    });
    expect(cloud.requests).toEqual(["POST /sandboxes/cube-1/connect"]);
  });

  it("targets the live command on cancellation and never starts one already cancelled", async () => {
    const { cloud, provider } = emulatedCube();
    const computer = await provider.provision(request, ctx);
    const controller = new AbortController();
    const run = () =>
      collectEvents(
        provider.execute(
          computer,
          { argv: ["hold-for-cancel"] },
          { ...ctx, signal: controller.signal },
        ),
      );
    const running = run();
    await cloud.started;
    controller.abort();
    const expected = [
      { type: "stderr", data: "command aborted\n" },
      { type: "exit", code: 130 },
    ];
    expect(await running).toEqual(expected);
    expect(await run()).toEqual(expected);
    expect(cloud.requests).toEqual([
      "POST /sandboxes",
      "POST /process.Process/Start",
      "POST /process.Process/Start",
    ]);
    expect(cloud.state).toBe("running");
  });

  it("stops a command at its deadline and reports the timeout separately", async () => {
    const { cloud, provider } = emulatedCube();
    const computer = await provider.provision(request, ctx);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const deadlines = fakeDeadlineSignals();
    try {
      const running = collectEvents(
        provider.execute(computer, { argv: ["hold-for-cancel"], timeoutMs: 1200 }, ctx),
      );
      await cloud.started;
      await vi.advanceTimersByTimeAsync(1200);
      expect(await running).toEqual([
        { type: "stderr", data: "command timed out after 1200 ms\n" },
        { type: "exit", code: 124 },
      ]);
      expect(cloud.state).toBe("running");
    } finally {
      deadlines.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([404, 503])(
    "fences the computer before pausing on an unconfirmed stop (HTTP %s)",
    async (status) => {
      const { cloud } = emulatedCube();
      const provider = new CubeSandboxProvider({
        ...cubeOptions,
        onUnsafeStop: async (id) => {
          cloud.requests.push(`fence ${id}`);
        },
      });
      const computer = await provider.provision(request, ctx);
      const controller = new AbortController();
      cloud.killStatus = status;
      const running = collectEvents(
        provider.execute(
          computer,
          { argv: ["hold-for-cancel"] },
          { ...ctx, signal: controller.signal },
        ),
      );
      await cloud.started;
      controller.abort();
      await expect(running).rejects.toThrow(SandboxUnsafeStopError);
      expect(cloud.requests.slice(-4)).toEqual([
        "fence cube-1",
        "GET /sandboxes/cube-1",
        "POST /sandboxes/cube-1/pause",
        "GET /sandboxes/cube-1",
      ]);
      expect(cloud.commands).toHaveLength(1);
      expect(cloud.state).toBe("paused");
    },
  );

  it("rejects invalid provider addresses and references before sending credentials", async () => {
    const { cloud, provider } = emulatedCube();
    for (const apiUrl of [
      "http://api.example.test",
      "https://user:pass@example.test",
      "https://api.example.test/other-service",
      "https://api.example.test/?x",
    ])
      expect(() => new CubeSandboxProvider({ ...cubeOptions, apiUrl })).toThrow(/CUBE_API_URL/);
    for (const domain of [
      "*.example.test",
      "https://example.test",
      "example.test/path",
      "127.0.0.1",
    ])
      expect(() => new CubeSandboxProvider({ ...cubeOptions, domain })).toThrow(
        /CUBE_SANDBOX_DOMAIN/,
      );
    await expect(provider.provision({ ...resume, providerRef: "../bad" }, ctx)).rejects.toThrow(
      /invalid.*id/i,
    );
    expect(cloud.requests).toEqual([]);
  });
});
