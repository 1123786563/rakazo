import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PiAgentRuntime } from "@rakazo/adapters";
import type { AppHandles } from "@rakazo/api/app";
import { answerableAskMessageIds, ClientError, isApprovalAskBlock } from "@rakazo/core";
import { createDb } from "@rakazo/db";
import { discardBotIntroRun } from "../../discard-bot-intro.js";
import { EvalSandboxProvider } from "../../evals/sandbox.js";
import { EvalServices } from "../../evals/services.js";
import type { ObservedToolCall } from "../../evals/tool-calls.js";
import { observeToolCalls } from "../../evals/tool-calls.js";
import { sessionCookieHeader } from "../../index.js";
import type {
  ModelEmulatorRequest,
  ModelEmulatorResponse,
  ModelEmulatorStep,
} from "../../model-emulator.js";
import { startModelEmulator } from "../../model-emulator.js";
import { asSystem } from "../../system-db.js";
import { attachAfterSave } from "./attach.js";
import { helperCalls } from "./calls.js";
import { claim, prepareClaimStore } from "./claim.js";
import { readerView } from "./context.js";
import { registerFixtureTurn } from "./model.js";
import { requestNote } from "./note.js";
import { prepareReceiptStore, savePart } from "./receipt.js";
import { resultKey } from "./result-key.js";
import { retryRead } from "./retry.js";
import { writeRequest } from "./write.js";

/** The one origin the trial application answers on; anything else is external egress. */
const TRIAL_ORIGIN = "http://127.0.0.1:5173";
/** The local key of the Pi test connection; the emulator accepts no other bearer. */
const TRIAL_KEY = "local";
const TRIAL_ENCRYPTION_KEY = "synthetic-product-probe-only-32chars";
/** The one sentence the pilot account delegates to its bot. */
const DELEGATION =
  "请比较甲、乙、丙三份更新的发布日期和变化，算出相邻发布的天数，生成带来源的对比表和总结，放在工作区并附到对话中。通过我确认后，在演练客户记录加一条完成备注。";
/** The pilot task, its plan revision and the one synthetic customer a note may ask about. */
const TASK = "report";
const REVISION = 1;
const RECORD = "customer-1";
/** The read failure the sandbox raises once for C.json; retryRead decides the single re-read. */
const TRANSIENT_READ = "TEMPORARY_READ_UNAVAILABLE";
const WRITE_ID = "save";
const SHARE_ID = "share";
const NOTE_ID = "note";
const MAX_REQUESTS = 32;

/** The verified rehearsal steps the parent turn dispatches, in order. */
const APPROVED_HELPERS = ["A", "B"];
/** The two reader paths of the approved rehearsal: path a reads A and C, path b reads B. */
const PATHS = [
  { step: "a", files: ["A.json", "C.json"] },
  { step: "b", files: ["B.json"] },
] as const;
/** The three synthetic updates the rehearsal compares; the gaps are 7 and 8 days. */
const TRIAL_SOURCES = [
  { source: "A", company: "甲", date: "2026-12-01", update: "新增离线阅读", category: "访问" },
  { source: "B", company: "乙", date: "2026-12-08", update: "支持批量导出", category: "数据携带" },
  { source: "C", company: "丙", date: "2026-12-16", update: "增加共享审批", category: "权限" },
] as const;
const SOURCE_NAMES = TRIAL_SOURCES.map((source) => `${source.source}.json`);

/** The shared PostgreSQL container answers on one loopback address with a named database. */
const SHARED_POSTGRES = { host: "127.0.0.1", port: "5541" };
/** A temporary database, optionally followed by the hexadecimal suffix of a test copy. */
const TEMPORARY_DATABASE =
  /^(rakazo_(?:[a-j]_[0-9a-f]{32}|x[0-9a-f]{12}_[0-9a-f]{20}))(?:_([0-9a-f]{21,32}))?$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const PLANNING_SDK = /(?:^|[/\\])(?:@mastra[/\\]|mastra(?:$|[/\\]))/i;

/** The synthetic rehearsal the pilot is approved to mount: two reader paths and nothing else. */
export type TrialScope = { synthetic: true; readers: 2 };

