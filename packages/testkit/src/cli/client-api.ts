import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { serve } from "@hono/node-server";
import type { createApp } from "@rakazo/api/app";
import { pinLocalSecretStore } from "../pin-secret-store.js";
import { startPostgres } from "./postgres.js";
import { runProcess } from "./process.js";

type Api = Awaited<ReturnType<typeof createApp>>;
type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;
type Start = (
  config?: AppOptions["goalTrial"],
  observe?: (path: string, response: Response) => Promise<void>,
  providers?: Pick<AppOptions, "billing" | "composio">,
) => Promise<void>;

// The catalog build checks its bundled origin before the login form can offer another server.
export const CATALOG_API_PORT = 3110;

/** One disposable database per client test, shared across API restarts within the test. */
export async function withClientApi(
  dataDir: string,
  runtime: "pi" | "scripted",
  run: (start: Start, owner: string) => Promise<void>,
  apiPort = runtime === "pi" ? 3195 : CATALOG_API_PORT,
) {
  const webPort = apiPort + 2000;
  const env = process.env;
  assert.equal(env.RAKAZO_ENV_FILE, "none");
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.CI_POSTGRES_URL, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  pinLocalSecretStore();
  const db = await startPostgres();
  let handles: Api | undefined;
  let server: Server | undefined;
  const sockets = new Set<Socket>();
  async function close() {
    if (server) {
      const current = server;
      await new Promise<void>((resolve) => {
        current.close(() => resolve());
        // An active phone can keep an upgraded notification socket across an API restart.
        for (const socket of sockets) socket.destroy();
      });
      server = undefined;
    }
    await handles?.stop();
    handles = undefined;
  }
  try {
    const url = new URL(db.getConnectionUri());
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
    const owner = url.toString();
    url.username = "rakazo_app";
    const databaseUrl = url.toString();
    const key = () => randomBytes(16).toString("hex");
    const origin = `http://127.0.0.1:${webPort}`;
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    Object.assign(env, {
      DATABASE_URL: databaseUrl,
      DATABASE_MIGRATION_URL: owner,
      REALTIME_DATABASE_URL: databaseUrl,
      VERIFY_DATABASE: "1",
      WAKEUP_DRIVER: "memory",
      SANDBOX_PROVIDER: "fake",
      AGENT_RUNTIME: runtime,
      MCP_ALLOW_PRIVATE_ENDPOINT: String(runtime === "pi"),
      RAKAZO_LIVE_MODEL_CATALOG: "off",
      CLOUD_AGENT_PROVIDER: "emulator",
      PAYMENT_WALLET_PROVIDER: "emulator",
      COMPOSIO_API_KEY: "",
      BETTER_AUTH_SECRET: key(),
      ENCRYPTION_KEY: key(),
      SANDBOX_SUPERVISOR_TOKEN: key(),
      SCREEN_PROXY_SECRET: key(),
      BETTER_AUTH_URL: origin,
      WEB_ORIGIN: origin,
      API_PORT: String(apiPort),
      API_URL: apiUrl,
      API_PROXY_TARGET: apiUrl,
      WEB_PORT: String(webPort),
      DATA_DIR: dataDir,
      SIGNUPS_ENABLED: "true",
      SIGNUP_ALLOWLIST: "",
      LOG_LEVEL: "warn",
    });
    await runProcess("pnpm", ["db:migrate"], env);
    const { createApp } = await import("@rakazo/api/app");
    await run(async (goalTrial, observe, providers) => {
      await close();
      const api = await createApp({ databaseUrl, goalTrial, ...providers });
      handles = api;
      const [login] = await api.prisma.$queryRaw<{ role: string }[]>`SELECT current_user AS role`;
      assert.equal(login?.role, "rakazo_app");
      server = serve({
        fetch: async (request) => {
          const response = await api.app.fetch(request);
          await observe?.(new URL(request.url).pathname, response);
          return response;
        },
        hostname: "127.0.0.1",
        port: apiPort,
      }) as Server;
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      if (api.handleUpgrade) server.on("upgrade", api.handleUpgrade);
      if (!server.listening) await once(server, "listening");
      assert.equal((await fetch(apiUrl + "/health")).status, 200);
    }, owner);
  } finally {
    try {
      await close();
    } finally {
      await db.stop();
    }
  }
}
