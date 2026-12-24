import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const load = (file) => import(pathToFileURL(resolve(process.argv[2], "src", file + ".ts")));
const { createCatalogStore } = await load("catalog-store");
const { ActionPolicyService } = await load("core/action-policy");
const { provider } = await load("providers/github/definition");
const { ProviderLoader } = await load("providers/provider-loader");
const { createConnectApp } = await load("server/connect-app");
const { TransitFileService } = await load("server/files/transit-files");
const { PlainTextSecretCodec } = await load("server/secrets/secret-codec-core");
const { RuntimeTokenService } = await load("server/storage/runtime-token-service");
const { SqliteRuntimeDatabase } = await load("server/storage/sqlite/runtime-store");
const db = new SqliteRuntimeDatabase(":memory:");
const inbox = new DatabaseSync(":memory:");
inbox.exec(
  "CREATE TABLE events(binding TEXT, delivery TEXT, digest TEXT NOT NULL, PRIMARY KEY(binding, delivery))",
);
const add = inbox.prepare("INSERT OR IGNORE INTO events VALUES (?,?,?)");
const stored = inbox.prepare("SELECT digest FROM events WHERE binding=? AND delivery=?");
const hooks = new Map();
let sequence = 0;
let connector;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw new Error("外部网络未启用");
};

