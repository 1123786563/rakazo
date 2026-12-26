import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";
import sources from "../assistant/sources.json" with { type: "json" };

validateDatabase(process.env.DATABASE_MIGRATION_URL, "A");
export const dataDir = dirname(process.env.RAKAZO_TEST_RESULT);
export const lab = resolve("docs/super-agent/07-experiments");
const root = resolve("packages/testkit");
const req = createRequire(resolve(root, "package.json"));
const pkg = (name) => import(pathToFileURL(req.resolve(name)));
const local = (name) => import(pathToFileURL(resolve(root, "src", name + ".ts")));
const { startModelEmulator } = await local("model-emulator");
const { discardBotIntroRun } = await local("discard-bot-intro");
const { EvalServices } = await local("evals/services");
const { EvalSandboxProvider } = await local("evals/sandbox");
const { observeToolCalls } = await local("evals/tool-calls");
const { createApp } = await pkg("@rakazo/api/app");
const { PiAgentRuntime } = await pkg("@rakazo/adapters");
const { sessionCookieHeader } = await local("index");
const { asSystem } = await local("system-db");
export const origin = "http://127.0.0.1:5173";
export const trace = (...args) => console.error("SA_DIAG", ...args);
export async function endpoint(dispatch) {
  const steps = [];
  const requests = [];
  function queue() {
    let response;
    steps.push({
      async expect(body) {
        if (requests.length >= 32) throw Error("budget");
        queue();
        const req = { step: requests.length + 1 };
        requests.push(req);
        try {
          response = await dispatch(body, req);
          req.response =
            response.type === "text"
              ? "text"
              : response.type === "tools"
                ? response.calls.map((c) => c.name)
                : response.name;
        } catch (e) {
          trace(
            "model",
            e.message.slice(0, 180),
            e.stack.split("\n").find((v) => v.includes("handoff/")),
          );
          throw e;
        }
      },
      response: () => response,
    });
  }
  queue();
  const apiKey = "local";
  const model = await startModelEmulator({ steps, apiKey });
  return {
    config: {
      model: { provider: model.model.provider, id: model.model.id },
      baseUrl: model.baseUrl,
    },
    requests,
    check() {
      steps.pop();
      model.assertComplete();
    },
    close: () => model.close(),
  };
}
export async function boot(dispatch, fault, remote, reconnect) {
  const service = remote ? null : await endpoint(dispatch);
  const model = remote ?? service.config;
  const apiKey = "local";
  const calls = [],
    composio = new EvalServices();
  const sandbox = new EvalSandboxProvider();
  const reads = [];
  const read = sandbox.readFile.bind(sandbox);
  sandbox.readFile = async (computer, path, ...args) => {
    if (/[ABC]\.json$/.test(path)) {
      const name = path.split("/").at(-1);
      const fail = fault && name === "C.json" && !reads.some((v) => v.fault);
      reads.push({ name, fault: fail });
      if (fail) throw Error("TEMPORARY_READ_UNAVAILABLE");
    }
    return read(computer, path, ...args);
  };
  const handles = await createApp({
    runtime: observeToolCalls(new PiAgentRuntime(), calls, []),
    sandbox,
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
    encryptionKey: "synthetic-product-probe-only-32chars",
  });
  const db = asSystem(handles.prisma);
  const app = handles.app;
  const sign = async (action, email) => {
    const r = await app.request("/api/auth/" + action + "/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email, password: "synthetic-account-poc-only", name: "Fixture" }),
    });
    assert.equal(r.status, 200);
    const cookie = sessionCookieHeader(r);
    assert(cookie);
    return cookie;
  };
  const account = randomUUID() + "@example.test";
  const sessions = reconnect?.sessions ?? {
    desktop: await sign("sign-up", account),
    web: await sign("sign-in", account),
    mobile: await sign("sign-in", account),
    foreign: await sign("sign-up", randomUUID() + "@example.test"),
  };
  assert.equal(new Set(Object.values(sessions)).size, 4);
  const { desktop } = sessions;
  const post = (who, path, body, signal) =>
    app.request("/rpc/" + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        cookie: sessions[who],
        ...(signal ? { accept: "text/event-stream" } : {}),
      },
      body: JSON.stringify({ json: body }),
      signal,
    });
  const rpc = async (path, body = {}, who = "desktop") => {
    const res = await post(who, path, body);
    if (res.status !== 200) trace(path, res.status, (await res.clone().text()).slice(0, 120));
    assert.equal(res.status, 200);
    return (await res.json()).json;
  };
  async function initialize() {
    await rpc("models/connect", {
      provider: model.model.provider,
      modelId: model.model.id,
      apiKey,
      baseUrl: model.baseUrl,
      contextWindow: 160000,
      maxTokens: 4096,
    });
    await rpc("connections/begin", {
      connectorId: "composio",
      provider: "CRM",
      displayName: "CRM",
    });
    const { id: botId } = await rpc("bots/create", {
      name: "个人助手",
      title: "",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    await discardBotIntroRun(handles, desktop, botId);
    await rpc("bots/update", {
      botId,
      modelProvider: model.model.provider,
      modelId: model.model.id,
    });
    await rpc("autoReview/set", { mode: "ask" });
    for (const tool of ["read_file", "write_file", "attach_file", "run_subagent"])
      await rpc("approvalRules/set", {
        effect: "always_allow",
        matchKind: "tool",
        matchValue: tool,
      });
    await rpc("computer/boot", { botId });
    await rpc("computer/takeover", { botId });
    for (const source of sources)
      await rpc("computer/uploadFile", {
        botId,
        path: source.source + ".json",
        contentBase64: Buffer.from(JSON.stringify(source)).toString("base64"),
      });
    await rpc("computer/release", { botId });
    return botId;
  }
  const botId = reconnect?.botId ?? (await initialize());
  return {
    handles,
    db,
    app,
    reads,
    composio,
    botId,
    sessions,
    post,
    rpc,
    requests: service?.requests,
    calls,
    check: service?.check,
    async close() {
      await handles.stop();
      await service?.close();
    },
  };
}