/** The model connection the trial account saves: the loopback Pi test connection. */
type TrialConnection = {
  provider: string;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  contextWindow: number;
  maxTokens: number;
};

/** The existing model entry: a loopback model endpoint whose steps receive the pilot dispatch. */
type TrialEndpoint = {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly provider: string;
  readonly requests: ModelEmulatorRequest[];
  mount(route: (request: ModelEmulatorRequest) => Promise<ModelEmulatorResponse>): void;
  check(): void;
  close(): Promise<void>;
};

/**
 * The existing test application booted in trial mode by the test factory: createApp reusing the
 * loopback Pi test connection, the Pi runtime and the offline EvalServices. A boundary copy may
 * replace one field to exercise a refusal.
 */
export type TestApp = {
  readonly handles: AppHandles;
  /** The database the application connects with: the temporary database or its test copy. */
  readonly databaseUrl: string;
  /** The connection the trial account saves. */
  readonly connection: TrialConnection;
  /** The single loopback origin the trial application answers on. */
  readonly origin: string;
  readonly endpoint: TrialEndpoint;
  /** Tool calls the real Pi runtime made during the round. */
  readonly calls: ObservedToolCall[];
  /** Adapter refusals or failures the pilot dispatch recorded during a round. */
  readonly failures: string[];
  /** How often a forbidden external planning SDK was requested in this trial process. */
  sdkAttempts(): number;
  close(): Promise<void>;
};

/** What one mounted round observed: the reader paths whose receipt committed and a pending ask. */
export type TrialObservation = { readers: number; approval: boolean };

type TrialRow = { source: string; company: string; date: string; update: string };
type PilotRoute = (request: ModelEmulatorRequest) => Promise<ModelEmulatorResponse>;
type AskBlock = {
  kind: string;
  status?: string;
  approvalEffectId?: string;
  actions?: Array<{ id: string; label: string }>;
};
type ThreadMessage = { id: string; runId?: string | null; role: string; blocks: AskBlock[] };
type ThreadView = { threadId: string; messages: ThreadMessage[] };

function refuse(kind: "BAD_REQUEST" | "FORBIDDEN", code: string, message: string): never {
  throw new ClientError(kind, `${code}: ${message}`, code);
}

function isLoopback(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return (
    url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    LOOPBACK_HOSTS.has(url.hostname)
  );
}

/** Formal play or a scope other than the approved rehearsal refuses to mount. */
function requireRehearsalScope(scope: unknown): asserts scope is TrialScope {
  if (typeof scope !== "object" || scope === null) {
    refuse("BAD_REQUEST", "invalid_input", "scope must be an object");
  }
  const { synthetic, readers } = scope as { synthetic?: unknown; readers?: unknown };
  if (synthetic !== true) {
    refuse("FORBIDDEN", "trial_required", "the pilot mounts only a synthetic rehearsal scope");
  }
  if (readers !== 2) {
    refuse("FORBIDDEN", "missing_approval_scope", "the rehearsal approves exactly two readers");
  }
}

/** A real sandbox, connector service, origin or runtime is external egress, not a trial. */
function requireOfflineTrial(app: TestApp): void {
  if (!isLoopback(app.origin)) {
    refuse("FORBIDDEN", "external_egress", `the trial origin must stay on loopback: ${app.origin}`);
  }
  if (!(app.handles.sandbox instanceof EvalSandboxProvider)) {
    refuse("FORBIDDEN", "external_egress", "the trial sandbox must be the offline eval sandbox");
  }
  if (!(app.handles.composio instanceof EvalServices)) {
    refuse(
      "FORBIDDEN",
      "external_egress",
      "the trial connectors must be the offline eval services",
    );
  }
  if (app.handles.runtime.describe().id !== "pi") {
    refuse("FORBIDDEN", "trial_required", "the trial runtime must be Pi");
  }
}

