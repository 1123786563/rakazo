import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export async function exercise({
  source, mastraPath, OpenConnector, actionId, a, b, effects, originalFetch,
  entered, release, dispatch, reopen, replaceToken,
}) {
  const runtimeRequire = createRequire(resolve(source, "package.json"));
  const bridgeRequire = createRequire(resolve(mastraPath, "package.json"));
  const { serve } = runtimeRequire("@hono/node-server");
  const { createTool } = bridgeRequire("@mastra/core/tools");
  const { RequestContext } = bridgeRequire("@mastra/core/request-context");
  const { z } = bridgeRequire("zod");
  const server = serve({ fetch: dispatch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const fetchLocal = (url, init) => {
    assert.equal(new URL(url).origin, baseUrl);
    return originalFetch(url, { ...init, redirect: "error" });
  };
  const count = (name) => effects.filter(({ label }) => label === name).length;
  const summary = {};
  const invoke = async (label, key, token = a.token, connection = a.id) => {
    const response = await fetchLocal(baseUrl + "/v1/actions/" + actionId, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token, "content-type": "application/json",
        "x-oo-connector-app-id": connection, "Idempotency-Key": key,
      },
      body: JSON.stringify({ input: { label } }),
    });
    return { status: response.status, ...await response.json() };
  };
  try {
    const config = { baseUrl, runtimeToken: a.token, fetch: fetchLocal, maxRetries: 0 };
    const gateway = new OpenConnector(config);
    const health = await gateway.health();
    assert.equal(health.ok, true);
    assert.equal((await gateway.catalog.action(actionId)).operationType, "write");
    assert.deepEqual((await gateway.apps.list()).map((app) => app.id), [a.id]);
    const cross = await invoke("cross-http", "cross-http", a.token, b.id);
    assert.equal(cross.status, 403);
    assert.equal(count("cross-http"), 0);
    summary.transport = { protocol: "loopback-http", ready: health.ok, crossTenant: cross.status };

    const pending = invoke("overlap", "pending-key");
    await Promise.race([entered.promise, pending.then(() => assert.fail("首请求没有进入执行器"))]);
    let overlapping;
    try {
      overlapping = await invoke("overlap", "pending-key");
      assert.equal(overlapping.status, 409);
      assert.equal(overlapping.errorCode, "idempotency_request_in_progress");
    } finally {
      release.resolve();
    }
    assert.equal((await pending).status, 200);
    assert.equal(count("overlap"), 1);
    summary.concurrent = { duplicate: overlapping.status, code: overlapping.errorCode, writes: count("overlap") };

    let attempts = 0;
    const noRetry = new OpenConnector({
      ...config,
      fetch: async (url, init) => {
        attempts++;
        const response = await fetchLocal(url, init);
        assert.equal(response.status, 200);
        await response.arrayBuffer();
        throw new TypeError("合成的回执丢失");
      },
    });
    await assert.rejects(noRetry.execute(actionId, { label: "lost" }, { connectionName: a.alias }),
      (error) => error.status === 0);
    assert.equal(attempts, 1);
    assert.equal(count("lost"), 1);
    summary.retryDisabled = { attempts, writes: count("lost"), clientState: "unknown" };

    // 观察者保留原始响应，但模拟的调用者没有收到回执。
    const lost = await invoke("durable", "approved-once");
    assert.equal(lost.status, 200);
    assert.ok(lost.meta.executionId);
    await reopen();
    const replay = await invoke("durable", "approved-once");
    assert.deepEqual(replay, lost);
    const changed = await invoke("different", "approved-once");
    assert.equal(changed.status, 409);
    const rotated = await invoke("durable", "approved-once", await replaceToken());
    assert.equal(rotated.status, 409);
    assert.equal(rotated.errorCode, "idempotency_key_conflict");
    assert.equal(count("durable"), 1);
    assert.equal(count("different"), 0);
    summary.reopened = { status: replay.status, sameExecution: replay.meta.executionId === lost.meta.executionId,
      changed: changed.status, rotated: rotated.status, writes: count("durable") };

    // 本地合约原型。选择器、审批快照和键只从服务端读取。
    const binding = { revision: 1, enabled: true };
    const approval = Object.freeze({ subject: "member", revision: 1, label: "approved", key: "tool-key" });
    const provider = {
      async execute(input, subject) {
        if (!binding.enabled || subject !== approval.subject ||
            binding.revision !== approval.revision || input.label !== approval.label) {
          return { state: "denied" };
        }
        const answer = await invoke(input.label, approval.key);
        assert.equal(answer.status, 200);
        assert.equal(answer.meta.actionId, actionId);
        assert.ok(answer.meta.executionId);
        return { state: "confirmed", receipt: answer.data.receipt };
      },
    };
    const tool = createTool({
      id: "record_receipt", description: "记录已批准的合成回执",
      inputSchema: z.strictObject({ label: z.string().min(1) }),
      outputSchema: z.discriminatedUnion("state", [
        z.strictObject({ state: z.literal("denied") }),
        z.strictObject({ state: z.literal("confirmed"), receipt: z.number().int() }),
      ]),
      execute: (input, context) => provider.execute(input, context?.requestContext?.get("subject")),
    });
    const context = new RequestContext();
    const execute = (input) => tool.execute(input, { requestContext: context });
    const valid = { label: approval.label };
    assert.deepEqual(await execute(valid), { state: "denied" });
    context.set("subject", "member");
    assert.deepEqual(await execute({ label: "unapproved" }), { state: "denied" });
    const invalid = await execute({ ...valid, scope: "tenant-b", connection: b.id });
    assert.equal(invalid.error, true);
    assert.equal(count("approved"), 0);
    const confirmed = await execute(valid);
    assert.equal(confirmed.state, "confirmed");
    assert.ok(Number.isInteger(confirmed.receipt));
    assert.deepEqual(await execute(valid), confirmed);
    binding.revision++;
    assert.deepEqual(await execute(valid), { state: "denied" });
    assert.equal(count("approved"), 1);
    assert.equal(count("unapproved"), 0);
    assert.deepEqual(Object.keys(confirmed).sort(), ["receipt", "state"]);
    summary.mastra = { result: confirmed.state, output: Object.keys(confirmed).sort(),
      rejectedExtraInput: invalid.error, missingSubject: "denied", changedContent: "denied",
      changedRevision: "denied", writesAfterReplay: count("approved") };
    return summary;
  } finally {
    release.resolve();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
