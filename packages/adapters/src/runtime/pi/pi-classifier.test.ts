import type { DecisionProviderOptions } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { decisionModelCatalog } from "../../approvals/decision-models.js";
import { decisionModelSpec } from "../../approvals/decision-specs.js";
import { intentQuestion, toolQuestion } from "../../runs/turn/turn-routing.prompt.js";
import { classifyTurn } from "./pi-classifier.js";

const spec = decisionModelSpec("openrouter", "typesafe/jev-1.14")!;
const signal = new AbortController().signal;
const apiKey = "fixture-personal-key";

function answer(choice: string, confidence = 0.95) {
  return { type: "choice", choice, confidence, probabilities: { [choice]: 0.98 } };
}

describe("personal turn classifiers", () => {
  it("can submit every offered classifier through Pi without sending chat state", async () => {
    for (const { provider, id } of decisionModelCatalog()) {
      const model = decisionModelSpec(provider, id)!;
      const requests: unknown[] = [];
      const usage = vi.fn<NonNullable<DecisionProviderOptions["onUsage"]>>();
      const choice = await classifyTurn(
        model,
        "intent",
        intentQuestion,
        "fixture",
        {
          apiKey,
          onUsage: usage,
          zeroDataRetention: model.dataRetentionControl,
          fetch: async (url, init) => {
            requests.push({
              protocol: new URL(String(url)).protocol,
              redirect: init?.redirect,
              authorization: new Headers(init?.headers).get("authorization"),
              body: JSON.parse(String(init?.body)),
            });
            return Response.json({
              id: "fixture-request",
              answers: { intent: answer("answer") },
              usage: { input_tokens: 13, output_tokens: 0 },
            });
          },
        },
        signal,
      );
      expect(choice).toBe("answer");
      expect(requests).toEqual([
        {
          protocol: "https:",
          redirect: "error",
          authorization: `Bearer ${apiKey}`,
          body: {
            model: id,
            state: { message: "fixture" },
            questions: { intent: intentQuestion },
            ...(model.dataRetentionControl ? { provider: { zdr: true } } : {}),
          },
        },
      ]);
      expect(usage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          provider,
          model: id,
          providerRequestId: "fixture-request",
          inputTokens: 13,
          outputTokens: 0,
          operationKind: "setup",
        }),
      );
    }
  });

  it("does not treat a missing token count or an incomplete price as free", async () => {
    const onUsage = vi.fn();
    const fetch = async () =>
      Response.json({ answers: { intent: answer("answer") }, usage: { input_tokens: 18 } });
    await classifyTurn(
      spec,
      "intent",
      intentQuestion,
      "fixture",
      { apiKey, fetch, onUsage },
      signal,
    );
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inputTokens: 18,
        outputTokens: null,
        costUsd: null,
      }),
    );
  });

  it("refuses a retention-incompatible connection before sending anything", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(
      classifyTurn(
        decisionModelSpec("opencode", "jev-1.16")!,
        "intent",
        intentQuestion,
        "private",
        { apiKey, fetch, zeroDataRetention: true },
        signal,
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["unlisted name", () => Response.json({ answers: { toolRouting: answer("run_shell") } })],
    [
      "confidence outside range",
      () => Response.json({ answers: { toolRouting: answer("t0", 2) } }),
    ],
    [
      "oversized reply",
      () => Response.json({ pad: "x".repeat(64_001), answers: { toolRouting: answer("t0") } }),
    ],
    ["throttled", () => new Response(null, { status: 429 })],
  ] as const)("cannot grant tools or retry the same request on %s", async (_, response) => {
    const fetch = vi.fn(async () => response());
    const onUsage = vi.fn();
    await expect(
      classifyTurn(
        spec,
        "toolRouting",
        toolQuestion(["read_file"]),
        "fixture",
        { apiKey, fetch, onUsage },
        signal,
      ),
    ).rejects.toMatchObject({ kind: "invalid_response" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledOnce();
  });

  it("does not promote a low confidence suggestion", async () => {
    const fetch = async () => Response.json({ answers: { toolRouting: answer("t0", 0.1) } });
    await expect(
      classifyTurn(
        spec,
        "toolRouting",
        toolQuestion(["read_file"]),
        "fixture",
        { apiKey, fetch },
        signal,
      ),
    ).resolves.toBeUndefined();
  });

  it("propagates cancellation to the active request and records the interrupted call", async () => {
    const controller = new AbortController();
    const cancelled = new Error("Cancelled by user");
    const onUsage = vi.fn();
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      controller.abort(cancelled);
      init?.signal?.throwIfAborted();
      throw new Error("Missing cancellation");
    };
    await expect(
      classifyTurn(
        spec,
        "intent",
        intentQuestion,
        "fixture",
        { apiKey, fetch, onUsage },
        controller.signal,
      ),
    ).rejects.toBe(cancelled);
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ usageSource: "aborted" }),
    );
  });
});
