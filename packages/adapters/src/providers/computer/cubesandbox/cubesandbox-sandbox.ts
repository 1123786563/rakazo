import { isIP } from "node:net";
import type { Sandbox } from "@cubesandbox/sdk";
import type { UnreferencedMachine, UnreferencedMachineRecords } from "@rakazo/adapter-kit";
import { SandboxRateLimitError } from "@rakazo/adapter-kit";
import { secureHttpOrigin } from "@rakazo/contracts/network-host";
import { isTimeoutError, withAbort } from "@rakazo/core";
import { z } from "zod";
import type {
  RemoteDesktop,
  RemoteDesktopSdk,
} from "../../../computers/sandbox/remote-desktop-sandbox.js";
import { RemoteDesktopSandboxProvider } from "../../../computers/sandbox/remote-desktop-sandbox.js";
import {
  deleteUnreferencedMachine,
  recordUnreferencedMachine,
} from "../../../computers/sandbox/sandbox-cleanup.js";
import {
  isSandboxNotFoundError,
  SandboxPausedError,
} from "../../../computers/sandbox/sandbox-errors.js";
import { cubeCredentials } from "./cubesandbox-credentials.js";
import { cubeDesktop } from "./cubesandbox-desktop.js";

interface CubeOptions {
  dataDir?: string;
  apiUrl: string;
  apiKey: string;
  domain: string;
  template?: string;
  onUnsafeStop?: (id: string) => Promise<void>;
  unreferencedMachines?: UnreferencedMachineRecords;
}

const LABEL = "CubeSandbox";
const seconds = (ms: number) => Math.ceil(ms / 1000);

export class CubeSandboxProvider extends RemoteDesktopSandboxProvider {
  private readonly remove: (id: string) => Promise<boolean>;

  constructor(options: CubeOptions) {
    const sdk = cubeSdk(options);
    super({
      id: "cubesandbox",
      label: LABEL,
      apiKey: options.apiKey,
      template: options.template?.trim() || "rakazo-computer",
      sdk,
      trafficAccessHeader: "e2b-traffic-access-token",
      isTimeoutError,
    });
    this.remove = sdk.kill;
  }

  override billsWhileRunning(): boolean {
    return false;
  }

  async deleteMachine(machine: UnreferencedMachine, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await withAbort(this.remove(machine.machineId), signal);
  }
}

// The ID becomes both a URL path segment and part of the 49983-<id> DNS label.
function checkedId(id: string) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,56}$/.test(id) || id.endsWith("-"))
    throw new Error("Invalid CubeSandbox sandbox id");
  return id;
}

async function control<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && "statusCode" in error && error.statusCode === 429)
      throw new SandboxRateLimitError({ cause: error });
    throw error;
  }
}