try {
  // 仅替换订阅供应商的 HTTP 代理。Trigger 执行、回调验签和持久化用上游模块。
  const providerLoader = new ProviderLoader({
    github: async () => ({
      ...(await load("providers/github/executors")),
      async proxy(request, context) {
        const credential = await context.getCredential("github");
        assert.equal(credential.apiKey, "fixture");
        const id = Number(request.endpoint.split("/").at(-1));
        let data;
        let status = 200;
        switch (request.method) {
          case "GET":
            data = request.endpoint.endsWith("/hooks") ? [...hooks.values()] : hooks.get(id);
            break;
          case "POST":
            data = { ...request.body, id: ++sequence };
            hooks.set(sequence, data);
            status = 201;
            break;
          case "PATCH":
            assert.ok(hooks.has(id));
            data = { ...hooks.get(id), ...request.body };
            hooks.set(id, data);
            break;
          case "DELETE":
            assert.equal(hooks.delete(id), true);
            status = 204;
            break;
          default:
            throw new Error("不支持的订阅操作");
        }
        return { ok: true, response: { status, headers: {}, data } };
      },
    }),
  });
  const connection = await db.connectionStore.set("github", "work", {
    authType: "api_key",
    apiKey: "fixture",
    values: { apiKey: "fixture" },
    profile: { accountId: "fixture", displayName: "Fixture", grantedScopes: [] },
    metadata: { providerAccountVerified: true },
  });
  const tokenService = new RuntimeTokenService(db.runtimeTokenStore);
  const issue = (grants) =>
    tokenService.createToken("Fixture", {
      allowedActions: [],
      blockedActions: ["*"],
      allowedProxies: [],
      allowedConnections: [connection.id],
      allowedTriggers: grants,
    });
  const trigger = "github.on_repo_event";
  const owner = await issue([trigger]);
  const other = await issue([trigger]);
  const restricted = await issue([]);
  const publicOrigin = "https://connector.invalid";
  connector = await createConnectApp({
    catalog: createCatalogStore([provider]),
    providerLoader,
    runtimeDatabase: db,
    transitFiles: new TransitFileService({
      rootDir: process.env.TMPDIR,
      publicOrigin,
      ttlSeconds: 60,
      maxBytes: 1024,
    }),
    publicOrigin,
    secretCodec: new PlainTextSecretCodec(),
    adminToken: "fixture-admin",
    runtimeToken: "fixture-runtime",
    actionPolicy: new ActionPolicyService(),
    serveDocumentation: false,
  });
  async function call(body, auth = owner) {
    const res = await connector.app.request(
      "/v1/providers/github/triggers/" + trigger + "/execute",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + auth.token,
          "content-type": "application/json",
          "x-oo-connector-app-id": connection.id,
        },
        body: JSON.stringify(body),
      },
    );
    const json = await res.json();
    return { status: res.status, data: json.data, code: json.errorCode };
  }
  const setup = {
    operation: "reconcile",
    config: { owner: "fixture", repo: "demo", events: ["issues"] },
    endpointUrl: "https://receiver.invalid/events",
    active: true,
    requestKey: "binding",
  };
  const denied = await call(setup, restricted);
  assert.equal(denied.status, 403);
  assert.equal(hooks.size, 0);
  const first = await call(setup);
  assert.equal(first.status, 200);
  assert.equal(hooks.size, 1);
  const id = first.data.subscription.id;
  const record = await db.triggerStore.getFlowTrigger(id);
  const raw = JSON.stringify({ action: "opened", issue: { number: 7 } });
  const signed = (body) => ({
    operation: "receive",
    subscriptionId: id,
    method: "POST",
    admit: true,
    current: true,
    headers: {
      "content-type": "application/json",
      "x-github-event": "issues",
      "x-github-delivery": "delivery-7",
      "x-hub-signature-256":
        "sha256=" + createHmac("sha256", record.callbackSecret).update(body).digest("hex"),
    },
    query: { connector_subscription: record.callbackNonce },
    rawBody: Buffer.from(body).toString("base64"),
  });
  const request = signed(raw);
  async function receive(payload = request, auth = owner) {
    const { status, data } = await call(payload, auth);
    if (status !== 200) return { status, inserted: 0 };
    assert.ok(!JSON.stringify(data).includes(record.callbackSecret));
    const { result, subscription } = data;
    if (result.outcome !== "event") return { status: result.status, inserted: 0 };
    assert.equal(subscription.id, id);
    assert.equal(result.dedupeKey, "delivery-7");
    const digest = createHash("sha256")
      .update(Buffer.from(payload.rawBody, "base64"))
      .digest("hex");
    const inserted = add.run("binding-v1", result.dedupeKey, digest).changes;
    const conflict = stored.get("binding-v1", result.dedupeKey).digest !== digest;
    return { status, outcome: result.outcome, inserted, conflict };
  }
  const good = await receive();
  const duplicate = await receive();
  const changed = await receive(signed(JSON.stringify({ action: "opened", issue: { number: 8 } })));
  const altered = await receive({ ...request, rawBody: Buffer.from(raw + " ").toString("base64") });
  const noNonce = await receive({ ...request, query: {} });
  const wrongOwner = await receive(request, other);
  const retired = await call({ ...setup, active: false, subscriptionId: id });
  assert.equal(retired.status, 200);
  assert.equal(hooks.size, 0);
  assert.equal((await call(setup)).status, 200);
  const stale = await receive();
  await db.runtimeTokenStore.revoke(owner.record.id);
  const revoked = await receive();
  const rows = inbox.prepare("SELECT count(*) AS n FROM events").get().n;
  const report = {
    denied: denied.status,
    good,
    duplicate,
    changed,
    altered,
    noNonce,
    wrongOwner,
    stale,
    revoked,
    rows,
  };
  assert.deepEqual(good, { status: 200, outcome: "event", inserted: 1, conflict: false });
  assert.deepEqual(duplicate, { status: 200, outcome: "event", inserted: 0, conflict: false });
  assert.deepEqual(changed, { status: 200, outcome: "event", inserted: 0, conflict: true });
  for (const entry of [altered, noNonce, wrongOwner, stale]) {
    assert.deepEqual(entry, { status: 404, inserted: 0 });
  }
  assert.deepEqual(revoked, { status: 401, inserted: 0 });
  assert.equal(rows, 1);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await connector?.triggerMaintenance.close();
  await connector?.saasCleanup.close();
  db.close();
  inbox.close();
  globalThis.fetch = originalFetch;
}