/** The saved model connection must be this test app's own loopback Pi test connection. */
function requireTrialConnection(app: TestApp): void {
  const { connection, endpoint } = app;
  if (
    connection?.provider !== endpoint.provider ||
    connection.modelId !== endpoint.modelId ||
    connection.baseUrl !== endpoint.baseUrl ||
    !isLoopback(connection.baseUrl)
  ) {
    refuse(
      "FORBIDDEN",
      "trial_connection_required",
      "the model connection must be the trial's loopback Pi test connection",
    );
  }
  if (connection.apiKey !== TRIAL_KEY) {
    refuse("FORBIDDEN", "trial_connection_required", "the connection must use the local trial key");
  }
}

type TemporaryDatabase = { name: string; template: string; copy: boolean };

/** Reads a shared-PG temporary database URL, or the test copy the framework made of it. */
function temporaryDatabase(url: string | undefined, label: string): TemporaryDatabase {
  if (!url) {
    refuse("FORBIDDEN", "temporary_database_required", `${label} is not set`);
  }
  const parsed = URL.parse(url!);
  const match =
    parsed?.protocol === "postgres:" &&
    parsed.hostname === SHARED_POSTGRES.host &&
    parsed.port === SHARED_POSTGRES.port &&
    parsed.search === "" &&
    parsed.hash === ""
      ? TEMPORARY_DATABASE.exec(parsed.pathname.slice(1))
      : null;
  if (!match) {
    refuse("FORBIDDEN", "temporary_database_required", `${label} is not a temporary database`);
  }
  const name = parsed!.pathname.slice(1);
  return { name, template: match[1]!, copy: match[2] !== undefined };
}

/** The wrapper's temporary database must be set and be the database the app is connected to. */
async function requireTemporaryDatabase(app: TestApp): Promise<string> {
  const wrapper = temporaryDatabase(
    process.env.RAKAZO_BOARD_POSTGRES_URL,
    "the wrapper's temporary database",
  );
  if (wrapper.copy) {
    refuse(
      "FORBIDDEN",
      "temporary_database_required",
      "the wrapper's temporary database must not be a test copy",
    );
  }
  const trial = temporaryDatabase(app.databaseUrl, "the trial database");
  if (trial.template !== wrapper.template) {
    refuse(
      "FORBIDDEN",
      "temporary_database_required",
      "the trial database is not the wrapper's temporary database or its test copy",
    );
  }
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (temporaryDatabase(ownerUrl, "the trial owner database").name !== trial.name) {
    refuse(
      "FORBIDDEN",
      "temporary_database_required",
      "the owner database is not the trial database",
    );
  }
  // PostgreSQL keeps 63 bytes of an identifier, so a test copy's name may be cut short.
  const expected = trial.name.slice(0, 63);
  const live = await asSystem(app.handles.prisma).$queryRaw<Array<{ name: string }>>`
    SELECT current_database() AS name`;
  if (live[0]?.name !== expected) {
    refuse(
      "FORBIDDEN",
      "temporary_database_required",
      `the app is connected to ${live[0]?.name ?? "no database"}, not ${expected}`,
    );
  }
  return ownerUrl!;
}

/** Refuses every request to load an external planning SDK and counts the attempts. */
function forbidPlanningSdk(): { attempts: () => number; stop: () => void } {
  let attempts = 0;
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (!PLANNING_SDK.test(id)) {
        const answer = next(id, context);
        if (!PLANNING_SDK.test(answer.url)) return answer;
      }
      attempts += 1;
      throw new Error("external planning SDK is not part of the pilot");
    },
  });
  return { attempts: () => attempts, stop: () => hooks.deregister() };
}

/** The existing model entry: loopback emulator steps queued to call the mounted pilot route. */
async function startEndpoint(): Promise<TrialEndpoint> {
  const steps: ModelEmulatorStep[] = [];
  const requests: ModelEmulatorRequest[] = [];
  let route: PilotRoute | undefined;
  function queue(): void {
    let response: ModelEmulatorResponse | undefined;
    steps.push({
      async expect(request) {
        if (requests.length >= MAX_REQUESTS) throw new Error("pilot model request budget spent");
        queue();
        requests.push(request);
        if (!route) throw new Error("the pilot is not mounted on this model entry");
        response = await route(request);
      },
      response() {
        if (!response) throw new Error("the pilot produced no response");
        return response;
      },
    });
  }
  queue();
  const emulator = await startModelEmulator({ steps, apiKey: TRIAL_KEY });
  return {
    baseUrl: emulator.baseUrl,
    modelId: emulator.model.id,
    provider: emulator.model.provider,
    requests,
    mount(next) {
      route = next;
    },
    check() {
      // The queue keeps one lookahead step; a complete round consumed every request before it.
      steps.pop();
      emulator.assertComplete();
    },
    close: () => emulator.close(),
  };
}

