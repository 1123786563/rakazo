import type { AdapterContext, DecisionQuestion } from "@rakazo/adapter-kit";
import type { MessageBlock, ModelRoleChoice, RoutingModelRole } from "@rakazo/contracts";
import { containsMeetingTranscript, deadlineSignal, redactSecrets, withAbort } from "@rakazo/core";
import { recordUsage, routingModelSettings } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { decisionModelSpec } from "../../approvals/decision-specs.js";
import { findConnectedModelCredential } from "../../models/model-selection.js";
import { classifyTurn } from "../../runtime/pi/pi-classifier.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import { resolveModelKey } from "./run-model.js";
import { intentQuestion, routingHint, toolQuestion } from "./turn-routing.prompt.js";

type Scope = Pick<RunHold, "deps" | "secrets"> & { context: AdapterContext };

async function choose(
  { deps, secrets, context }: Scope,
  choices: readonly ModelRoleChoice[],
  role: RoutingModelRole,
  question: DecisionQuestion,
  message: string,
) {
  const { signal, runId, userId, spaceId, botId } = context;
  const operationId = `${runId}:${role}`;
  for (const { provider, modelId, credentialId, creditOfferingId } of choices) {
    signal.throwIfAborted();
    const model = decisionModelSpec(provider, modelId);
    if (!model?.catalog || !credentialId || creditOfferingId) continue;
    try {
      const credential = await findConnectedModelCredential(
        deps.prisma,
        deps.secretStore,
        { userId, spaceId },
        provider,
        modelId,
        { credentialId },
      );
      if (!credential) continue;
      const key = await resolveModelKey(
        deps,
        userId,
        spaceId,
        credential,
        provider,
        modelId,
        (values) => secrets.push(...values),
        { requireStoredSecret: true },
      );
      if (!key.apiKey || key.oauth) continue;
      return await classifyTurn(
        model,
        role,
        question,
        redactSecrets(message, secrets),
        {
          apiKey: key.apiKey,
          zeroDataRetention: key.zeroDataRetention,
          onUsage: (event) =>
            bestEffort(
              "run.routing_usage",
              recordUsage(
                deps.prisma,
                { ...event, billing: "api_key" },
                {
                  spaceId,
                  userId,
                  botId,
                  runId,
                  parentRunId: runId,
                  operationId,
                  operationKind: "setup",
                  fundingSource: "customer",
                },
              ),
              signal,
            ),
        },
        signal,
      );
    } catch {
      signal.throwIfAborted();
      getLogger().warn("run.routing_model_unavailable", { runId, role });
    }
  }
}

type Classifier = (question: DecisionQuestion) => Promise<string | undefined>;

export async function suggestTurn(
  offered: readonly string[],
  { intent, toolRouting }: Partial<Record<RoutingModelRole, Classifier>>,
) {
  const decision = await intent?.(intentQuestion);
  if (decision === "answer" || decision === "clarify" || !toolRouting) return routingHint(decision);
  // Only the current, provider-visible names. Never send credentials, schemas or tool output.
  const names = offered.filter((name) => /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(name));
  if (!names.length || names.length > 128) return routingHint(decision);
  const question = toolQuestion(names);
  const key = await toolRouting(question);
  const tool =
    key && key !== "none" && Object.hasOwn(question.criteria, key)
      ? question.criteria[key]
      : undefined;
  return routingHint(decision, tool);
}

async function recommend(scope: Scope, message: string, offered: readonly string[]) {
  const roles = await routingModelSettings(scope.deps.prisma, scope.context);
  const classifier = (role: RoutingModelRole): Classifier | undefined => {
    const { primary, backups } = roles[role];
    if (primary) return (question) => choose(scope, [primary, ...backups], role, question, message);
  };
  return suggestTurn(offered, {
    intent: classifier("intent"),
    toolRouting: classifier("toolRouting"),
  });
}

/** Only a new, unambiguous text turn can be shared with the member's selected classifiers. */
export function turnRouter(scope: Scope, blocks: readonly MessageBlock[] | undefined) {
  if (!blocks?.length || blocks.some((block) => block.kind !== "text")) return;
  const message = blocks
    .map((block) => (block.kind === "text" ? block.text : ""))
    .join("\n")
    .trim();
  if (!message || message.length > 4096 || containsMeetingTranscript(message)) return;
  return async (names: readonly string[], signal: AbortSignal) => {
    signal.throwIfAborted();
    const deadline = deadlineSignal(3000, signal);
    try {
      return await withAbort(
        recommend({ ...scope, context: { ...scope.context, signal: deadline } }, message, names),
        deadline,
      );
    } catch {
      signal.throwIfAborted();
      getLogger().warn("run.routing_skipped", {
        runId: scope.context.runId,
        timeout: deadline.aborted,
      });
      return;
    }
  };
}
