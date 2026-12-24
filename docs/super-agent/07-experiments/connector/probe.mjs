import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [sourcePath, sdkPath, mastraPath] = process.argv.slice(2);
assert.ok(sourcePath && sdkPath, "Pass the pinned upstream and SDK install directories");
const source = resolve(sourcePath);
const sdk = createRequire(join(resolve(sdkPath), "package.json"));
const { ConnectorError, OpenConnector } = await import(
  pathToFileURL(sdk.resolve("@oomol-lab/connector"))
);
const { createConnectorRuntime } = await import(
  pathToFileURL(join(source, "src/server/connector-runtime.ts"))
);
const { defineProviderAction } = await import(
  pathToFileURL(join(source, "src/core/provider-definition.ts"))
);
const { s } = await import(pathToFileURL(join(source, "src/core/json-schema.ts")));

const root = await mkdtemp(join(tmpdir(), "connector-exp09-"));
const origin = "http://connector.invalid";
const service = "fixture";
const actionId = "fixture.record";
const adminToken = "synthetic-admin";
const originalFetch = globalThis.fetch;
const effects = [];
let failAfterEffect = false;
let runtime;
const entered = Promise.withResolvers();
const release = Promise.withResolvers();

const action = defineProviderAction(service, {
  name: "record",
  description: "Record a synthetic receipt.",
  operationType: "write",
  inputSchema: s.requiredObject("Receipt", { label: s.nonEmptyString("Synthetic label") }),
  outputSchema: s.object("Record response", { receipt: s.number("Synthetic receipt") }),
});
const lookup = defineProviderAction(service, {
  name: "lookup",
  description: "Look up a synthetic receipt.",
  operationType: "read",
  inputSchema: action.inputSchema,
  outputSchema: s.object("Receipt lookup", { count: s.number("Matching receipts") }),
});