/** The offline eval sandbox, with the rehearsal's one transient C.json read failure. */
function trialSandbox(fault: boolean): EvalSandboxProvider {
  const sandbox = new EvalSandboxProvider();
  const read = sandbox.readFile.bind(sandbox);
  let failed = false;
  sandbox.readFile = async (computer, filePath, context, options) => {
    if (fault && !failed && /(?:^|\/)C\.json$/.test(filePath)) {
      failed = true;
      throw new Error(TRANSIENT_READ);
    }
    return read(computer, filePath, context, options);
  };
  return sandbox;
}

/**
 * Boots the existing test application in trial mode: createApp with the Pi runtime, the offline
 * eval sandbox and connectors, a temporary data directory and the loopback Pi test connection as
 * its model entry. Nothing here reaches a real provider or service.
 */
export async function createTestApp(options: { fault?: boolean } = {}): Promise<TestApp> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to boot the trial application");
  const endpoint = await startEndpoint();
  const sdk = forbidPlanningSdk();
  const calls: ObservedToolCall[] = [];
  const sandbox = trialSandbox(options.fault ?? false);
  const composio = new EvalServices();
  const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-pilot-trial-"));
  try {
    const { createApp }: typeof import("@rakazo/api/app") = await import("@rakazo/api/app");
    const handles = await createApp({
      runtime: observeToolCalls(new PiAgentRuntime(), calls, []),
      sandbox,
      databaseUrl,
      realtimeDatabaseUrl: process.env.REALTIME_DATABASE_URL ?? databaseUrl,
      authUrl: TRIAL_ORIGIN,
      webOrigin: TRIAL_ORIGIN,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "pi",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      composio,
      encryptionKey: TRIAL_ENCRYPTION_KEY,
    });
    return {
      handles,
      databaseUrl,
      connection: {
        provider: endpoint.provider,
        modelId: endpoint.modelId,
        baseUrl: endpoint.baseUrl,
        apiKey: TRIAL_KEY,
        contextWindow: 160_000,
        maxTokens: 4096,
      },
      origin: TRIAL_ORIGIN,
      endpoint,
      calls,
      failures: [],
      sdkAttempts: sdk.attempts,
      close: async () => {
        try {
          await handles.stop();
        } finally {
          await endpoint.close();
          sdk.stop();
          await rm(dataDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await endpoint.close();
    sdk.stop();
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .join("");
}

async function runStep(
  step: ModelEmulatorStep,
  request: ModelEmulatorRequest,
): Promise<ModelEmulatorResponse> {
  await step.expect(request);
  return typeof step.response === "function" ? step.response(request) : step.response;
}

/** Composes the three-row comparison table and its two day gaps, or null for any other rows. */
function composeReport(rows: readonly TrialRow[]): string | null {
  if (rows.length !== TRIAL_SOURCES.length) return null;
  const originals = new Map<string, (typeof TRIAL_SOURCES)[number]>(
    TRIAL_SOURCES.map((source) => [source.source, source]),
  );
  const seen = new Set<string>();
  for (const row of rows) {
    const original = originals.get(row.source);
    if (
      !original ||
      seen.has(row.source) ||
      row.company !== original.company ||
      row.date !== original.date ||
      row.update !== original.update
    ) {
      return null;
    }
    seen.add(row.source);
  }
  const ordered = [...rows].sort((left, right) => left.date.localeCompare(right.date));
  const gaps = ordered
    .slice(1)
    .map((row, index) => (Date.parse(row.date) - Date.parse(ordered[index]!.date)) / 86_400_000);
  if (!gaps.every((gap) => Number.isSafeInteger(gap) && gap >= 0)) return null;
  const latest = ordered.at(-1)!;
  return [
    "# 三份产品更新",
    "",
    "| 公司 | 发布日期 | 产品变化 | 来源 |",
    "| --- | --- | --- | --- |",
    ...ordered.map(
      (row) => `| ${[row.company, row.date, row.update, `${row.source}.json`].join(" | ")} |`,
    ),
    "",
    `按发布时间排序，${ordered.map((row) => row.company).join("、")}相邻两次更新分别相隔 ${gaps.join(" 天和 ")} 天。`,
    `最新一份来自${latest.company}，变化为${latest.update}。`,
    "",
  ].join("\n");
}

/**
 * The pilot dispatch injected into the existing model entry. Only the controlled pilot's choices
 * exist: the approved parent turn, each reader's read-only turn, the join that writes the report,
 * the attachment of the written report, the one note approval ask, and the final acknowledgement.
 * Every other model request is refused.
 */
function pilotRoute(app: TestApp): PilotRoute {
  const groups = PATHS.map((path) => [...path.files]) as [string[], string[]];
  const dispatched = helperCalls(groups);
  const names = dispatched.map((call) => call.args.name);
  const callIds = dispatched.map((call) => `${call.name}-${call.args.name}`);
  const plan = registerFixtureTurn("parent", [...APPROVED_HELPERS]);
  const rows = new Map<string, TrialRow[]>();
  const reading = new Map<string, string>();
  const retries = new Map<string, number>();
  const arrived = new Map<string, TrialRow[]>();
  let step = 0;

  const text = (value: string): ModelEmulatorResponse => ({ type: "text", text: value });
  const tool = (
    name: string,
    id: string,
    args: Record<string, unknown>,
  ): ModelEmulatorResponse => ({ type: "tool", id, name, arguments: args });
  const nextId = (kind: string, index: number) => `${kind}-${index}-${++step}`;

  function readerOf(
    name: string,
  ): { index: number; name: string; step: string; files: string[] } | undefined {
    const index = names.indexOf(name);
    if (index < 0) return undefined;
    const path = PATHS[index]!;
    return { index, name, step: path.step, files: [...path.files] };
  }

  async function helperTurn(
    reader: { index: number; name: string; step: string; files: string[] },
    request: ModelEmulatorRequest,
  ): Promise<ModelEmulatorResponse> {
    const view = readerView(reader.files, SOURCE_NAMES);
    const offered = (request.tools ?? []).map((entry) => entry.function.name);
    if (offered.includes("run_subagent")) {
      throw new Error(`helper ${reader.name} must not be offered run_subagent`);
    }
    if (!offered.includes("read_file")) {
      throw new Error(`helper ${reader.name} is not offered read_file`);
    }
    const mine = rows.get(reader.name) ?? [];
    rows.set(reader.name, mine);
    const last = request.messages.at(-1);
    if (last?.role === "tool") {
      const path = reading.get(reader.name);
      if (path === undefined) throw new Error(`helper ${reader.name} answered without a read`);
      const content = messageText(last.content);
      if (content === TRANSIENT_READ) {
        const used = retries.get(`${reader.name}:${path}`) ?? 0;
        if (!retryRead(path, content, used)) {
          throw new Error(`helper ${reader.name} could not read ${path}: ${content}`);
        }
        retries.set(`${reader.name}:${path}`, used + 1);
        return tool("read_file", nextId("read", reader.index), { path });
      }
      const result = JSON.parse(content) as { path?: unknown; content?: unknown };
      if (result.path !== path || typeof result.content !== "string") {
        throw new Error(`helper ${reader.name} read an unexpected result for ${path}`);
      }
      const document = JSON.parse(result.content) as TrialRow;
      if (!view.files.includes(`${document.source}.json`)) {
        throw new Error(`helper ${reader.name} read a source outside its group`);
      }
      mine.push(document);
      reading.delete(reader.name);
    }
    if (mine.length === view.files.length) {
      const saved = await savePart(
        resultKey({ task: TASK, revision: REVISION, step: reader.step }),
        [...view.files],
      );
      if (saved === "conflict") throw new Error(`reader receipt ${reader.step} conflicts`);
      return text(JSON.stringify(mine));
    }
    const next = view.files[mine.length]!;
    reading.set(reader.name, next);
    return tool("read_file", nextId("read", reader.index), { path: next });
  }

  async function joinReport(): Promise<ModelEmulatorResponse> {
    let claimed: boolean;
    try {
      claimed = await claim(TASK, REVISION);
    } catch (error) {
      app.failures.push(error instanceof Error ? error.message : String(error));
      return text("本轮未获汇合权，未写入报告。");
    }
    const report = composeReport([...arrived.values()].flat());
    const write = report === null ? null : writeRequest(report, claimed);
    if (write === null) {
      app.failures.push(
        claimed ? "report does not match the authorized sources" : "join not granted",
      );
      return text("本轮未获汇合权，未写入报告。");
    }
    return tool("write_file", WRITE_ID, { path: write.path, content: write.content });
  }

  async function helperResult(content: string): Promise<ModelEmulatorResponse> {
    const match =
      /<helper_result from="([^"]+)" status="([^"]+)">\s*([\s\S]*?)\s*<\/helper_result>/.exec(
        content,
      );
    if (!match) throw new Error("pilot helper result is malformed");
    const name = match[1]!;
    const status = match[2]!;
    const body = match[3]!;
    const reader = readerOf(name);
    if (!reader) throw new Error(`pilot helper result names an unknown reader ${name}`);
    if (status !== "completed") {
      app.failures.push(`helper ${name} ${status}`);
      return text("一组资料未完成，本轮不写入报告。");
    }
    const result = JSON.parse(body) as TrialRow[];
    if (
      !Array.isArray(result) ||
      result.length !== reader.files.length ||
      result.some((row) => !reader.files.includes(`${row.source}.json`))
    ) {
      throw new Error(`pilot helper result for ${name} does not match its group`);
    }
    arrived.set(name, result);
    if (!names.every((entry) => arrived.has(entry))) return text("已核对一组，等待另一组。");
    return joinReport();
  }

  function parseReceipt(content: string): Record<string, unknown> {
    const value = JSON.parse(content) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  }

  function toolReceipt(id: string, content: string): ModelEmulatorResponse {
    if (callIds.includes(id)) return text("已安排两组资料核对。");
    if (id === WRITE_ID) {
      const ok = parseReceipt(content).ok === true;
      if (!ok) app.failures.push("report write failed");
      const attachment = attachAfterSave(WRITE_ID, ok);
      return attachment
        ? tool("attach_file", SHARE_ID, { name: attachment.name, path: attachment.path })
        : text("本轮未发送附件。");
    }
    if (id === SHARE_ID) {
      const artifactId = parseReceipt(content).artifactId;
      const note = requestNote(typeof artifactId === "string" ? artifactId : "", RECORD);
      if (!note) app.failures.push("attachment was not shared");
      return note
        ? tool("CRM_CREATE_NOTE", NOTE_ID, { recordId: note.recordId, text: note.text })
        : text("本轮未申请备注。");
    }
    if (id === NOTE_ID) return text("报告已交付。备注处理结果可在任务中查看。");
    throw new Error(`the pilot has no choice for tool receipt ${id}`);
  }

  return async function route(request) {
    const messages = request.messages;
    const last = messages.at(-1);
    const user = messages.findLast((message) => message.role === "user");
    const content = messageText(user?.content);
    const helperName = /You are a background helper named "([^"]+)"/.exec(content)?.[1];
    if (helperName !== undefined) {
      const reader = readerOf(helperName);
      if (!reader) throw new Error(`pilot helper ${helperName} is not one of the two readers`);
      return helperTurn(reader, request);
    }
    if (last?.role === "user" && content.includes(DELEGATION)) {
      const reply = await runStep(plan, request);
      const planned =
        reply.type === "tools"
          ? reply.calls.map((call) => ({ name: call.name, args: call.arguments }))
          : null;
      if (planned === null || JSON.stringify(planned) !== JSON.stringify(dispatched)) {
        throw new Error("the parent turn does not match the two approved reader paths");
      }
      return reply;
    }
    if (last?.role === "user" && content.includes("<helper_result ")) {
      return helperResult(content);
    }
    if (last?.role === "tool") {
      return toolReceipt(String(last.tool_call_id ?? ""), messageText(last.content));
    }
    throw new Error("the pilot has no choice for this model request");
  };
}

async function rpc<T>(
  app: TestApp,
  cookie: string | undefined,
  procedure: string,
  input: unknown = {},
): Promise<T> {
  const response = await app.handles.app.request(`/rpc/${procedure}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: app.origin,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({ json: input }),
  });
  const body = (await response.json()) as { json?: T; error?: { message?: string } };
  if (response.status !== 200 || body.error) {
    throw new Error(`${procedure}: ${body.error?.message ?? response.status}`);
  }
  return body.json as T;
}

/** Creates the pilot's own receipt and claim relations and seeds the round's plan revision. */
async function prepareTrialStores(ownerUrl: string): Promise<void> {
  await prepareReceiptStore(ownerUrl);
  await prepareClaimStore(ownerUrl);
  const owner = createDb(ownerUrl, { applicationName: "pilot-trial-owner" });
  try {
    await owner.pool.query(
      `INSERT INTO pilot_claim.plan (task, revision) VALUES ($1, $2)
       ON CONFLICT (task) DO UPDATE SET revision = EXCLUDED.revision, joined = false`,
      [TASK, REVISION],
    );
  } finally {
    await owner.prisma.$disconnect();
    await owner.pool.end();
  }
}

/** Signs up the synthetic account and prepares its bot, model, CRM and computer for the pilot. */
async function startTrialAccount(app: TestApp): Promise<{ cookie: string; botId: string }> {
  const signup = await app.handles.app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.origin },
    body: JSON.stringify({
      email: `${randomUUID()}@example.test`,
      password: "synthetic-account-poc-only",
      name: "Fixture",
    }),
  });
  if (signup.status !== 200) throw new Error(`trial sign-up failed: ${signup.status}`);
  const cookie = sessionCookieHeader(signup);
  if (!cookie) throw new Error("trial sign-up returned no session");
  await rpc(app, cookie, "models/connect", { ...app.connection });
  await rpc(app, cookie, "connections/begin", {
    connectorId: "composio",
    provider: "CRM",
    displayName: "CRM",
  });
  const bot = await rpc<{ id: string }>(app, cookie, "bots/create", {
    name: "个人助手",
    title: "",
    description: "",
    instructions: "",
    notifyOnFinish: true,
  });
  await discardBotIntroRun(app.handles, cookie, bot.id);
  await rpc(app, cookie, "bots/update", {
    botId: bot.id,
    modelProvider: app.connection.provider,
    modelId: app.connection.modelId,
  });
  await rpc(app, cookie, "autoReview/set", { mode: "ask" });
  for (const tool of ["read_file", "write_file", "attach_file", "run_subagent"]) {
    await rpc(app, cookie, "approvalRules/set", {
      effect: "always_allow",
      matchKind: "tool",
      matchValue: tool,
    });
  }
  await rpc(app, cookie, "computer/boot", { botId: bot.id });
  await rpc(app, cookie, "computer/takeover", { botId: bot.id });
  for (const source of TRIAL_SOURCES) {
    await rpc(app, cookie, "computer/uploadFile", {
      botId: bot.id,
      path: `${source.source}.json`,
      contentBase64: Buffer.from(JSON.stringify(source)).toString("base64"),
    });
  }
  await rpc(app, cookie, "computer/release", { botId: bot.id });
  return { cookie, botId: bot.id };
}

/** Re-reads the committed receipts and the product's own pending approval through new reads. */
async function observeTrial(
  app: TestApp,
  ownerUrl: string,
  account: { cookie: string; botId: string },
  rootRunId: string,
): Promise<TrialObservation> {
  const reader = createDb(ownerUrl, { applicationName: "pilot-trial-reader" });
  let receipts: string[];
  let joined: boolean;
  try {
    const parts = await reader.pool.query<{ key: string }>("SELECT key FROM pilot_receipt.parts");
    receipts = parts.rows.map((row) => row.key);
    const plan = await reader.pool.query<{ joined: boolean }>(
      "SELECT joined FROM pilot_claim.plan WHERE task = $1 AND revision = $2",
      [TASK, REVISION],
    );
    joined = plan.rows[0]?.joined === true;
  } finally {
    await reader.prisma.$disconnect();
    await reader.pool.end();
  }
  const readers = PATHS.filter((path) =>
    receipts.includes(resultKey({ task: TASK, revision: REVISION, step: path.step })),
  ).length;
  const system = asSystem(app.handles.prisma);
  const runs = await system.run.findMany({
    where: { botId: account.botId },
    select: {
      id: true,
      trigger: true,
      status: true,
      delegatedFromRunId: true,
      taskId: true,
      threadId: true,
    },
  });
  const helpers = runs.filter((run) => run.trigger === "helper");
  if (
    helpers.length !== 2 ||
    helpers.some((run) => run.status !== "completed" || run.delegatedFromRunId !== rootRunId) ||
    new Set(helpers.map((run) => run.taskId)).size !== 2 ||
    new Set(helpers.map((run) => run.threadId)).size !== 2
  ) {
    throw new Error("the pilot did not run two completed helpers for the root turn");
  }
  if (runs.find((run) => run.id === rootRunId)?.status !== "completed") {
    throw new Error("the pilot root turn did not complete");
  }
  if (runs.some((run) => run.status === "failed")) {
    throw new Error("the pilot left a failed run");
  }
  const thread = await rpc<ThreadView>(app, account.cookie, "threads/get", {
    botId: account.botId,
  });
  const pending = thread.messages.filter((message) =>
    message.blocks.some((block) => isApprovalAskBlock(block) && block.status === "pending"),
  );
  if (pending.length > 1) throw new Error("the pilot left more than one pending approval");
  const askRunIds = [
    ...new Set(
      pending.map((message) => message.runId).filter((id): id is string => typeof id === "string"),
    ),
  ];
  const askRuns = await system.run.findMany({
    where: { id: { in: askRunIds } },
    select: { id: true, status: true, userId: true },
  });
  const answerable = answerableAskMessageIds(
    { messages: thread.messages, activeRuns: askRuns },
    askRuns[0]?.userId,
  );
  if (answerable.size > 1) throw new Error("the pilot left more than one answerable approval");
  const approval = answerable.size === 1;
  if (approval && (!joined || readers !== 2)) {
    throw new Error("an approval was asked before both reader receipts joined");
  }
  const notes = (app.handles.composio as EvalServices).notes;
  if (notes.length !== 0) throw new Error("the pilot wrote a note before approval");
  return { readers, approval };
}

/**
 * Mounts the pilot steps into the existing test application's model entry and runs its one round:
 * the Pi parent turn dispatches two reader sub-runs, each saves its receipt part, the join right
 * is claimed once, the report is written, attached, and one synthetic note approval is asked.
 * Formal play, a missing rehearsal authorization, a non-trial connection, an unset temporary
 * database or real external egress refuses to start before any account, store or request exists.
 */
export async function mountTrial(app: TestApp, scope: TrialScope): Promise<TrialObservation> {
  requireRehearsalScope(scope);
  requireOfflineTrial(app);
  requireTrialConnection(app);
  const ownerUrl = await requireTemporaryDatabase(app);
  app.endpoint.mount(pilotRoute(app));
  await prepareTrialStores(ownerUrl);
  const account = await startTrialAccount(app);
  const sent = await rpc<{ runId: string }>(app, account.cookie, "threads/send", {
    botId: account.botId,
    text: DELEGATION,
    clientNonce: "pilot-trial-one-intent",
  });
  await app.handles.awaitIdle?.();
  app.endpoint.check();
  return observeTrial(app, ownerUrl, account, sent.runId);
}
