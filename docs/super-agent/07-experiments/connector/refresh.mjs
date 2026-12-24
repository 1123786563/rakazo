import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const load = (file) => import(pathToFileURL(resolve(process.argv[2], "src", file + ".ts")));
const { SqliteRuntimeDatabase } = await load("server/storage/sqlite/runtime-store");
const { CredentialResolver } = await load("credential-resolver");
const { OAuthCredentialRefreshService } = await load("oauth/oauth-credential-refresh-service");
const { setDefaultGuardedFetchDnsLookup } = await load("core/guarded-fetch");
setDefaultGuardedFetchDnsLookup(null);
const database = new SqliteRuntimeDatabase(":memory:");
const store = database.connectionStore;
const endpoint = "https://issuer.invalid/token";
const oauthCredentials = new OAuthCredentialRefreshService({
  getOAuthDefinition: () => ({
    type: "oauth2",
    tokenUrl: endpoint,
    tokenEndpointAuthMethod: "client_secret_post",
    scopes: [],
  }),
  getConfig: async () => ({ clientId: "fixture", clientSecret: "fixture", extra: {} }),
  resolveEndpointUrl: (_, url) => url,
});
const makeResolver = () => new CredentialResolver({ store, oauthCredentials });
const resolver = makeResolver();
const credential = (label) => ({
  authType: "oauth2",
  accessToken: "expired-" + label,
  tokenType: "Bearer",
  expiresAt: "2000-01-01T00:00:00.000Z",
  refreshToken: "synthetic-" + label,
  profile: { accountId: "fixture", displayName: "Fixture", grantedScopes: ["read", "write"] },
  metadata: { oauthAuthorizationId: label },
});
const start = (label) => store.set("example", "work", credential(label));
const current = () => store.get("example", "work");
const response = (label) =>
  Response.json({
    access_token: "active-" + label,
    refresh_token: "rotated-" + label,
    expires_in: 3600,
    scope: "read",
  });
const original = globalThis.fetch;
let respond;
let calls = 0;
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), endpoint);
  assert.equal(init.method, "POST");
  const form = new URLSearchParams(init.body);
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.ok(form.get("refresh_token")?.startsWith("synthetic-"));
  calls++;
  return respond(calls);
};
const result = {};
try {
  const expired = await start("one");
  respond = () => response("one");
  const pair = await Promise.all([resolver.resolve(expired), resolver.resolve(expired)]);
  assert.equal(calls, 1);
  assert.equal(pair[0].accessToken, "active-one");
  assert.deepEqual(pair[0], pair[1]);
  const persisted = await current();
  assert.equal(persisted.credential.refreshToken, "rotated-one");
  assert.deepEqual(persisted.credential.profile.grantedScopes, ["read"]);
  await resolver.resolve(persisted);
  assert.equal(calls, 1);
  result.oneResolver = {
    requests: calls,
    consumers: pair.length,
    rotated: true,
    scopes: persisted.credential.profile.grantedScopes,
  };

  // 两个独立实例都越过读取点之后才放行，确定性地模拟并发刷新。
  const shared = await start("two");
  calls = 0;
  const barrier = Promise.withResolvers();
  respond = async (order) => {
    if (order === 2) barrier.resolve();
    await barrier.promise;
    return response("two-" + order);
  };
  const race = await Promise.allSettled([resolver.resolve(shared), makeResolver().resolve(shared)]);
  assert.equal(calls, 2);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = race.find((item) => item.status === "rejected").reason.code;
  assert.equal(rejected, "connection_not_found");
  assert.match((await current()).credential.refreshToken, /^rotated-two-[12]$/);
  result.twoResolvers = { requests: calls, persisted: 1, staleResult: rejected };

  const stale = await start("before-reconnect");
  calls = 0;
  respond = async () => {
    await start("replacement");
    return response("before-reconnect");
  };
  await assert.rejects(resolver.resolve(stale), { code: "connection_not_found" });
  assert.equal((await current()).credential.metadata.oauthAuthorizationId, "replacement");
  result.concurrentReconnect = { requests: calls, replacementPreserved: true };

  const revoked = await start("invalid");
  calls = 0;
  respond = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  await assert.rejects(resolver.resolve(revoked), { code: "oauth_reauth_required" });
  const stored = await current();
  assert.equal(stored.credential.metadata.oauthReauthRequired, true);
  await assert.rejects(resolver.resolve(stored), { code: "oauth_reauth_required" });
  assert.equal(calls, 1);
  result.refused = {
    requests: calls,
    reconnectRequired: stored.credential.metadata.oauthReauthRequired,
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  database.close();
  globalThis.fetch = original;
}
