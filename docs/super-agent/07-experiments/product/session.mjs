import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
const key = "local-test-model";
const { sessionCookieHeader } = await local("index");
export async function runFileTrial({
  id,
  prompt,
  files,
  allow,
  steps,
  state,
  grade,
  timeoutMs = 140000,
}) {
  const tools = [],
    procedures = {};
  const output = state.output;
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const origin = "http://127.0.0.1:5173";
  const diagnostic = (...items) => console.error("SA_DIAG", ...items);
  const disconnect = new AbortController();
  let runId, flight;
  async function subscribe(app, cookie) {
    const stream = await app.request("/rpc/notifications/subscribe", {
      method: "POST",
      body: JSON.stringify({ json: {} }),
      headers: { "content-type": "application/json", accept: "text/event-stream", origin, cookie },
      signal: disconnect.signal,
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type"), /event-stream/);
    const frames = [];
    const demux = async () => {
      let buffer = "";
      try {
        for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop();
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const packet = JSON.parse(line.slice(5));
            const event = packet.json ?? packet;
            frames.push(event.type);
            if (event.type === "alert" && event.alert.kind === "completion") {
              return event.alert;
            }
          }
        }
      } catch (err) {
        if (!disconnect.signal.aborted) throw err;
      }
      return { closed: true };
    };
    const value = demux().catch((err) => ({ failure: err.name }));
    return { value, frames };
  }
  const model = await startModelEmulator({ apiKey: key, steps });
  async function run() {
    const result = await runTrial(
      {
        id,
        purpose: "只在合成账户中核验文件工具、跨会话交付与拒绝路径",
        steps: [{ ask: prompt }],
        botSetup: { notifyOnFinish: true },
        connections: [],
        computerFiles: files,
        alwaysAllowTools: allow,
        grade(e) {
          return [{ id: "report", pass: grade(e) }];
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
        timeoutMs,
        maxToolCalls: 14,
        createApp: async (composio, messaging) => {
          const handles = await createApp({
            runtime: observeToolCalls(new PiAgentRuntime(), tools, []),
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
          let peer, foreign;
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
              let res;
              if (path === "/rpc/threads/send") {
                const body = JSON.parse(init.body);
                body.json.clientNonce = "sa-report-offline-retry";
                const message = { ...init, body: JSON.stringify(body) };
                flight = await subscribe(handles.app, peer);
                const first = await handles.app.request(input, message);
                const id = (await first.json()).json?.runId;
                assert(first.status === 200 && id);
                res = await handles.app.request(input, message);
                assert.equal((await res.clone().json()).json?.runId, id);
                runId = id;
                output.sameRun = true;
                output.sendRequests = 2;
              } else res = await handles.app.request(input, init);
              if (path === "/api/auth/sign-up/email") {
                const { email, password } = JSON.parse(init.body);
                assert(email.endsWith("@example.test") && email.startsWith("eval-"));
                peer = await auth("sign-in", { email, password });
                assert.notEqual(peer, sessionCookieHeader(res));
                foreign = await auth("sign-up", {
                  email: "alternate-" + randomUUID() + "@example.test",
                  password: "synthetic-secondary-eval-12",
                  name: "Other Fixture",
                });
              }
              if (
                [
                  "/rpc/threads/get",
                  "/rpc/threads/send",
                  "/rpc/computer/uploadFile",
                  "/rpc/approvalRules/set",
                  "/rpc/models/connect",
                ].includes(path)
              ) {
                procedures[path] = (procedures[path] ?? 0) + 1;
                assert.equal(res.status, 200);
              }
              if (path === "/rpc/threads/get" && state.attachment && !output.artifact) {
                const { attachment, report } = state;
                const read = async (cookie) =>
                  handles.app.request(input, { ...init, headers: { ...init.headers, cookie } });
                const visible = (req) =>
                  req.json.messages
                    .flatMap((m) => m.blocks)
                    .filter((b) => b.artifactId === attachment);
                const first = visible(await res.clone().json());
                const limit = setTimeout(() => disconnect.abort(), 6000);
                const alert = await flight.value;
                clearTimeout(limit);
                disconnect.abort();
                if (!alert.threadId)
                  diagnostic(
                    "stream",
                    JSON.stringify(flight.frames),
                    JSON.stringify(Object.keys(alert)),
                  );
                assert.equal(alert.kind, "completion");
                assert.equal(alert.botId, JSON.parse(init.body).json.botId);
                assert(!("runId" in alert));
                output.notification = { kind: alert.kind, sameBot: true, hasRunId: false };
                assert.equal(first.length, 1);
                const independent = await read(peer);
                assert.equal(independent.status, 200);
                const authoritative = await independent.json();
                assert.equal(visible(authoritative).length, 1);
                const msg = authoritative.json.messages.find((m) =>
                  m.blocks.some((b) => b.artifactId === attachment),
                );
                if (msg.runId !== runId) diagnostic("message keys", Object.keys(msg));
                assert.equal(msg.runId, runId);
                if (authoritative.json.threadId !== alert.threadId)
                  diagnostic("thread keys", Object.keys(authoritative.json));
                assert.equal(authoritative.json.threadId, alert.threadId);
                output.notification.sameThread = true;
                output.notification.sameRunAfterRead = true;
                const denied = await read(foreign);
                assert([403, 404].includes(denied.status));
                const download = (cookie, more = {}) =>
                  handles.app.request("/api/artifacts/" + encodeURIComponent(attachment), {
                    headers: { origin, ...(cookie ? { cookie } : {}), ...more },
                  });
                const saved = await download(peer);
                assert.equal(saved.status, 200);
                const bytes = Buffer.from(await saved.arrayBuffer());
                assert.equal(bytes.toString(), report);
                const etag = saved.headers.get("etag");
                assert(etag);
                const cache = await download(peer, { "if-none-match": etag });
                const blocked = await download(foreign, { "if-none-match": etag });
                const anonymous = await download(null);
                assert.equal(cache.status, 304);
                assert([403, 404].includes(blocked.status));
                assert.equal(anonymous.status, 401);
                assert(!(await blocked.text()).includes(report.trim()));
                output.artifact = {
                  matches: true,
                  bytes: bytes.length,
                  digest: digest(bytes),
                  blocks: first.length,
                  secondSession: independent.status,
                  foreignThread: denied.status,
                  download: saved.status,
                  cache: cache.status,
                  foreignWithEtag: blocked.status,
                  anonymous: anonymous.status,
                };
              }
              return res;
            },
          };
          return { ...handles, app, toolCallObservations: tools };
        },
      },
    );
    if (result.status !== "passed")
      diagnostic(
        result.category,
        JSON.stringify({ output, procedures, tools: tools.map((x) => x.name) }),
      );
    assert.equal(result.status, "passed");
    model.assertComplete();
    assert.equal(result.cleanupFailed, false);
    return { output, procedures, tools: tools.map((x) => x.name), cleanup: true };
  }
  try {
    return await run();
  } finally {
    disconnect.abort();
    await model.close();
  }
}
