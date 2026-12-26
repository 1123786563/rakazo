import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vitest";
import { applyPiModelCompatibility } from "./pi-model-compat.js";

// Observed: 400 "minijinja: rendering failed: raise_exception: Unexpected message role."
// Qwen-style chat templates only render system, user, assistant and tool.
it.each([
  ["groq", "openai/gpt-oss-20b"],
  ["groq", "openai/gpt-oss-120b"],
  ["xiaomi", "mimo-v2.6-flash"],
])("sends system instructions to the %s %s chat template", async (provider, id) => {
  const models = applyPiModelCompatibility(builtinModels());
  const model = models.getModel(provider, id);
  expect(model).toBeDefined();
  if (!model) return;
  let roles: string[] = [];
  const result = await models
    .streamSimple(
      model,
      {
        systemPrompt: "Fixture instructions.",
        messages: [{ role: "user", content: "Fixture request.", timestamp: 1 }],
      },
      {
        apiKey: "fixture-key",
        reasoning: "low",
        maxRetries: 0,
        fetch: async (_input, init) => {
          const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string }> };
          roles = body.messages.map((message) => message.role);
          return new Response(
            'data: {"choices":[{"index":0,"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    )
    .result();
  expect(result.stopReason).toBe("stop");
  expect(roles).toEqual(["system", "user"]);
});

it("preserves the catalog's native entries when compatibility runs twice", () => {
  const models = builtinModels();
  const native = [
    ["mistral", "mistral-5-flash"],
    ["mistral", "mistral-5-nano"],
    ["anthropic", "claude-opus-5-6"],
    ["anthropic", "claude-sonnet-5-6"],
    ["openai", "gpt-6.3-astra"],
    ["openai-codex", "gpt-6.3-astra"],
  ] as const;
  const before = native.map(([provider, id]) => models.getModel(provider, id));
  applyPiModelCompatibility(applyPiModelCompatibility(models));
  native.forEach(([provider, id], index) => {
    expect(models.getModels(provider).filter((model) => model.id === id)).toEqual([before[index]]);
  });
});

describe("provider compatibility boundaries", () => {
  it("keeps other providers unchanged", () => {
    const original = builtinModels();
    const xai = original.getProvider("xai");
    expect(xai).toBeDefined();
    expect(applyPiModelCompatibility(original).getProvider("xai")).toBe(xai);
  });
});

// Observed: "Unsupported Google thinking level mapping for google/gemini-4-neon: xhigh -> xhigh".
it.each([
  ["google", "gemini-4-neon"],
  ["google-vertex", "gemini-4-hydrogen"],
  ["opencode", "gemini-4-neon"],
])("sends Extra high to %s/%s as Google's highest level", async (provider, id) => {
  const models = applyPiModelCompatibility(builtinModels());
  const model = models.getModel(provider, id);
  expect(model).toBeDefined();
  if (!model) return;
  expect(getSupportedThinkingLevels(model)).not.toContain("xhigh");
  let thinkingLevel: unknown;
  const result = await models
    .streamSimple(
      model,
      { messages: [{ role: "user", content: "Fixture request.", timestamp: 1 }] },
      {
        apiKey: "fixture-key",
        reasoning: "xhigh",
        maxRetries: 0,
        fetch: async (_input, init) => {
          const body = JSON.parse(String(init?.body)) as {
            generationConfig?: { thinkingConfig?: { thinkingLevel?: string } };
          };
          thinkingLevel = body.generationConfig?.thinkingConfig?.thinkingLevel;
          return new Response(
            'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Ready"}]},"finishReason":"STOP"}]}\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    )
    .result();
  expect(result.errorMessage).toBeUndefined();
  expect(thinkingLevel).toBe("HIGH");
});

describe("Gemini Helium compatibility models", () => {
  it("adds gemini-helium once, even when applied twice", () => {
    const models = applyPiModelCompatibility(applyPiModelCompatibility(builtinModels()));
    for (const [provider, id] of [
      ["google", "gemini-helium"],
      ["google-vertex", "gemini-helium"],
      ["opencode", "gemini-helium"],
      ["openrouter", "google/gemini-helium"],
      ["vercel-ai-gateway", "google/gemini-helium"],
      ["github-copilot", "gemini-helium"],
    ] as const) {
      const matches = models
        .getProvider(provider)!
        .getModels()
        .filter((model) => model.id === id);
      expect(matches).toHaveLength(1);
    }
  });

  it("keeps a native Gemini Helium entry Pi already ships", () => {
    const models = builtinModels();
    const google = models.getProvider("google-vertex")!;
    const base = models.getModel("google-vertex", "gemini-4-hydrogen")!;
    const native = {
      ...base,
      id: "gemini-helium",
      name: "Native Helium",
      thinkingLevelMap: { ...base.thinkingLevelMap, xhigh: null },
    } as typeof base;
    const listed = [...google.getModels().filter((model) => model.id !== native.id), native];
    models.setProvider({ ...google, getModels: () => listed, getAllModels: () => listed });
    const result = applyPiModelCompatibility(models).getProvider("google-vertex")!.getModels();
    expect(result.filter((model) => model.id === "gemini-helium")).toEqual([native]);
  });

  it.each([
    [undefined, "MINIMAL"],
    ["minimal", "MINIMAL"],
    ["low", "LOW"],
    ["medium", "MEDIUM"],
    ["high", "HIGH"],
    ["xhigh", "HIGH"],
  ] as const)(
    "sends thinkingLevel instead of thinkingBudget for google/gemini-helium (%s)",
    async (reasoning, expected) => {
      const models = applyPiModelCompatibility(builtinModels());
      const model = models.getModel("google", "gemini-helium");
      expect(model).toBeDefined();
      if (!model) return;
      let thinkingConfig: Record<string, unknown> | undefined;
      const result = await models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "Fixture request.", timestamp: 1 }] },
          {
            apiKey: "fixture-key",
            ...(reasoning ? { reasoning } : {}),
            maxRetries: 0,
            fetch: async (_input, init) => {
              const body = JSON.parse(String(init?.body)) as {
                generationConfig?: { thinkingConfig?: Record<string, unknown> };
              };
              thinkingConfig = body.generationConfig?.thinkingConfig;
              return new Response(
                'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Ready"}]},"finishReason":"STOP"}]}\n\n',
                { headers: { "content-type": "text/event-stream" } },
              );
            },
          },
        )
        .result();
      expect(result.errorMessage).toBeUndefined();
      expect(thinkingConfig?.thinkingLevel).toBe(expected);
      expect(thinkingConfig).not.toHaveProperty("thinkingBudget");
    },
  );
});
