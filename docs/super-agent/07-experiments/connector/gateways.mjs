import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const source = resolve(process.argv[2]);
const load = (part) => import(pathToFileURL(resolve(source, "src", part + ".ts")));
const database = validateDatabase(process.env.CI_POSTGRES_URL, "H");
const actionId = "fixture.record";
const { migratePostgresRuntimeDatabase } = await load("server/storage/node-runtime-database");
if (process.argv[3]) {
  const { createConnectorRuntime } = await load("server/connector-runtime");
  const { defineProviderAction } = await load("core/provider-definition");
  const { s } = await load("core/json-schema");
  const { serve } = createRequire(join(source, "package.json"))("@hono/node-server");
  const root = await mkdtemp(join(tmpdir(), "sa-node-"));
  const [keys] = await once(process, "message");
  const catalogDir = join(root, "catalog");
  await cp(join(source, "catalog/apps/ninjapear.json"), join(catalogDir, "ninjapear.json"));
  const action = defineProviderAction("fixture", {
    name: "record",
    description: "Store one test receipt.",
    operationType: "write",
    inputSchema: s.requiredObject("Record", { label: s.nonEmptyString("Test label") }),
    outputSchema: s.object("Reply", { receipt: s.number("Test receipt") }),
  });
  const release = Promise.withResolvers();
  globalThis.fetch = async () => {
    throw new Error("禁止访问外部服务");
  };
  const runtime = await createConnectorRuntime({
    dataDir: join(root, "state"),
    postgres: { connectionString: database, poolMax: 3 },
    publicOrigin: "http://connector.invalid",
    authMode: "runtime_token",
    ...keys,
    assets: { catalogDir, migrationDirectory: join(source, "migrations") },
    customProviders: [
      {
        definition: {
          service: "fixture",
          displayName: "Fixture",
          categories: ["Productivity"],
          authTypes: ["api_key"],
          auth: [{ type: "api_key", label: "Fixture key" }],
          actions: [action],
        },
        load: async () => ({
          credentialValidators: { async apiKey() {} },
          executors: {
            [actionId]: async (input, ctx) => {
              const c = await ctx.getCredential("fixture");
              assert.equal(c.authType, "api_key");
              assert.equal(c.apiKey, "synthetic-" + input.label);
              process.send({ effect: input.label });
              if (input.label === "a") await release.promise;
              return { ok: true, output: { receipt: input.label === "a" ? 1 : 2 } };
            },
          },
        }),
      },
    ],
  });
  const server = serve({ fetch: runtime.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const stop = Promise.withResolvers();
  process.on("message", (msg) => {
    if (msg === "release") release.resolve();
    if (msg === "stop") stop.resolve();
  });
  process.send({ port: server.address().port });
  await stop.promise;
  release.resolve();
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
  await runtime.close();
  await rm(root, { recursive: true, force: true });
  process.disconnect();
} else {
  const head = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  assert(
    [
      "547ce63b89c22b91f08e98742d0bb8e3e7278e1b",
      "2427a2bbaef6a1bb9d283dd15c9ae5278934c381",
    ].includes(head),
  );
  execFileSync("git", ["-C", source, "diff", "--quiet", "HEAD", "--", "src", "migrations"]);
  await migratePostgresRuntimeDatabase({ connectionString: database });
  const keys = {
    adminToken: randomUUID(),
    runtimeToken: randomUUID(),
    encryptionKey: randomUUID(),
  };
  const effects = [];
  const entered = Promise.withResolvers();
  const processes = [];
  const boot = async (id) => {
    const worker = fork(fileURLToPath(import.meta.url), [source, id], {
      timeout: 65000,
      env: { PATH: process.env.PATH, CI_POSTGRES_URL: database, NODE_ENV: "test" },
    });
    const ready = Promise.withResolvers();
    const exited = once(worker, "exit");
    processes.push({ worker, exited });
    worker.on("error", ready.reject);
    worker.on("exit", (code) => ready.reject(Error("gateway " + id + " exit " + code)));
    worker.on("message", (msg) => {
      if (msg.port) ready.resolve(msg.port);
      if (msg.effect) {
        effects.push([id, msg.effect]);
        entered.resolve();
      }
    });
    worker.send(keys);
    const port = await ready.promise;
    assert(Number.isSafeInteger(port) && port > 0);
    const request = async (path, token, body, headers = {}, method = body ? "POST" : "GET") => {
      const response = await fetch("http://127.0.0.1:" + port + path, {
        signal: AbortSignal.timeout(15000),
        redirect: "error",
        method,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, json: await response.json() };
    };
    return { worker, request };
  };
  try {
    const [first, second] = await Promise.all([boot("one"), boot("two")]);
    const create = async (node, scope) => {
      const c = await node.request("/v1/connections/fixture/connect/api-key", keys.adminToken, {
        scope,
        apiKey: "synthetic-" + scope,
      });
      assert.equal(c.status, 200);
      const id = c.json.data.id;
      const grant = await node.request("/api/runtime-tokens", keys.adminToken, {
        name: scope,
        scope,
        allowedActions: [actionId],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [id],
      });
      assert.equal(grant.status, 200);
      return { id, token: grant.json.token, ref: grant.json.record.id };
    };
    const a = await create(first, "a"),
      b = await create(second, "b");
    const call = (node, owner, label = "a", id = owner.id, key = "shared") =>
      node.request(
        "/v1/actions/" + actionId,
        owner.token,
        { input: { label } },
        { "x-oo-connector-app-id": id, "Idempotency-Key": key },
      );
    const ongoing = call(first, a);
    await Promise.race([
      entered.promise,
      ongoing.then((x) => {
        throw Error("提前返回 " + x.status + " " + x.json.errorCode);
      }),
    ]);
    const overlap = await call(second, a);
    assert.equal(overlap.status, 409);
    first.worker.send("release");
    const applied = await ongoing;
    assert.equal(applied.status, 200);
    const replay = await call(second, a);
    assert.deepEqual(replay, applied);
    const changed = await call(second, a, "changed");
    assert.equal(changed.status, 409);
    assert.equal(changed.json.errorCode, "idempotency_key_conflict");
    const mismatchOld = await call(second, a, "b", b.id);
    assert.equal(mismatchOld.status, 409);
    const mismatch = await call(second, a, "b", b.id, "fresh");
    assert.equal(mismatch.status, 403);
    const separate = await call(first, b, "b");
    assert.equal(separate.status, 200);
    const deletion = await first.request(
      "/api/runtime-tokens/" + a.ref,
      keys.adminToken,
      undefined,
      {},
      "DELETE",
    );
    assert.equal(deletion.status, 200);
    const revoked = await call(second, a);
    assert.equal(revoked.status, 401);
    assert.deepEqual(effects, [
      ["one", "a"],
      ["one", "b"],
    ]);
    console.log(
      JSON.stringify(
        {
          gateways: 2,
          store: "postgresql",
          provider: "local-fixture",
          overlap: overlap.status,
          overlapCode: overlap.json.errorCode,
          first: applied.status,
          replaySame: true,
          changed: changed.status,
          changedBindingAndReusedKey: mismatchOld.status,
          wrongBinding: mismatch.status,
          separateScope: separate.status,
          afterRevoke: revoked.status,
          effects,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const { worker } of processes) if (worker.connected) worker.send("stop");
    for (const { exited } of processes) {
      const [code] = await exited;
      assert.equal(code, 0);
    }
  }
}
