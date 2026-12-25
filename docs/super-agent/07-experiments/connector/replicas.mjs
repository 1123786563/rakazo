import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const source = resolve(process.argv[2]);
const actor = process.argv[3];
const guarded = process.argv[4] === "serialized";
const load = (part) => import(pathToFileURL(resolve(source, "src", part + ".ts")));
const dbUrl = validateDatabase(process.env.CI_POSTGRES_URL, "H");
const { PostgresRuntimeDatabase } = await load("server/storage/postgres/runtime-store");
const { migratePostgresRuntimeDatabase } = await load("server/storage/node-runtime-database");
const { Client } = createRequire(resolve(source, "package.json"))("pg");
const read = (store) => store.get("example", "shared");
const endpoint = "https://issuer.invalid/token";
if (actor) {
  const { CredentialResolver } = await load("credential-resolver");
  const { OAuthCredentialRefreshService } = await load("oauth/oauth-credential-refresh-service");
  const { setDefaultGuardedFetchDnsLookup } = await load("core/guarded-fetch");
  setDefaultGuardedFetchDnsLookup(null);
  const runtime = await PostgresRuntimeDatabase.open(dbUrl, { poolMax: 2 });
  const store = runtime.connectionStore;
  const auth = new OAuthCredentialRefreshService({
    getOAuthDefinition: () => ({
      type: "oauth2",
      tokenUrl: endpoint,
      tokenEndpointAuthMethod: "client_secret_post",
      scopes: [],
    }),
    getConfig: async () => ({ clientId: "fixture", clientSecret: "fixture", extra: {} }),
    resolveEndpointUrl: (_, url) => url,
  });
  const resolver = new CredentialResolver({ store, oauthCredentials: auth });
  const waits = new Map();
  process.on("message", (type) => waits.get(type)?.());
  const barrier = async (type) => {
    const incoming = Promise.withResolvers();
    waits.set(type, incoming.resolve);
    process.send(type);
    await incoming.promise;
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), endpoint);
    assert.equal(new URLSearchParams(init.body).get("refresh_token"), "demo");
    await barrier("issuer");
    return Response.json({
      access_token: "active-" + actor,
      refresh_token: "rotated-" + actor,
      expires_in: 3600,
      scope: "read",
    });
  };
  const lock = new Client({ connectionString: dbUrl, statement_timeout: 10000 });
  try {
    const initial = await read(store);
    assert.equal(initial.credential.accessToken, "expired");
    await barrier("ready");
    if (guarded) {
      await lock.connect();
      await lock.query("select pg_advisory_lock(735,9)");
    }
    try {
      const active = await resolver.resolve(guarded ? await read(store) : initial);
      assert(active.accessToken.startsWith("active-"));
      process.send({ outcome: "success" });
    } catch (e) {
      if (e.code !== "connection_not_found") throw e;
      process.send({ outcome: e.code });
    }
  } finally {
    globalThis.fetch = original;
    if (guarded) await lock.end();
    await runtime.close();
    process.disconnect();
  }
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
  await migratePostgresRuntimeDatabase({ connectionString: dbUrl });
  const first = await PostgresRuntimeDatabase.open(dbUrl, { poolMax: 2 });
  const second = await PostgresRuntimeDatabase.open(dbUrl, { poolMax: 2 });
  const result = {};
  async function race(mode) {
    await first.connectionStore.set("example", "shared", {
      authType: "oauth2",
      accessToken: "expired",
      tokenType: "Bearer",
      expiresAt: "2000-01-01T00:00:00.000Z",
      refreshToken: "demo",
      profile: { accountId: "test", displayName: "Test", grantedScopes: ["read", "write"] },
      metadata: { oauthAuthorizationId: "grant-" + mode },
    });
    const ready = [],
      requests = [],
      outcomes = [];
    const children = ["one", "two"].map((id) =>
      fork(fileURLToPath(import.meta.url), [source, id, mode], { timeout: 30000 }),
    );
    try {
      await Promise.all(
        children.map(
          (proc) =>
            new Promise((yes, no) => {
              proc.on("error", no);
              proc.on("exit", (code, signal) =>
                code === 0 ? yes() : no(new Error("worker " + code + " " + signal)),
              );
              proc.on("message", (m) => {
                if (m === "ready") {
                  ready.push(proc);
                  if (ready.length === 2) for (const peer of ready) peer.send("ready");
                } else if (m === "issuer") {
                  requests.push(proc);
                  if (mode === "serialized") proc.send("issuer");
                  else if (requests.length === 2) for (const peer of requests) peer.send("issuer");
                } else outcomes.push(m.outcome);
              });
            }),
        ),
      );
      assert.equal(ready.length, 2);
      assert.equal(requests.length, mode === "serialized" ? 1 : 2);
      assert.deepEqual(
        outcomes.sort(),
        mode === "serialized" ? ["success", "success"] : ["connection_not_found", "success"],
      );
      const saved = await read(second.connectionStore);
      assert.equal(saved.credential.metadata.oauthAuthorizationId, "grant-" + mode);
      assert.deepEqual(saved.credential.profile.grantedScopes, ["read"]);
      assert.match(saved.credential.refreshToken, /^rotated-(one|two)$/);
      return {
        consumers: ready.length,
        refreshes: requests.length,
        outcomes,
        identityPreserved: true,
        scopes: saved.credential.profile.grantedScopes,
      };
    } finally {
      for (const proc of children)
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    }
  }
  try {
    result.uncoordinated = await race("raw");
    result.withResourceLock = await race("serialized");
    const both = [first, second];
    const make = (index, change = {}) => ({
      keyHash: "fixture",
      requestHash: "request",
      claimId: "claim-" + index,
      now: "2026-12-01T00:00:00.000Z",
      expiresAt: "2026-12-02T00:00:00.000Z",
      ...change,
    });
    const claims = await Promise.all(both.map((d, i) => d.idempotencyStore.claim(make(i))));
    const acquired = claims.findIndex((x) => x.kind === "acquired");
    assert.deepEqual(claims.map((x) => x.kind).sort(), ["acquired", "in_progress"]);
    const reply = {
      status: 200,
      body: { success: true, message: "OK", data: { fixture: true }, meta: {} },
    };
    const owner = await both[acquired].idempotencyStore.complete({
      ...make(acquired),
      response: reply,
    });
    assert.equal(owner, true);
    const alternate = both[1 - acquired].idempotencyStore;
    const replay = await alternate.claim(make(3));
    assert.equal(replay.kind, "completed");
    assert.deepEqual(replay.response, reply);
    const conflict = await alternate.claim(make(4, { requestHash: "different" }));
    assert.equal(conflict.kind, "conflict");
    const stale = await alternate.claim(
      make(5, { now: "2026-12-03T00:00:00.000Z", expiresAt: "2026-12-04T00:00:00.000Z" }),
    );
    assert.equal(stale.kind, "acquired");
    result.claims = {
      concurrent: claims.map((x) => x.kind).sort(),
      replay: replay.kind,
      changedPayload: conflict.kind,
      afterExpiry: stale.kind,
    };
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await first.close();
    await second.close();
  }
}
