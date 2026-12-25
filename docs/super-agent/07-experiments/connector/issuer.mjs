import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const info = console.info;
console.info = console.error;
const [project, folder] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(resolve(project, "src", p + ".ts")));
const deps = createRequire(resolve(folder, "package.json"));
const { Provider } = await import(pathToFileURL(deps.resolve("oidc-provider")));
const { SqliteRuntimeDatabase } = await load("server/storage/sqlite/runtime-store");
const { OAuthFlowService } = await load("oauth/oauth-flow-service");
const { OAuthClientConfigService } = await load("oauth/oauth-client-config-service");
const { OAuthCredentialRefreshService } = await load("oauth/oauth-credential-refresh-service");
const { CredentialResolver } = await load("credential-resolver");
const { ConnectionService } = await load("connection-service");
const { createCatalogStore } = await load("catalog-store");
const { setDefaultGuardedFetchDnsLookup } = await load("core/guarded-fetch");
const service = "sample";
const clientId = "research";
const clientSecret = randomUUID();
const origin = "https://issuer.invalid";
const auth = {
  type: "oauth2",
  authorizationUrl: origin + "/auth",
  tokenUrl: origin + "/token",
  revocationUrl: origin + "/token/revocation",
  scopes: ["openid", "offline_access", "profile"],
  pkce: { method: "S256" },
  tokenEndpointAuthMethod: "client_secret_post",
};
const catalog = createCatalogStore([
  {
    service,
    displayName: "Local",
    categories: ["Developer Tools"],
    authTypes: ["oauth2"],
    auth: [auth],
    actions: [],
  },
]);
const database = new SqliteRuntimeDatabase(":memory:");
const store = database.connectionStore;
const loader = { async loadCredentialValidators() {}, async loadProviderOAuthRuntime() {} };
const connections = new ConnectionService({ catalog, store, providerLoader: loader });
const clients = new OAuthClientConfigService({
  catalog,
  origin: "https://gateway.invalid",
  store: database.oauthClientConfigStore,
  environmentClients: new Map(),
});
const flow = new OAuthFlowService({
  connections,
  clientConfigs: clients,
  providerLoader: loader,
  states: database.oauthStateStore,
  requests: database.connectionRequestStore,
});
const oauthCredentials = new OAuthCredentialRefreshService(clients, loader);
const resolver = new CredentialResolver({ store, oauthCredentials });
const requests = [];
const trace = { protocol: "oidc-provider@9.16.3", gateway: "v1.13.0", requests, interaction: [] };
const server = createServer();
const transport = globalThis.fetch;
let stage = "setup";
try {
  await clients.upsertConfig({ service, clientId, clientSecret, extra: {} });
  const redirect = clients.expectedRedirectUri(service, await clients.getConfig(service));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const issuer = "http://127.0.0.1:" + server.address().port;
  const accountId = "synthetic-researcher";
  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: clientId,
        client_secret: clientSecret,
        token_endpoint_auth_method: "client_secret_post",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    ],
    features: { devInteractions: { enabled: false }, revocation: { enabled: true } },
    cookies: { keys: [randomUUID(), randomUUID()] },
    pkce: { required: () => true },
    issueRefreshToken: () => true,
    rotateRefreshToken: () => true,
    findAccount: async (_, id) => ({
      accountId: id,
      async claims() {
        return { sub: id };
      },
    }),
    interactions: { url: (_, i) => "/local/" + i.uid },
  });
  let denied = false;
  const callback = provider.callback();
  async function interaction(req, res) {
    const { prompt, params, session, grantId } = await provider.interactionDetails(req, res);
    trace.interaction.push(prompt.name);
    if (denied)
      return provider.interactionFinished(req, res, {
        error: "access_denied",
        error_description: "synthetic refusal",
      });
    if (prompt.name === "login")
      return provider.interactionFinished(
        req,
        res,
        { login: { accountId } },
        { mergeWithLastSubmission: false },
      );
    assert.equal(prompt.name, "consent");
    const grant = grantId
      ? await provider.Grant.find(grantId)
      : new provider.Grant({ accountId: session.accountId, clientId: params.client_id });
    grant.addOIDCScope(params.scope);
    return provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } });
  }
  server.on("request", (req, res) => {
    if (req.url.startsWith("/local/")) {
      void interaction(req, res).catch((e) => {
        console.error("interaction", e.name);
        res.writeHead(500).end();
      });
    } else callback(req, res);
  });
  // Only translate the reserved test origin. No public DNS lookup, no real tokens.
  setDefaultGuardedFetchDnsLookup(null);
  const transportLocal = async (url, init = {}) => {
    const address = new URL(url);
    assert.equal(address.origin, origin);
    assert(["/token", "/token/revocation"].includes(address.pathname));
    const out = await transport(issuer + address.pathname, { ...init, redirect: "manual" });
    requests.push({
      operation: new URLSearchParams(init.body).get("grant_type") ?? "revoke",
      status: out.status,
    });
    return out;
  };
  globalThis.fetch = transportLocal;
  async function signIn(label, refuse = false) {
    denied = refuse;
    const { state, authorizationUrl } = await flow.startAuthorization({
      service,
      connectionName: label,
      scope: "lab-a",
    });
    let next = new URL(authorizationUrl);
    assert.equal(next.origin, origin);
    assert.equal(next.searchParams.get("code_challenge_method"), "S256");
    assert(next.searchParams.get("code_challenge"));
    assert.equal(next.searchParams.get("redirect_uri"), redirect);
    next = new URL(next.pathname + next.search, issuer);
    const jar = new Map();
    for (let i = 0; i < 15; i++) {
      assert.equal(next.origin, issuer);
      const r = await transport(next, {
        redirect: "manual",
        headers: { cookie: [...jar].map(([k, v]) => k + "=" + v).join("; ") },
        signal: AbortSignal.timeout(5000),
      });
      for (const val of r.headers.getSetCookie()) {
        const part = val.split(";")[0];
        const key = part.slice(0, part.indexOf("="));
        jar.set(key, part.slice(key.length + 1));
      }
      if (!r.headers.has("location")) throw new Error("no issuer redirect, status=" + r.status);
      next = new URL(r.headers.get("location"), issuer);
      if (next.origin !== new URL(redirect).origin) continue;
      assert.equal(next.pathname, new URL(redirect).pathname);
      assert(next.searchParams.get("state") === state);
      if (refuse) {
        assert.equal(next.searchParams.get("error"), "access_denied");
        assert(!next.searchParams.get("code"));
        assert(!(await store.get(service, label)));
        return;
      }
      const code = next.searchParams.get("code");
      assert(code);
      const input = { state, code };
      await flow.completeAuthorization(input);
      const count = requests.length;
      await assert.rejects(flow.completeAuthorization(input));
      assert.equal(requests.length, count);
      return store.get(service, label);
    }
    throw new Error("redirect budget exceeded");
  }
  stage = "refuse";
  await signIn("refused", true);
  trace.refusal = { created: false, requests: requests.length };
  stage = "approve";
  const installed = await signIn("work");
  assert(installed && installed.credential.refreshToken && installed.credential.accessToken);
  trace.issued = {
    pkce: true,
    oneTimeState: true,
    access: true,
    refresh: true,
    scope: installed.scope,
  };
  stage = "scope";
  assert.equal(installed.scope, "lab-a");
  await assert.rejects(store.set(service, "work", installed.credential), {
    code: "connection_scope_conflict",
  });
  await assert.rejects(store.set(service, "work", installed.credential, "lab-b"), {
    code: "connection_scope_conflict",
  });
  trace.scopeConflicts = 2;
  stage = "expire";
  const old = installed.credential;
  const expired = await store.set(
    service,
    "work",
    { ...old, expiresAt: "2000-01-01T00:00:00.000Z" },
    installed.scope,
  );
  stage = "rotate";
  const results = await Promise.all([resolver.resolve(expired), resolver.resolve(expired)]);
  const rotated = (await store.get(service, "work")).credential;
  assert(rotated.refreshToken && rotated.refreshToken !== old.refreshToken);
  assert(
    rotated.accessToken !== old.accessToken &&
      results.every((r) => r.accessToken === rotated.accessToken),
  );
  trace.rotated = { consumers: results.length, refreshChanged: true, accessChanged: true };
  stage = "revoke";
  const outcome = await oauthCredentials.revoke(service, rotated);
  assert.equal(outcome, "done");
  stage = "invalid_grant";
  const revoked = await store.set(
    service,
    "work",
    { ...rotated, expiresAt: "2000-01-01T00:00:00.000Z" },
    installed.scope,
  );
  await assert.rejects(resolver.resolve(revoked), { code: "oauth_reauth_required" });
  const failed = await store.get(service, "work");
  assert(failed.credential.metadata.oauthReauthRequired);
  const n = requests.length;
  await assert.rejects(resolver.resolve(failed), { code: "oauth_reauth_required" });
  assert.equal(requests.length, n);
  trace.revocation = { outcome, requiresReconnect: true, repeatRequests: 0 };
  stage = "reconnect";
  const reconnected = await signIn("work");
  assert(reconnected.credential.accessToken !== rotated.accessToken);
  await resolver.resolve(reconnected);
  trace.reconnected = true;
  assert.deepEqual(
    requests.map((r) => [r.operation, r.status]),
    [
      ["authorization_code", 200],
      ["refresh_token", 200],
      ["revoke", 200],
      ["refresh_token", 400],
      ["authorization_code", 200],
    ],
  );
  assert.deepEqual(trace.interaction, ["login", "login", "consent", "login", "consent"]);
  console.log(JSON.stringify(trace, null, 2));
} catch (e) {
  console.error(
    "stage",
    stage,
    "error",
    e.name,
    "code",
    e.code,
    "calls",
    JSON.stringify(requests),
    JSON.stringify(trace.interaction),
  );
  console.error(
    e.stack
      ?.split("\n")
      .filter((l) => l.trim().startsWith("at "))
      .slice(0, 5)
      .join("\n"),
  );
  process.exitCode = 1;
} finally {
  globalThis.fetch = transport;
  console.info = info;
  setDefaultGuardedFetchDnsLookup(undefined);
  server.closeAllConnections();
  server.close();
  database.close();
}
