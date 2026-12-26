import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { layers } from "../06-contracts/types.ts";
import { ClientError } from "./client-error.mjs";
import {
  initial,
  lease,
  negative,
  preview,
  proposal,
  report,
  returned,
  run,
  save,
  sha,
  text,
  typeText,
  valid,
} from "./fixtures.ts";
import type { Code, Operation, Reply } from "./interfaces.ts";
import { replySchema, services } from "./interfaces.ts";
import type { Scenario } from "./scenario.ts";
import { envelope, goalSignal, signalBody } from "./schemas.ts";
import { start } from "./server.ts";

const headers = { "content-type": "application/json" };
const operations = Object.keys(services) as Operation[];
assert.equal(operations.length, 14);

async function invoke<K extends Operation>(
  origin: string,
  operation: K,
  input: unknown,
  requestId = "req",
  control?: { delayMs: number; timeoutMs: number },
) {
  const response = await fetch(`${origin}/v1/call/${operation}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ requestId, input, control }),
  });
  const body = replySchema(operation).parse(await response.json()) as Reply<K>;
  assert.equal(response.ok, body.ok, operation);
  return { http: response.status, body };
}

function rejected(observed: { http: number; body: Reply<Operation> }, code: Code) {
  assert.equal(observed.body.ok, false, code);
  assert.deepEqual(observed.body, {
    ok: false,
    code,
    retryable: code === "RESOURCE_BUSY" || code === "TIMEOUT",
  });
  assert.ok(observed.http >= 400 && observed.http < 500);
}

// 等 HTTP 102 确认请求已登记后再取消，不猜测服务器启动时刻。
async function cancel(origin: string, operation: Operation, input: unknown) {
  const control = { delayMs: 10000 };
  const requestId = "cancel";
  const ack = Promise.withResolvers<number>();
  const response = new Promise<{ http: number; body: Reply<Operation> }>((resolve, reject) => {
    const req = httpRequest(
      `${origin}/v1/call/${operation}`,
      { method: "POST", headers },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          try {
            resolve({
              http: res.statusCode!,
              body: replySchema(operation).parse(JSON.parse(data)),
            });
          } catch (error) {
            reject(error);
          }
        });
        res.on("error", reject);
      },
    );
    req.once("information", (info) => {
      if (info.statusCode !== 102) return reject(new Error("missing 102"));
      fetch(`${origin}/v1/requests/${requestId}`, { method: "DELETE" }).then(async (r) => {
        await r.text();
        ack.resolve(r.status);
      }, ack.reject);
    });
    req.on("error", reject);
    req.end(JSON.stringify({ requestId, input, control }));
  });
  const result = await response;
  rejected(result, "CANCELLED");
  assert.equal(await ack.promise, 202);
  return { requestId, control, cancelHttp: 202, ...result };
}

function effects({ state, runtime, connector, sandbox }: Scenario) {
  return structuredClone({
    ...state,
    turns: runtime.turns,
    sends: connector.receiver.requests,
    typed: sandbox.buffer,
  });
}

function checkResult(operation: Operation, value: unknown, world: Scenario) {
  const { state, runtime, connector, sandbox } = world;
  switch (operation) {
    case "agentRuntime.run":
      assert.deepEqual(value, [
        { type: "turn" },
        { type: "text", text: "相邻发布日期相隔 7 天和 8 天。" },
        { type: "done" },
      ]);
      assert.equal(runtime.turns, 1);
      break;
    case "taskService.commitPlan": {
      const plan = services[operation].output.parse(value);
      assert.deepEqual([plan.revision, plan.version, plan.phase], [2, "11", "active"]);
      assert.deepEqual(
        plan.steps.map((s) => s.state),
        ["ready", "ready", "ready", "blocked", "blocked", "blocked"],
      );
      assert.deepEqual(state.signals, [{ type: "goals" }]);
      break;
    }
    case "taskPlanner.propose":
      assert.deepEqual(layers(services[operation].output.parse(value)), [
        ["A", "B", "C"],
        ["compare"],
        ["verify"],
        ["deliver"],
      ]);
      break;
    case "taskExecutor.startStep":
      assert.deepEqual(value, {
        taskId: "t1",
        planRevision: 1,
        key: "B",
        runId: "r1",
        attemptNo: 1,
        state: "running",
      });
      assert.deepEqual([...state.running], ["A", "B"]);
      break;
    case "agentDelegation.acceptChild":
      assert.deepEqual(value, { childRunId: "r2", evidenceKeys: ["p1"], disposition: "joined" });
      assert.deepEqual([...state.finished], ["A"]);
      assert.equal(state.evidence.size, 1);
      break;
    case "eventStore.read":
      assert.deepEqual(value, { items: [initial[0]], nextCursor: "cursor-e1" });
      break;
    case "agUiAdapter.project":
      assert.deepEqual(value, {
        type: "CUSTOM",
        name: "rakazo.goal",
        value: initial[0].event,
        metadata: { scope: "thread1", runId: "r1", eventId: "e1", seq: "1" },
      });
      break;
    case "computerProvider.perform":
      assert.deepEqual(value, { kind: "confirmed", receiptRef: "a2" });
      assert.equal(sandbox.buffer, text);
      break;
    case "connectorProvider.execute":
      assert.deepEqual(value, { kind: "accepted", receiptRef: "a1" });
      assert.deepEqual(connector.receiver.requests, ["a1"]);
      break;
    case "toolRegistry.resolve":
      assert.deepEqual(
        services[operation].output.parse(value).tools.map((t) => t.mode),
        ["read", "write"],
      );
      break;
    case "approvalService.answer":
      assert.deepEqual(value, {
        decision: "approve",
        runId: "r1",
        actionId: "a3",
        approvalVersion: "3",
      });
      assert.equal(state.decision, "approve");
      assert.equal(connector.receiver.requests.length, 0);
      break;
    case "workspaceService.read":
      assert.deepEqual(value, { ...report, utf8: text });
      assert.equal(Buffer.byteLength(text), 102);
      break;
    case "artifactService.publish": {
      const bytes = state.artifacts.get("artifact-1");
      assert.ok(bytes);
      assert.equal(Buffer.from(bytes).toString("utf8"), text);
      assert.deepEqual(value, {
        artifactRef: "artifact-1",
        resultVersion: "1",
        bytes: 102,
        digest: sha(bytes),
      });
      break;
    }
    case "memoryService.write":
      assert.deepEqual(value, { kind: "memberNote", documentRef: "prefs", revision: "4" });
      assert.deepEqual(state.memory, { revision: "4", paper: "B5" });
      break;
    default:
      operation satisfies never;
  }
}

async function exercise(operation: Operation) {
  const { origin, world, close } = await start();
  try {
    const request = await (await fetch(`${origin}/v1/examples/${operation}`)).json();
    assert.deepEqual(request.input, valid[operation]);
    const before = effects(world);
    const [patch, code] = negative[operation];
    const error = await invoke(origin, operation, { ...request.input, ...patch }, "error");
    rejected(error, code);
    rejected(
      await invoke(origin, operation, { ...request.input, ownerId: "client" }),
      "INVALID_INPUT",
    );
    const cancelled = await cancel(origin, operation, request.input);
    const control = { delayMs: 10000, timeoutMs: 5 };
    const timeout = await invoke(origin, operation, request.input, "timeout", control);
    rejected(timeout, "TIMEOUT");
    assert.equal(timeout.http, 408);
    assert.deepEqual(effects(world), before, operation);

    const normal = await invoke(origin, operation, request.input, request.requestId);
    assert.equal(normal.body.ok, true, operation);
    assert.equal(normal.body.replayed, false);
    checkResult(operation, normal.body.value, world);
    const committed = effects(world);
    const replay = await invoke(origin, operation, request.input, "retry");
    assert.equal(replay.body.ok, true);
    assert.deepEqual(replay.body.value, normal.body.value);
    assert.equal(replay.body.replayed, services[operation].kind === "command");
    assert.deepEqual(effects(world), committed, operation);
    world.state.member = false;
    rejected(await invoke(origin, operation, request.input), "NOT_VISIBLE");
    return {
      normal: { request, ...normal },
      error: { requestId: "error", patch, ...error },
      cancelled,
      timeout: { requestId: "timeout", control, ...timeout },
      idempotent: { requestId: "retry", ...replay },
    };
  } finally {
    await close();
  }
}

async function counterexamples() {
  const { origin, world, close } = await start();
  const signal = new AbortController().signal;
  const { runtime, connector, sandbox } = world;
  try {
    const iterator = runtime
      .run({
        ...run,
        history: [],
        tools: [],
        instructions: "",
        model: { provider: "fixture", id: "fixture" },
      })
      [Symbol.asyncIterator]();
    assert.deepEqual((await iterator.next()).value, { type: "turn" });
    await runtime.abort(run.runId);
    await assert.rejects(
      iterator.next(),
      (e) => e instanceof ClientError && e.code === "CANCELLED",
    );

    const user = await sandbox.transfer(lease, "user");
    await assert.rejects(sandbox.perform(lease, typeText, signal), { code: "STALE_REVISION" });
    await assert.rejects(sandbox.perform(user, typeText, signal), { code: "MISSING_SCOPE" });
    const again = await sandbox.transfer(user, "agent");
    assert.notEqual((await sandbox.view(again)).streamRef, "view-3");
    await sandbox.perform(again, typeText, signal);
    await sandbox.perform(again, typeText, signal);
    assert.equal(sandbox.buffer, text);
    await sandbox.release(again);
    await assert.rejects(sandbox.view(again), { code: "STALE_REVISION" });

    connector.loseReply = true;
    const uncertain = await invoke(origin, "connectorProvider.execute", save);
    assert.deepEqual(uncertain.body, {
      ok: true,
      replayed: false,
      value: { kind: "uncertain", lookupRef: "a1" },
    });
    const replay = await invoke(origin, "connectorProvider.execute", save);
    assert.deepEqual(replay.body, { ...uncertain.body, replayed: true });
    rejected(
      await invoke(origin, "connectorProvider.execute", { ...save, payloadRef: "changed" }),
      "INTENT_CONFLICT",
    );
    connector.lookupAllowed = false;
    await assert.rejects(connector.lookup("a1", signal), { code: "MISSING_SCOPE" });
    connector.lookupAllowed = true;
    const receipt = await connector.lookup("a1", signal);
    assert.deepEqual(receipt, { kind: "accepted", receiptRef: "a1" });
    assert.equal(connector.receiver.requests.length, 1);
    connector.revoked = true;
    rejected(await invoke(origin, "connectorProvider.execute", save), "REAUTH_REQUIRED");
    await assert.rejects(connector.lookup("a1", signal), { code: "REAUTH_REQUIRED" });

    const race = await Promise.all([
      invoke(origin, "approvalService.answer", preview, "yes"),
      invoke(
        origin,
        "approvalService.answer",
        { ...preview, commandId: "cmd2", decision: "deny" },
        "no",
      ),
    ]);
    const codes = race.map((r) => (r.body.ok ? "decided" : r.body.code)).sort();
    assert.deepEqual(codes, ["ALREADY_ANSWERED", "decided"]);
    const winner = race[0].body.ok ? preview : { ...preview, commandId: "cmd2", decision: "deny" };
    rejected(
      await invoke(origin, "approvalService.answer", {
        ...winner,
        decision: winner.decision === "approve" ? "deny" : "approve",
      }),
      "INTENT_CONFLICT",
    );
    assert.equal(world.state.signals.length, 1);
    const page = await invoke(origin, "eventStore.read", {
      goalId: "g1",
      after: "cursor-e1",
      limit: 1,
    });
    assert.deepEqual(page.body, {
      ok: true,
      replayed: false,
      value: { items: [initial[1]], nextCursor: "cursor-e2" },
    });
    rejected(
      await invoke(origin, "agUiAdapter.project", { ...initial[0], event: initial[1].event }),
      "NOT_VISIBLE",
    );
    const request = valid["taskService.commitPlan"];
    const cycle = structuredClone(proposal);
    cycle.steps[0].requires.push("deliver");
    rejected(
      await invoke(origin, "taskService.commitPlan", { ...request, draft: cycle }),
      "INVALID_INPUT",
    );
    const fake = structuredClone(proposal);
    fake.steps[0].objectiveRef = "different";
    rejected(
      await invoke(origin, "taskService.commitPlan", { ...request, draft: fake }),
      "INVALID_PLAN",
    );
    rejected(
      await invoke(origin, "agentDelegation.acceptChild", {
        ...returned,
        evidence: [{ ...returned.evidence[0], verdict: "verified" }],
      }),
      "INVALID_INPUT",
    );
    const changed = await invoke(origin, "taskService.commitPlan", request);
    assert.ok(changed.body.ok);
    assert.equal(changed.body.value.version, "11");
    rejected(await invoke(origin, "agentDelegation.acceptChild", returned), "STALE_REVISION");
    rejected(
      await invoke(origin, "taskExecutor.startStep", valid["taskExecutor.startStep"]),
      "STALE_REVISION",
    );
    const history = await invoke(origin, "eventStore.read", {
      goalId: "g1",
      after: null,
      limit: 100,
    });
    assert.ok(history.body.ok);
    const ids = history.body.value.items.map((item) => [item.eventId, item.revision]);
    assert.deepEqual(ids, [
      ["e1", "10"],
      ["e2", "10"],
      ["e3", "11"],
      ["e4", "12"],
    ]);

    for (const revision of ["01", "0", "9223372036854775808", 1.2]) {
      rejected(
        await invoke(origin, "agUiAdapter.project", { ...initial[0], revision }),
        "INVALID_INPUT",
      );
    }
    assert.ok(envelope.safeParse({ ...initial[0], revision: "9223372036854775807" }).success);
    assert.ok(!envelope.safeParse({ ...initial[0], schema: 2 }).success);
    assert.ok(!goalSignal.safeParse({ type: "goals", goalId: "g1" }).success);
    assert.ok(!signalBody.safeParse(initial[0]).success);
    const denied: Record<string, string>[] = [
      { origin: "https://fixture.invalid" },
      { authorization: "synthetic" },
      { cookie: "synthetic" },
    ];
    for (const extra of denied) {
      const response = await fetch(`${origin}/v1/examples/agentRuntime.run`, { headers: extra });
      assert.equal(response.status, 404);
      await response.text();
    }
    const malformed = await fetch(`${origin}/v1/call/agentRuntime.run`, {
      method: "POST",
      headers,
      body: "{",
    });
    assert.equal(malformed.status, 400);
    await malformed.text();
    return {
      runtimeAbortAfter: "turn",
      controlEpochs: [lease.controlEpoch, user.controlEpoch, again.controlEpoch],
      cancelledTicket: "STALE_REVISION",
      sandboxWrites: sandbox.buffer === text ? 1 : 0,
      lostReply: uncertain,
      lookup: receipt,
      receiverRequests: connector.receiver.requests.length,
      approvalRace: codes,
      history: ids,
      rejectAfterReplan: ["child", "step"],
      rejectedTransport: ["origin", "authorization", "cookie", "malformed"],
    };
  } finally {
    await close();
  }
}

const cases: Partial<Record<Operation, Awaited<ReturnType<typeof exercise>>>> = {};
for (const operation of operations) cases[operation] = await exercise(operation);
const result = { cases, counterexamples: await counterexamples() };
if (process.argv.includes("--check")) {
  assert.deepEqual(
    result,
    JSON.parse(readFileSync(new URL("samples.json", import.meta.url), "utf8")),
  );
  console.log("PASS", operations.length, "operations × 5 cases + counterexamples");
} else {
  console.log(JSON.stringify(result, null, 2));
}