try {
  globalThis.fetch = async () => {
    throw new Error("EXP-09 has no network access");
  };
  const catalogDir = join(root, "catalog");
  await mkdir(catalogDir);
  await cp(join(source, "catalog/apps/ninjapear.json"), join(catalogDir, "ninjapear.json"));
  const options = {
    dataDir: join(root, "state"),
    publicOrigin: origin,
    authMode: "runtime_token",
    adminToken,
    runtimeToken: "synthetic-unscoped",
    encryptionKey: "synthetic-encryption-key",
    assets: { catalogDir, migrationDirectory: join(source, "migrations") },
    customProviders: [
      {
        definition: {
          service,
          displayName: "Fixture",
          categories: ["Productivity"],
          authTypes: ["api_key"],
          auth: [{ type: "api_key", label: "Fixture key" }],
          actions: [action, lookup],
        },
        load: async () => ({
          credentialValidators: { async apiKey() {} },
          executors: {
            [lookup.id]: async (input, context) => {
              const credential = await context.getCredential(service);
              const count = effects.filter(
                ({ key, label }) => key === credential.apiKey && input.label === label,
              ).length;
              return { ok: true, output: { count } };
            },
            [actionId]: async (input, context) => {
              const credential = await context.getCredential(service);
              assert.equal(credential.authType, "api_key");
              if (input.label === "overlap") {
                entered.resolve();
                await release.promise;
              }
              effects.push({ label: input.label, key: credential.apiKey });
              if (failAfterEffect) {
                failAfterEffect = false;
                throw new Error("Synthetic provider applied the write and lost the response");
              }
              return { ok: true, output: { receipt: effects.length } };
            },
          },
        }),
      },
    ],
  };
  runtime = await createConnectorRuntime(options);
  const request = async (path, { token, body, method = body ? "POST" : "GET", headers } = {}) => {
    const response = await runtime.fetch(
      new Request(origin + path, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: await response.json() };
  };
  const tenant = async (scope, extra = {}) => {
    const connection = await request(`/v1/connections/${service}/connect/api-key`, {
      token: adminToken,
      body: { scope, apiKey: `synthetic-${scope}` },
    });
    assert.equal(connection.status, 200, JSON.stringify(connection.json));
    const { data } = connection.json;
    const creation = await request("/api/runtime-tokens", {
      token: adminToken,
      body: {
        name: scope,
        scope,
        allowedActions: [actionId],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [data.id],
        ...extra,
      },
    });
    assert.equal(creation.status, 200, JSON.stringify(creation.json));
    return {
      token: creation.json.token,
      tokenId: creation.json.record.id,
      id: data.id,
      alias: data.alias,
    };
  };
  const localFetch = (url, init) => {
    assert.equal(new URL(url).origin, origin);
    return runtime.fetch(new Request(url, init));
  };
  const a = await tenant("tenant-a");
  const b = await tenant("tenant-b", { allowedConnections: [] });
  const open = new OpenConnector({
    baseUrl: origin,
    runtimeToken: a.token,
    fetch: localFetch,
    maxRetries: 0,
  });
  assert.deepEqual(
    (await open.apps.list()).map(({ id }) => id),
    [a.id],
  );
  const metadata = await open.catalog.action(actionId);
  assert.equal(metadata.inputSchema.properties.label.type, "string");
  assert.equal(metadata.operationType, "write");
  assert.ok((await open.catalog.actions(service)).some(({ id }) => id === actionId));
  assert.ok((await open.catalog.search("receipt", { service })).some(({ id }) => id === actionId));
  const sdkWrite = await open.executeRaw(actionId, { label: "sdk" }, { connectionName: a.alias });
  assert.equal(sdkWrite.data.receipt, 1);
  assert.ok(sdkWrite.executionId);
  assert.deepEqual(effects, [{ label: "sdk", key: "synthetic-tenant-a" }]);
  await assert.rejects(open.execute(actionId, {}), (error) => {
    return (
      error instanceof ConnectorError && error.status === 400 && error.code === "invalid_input"
    );
  });
  await assert.rejects(open.catalog.action("fixture.missing"), (error) => {
    return (
      error instanceof ConnectorError && error.status === 404 && error.code === "unknown_action"
    );
  });

  const stableCall = (tenant, key, label = "stable", connectionId = tenant.id) =>
    request(`/v1/actions/${actionId}`, {
      token: tenant.token,
      headers: { "x-oo-connector-app-id": connectionId, "Idempotency-Key": key },
      body: { input: { label } },
    });

  const blockedConnection = await stableCall(a, "blocked", "cross", b.id);
  assert.equal(blockedConnection.status, 403);
  assert.equal(blockedConnection.json.errorCode, "connection_not_allowed");
  const cross = await stableCall(b, "cross", "cross", a.id);
  assert.equal(cross.status, 404, JSON.stringify(cross.json));
  assert.equal(effects.length, 1);
  const noAuth = await stableCall({ id: a.id }, "no-auth");
  assert.equal(noAuth.status, 401);
  assert.equal(effects.length, 1);

  const first = await stableCall(a, "shared");
  assert.equal(first.status, 200);
  const replay = await stableCall(a, "shared");
  assert.deepEqual(replay, first);
  assert.equal(effects.length, 2);
  const conflict = await stableCall(a, "shared", "changed");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.errorCode, "idempotency_key_conflict");
  assert.equal(effects.length, 2);
  const otherScope = await stableCall(b, "shared");
  assert.equal(otherScope.status, 200);
  assert.equal(effects.at(-1).key, "synthetic-tenant-b");

  failAfterEffect = true;
  const ambiguous = await stableCall(a, "ambiguous", "accepted");
  assert.equal(effects.length, 4);
  assert.equal(ambiguous.json.success, false);
  const afterAmbiguous = await stableCall(a, "ambiguous", "accepted");
  assert.deepEqual(afterAmbiguous, ambiguous);
  assert.equal(effects.length, 4);

  let attempts = 0;
  const retrying = new OpenConnector({
    baseUrl: origin,
    runtimeToken: a.token,
    fetch: async (url, init) => {
      const response = await localFetch(url, init);
      if (++attempts === 1) throw new TypeError("Synthetic response loss after gateway completion");
      return response;
    },
  });
  await retrying.execute(actionId, { label: "without-idempotency" }, { connectionName: a.alias });
  assert.equal(attempts, 2);
  assert.equal(effects.filter(({ label }) => label === "without-idempotency").length, 2);

  assert.equal(effects.length, 6);
  const advanced =
    mastraPath &&
    (await (
      await import("./http.mjs")
    ).exercise({
      source,
      mastraPath,
      OpenConnector,
      actionId,
      a,
      b,
      effects,
      originalFetch,
      entered,
      release,
      dispatch: (request) => runtime.fetch(request),
      async reopen(expireKey) {
        await runtime.close();
        if (expireKey) {
          // 只把临时库中指定回执的过期时间移到过去，验证真实网关下次认领的行为。
          const { hashIdempotencyKey } = await import(
            pathToFileURL(join(source, "src/server/actions/action-idempotency.ts"))
          );
          const db = new DatabaseSync(join(root, "state", "connect.sqlite"));
          try {
            const changed = db
              .prepare(
                "UPDATE idempotency_records SET expires_at = ? WHERE key_hash = ? AND state = 'completed'",
              )
              .run("2000-01-01T00:00:00.000Z", hashIdempotencyKey(expireKey, "tenant-a"));
            assert.equal(changed.changes, 1);
          } finally {
            db.close();
          }
        }
        runtime = await createConnectorRuntime(options);
      },
      async replaceToken(allowedActions = [actionId]) {
        const res = await request("/api/runtime-tokens", {
          token: adminToken,
          body: {
            name: "replacement",
            scope: "tenant-a",
            allowedActions,
            blockedActions: [],
            allowedProxies: [],
            allowedConnections: [a.id],
          },
        });
        assert.equal(res.status, 200);
        return res.json.token;
      },
    }));
  const beforeRevoke = effects.length;
  const revoked = await request(`/api/runtime-tokens/${a.tokenId}`, {
    token: adminToken,
    method: "DELETE",
  });
  assert.equal(revoked.status, 200);
  assert.equal((await stableCall(a, "shared")).status, 401);
  assert.equal(effects.length, beforeRevoke);
  console.log(
    JSON.stringify(
      {
        sdk: {
          catalog: "fixture.record",
          operationType: metadata.operationType,
          scopedApps: 1,
          receipt: 1,
        },
        denials: {
          badInput: 400,
          unknownAction: 404,
          connectionNotAllowed: blockedConnection.status,
          crossScope: cross.status,
          missingToken: noAuth.status,
        },
        idempotency: {
          replay: first.status,
          conflict: conflict.status,
          otherScope: otherScope.status,
          revokedToken: 401,
        },
        ambiguous: { status: ambiguous.status, code: ambiguous.json.errorCode, providerEffects: 1 },
        sdkDefaultRetry: { attempts, providerEffects: 2 },
        advanced,
      },
      null,
      2,
    ),
  );
} finally {
  release.resolve();
  await runtime?.close();
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
