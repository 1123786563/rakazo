import { isDeepStrictEqual } from "node:util";
import type {
  AdapterContext,
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
} from "@rakazo/adapter-kit";
import { localReceiver } from "../06-contracts/fixtures.ts";
import type {
  AuthorizedCall,
  ComputerPort,
  ComputerTicket,
  ConnectorPort,
  EffectResult,
} from "../06-contracts/types.ts";
import { revision } from "../06-contracts/types.ts";
import { ClientError } from "./client-error.mjs";
import { lease, now, records, run, save, text, typeText } from "./fixtures.ts";
import type { Code } from "./interfaces.ts";

export class Refusal extends ClientError {
  declare readonly code: Code;
  constructor(code: Code) {
    super(code === "NOT_VISIBLE" ? "NOT_FOUND" : "BAD_REQUEST", code, code);
  }
}

export function requireThat(condition: unknown, code: Code): asserts condition {
  if (!condition) throw new Refusal(code);
}

export class FakeAgentRuntime implements AgentRuntime {
  readonly #active = new Map<string, AbortController>();
  turns = 0;

  describe() {
    return {
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { streaming: true, compaction: false, tools: false, scripted: true },
    };
  }

  async *run(
    input: AgentRunRequest,
    context?: Partial<AdapterContext>,
  ): AsyncIterable<AgentRuntimeEvent> {
    const { runId, botId, threadId } = input;
    requireThat(
      runId === run.runId && botId === run.botId && threadId === run.threadId,
      "NOT_VISIBLE",
    );
    requireThat(!this.#active.has(runId), "RESOURCE_BUSY");
    const control = new AbortController();
    const signal = context?.signal
      ? AbortSignal.any([control.signal, context.signal])
      : control.signal;
    signal.throwIfAborted();
    this.#active.set(runId, control);
    try {
      this.turns++;
      yield { type: "turn" };
      signal.throwIfAborted();
      const dates = [...records.values()].map((s) => Date.parse(s.date));
      const days = dates.slice(1).map((date, i) => (date - dates[i]) / 86400000);
      yield { type: "text", text: `相邻发布日期相隔 ${days.join(" 天和 ")} 天。` };
      signal.throwIfAborted();
      yield { type: "done" };
    } finally {
      this.#active.delete(runId);
    }
  }

  async abort(runId: string) {
    this.#active.get(runId)?.abort(new Refusal("CANCELLED"));
  }
}

function authorize(call: AuthorizedCall, approved: AuthorizedCall) {
  requireThat(
    call.actorRef === approved.actorRef && call.bindingRef === approved.bindingRef,
    "NOT_VISIBLE",
  );
  requireThat(
    call.connectionVersion === approved.connectionVersion &&
      call.grantEpoch === approved.grantEpoch,
    "REAUTH_REQUIRED",
  );
  requireThat(isDeepStrictEqual(call, approved), "INTENT_CONFLICT");
}

export class FakeConnector implements ConnectorPort {
  readonly receiver = localReceiver();
  loseReply = false;
  revoked = false;
  lookupAllowed = true;

  async discover(bindingRef: string, signal: AbortSignal) {
    signal.throwIfAborted();
    requireThat(bindingRef === save.bindingRef, "NOT_VISIBLE");
    requireThat(!this.revoked, "REAUTH_REQUIRED");
    return [
      { capability: "library.read", mode: "read", scopes: ["read"] },
      { capability: save.capability, mode: "write", scopes: ["write"] },
    ] as const satisfies readonly {
      capability: string;
      mode: "read" | "write";
      scopes: string[];
    }[];
  }

  async execute(input: AuthorizedCall, signal: AbortSignal): Promise<EffectResult> {
    signal.throwIfAborted();
    requireThat(!this.revoked, "REAUTH_REQUIRED");
    authorize(input, save);
    if (this.receiver.lookup(input)) return this.lookup(input.actionId, signal);
    try {
      return this.receiver.send(input, this.loseReply);
    } catch (error) {
      if (!(error instanceof Error && error.message === "EFFECT_UNKNOWN")) throw error;
      return { kind: "uncertain", lookupRef: input.actionId };
    }
  }

  async lookup(actionId: string, signal: AbortSignal): Promise<EffectResult> {
    signal.throwIfAborted();
    requireThat(!this.revoked, "REAUTH_REQUIRED");
    requireThat(this.lookupAllowed, "MISSING_SCOPE");
    requireThat(actionId === save.actionId, "NOT_VISIBLE");
    return this.receiver.lookup(save)
      ? { kind: "accepted", receiptRef: actionId }
      : { kind: "uncertain", lookupRef: actionId };
  }
}

export class FakeSandbox implements ComputerPort {
  #current: ComputerTicket | undefined;
  #epoch = revision(lease.controlEpoch) - 1n;
  readonly #calls = new Set<string>();
  #buffer = "";

  get buffer() {
    return this.#buffer;
  }

  async acquire(runId: string, signal: AbortSignal): Promise<ComputerTicket> {
    signal.throwIfAborted();
    requireThat(runId === lease.runId, "NOT_VISIBLE");
    this.#current ??= { ...lease, controlEpoch: String(++this.#epoch) };
    return { ...this.#current };
  }

  #check(input: ComputerTicket) {
    requireThat(
      isDeepStrictEqual(input, this.#current) && Date.parse(input.expiresAt) > now,
      "STALE_REVISION",
    );
  }

  async transfer(input: ComputerTicket, holder: "agent" | "user"): Promise<ComputerTicket> {
    this.#check(input);
    this.#current = { ...input, holder, controlEpoch: String(++this.#epoch) };
    return { ...this.#current };
  }

  async view(input: ComputerTicket) {
    this.#check(input);
    return { streamRef: `view-${input.controlEpoch}`, expiresAt: input.expiresAt };
  }

  async perform(
    input: ComputerTicket,
    action: AuthorizedCall,
    signal: AbortSignal,
  ): Promise<EffectResult> {
    signal.throwIfAborted();
    this.#check(input);
    requireThat(input.holder === "agent", "MISSING_SCOPE");
    authorize(action, typeText);
    if (!this.#calls.has(action.idempotencyKey)) {
      this.#buffer += text;
      this.#calls.add(action.idempotencyKey);
    }
    return { kind: "confirmed", receiptRef: action.actionId };
  }

  async release(input: ComputerTicket) {
    this.#check(input);
    this.#current = undefined;
  }
}
