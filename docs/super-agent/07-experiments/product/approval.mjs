import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

validateDatabase(process.env.DATABASE_MIGRATION_URL, "A");
const dataDir = dirname(process.env.RAKAZO_TEST_RESULT);
const root = resolve("packages/testkit");
const req = createRequire(resolve(root, "package.json"));
const pkg = (name) => import(pathToFileURL(req.resolve(name)));
const local = (name) => import(pathToFileURL(resolve(root, "src", name + ".ts")));
const { runTrial } = await local("evals/runner");
const { startModelEmulator } = await local("model-emulator");
const { EvalSandboxProvider } = await local("evals/sandbox");
const { observeToolCalls } = await local("evals/tool-calls");
const { createApp } = await pkg("@rakazo/api/app");
const { PiAgentRuntime } = await pkg("@rakazo/adapters");
const { sessionCookieHeader } = await local("index");
const origin = "http://127.0.0.1:5173";
const key = "offline-check";
const operation = "CRM_CREATE_NOTE";
const args = { recordId: "customer-1", text: "三份测试材料已核对" };
const output = [];
const diag = (...items) => console.error("SA_DIAG", ...items);
async function exercise(mode) {
  const trace = { mode, requests: [], modelTurns: 0 };
  const actions = [];
  const model = await startModelEmulator({
    apiKey: key,
    steps: [
      {
        expect(r) {
          trace.modelTurns++;
          trace.available = r.tools.some((t) => t.function.name === operation);
        },
        response: { type: "tool", name: operation, id: "trial-note", arguments: args },
      },
      {
        expect() {
          trace.modelTurns++;
        },
        response: { type: "text", text: "已结束本次请求。" },
      },
    ],
  });
  let committed;
  try {
    const result = await runTrial(
      {
        id: "receipt-consent-" + mode,
        purpose: "只使用内存 CRM 的双会话授权测试",
        steps: [{ ask: "在演练客户记录中追加一条已核对的备注。" }],
        connections: ["CRM"],
        approvalTool: operation,
        grade(e) {
          trace.notes = e.notes.length;
          trace.writes = e.calls?.filter((x) => x.outcome === "write").length;
          return [{ id: "effects", pass: trace.notes === (committed === "allow" ? 1 : 0) }];
        },
      },
      1,
      {
        connection: {
          provider: model.model.provider,
          modelId: model.model.id,
          baseUrl: model.baseUrl,
          apiKey: key,
          contextWindow: 160000,
          maxTokens: 4096,
        },
        timeoutMs: 60000,
        maxToolCalls: 5,
        createApp: async (composio, messaging) => {
          const handles = await createApp({
            runtime: observeToolCalls(new PiAgentRuntime(), actions, []),
            sandbox: new EvalSandboxProvider(),
            databaseUrl: process.env.DATABASE_URL,
            realtimeDatabaseUrl: process.env.REALTIME_DATABASE_URL,
            authUrl: origin,
            webOrigin: origin,
            dataDir,
            sandboxProvider: "fake",
            agentRuntime: "pi",
            wakeupDriver: "memory",
            signupsEnabled: "true",
            composio,
            messaging,
            encryptionKey: "synthetic-product-probe-only-32chars",
          });
          let owner, peer, foreign;
          async function auth(action, body) {
            const r = await handles.app.request("/api/auth/" + action + "/email", {
              method: "POST",
              headers: { "content-type": "application/json", origin },
              body: JSON.stringify(body),
            });
            assert.equal(r.status, 200);
            const cookie = sessionCookieHeader(r);
            assert(cookie);
            return cookie;
          }
          const app = {
            request: async (input, init) => {
              const path = new URL(input, origin).pathname;
              let res = await handles.app.request(input, init);
              if (path === "/api/auth/sign-up/email") {
                const { email, password } = JSON.parse(init.body);
                assert(email.endsWith("@example.test") && email.startsWith("eval-"));
                owner = sessionCookieHeader(res);
                peer = await auth("sign-in", { email, password });
                assert.notEqual(owner, peer);
                foreign = await auth("sign-up", {
                  email: "other-" + randomUUID() + "@example.test",
                  password: "synthetic-other-eval-16",
                  name: "Other Trial",
                });
              }
              if (path === "/rpc/threads/get" && !trace.waiting) {
                const view = (await res.clone().json()).json;
                const pending = view.messages.find((m) =>
                  m.blocks.some(
                    (b) => b.kind === "ask" && b.status === "pending" && b.approvalEffectId,
                  ),
                );
                if (!pending) {
                  diag(
                    "view",
                    view.messages
                      .flatMap((m) => m.blocks)
                      .map((b) => b.kind)
                      .join(","),
                  );
                  return res;
                }
                const card = pending.blocks.find((b) => b.approvalEffectId);
                trace.waiting = card.status;
                trace.before = composio.notes?.length;
                const ref = {
                  botId: JSON.parse(init.body).json.botId,
                  runId: pending.runId,
                  messageId: pending.id,
                  approvalEffectId: card.approvalEffectId,
                  expectedThreadId: view.threadId,
                };
                const submit = async (cookie, answer, extra = {}) => {
                  const response = await handles.app.request("/rpc/threads/answer", {
                    method: "POST",
                    headers: { "content-type": "application/json", cookie, origin },
                    body: JSON.stringify({ json: { ...ref, answer, ...extra } }),
                  });
                  return response.status;
                };
                trace.outsider = await submit(foreign, "allow");
                trace.stale = await submit(peer, "allow", { approvalEffectId: randomUUID() });
                assert(trace.outsider >= 400 && trace.outsider < 500);
                assert(trace.stale >= 400 && trace.stale < 500);
                const peerRead = await handles.app.request(input, {
                  ...init,
                  headers: { ...init.headers, cookie: peer },
                });
                const seen = (await peerRead.json()).json.messages.find((m) => m.id === pending.id);
                assert(
                  seen.blocks.some(
                    (b) => b.approvalEffectId === ref.approvalEffectId && b.status === "pending",
                  ),
                );
                assert.equal(trace.modelTurns, 1);
                if (mode === "race") {
                  trace.requests = await Promise.all([
                    submit(peer, "allow"),
                    submit(owner, "deny"),
                  ]);
                } else {
                  trace.requests.push(await submit(peer, mode));
                  trace.requests.push(await submit(owner, mode === "allow" ? "deny" : "allow"));
                }
                await handles.awaitIdle();
                res = await handles.app.request(input, init);
                const updated = (await res.clone().json()).json;
                const finished = updated.messages
                  .find((m) => m.id === pending.id)
                  ?.blocks.find((b) => b.kind === "ask");
                committed = finished?.answer;
                trace.decision = committed;
                trace.status = finished?.status;
                assert.equal(trace.status, "answered");
                assert(["allow", "deny"].includes(committed));
                if (mode !== "race") assert.equal(committed, mode);
              }
              return res;
            },
          };
          return { ...handles, app, toolCallObservations: actions };
        },
      },
    );
    if (result.status !== "passed" || !trace.waiting)
      diag(result.category, JSON.stringify(trace), actions.map((a) => a.name).join(","));
    assert.equal(result.status, "passed");
    assert.equal(result.cleanupFailed, false);
    model.assertComplete();
    assert.equal(trace.waiting, "pending");
    assert.deepEqual([...trace.requests].sort(), [200, 409]);
    assert.equal(trace.before, 0);
    assert.equal(trace.writes, trace.notes);
    assert.equal(trace.modelTurns, 2);
    assert.equal(trace.available, true);
    assert.equal(trace.stale, 409);
    assert.equal(trace.outsider, 404);
    if (mode === "race") assert.equal(trace.decision, trace.requests[0] === 200 ? "allow" : "deny");
    assert.equal(trace.notes, trace.decision === "allow" ? 1 : 0);
    output.push(trace);
  } finally {
    await model.close();
  }
}
for (const mode of ["allow", "deny", "race"]) await exercise(mode);
writeFileSync(process.env.RAKAZO_TEST_RESULT, JSON.stringify(output));