function cubeSdk(options: CubeOptions) {
  const apiUrl = secureHttpOrigin(options.apiUrl);
  if (!apiUrl || URL.parse(options.apiUrl)?.href !== `${apiUrl}/`)
    throw new Error("CUBE_API_URL must be an HTTPS origin (HTTP is allowed on localhost)");
  const domain = options.domain.toLowerCase();
  if (!z.hostname().safeParse(domain).success || isIP(domain) || domain.length > 189)
    throw new Error("CUBE_SANDBOX_DOMAIN must be a DNS suffix without a scheme, port or wildcard");
  const config = {
    apiUrl,
    apiKey: options.apiKey,
    sandboxDomain: domain,
    proxyScheme: "https",
    proxyPort: 443,
    proxyNodeIp: "",
  };
  const credentials = options.dataDir
    ? cubeCredentials(options.dataDir, apiUrl, domain, options.apiKey)
    : undefined;
  const machines = options.unreferencedMachines;
  // Constructing a handle by id sends no request. Connecting would wake a paused computer.
  const handle = async (id: string) => {
    const { Config, Sandbox } = await import("@cubesandbox/sdk");
    return new Sandbox({ sandboxID: checkedId(id) }, new Config(config));
  };
  const state = async (id: string) => {
    const info = await control(async () => (await handle(id)).getInfo());
    if (info.state === "running" || info.state === "paused" || info.state === "pausing")
      return info.state;
    throw new Error("CubeSandbox could not confirm the computer state");
  };
  const pause = async (id: string) => {
    try {
      if ((await state(id)) === "paused") return;
      await control(async () => (await handle(id)).pause());
    } catch (error) {
      if (!isSandboxNotFoundError(error)) throw error;
    }
  };
  const kill = async (id: string) => {
    try {
      await control(async () => (await handle(id)).kill());
    } catch (error) {
      if (!isSandboxNotFoundError(error)) throw error;
      await credentials?.remove(id);
      return false;
    }
    await credentials?.remove(id);
    return true;
  };
  const desktop = (box: Sandbox, id: string): RemoteDesktop => {
    if (box.sandboxId !== id || box.domain !== domain)
      throw new Error("CubeSandbox returned an unexpected sandbox or proxy domain");
    if (!box.trafficAccessToken?.trim())
      throw new Error("CubeSandbox did not return a private sandbox traffic token");
    return cubeDesktop(
      box,
      (ms) => control(() => box.setTimeout(seconds(ms))),
      async () => {
        try {
          await options.onUnsafeStop?.(id);
        } finally {
          await pause(id);
        }
      },
    );
  };
  const connect = async (id: string, timeoutMs: number) => {
    const { Sandbox, Config } = await import("@cubesandbox/sdk");
    const box = await control(() =>
      Sandbox.connect(checkedId(id), { config, timeout: seconds(timeoutMs) }),
    );
    if (box.sandboxId !== id || box.domain !== domain)
      throw new Error("CubeSandbox returned an unexpected sandbox or proxy domain");
    if (box.trafficAccessToken?.trim()) {
      await credentials?.save(id, box.trafficAccessToken);
      return desktop(box, id);
    }
    const token = await credentials?.read(id);
    if (!token)
      throw new Error("CubeSandbox private traffic credential unavailable for this computer");
    return desktop(
      new Sandbox(
        { sandboxID: id, domain, trafficAccessToken: token, envdAccessToken: box.envdAccessToken },
        new Config(config),
      ),
      id,
    );
  };
  return {
    create: async (template, { timeoutMs, metadata, lifecycle }) => {
      const { Sandbox } = await import("@cubesandbox/sdk");
      const box = await control(() =>
        Sandbox.create({
          config,
          template,
          metadata,
          lifecycle,
          timeout: seconds(timeoutMs),
          allowInternetAccess: false,
          network: { allowPublicTraffic: false },
        }),
      );
      const id = checkedId(box.sandboxId);
      const machine = { provider: "cubesandbox", machineId: id, homeKey: metadata.botId };
      await recordUnreferencedMachine(machines, machine);
      try {
        const result = desktop(box, id);
        await credentials?.save(id, box.trafficAccessToken!);
        return result;
      } catch (error) {
        await deleteUnreferencedMachine(machines, machine, () => kill(id));
        throw error;
      }
    },
    connect: (id, { timeoutMs }) => connect(id, timeoutMs),
    connectRunning: async (id, { timeoutMs }) => {
      if ((await state(id)) !== "running")
        throw new SandboxPausedError("CubeSandbox computer is paused; start it before using it");
      return connect(id, timeoutMs);
    },
    keepAlive: (id, { timeoutMs }) =>
      control(async () => (await handle(id)).setTimeout(seconds(timeoutMs))),
    isRunning: async (id) => (await state(id)) === "running",
    isStopped: async (id) => {
      try {
        return (await state(id)) === "paused";
      } catch (error) {
        if (isSandboxNotFoundError(error)) return false;
        throw error;
      }
    },
    pause,
    kill,
  } satisfies RemoteDesktopSdk;
}
