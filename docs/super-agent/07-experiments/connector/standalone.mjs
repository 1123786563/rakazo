import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const [source, sdk] = process.argv.slice(2);
const { OpenConnector } = createRequire(resolve(sdk, "package.json"))("@oomol-lab/connector");
const data = await mkdtemp(join(tmpdir(), "exp09-standalone-"));
const admin = randomUUID();
const action = "github.get_repository";
const environment = {
  NODE_ENV: "production",
  HOST: "127.0.0.1",
  PORT: "0",
  TMPDIR: data,
  OOMOL_CONNECT_DATA_DIR: data,
  OOMOL_CONNECT_ADMIN_TOKEN: admin,
  OOMOL_CONNECT_RUNTIME_TOKEN: randomUUID(),
  OOMOL_CONNECT_ENCRYPTION_KEY: randomUUID(),
  OOMOL_CONNECT_OAUTH_AUTH_MODE: "runtime_token",
  OOMOL_CONNECT_ALLOWED_ACTIONS: action,
};
const evidence = { entry: "src/server/index.ts", loopback: true, shutdown: [] };

// 每轮启动上游独立入口。只访问正式目录和令牌 API，不连接供应商。
async function session(work) {
  const child = spawn(process.execPath, ["src/server/index.ts"], {
    cwd: source,
    env: environment,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 45000);
  const lines = createInterface({ input: child.stdout });
  try {
    for await (const line of lines) {
      const entry = JSON.parse(line);
      if (entry.msg !== "connect server listening") continue;
      const url = new URL(entry.url);
      assert.equal(url.hostname, "127.0.0.1");
      assert.ok(Number(url.port) > 0);
      const http = (path, token, method = "GET", body) =>
        fetch(new URL(path, url), {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            "content-type": "application/json",
            ...(token && { authorization: "Bearer " + token }),
          },
          body: body && JSON.stringify(body),
        });
      const client = (token) =>
        new OpenConnector({
          baseUrl: url.origin,
          runtimeToken: token,
          maxRetries: 0,
          fetch: (input, init) => {
            assert.equal(new URL(input).origin, url.origin);
            return fetch(input, { ...init, redirect: "error" });
          },
        });
      return await work(http, client);
    }
    throw new Error("上游进程未报告就绪");
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    const [code] = await closed;
    clearTimeout(timeout);
    assert.equal(code, 0);
    evidence.shutdown.push(code);
  }
}

try {
  const grant = await session(async (http, client) => {
    evidence.anonymous = (await http("/v1/apps")).status;
    assert.equal(evidence.anonymous, 401);
    const granted = await http("/api/runtime-tokens", admin, "POST", {
      name: "fixture",
      scope: "fixture",
      allowedActions: [action],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: ["nonexistent"],
    });
    assert.equal(granted.status, 200);
    const { token, record } = await granted.json();
    const endpoint = client(token);
    assert.equal((await endpoint.health()).ok, true);
    const metadata = await endpoint.catalog.action(action);
    assert.equal(metadata.operationType, "read");
    assert.deepEqual(metadata.inputSchema.required, ["owner", "repo"]);
    const apps = await endpoint.apps.list();
    assert.ok(apps.length > 0 && apps.every(({ authType }) => authType === "no_auth"));
    evidence.apps = { public: apps.length, credentialed: 0 };
    evidence.catalog = {
      id: metadata.id,
      operation: metadata.operationType,
      required: metadata.inputSchema.required,
    };
    evidence.runtimeAsAdmin = (await http("/api/runtime-tokens", token)).status;
    assert.equal(evidence.runtimeAsAdmin, 401);
    return { token, id: record.id };
  });
  await session(async (http, client) => {
    const endpoint = client(grant.token);
    assert.equal((await endpoint.catalog.action(action)).id, action);
    evidence.persistedAfterRestart = true;
    assert.equal((await http("/api/runtime-tokens/" + grant.id, admin, "DELETE")).status, 200);
    evidence.revoked = (await http("/v1/apps", grant.token)).status;
    assert.equal(evidence.revoked, 401);
  });
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await rm(data, { recursive: true, force: true });
}
