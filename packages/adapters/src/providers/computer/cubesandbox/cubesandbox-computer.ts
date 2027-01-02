import { DEFAULT_COMPUTER_SCREEN } from "@rakazo/core";
import type { ComputerProviderDefinition } from "../../../computers/computer-provider-descriptor.js";

// A self-hosted cluster is configured by the operator. A Space cannot choose an internal API URL.
export const cubeSandboxComputer: ComputerProviderDefinition = {
  capabilities: {
    terminal: true,
    inPlaceUpdate: true,
    forceRestart: false,
    nativeShell: false,
    runsOnUserMachine: false,
    screen: DEFAULT_COMPUTER_SCREEN,
    serverHomeMount: "never",
    serverOwnsStoredTeamHome: true,
    storedHomeIsBackup: false,
  },
  env: {
    cubeApiUrl: { name: "CUBE_API_URL", required: true },
    cubeApiKey: { name: "CUBE_API_KEY", required: true },
    cubeTemplateId: { name: "CUBE_TEMPLATE_ID" },
    cubeSandboxDomain: { name: "CUBE_SANDBOX_DOMAIN", required: true },
  },
  async create(opts) {
    const { CubeSandboxProvider } = await import("./cubesandbox-sandbox.js");
    return new CubeSandboxProvider({
      dataDir: opts.dataDir,
      apiUrl: opts.cubeApiUrl!,
      apiKey: opts.cubeApiKey!,
      template: opts.cubeTemplateId,
      domain: opts.cubeSandboxDomain!,
      onUnsafeStop: opts.onUnsafeStop,
      unreferencedMachines: opts.unreferencedMachines,
    });
  },
};
