import { randomUUID } from "node:crypto";
import type { DecisionProviderOptions, DecisionQuestion } from "@rakazo/adapter-kit";
import { DecisionProviderError } from "@rakazo/adapter-kit";
import type { RoutingModelRole } from "@rakazo/contracts";
import type { DecisionModelSpec } from "../../approvals/model-descriptor.js";
import { readBodyCapped } from "../../web/web-ssrf.js";
import { catalogModels } from "./pi-runtime-models.js";
import type { ReportedUsageFields } from "./usage/pi-usage.js";
import { normalizePiUsage, observeUsageEvent, usageReportingFetch } from "./usage/pi-usage.js";

/** Peer to chat completion. A classifier has no transcript, tool execution or implicit credentials. */
export async function classifyTurn(
  spec: DecisionModelSpec,
  role: RoutingModelRole,
  question: DecisionQuestion,
  message: string,
  options: Pick<DecisionProviderOptions, "apiKey" | "zeroDataRetention" | "fetch" | "onUsage">,
  signal: AbortSignal,
) {
  const models = catalogModels();
  const model = models.getModelOfType("classifier", spec.provider, spec.id);
  if (!model || !options.apiKey.trim() || (options.zeroDataRetention && !spec.dataRetentionControl))
    throw new DecisionProviderError("invalid");
  signal.throwIfAborted();
  const callId = randomUUID();
  let sent = false;
  const reported: ReportedUsageFields = new Set();
  const result = await models.classify(
    model,
    {
      state: { message },
      questions: { [role]: question },
    },
    {
      apiKey: options.apiKey,
      signal,
      maxRetries: 0,
      onPayload: options.zeroDataRetention
        ? (body) => ({ ...(body as object), provider: { zdr: true } })
        : undefined,
      fetch: usageReportingFetch(async (url, init) => {
        signal.throwIfAborted();
        sent = true;
        const response = await (options.fetch ?? fetch)(url, { ...init, redirect: "error" });
        if (!response.ok) {
          await response.body?.cancel();
          return new Response(null, { status: response.status });
        }
        const body = await readBodyCapped(response, 64_000, signal);
        const json = new TextDecoder().decode(body);
        await observeUsageEvent(JSON.parse(json), reported);
        return new Response(json, { headers: { "content-type": "application/json" } });
      }, reported),
    },
  );
  if (sent) {
    const usage = normalizePiUsage(result.usage, model, reported);
    await options.onUsage?.({
      type: "usage",
      ...usage,
      callId,
      provider: spec.provider,
      model: spec.id,
      providerRequestId: result.responseId ?? usage.providerRequestId,
      operationKind: "setup",
      usageSource:
        result.usage || usage.usageSource === "provider-rejected"
          ? usage.usageSource
          : signal.aborted
            ? "aborted"
            : "unavailable",
    });
  }
  signal.throwIfAborted();
  const answer = result.answers[role];
  if (
    result.stopReason !== "stop" ||
    answer?.type !== "choice" ||
    !Object.hasOwn(question.criteria, answer.choice) ||
    !Number.isFinite(answer.confidence) ||
    answer.confidence < 0 ||
    answer.confidence > 1
  )
    throw new DecisionProviderError("invalid_response");
  return answer.confidence >= 0.5 ? answer.choice : undefined;
}
