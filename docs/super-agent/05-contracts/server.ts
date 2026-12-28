import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { Refusal, requireThat } from "./fakes.ts";
import { valid } from "./fixtures.ts";
import type { Code, Input, Operation, Output, Reply } from "./interfaces.ts";
import { failure, services } from "./interfaces.ts";
import type { Scenario } from "./scenario.ts";
import { scenario } from "./scenario.ts";
import { id, z } from "./schemas.ts";

const host = "127.0.0.1";
const bodyLimit = 65536;
export const request = z.strictObject({
  requestId: id,
  input: z.unknown(),
  control: z
    .strictObject({
      delayMs: z.int32().min(0).max(10000).default(0),
      timeoutMs: z.int32().min(1).max(15000).default(15000),
    })
    .optional(),
});

const status = {
  NOT_VISIBLE: 404,
  REAUTH_REQUIRED: 403,
  MISSING_SCOPE: 403,
  STALE_REVISION: 409,
  INTENT_CONFLICT: 409,
  ALREADY_ANSWERED: 409,
  RESOURCE_BUSY: 409,
  TIMEOUT: 408,
  CANCELLED: 409,
  EVIDENCE_INVALID: 422,
  INVALID_PLAN: 422,
  INVALID_INPUT: 400,
  INTERNAL: 500,
} satisfies Record<Code, number>;

function send(response: ServerResponse, code: number, body: unknown) {
  response.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

async function readRequest(req: IncomingMessage) {
  requireThat(req.headers["content-type"]?.split(";")[0] === "application/json", "INVALID_INPUT");
  requireThat(Number(req.headers["content-length"] ?? 0) <= bodyLimit, "INVALID_INPUT");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size <= bodyLimit, "INVALID_INPUT");
    chunks.push(chunk);
  }
  try {
    const data = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return request.parse(JSON.parse(data));
  } catch {
    throw new Refusal("INVALID_INPUT");
  }
}

function dispatcher(world: Scenario) {
  const handlers = new Map(Object.entries(world.handlers));
  const receipts = new Map<string, { input: unknown; value: unknown }>();
  const pending = new Set<string>();
  return async function dispatch<K extends Operation>(
    operation: K,
    raw: unknown,
    signal: AbortSignal,
  ): Promise<Reply<K>> {
    requireThat(world.state.member, "NOT_VISIBLE");
    const spec = services[operation];
    const parsed = spec.input.safeParse(raw);
    requireThat(parsed.success, "INVALID_INPUT");
    if (operation === "connectorProvider.execute")
      requireThat(!world.connector.revoked, "REAUTH_REQUIRED");
    if ("ticket" in parsed.data) await world.sandbox.view(parsed.data.ticket);
    signal.throwIfAborted();

    // K 同时选定了解码器、业务键和处理器。动态索引后只在这里恢复三者的对应关系。
    const input = parsed.data as Input<K>;
    const handler = handlers.get(operation);
    requireThat(typeof handler === "function", "NOT_VISIBLE");
    const execute = handler as (value: Input<K>, signal: AbortSignal) => Promise<Output<K>>;
    const validate = (value: unknown) => spec.output.parse(value) as Output<K>;
    if (spec.kind === "read") {
      return { ok: true, value: validate(await execute(input, signal)), replayed: false };
    }
    const parts = (spec.key as (value: Input<K>) => (string | number)[])(input);
    const key = JSON.stringify([operation, ...parts]);
    const prior = receipts.get(key);
    if (prior) {
      requireThat(isDeepStrictEqual(prior.input, input), "INTENT_CONFLICT");
      return { ok: true, value: validate(prior.value), replayed: true };
    }
    requireThat(!pending.has(key), "RESOURCE_BUSY");
    pending.add(key);
    try {
      const value = validate(await execute(input, signal));
      receipts.set(key, { input, value });
      return { ok: true, value, replayed: false };
    } finally {
      pending.delete(key);
    }
  };
}

function isOperation(value: string): value is Operation {
  return Object.hasOwn(services, value);
}

export async function start(port = 0, only?: Operation) {
  const world = await scenario();
  const dispatch = dispatcher(world);
  const active = new Map<string, AbortController>();
  const server = createServer(async (req, res) => {
    try {
      requireThat(
        req.headers.host === `${host}:${req.socket.localPort}` &&
          req.headers.origin === undefined &&
          req.headers.authorization === undefined &&
          req.headers.cookie === undefined,
        "NOT_VISIBLE",
      );
      const [, api, route, name, ...rest] = (req.url ?? "").split("/");
      requireThat(api === "v1" && !rest.length, "NOT_VISIBLE");
      if (route !== "requests" && only !== undefined) requireThat(name === only, "NOT_VISIBLE");
      if (req.method === "GET" && route === "examples" && isOperation(name)) {
        return send(res, 200, { requestId: `example-${name}`, input: valid[name] });
      }
      if (req.method === "DELETE" && route === "requests") {
        const control = active.get(name);
        requireThat(control, "NOT_VISIBLE");
        control.abort(new Refusal("CANCELLED"));
        return send(res, 202, { requestId: name });
      }
      requireThat(req.method === "POST" && route === "call" && isOperation(name), "NOT_VISIBLE");
      const { requestId, input, control } = await readRequest(req);
      requireThat(!active.has(requestId), "RESOURCE_BUSY");
      const abort = new AbortController();
      active.set(requestId, abort);
      const deadline = setTimeout(
        () => abort.abort(new Refusal("TIMEOUT")),
        control?.timeoutMs ?? 15000,
      );
      res.once("close", () => {
        if (!res.writableEnded) abort.abort(new Refusal("CANCELLED"));
      });
      try {
        if (control?.delayMs) {
          res.writeProcessing();
          await delay(control.delayMs, undefined, { signal: abort.signal });
        }
        const result = await dispatch(name, input, abort.signal);
        return send(res, 200, result);
      } catch (error) {
        throw abort.signal.aborted ? abort.signal.reason : error;
      } finally {
        clearTimeout(deadline);
        active.delete(requestId);
      }
    } catch (error) {
      const code = error instanceof Refusal ? error.code : "INTERNAL";
      send(
        res,
        status[code],
        failure.parse({
          ok: false,
          code,
          retryable: code === "TIMEOUT" || code === "RESOURCE_BUSY",
        }),
      );
    }
  });
  server.listen(port, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing loopback address");
  return {
    origin: `http://${host}:${address.port}`,
    world,
    async close() {
      for (const control of active.values()) control.abort(new Refusal("CANCELLED"));
      server.close();
      await once(server, "close");
    },
  };
}

if (import.meta.main) {
  const port = z.coerce
    .number()
    .int()
    .min(0)
    .max(65535)
    .parse(process.argv[2] ?? 0);
  const only = process.argv[3];
  if (only !== undefined && !isOperation(only)) throw new Error("unknown operation");
  const instance = await start(port, only);
  console.log(instance.origin);
  process.once("SIGINT", () => void instance.close());
  process.once("SIGTERM", () => void instance.close());
}
