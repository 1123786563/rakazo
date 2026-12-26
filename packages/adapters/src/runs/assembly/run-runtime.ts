import { hostname } from "node:os";
import type {
  AgentRuntime,
  ArtifactStore,
  BackgroundJobPayloads,
  ConnectorProvider,
  GoalJobHandlers,
  JobPublisher,
  JobQueueOrder,
  ManagedConnectorProvider,
  MessagingSurface,
  SecretStore,
  WorkspaceExportLimits,
} from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError, runContinueJob } from "@rakazo/adapter-kit";
import type { LabFeature } from "@rakazo/contracts";
import {
  attachmentCountFromEnv,
  availableChatApps,
  mcpSourcePresetsFor,
  messagingProviderName,
  PUBLIC_INTEGRATION_CATALOG_URL,
  phoneCallSettings,
  searchIntegrationCatalog,
  uploadSizeFromEnv,
} from "@rakazo/core";
import { resolveEncryptionKey } from "@rakazo/core/node/secrets-guard";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  chatHistoryRetentionDays,
  createChatHistoryPruner,
  createRetentionPruner,
  createSecurityEventPruner,
  lockGoalForWork,
  pruneRoutineItems,
  runAsSystem,
  runAsTenant,
  securityEventRetentionDays,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { cliModelRuntime } from "../../cli-models/runtime.js";
import { reconcileCloudAgents } from "../../cloud-agents/cloud-agent-service.js";
import { browserEgressRouteIssuer } from "../../computers/browser-egress-run.js";
import { createIdleComputerSweeper } from "../../computers/computer-idle.js";
import { reconcileComputerUpdates } from "../../computers/computer-update.js";
import { createGoalRecovery } from "../../goals/recover.js";
import { createStartBatch } from "../../goals/start-batch.js";
import type { FollowUpWake } from "../../goals/timer.js";
import { createGoalTimers, FollowUpWakes } from "../../goals/timer.js";
import { createConnectorStack } from "../../integrations/connector-registry.js";
import type { RemoteConnectorDependencies } from "../../integrations/installed-connectors.js";
import { InstalledConnectorProvider } from "../../integrations/installed-connectors.js";
import { IntegrationProviderSettings } from "../../integrations/integration-provider-settings.js";
import { McpEventClient } from "../../mcp/events/event-client.js";
import { McpConnector, mcpStdioOptionsFromEnv } from "../../mcp/mcp-connector.js";
import { McpOAuthBroker } from "../../mcp/oauth/mcp-oauth.js";
import type { McpOAuthDefaultClients } from "../../mcp/oauth/mcp-oauth-default-clients.js";
import {
  defaultListsServer,
  McpOAuthDefaultClientSettings,
  parseMcpOAuthDefaultClients,
} from "../../mcp/oauth/mcp-oauth-default-clients.js";
import { reconcileMediaVideos } from "../../media/media-video-poll.js";
import { createMessagingContextLoader } from "../../messaging/messaging-context.js";
import { MessagingDelivery } from "../../messaging/messaging-delivery.js";
import { TeamChat } from "../../messaging/team-chat/team-chat.js";
import { ModelTeamChatEngagementJudge } from "../../messaging/team-chat/team-chat-judge.js";
import { modelCreditUsageLookup } from "../../model-credits/routing.js";
import { createModelCreditReconciler } from "../../models/credits/model-credit-reconciler.js";
import {
  deploymentModelUsageLookup,
  resolveDeploymentModel,
} from "../../models/deployment-model.js";
import { ExpoPushProvider } from "../../notifications/expo-push.js";
import { createPageRevisions } from "../../pages/page-revision.js";
import { paidServicesProviderId } from "../../payments/paid-services-factory.js";
import { reconcilePurchases } from "../../payments/purchase-poll.js";
import { pruneExpiredNativeCalendarRequests } from "../../personal-calendar/native-calendar.js";
import { createPhoneCallWakeReconciler } from "../../phone-calls/phone-call-wakes.js";
import { T3CodeConnections } from "../../providers/cloud-agent/t3code/t3code-connections.js";
import type { ComposioProvider } from "../../providers/integration/composio/composio-connector.js";
import {
  ComposioConnector,
  isComposioEnabled,
} from "../../providers/integration/composio/composio-connector.js";
import type { DigitalOceanEnvironmentValues } from "../../providers/integration/digitalocean/digitalocean-connector.js";
import {
  DigitalOceanConnector,
  digitalOceanActionGatewayTokenFromEnv,
  digitalOceanConfigFromEnv,
  isDigitalOceanEnabled,
} from "../../providers/integration/digitalocean/digitalocean-connector.js";
import type { PipedreamEnvironmentValues } from "../../providers/integration/pipedream/pipedream-connector.js";
import {
  isPipedreamEnabled,
  PipedreamConnector,
  pipedreamConfigFromEnv,
} from "../../providers/integration/pipedream/pipedream-connector.js";
import { routineTimerNonce } from "../../routines/routine-coalescing.js";
import { deleteStrandedEndedRoutines } from "../../routines/routine-end.js";
import { createStrategicInitiativeReconciler } from "../../routines/strategic-initiative.js";
import { localModelsApiKey } from "../../runtime/pi/models/pi-local-provider-id.js";
import type { SecretCleanupDeps } from "../../secrets/secret-cleanup.js";
import { webOriginFromEnv } from "../../server/server-foundation.js";
import { workspaceSaveLimits } from "../../storage/workspace-save-policy.js";
import { taskCallbackRootKey } from "../../tasks/task-callbacks.js";
import { createWebProvider } from "../../web/web-provider-factory.js";
import { auditLogConfig, createAuditLogReconciler } from "../../webhooks/audit-forwarding.js";
import { createRunExecutor } from "../executor/executor.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { deploymentLabsFromEnv } from "../labs-env.js";
import type {
  GoalClaimIdentity,
  GoalClaimRefusal,
  GoalRunTrial,
  GoalTrialDeps,
} from "../lifecycle/run-attempt.js";
import { enabledGoalTrial, goalClaimRefusal, goalIdentityOf } from "../lifecycle/run-attempt.js";
import { createBackgroundJobHandlers } from "../wakeups/background-job-handlers.js";
import { createJobReconciler } from "../wakeups/job-reconciler.js";

/**
 * Settings the run runtime reads. The API passes its parsed env, so its test overrides apply;
 * the worker passes `runRuntimeEnvFromProcess`.
 */
export interface RunRuntimeEnv extends PipedreamEnvironmentValues, DigitalOceanEnvironmentValues {
  dataDir: string;
  composioApiKey: string | undefined;
  cursorApiKey: string | undefined;
  deploymentModelKey: string | undefined;
  deploymentModelConfigured: boolean;
  /** The deployment model, which judges ambient team-chat messages unless overridden. */
  defaultProvider: string;
  defaultModel: string;
  teamChatJudgeProvider: string | undefined;
  teamChatJudgeModel: string | undefined;
  mcpStdioEnabled: boolean;
  mcpStdioAllowedCommands: string[];
  mcpStdio: ReturnType<typeof mcpStdioOptionsFromEnv>;
  mcpAllowPrivateEndpoint: boolean;
  /** Clients registered for every user, keyed by authorization server (MCP_OAUTH_DEFAULT_CLIENTS). */
  mcpOAuthDefaultClients: McpOAuthDefaultClients;
  deploymentLabs: LabFeature[];
  phoneCallsEnabled: boolean;
  browserSyncEnabled?: boolean;
  phoneCallRingSeconds: number;
  phoneCallCooldownMinutes: number;
  maxUploadSizeBytes: number;
  maxAttachmentsPerMessage: number;
  /** What one computer save may copy; read once from `WORKSPACE_SAVE_MAX_GB`. */
  workspaceSaveLimits: WorkspaceExportLimits;
  /** Only names a bot's address to it; the API receives the mail. */
  inboundEmailDomain: string | undefined;
  /** The web app's origin; an ask sent to a chat app links to the bot's chat there. */
  webOrigin: string;
  /** Optional integrations.sh-compatible catalog base URL. */
  integrationsCatalogUrl?: string;
}

/** The worker's reading of the run runtime settings, values and defaults as the worker has them. */
export function runRuntimeEnvFromProcess(source: NodeJS.ProcessEnv): RunRuntimeEnv {
  // Same resolver the API uses, so both processes agree on provider, model and key.
  const deploymentModel = resolveDeploymentModel(source);
  return {
    dataDir: source.DATA_DIR ?? "./data",
    encryptionKey: resolveEncryptionKey(source),
    composioApiKey: source.COMPOSIO_API_KEY,
    cursorApiKey: source.CURSOR_API_KEY,
    deploymentModelKey: deploymentModel.key,
    deploymentModelConfigured: deploymentModel.configured,
    defaultProvider: deploymentModel.provider,
    defaultModel: deploymentModel.model,
    teamChatJudgeProvider: source.TEAM_CHAT_JUDGE_PROVIDER?.trim() || undefined,
    teamChatJudgeModel: source.TEAM_CHAT_JUDGE_MODEL?.trim() || undefined,
    mcpStdioEnabled: source.MCP_STDIO_ENABLED === "true",
    mcpStdioAllowedCommands: (source.MCP_STDIO_ALLOWED_COMMANDS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    mcpStdio: mcpStdioOptionsFromEnv(source),
    mcpAllowPrivateEndpoint: source.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
    mcpOAuthDefaultClients: parseMcpOAuthDefaultClients(source.MCP_OAUTH_DEFAULT_CLIENTS),
    pipedreamClientId: source.PIPEDREAM_CLIENT_ID,
    pipedreamClientSecret: source.PIPEDREAM_CLIENT_SECRET,
    pipedreamProjectId: source.PIPEDREAM_PROJECT_ID,
    pipedreamEnvironment: source.PIPEDREAM_ENVIRONMENT,
    digitaloceanActionGatewayToken: digitalOceanActionGatewayTokenFromEnv(source),
    deploymentLabs: deploymentLabsFromEnv(source),
    ...phoneCallSettings(source),
    browserSyncEnabled: source.BROWSER_SYNC_ENABLED === "true",
    maxUploadSizeBytes: uploadSizeFromEnv(source),
    maxAttachmentsPerMessage: attachmentCountFromEnv(source),
    workspaceSaveLimits: workspaceSaveLimits(source),
    inboundEmailDomain: source.INBOUND_EMAIL_DOMAIN?.trim().toLowerCase() || undefined,
    webOrigin: webOriginFromEnv(source),
    integrationsCatalogUrl: source.INTEGRATIONS_CATALOG_URL?.trim() || undefined,
  };
}

/** Test stand-ins the API can put in place of the configured connectors. */
export interface ConnectorRuntimeOverrides {
  network?: RemoteConnectorDependencies;
  composio?: ComposioProvider;
  pipedream?: ManagedConnectorProvider;
  /** Registered beside the configured providers. */
  connectors?: ConnectorProvider[];
}

/** MCP, installed and integration connectors, in the one registry runs use. */
export function createConnectorRuntime(
  env: RunRuntimeEnv,
  deps: {
    prisma: PrismaClient;
    secrets: SecretStore;
    events: ThreadEvents;
    jobs: SecretCleanupDeps["jobs"];
  },
  overrides: ConnectorRuntimeOverrides = {},
) {
  const { prisma, secrets } = deps;
  const { network, composio } = overrides;
  const mcpOAuthDefaults = new McpOAuthDefaultClientSettings(
    prisma,
    secrets,
    env.mcpOAuthDefaultClients,
  );
  const mcpOAuth = new McpOAuthBroker(
    prisma,
    secrets,
    network,
    env.mcpAllowPrivateEndpoint,
    deps.jobs,
    mcpOAuthDefaults,
  );
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      stdioEnabled: env.mcpStdioEnabled,
      allowedCommands: env.mcpStdioAllowedCommands,
      ...env.mcpStdio,
      network,
      events: deps.events,
      allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    },
    mcpOAuth,
  );
  const mcpEvents = new McpEventClient(
    prisma,
    secrets,
    mcpOAuth,
    network,
    env.mcpAllowPrivateEndpoint,
  );
  const pipedreamConfig = pipedreamConfigFromEnv(env);
  const pipedream =
    overrides.pipedream ??
    (isPipedreamEnabled(pipedreamConfig) ? new PipedreamConnector(pipedreamConfig) : undefined);
  const digitalOceanConfig = digitalOceanConfigFromEnv(env);
  const digitalocean = isDigitalOceanEnabled(digitalOceanConfig)
    ? new DigitalOceanConnector(digitalOceanConfig)
    : undefined;
  const installed = new InstalledConnectorProvider(
    prisma,
    secrets,
    network,
    env.mcpAllowPrivateEndpoint,
  );
  const integrationSettings = new IntegrationProviderSettings(prisma, secrets, env.encryptionKey, {
    composio:
      composio ??
      (isComposioEnabled(env.composioApiKey)
        ? new ComposioConnector({ apiKey: env.composioApiKey })
        : undefined),
    pipedream,
    digitalocean,
  });
  const stack = createConnectorStack(composio, [
    installed,
    ...integrationSettings
      .providers()
      .filter((provider) => !composio || provider.describe().id !== "composio"),
    mcp,
    ...(overrides.connectors ?? []),
  ]);
  integrationSettings.warmDirectories();
  const userCloudAgents = new T3CodeConnections(prisma, mcpOAuth, {
    ...network,
    allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
  });
  return {
    mcpOAuth,
    mcpOAuthDefaults,
    mcp,
    mcpEvents,
    pipedream,
    digitalocean,
    installed,
    integrationSettings,
    stack,
    userCloudAgents,
    networkFetch: network?.fetch,
  };
}

export type ConnectorRuntime = ReturnType<typeof createConnectorRuntime>;

type SetByRunRuntime =
  | "browserEgress"
  | "connector"
  | "connectors"
  | "mcpEvents"
  | "userCloudAgents"
  | "listConnectedPlugins"
  | "secrets"
  | "mcpAllowPrivateEndpoint"
  | "deploymentModelKey"
  | "deploymentModelConfigured"
  | "dataDir"
  | "deploymentLabs"
  | "phoneCallsEnabled"
  | "browserSyncEnabled"
  | "phoneCallRingSeconds"
  | "phoneCallCooldownMinutes"
  | "inboundEmailDomain"
  | "maxUploadSizeBytes"
  | "maxAttachmentsPerMessage"
  | "messaging"
  | "messagingDelivery";

/** A claimed attempt's identity: its run, its open batch, the generation and the attempt backup. */
export interface GoalAttemptStart {
  readonly runId: string;
  readonly batchId: string;
  readonly generation: string;
  readonly backupKey: string;
}

/**
 * What a host adds to the goal recovery handlers: its trial scope and restricted attempt takeover.
 * A backup takeover never falls back to a wake of its own, so a trial without the restricted entry
 * is not a configuration this host accepts.
 */
export type GoalRecoveryOptions = Readonly<{
  /** Server-owned configuration for one read-only trial Space. */
  trial: GoalRunTrial;
  /**
   * Hands a claimed attempt to the host's restricted claim entry instead of enqueuing one wake.
   * False when the claim was refused: the backup job is then kept and looked at again later.
   */
  takeOver: (expected: Readonly<GoalAttemptStart>) => Promise<boolean>;
}>;

/** The open batch a claimed attempt's run still owns at that generation, with its attempt backup. */
async function readGoalAttemptStart(
  prisma: PrismaClient,
  runId: string,
  generation: string,
): Promise<GoalAttemptStart | undefined> {
  const batch = await runAsSystem("read the goal attempt identity", () =>
    prisma.goalBatch.findUnique({
      where: {
        runId,
        state: "open",
        generation: BigInt(generation),
        goal: { generation: BigInt(generation) },
      },
      select: { batchId: true },
    }),
  );
  if (!batch) return;
  const { key } = goalJobKey({ stage: "attempt", workId: runId, generation });
  return { runId, batchId: batch.batchId, generation, backupKey: key };
}

// Both hosts opt into the same readers. Missing stages remain held for a capable process.
function goalRecoveryHandlers(
  prisma: PrismaClient,
  jobs: JobPublisher,
  options?: GoalRecoveryOptions,
) {
  const trial = options?.trial;
  // A trial that stopped producing records nothing new and refuses its late producer callbacks.
  const producing = trial?.producersEnabled !== false;
  const stopped = () => new RetryJobLaterError(60_000, { held: true });
  async function requireTrialGoal(db: Prisma.TransactionClient, goalId: string) {
    if (!trial) return;
    const goal = await db.goal.findUnique({
      where: { id: goalId },
      select: { spaceId: true, policyRef: true },
    });
    if (goal && (goal.spaceId !== trial.spaceId || goal.policyRef !== "read")) {
      throw new RetryJobLaterError(60_000, { held: true });
    }
  }

  const timers = createGoalTimers(jobs);
  const batch = createStartBatch(jobs);
  const attempt = createGoalRecovery({ prisma, jobs });

  // A lost wake must fail this recovery job so its caller can retry.
  const start = (runId: string) =>
    runAsSystem("wake a committed goal run", () => jobs.enqueue(runContinueJob(runId)));

  async function receive(work: (tx: Prisma.TransactionClient) => Promise<string | undefined>) {
    const runId = await withTransactionRetry(() =>
      runAsSystem("recover a scheduled goal event", () =>
        prisma.$transaction(work, THREAD_LOCK_TRANSACTION_OPTIONS),
      ),
    );
    if (runId) await start(runId);
  }

  async function fireTimer(workId: string, generation: string, scheduledFor?: Date) {
    const [goalId, timerId] = workId.split("/");
    if (!goalId || !timerId) throw new RetryJobLaterError(60_000, { held: true });
    await receive(async (tx) => {
      await requireTrialGoal(tx, goalId);
      if (!producing) throw stopped();
      const ref = { goalId, timerId };
      const row = await tx.goalTimer.findUnique({
        where: { goalId_timerId: ref },
        select: { dueAt: true, version: true, state: true },
      });
      if (row?.state !== "armed" || String(row.version) !== generation) return;
      if (scheduledFor && row.dueAt.getTime() !== scheduledFor.getTime()) return;
      // fireIn takes the work and timer locks, rechecks the version and reads database time.
      if ((await timers.fireIn(tx, ref, generation, row.dueAt)) !== "accepted") return;
      await requireTrialGoal(tx, goalId);
      const goal = await tx.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { generation: true, nextSeq: true },
      });
      const { eventKey } = await tx.goalInbox.findUniqueOrThrow({
        where: { goalId_seq: { goalId, seq: goal.nextSeq - 1n } },
        select: { eventKey: true },
      });
      const active = String(goal.generation);
      const opened = await batch.startBatchIn(tx, {
        goalId,
        generation: active,
        stage: "attempt",
        eventKey,
      });
      if (!("runId" in opened)) return;
      // The run now owns continuation; replace the page cover in this same commit.
      await jobs.cancelIn(
        tx,
        goalJobKey({ stage: "attempt", workId: goalId, generation: active }).key,
      );
      return opened.runId;
    });
  }

  // A committed change refreshes the head. The wake takes the same guarded path as a backup.
  // Advance past even a stale, overdue head so that it cannot spin and hide the next alarm.
  let revision = 0;
  let disposed = false;
  let offset = 0;
  const wakes = new FollowUpWakes({
    now: () => new Date(Date.now() + offset),
    setTimer: (fire, delay) => setTimeout(fire, delay).unref(),
    async due(ref, version, scheduledFor) {
      const ticket = revision;
      try {
        await fireTimer(`${ref.goalId}/${ref.timerId}`, version, scheduledFor);
      } finally {
        if (ticket === revision) await refresh({ ...ref, version, scheduledFor });
      }
    },
  });

  async function refresh(after?: FollowUpWake) {
    if (disposed || !producing) return;
    const ticket = ++revision;
    const [row] = await runAsSystem(
      "read the nearest follow-up after commit",
      () =>
        prisma.$queryRaw<Array<FollowUpWake & { dbNow: Date }>>`
        SELECT t."goalId", t."timerId", t."version"::text AS version, t."dueAt" AS "scheduledFor",
          clock_timestamp() AS "dbNow"
        FROM "goal_timers" t
        JOIN "goals" g ON g."id" = t."goalId"
        JOIN "goal_sources" s ON s."goalId" = t."goalId" AND s."sourceId" = t."timerId"
        WHERE t."state" = 'armed' AND s."enabled" AND s."routineId" IS NULL
          AND (${trial?.spaceId ?? null}::text IS NULL OR
            (g."spaceId" = ${trial?.spaceId ?? null} AND g."policyRef" = 'read'))
          AND g."phase" NOT IN ('paused','stopped')
          AND (g."endsAt" IS NULL OR g."endsAt" > CURRENT_TIMESTAMP)
          AND (${after?.goalId ?? null}::text IS NULL OR
            (t."dueAt", t."goalId", t."timerId") >
            (${after?.scheduledFor ?? null}::timestamptz, ${after?.goalId ?? null}::text, ${after?.timerId ?? null}::text))
        ORDER BY t."dueAt", t."goalId", t."timerId" LIMIT 1`,
    );
    if (disposed || ticket !== revision) return;
    wakes.dispose();
    if (!row) return;
    offset = row.dbNow.getTime() - Date.now();
    wakes.register(row);
  }
  const goalJobHandlers: GoalJobHandlers = {
    timer: ({ workId, generation }) => fireTimer(workId, generation),
    async attempt({ stage, workId, generation }) {
      if (trial)
        await runAsSystem("check the goal recovery trial scope", async () => {
          const batch = await prisma.goalBatch.findUnique({
            where: { runId: workId },
            select: { goalId: true },
          });
          await requireTrialGoal(prisma, batch?.goalId ?? workId);
        });
      const [time] = await runAsSystem(
        "read the goal attempt clock",
        () => prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`,
      );
      const decision = await attempt.recover(stage, workId, generation, time!.now);
      if (decision !== "claim") return;
      // A backup hands its due run to the same restricted entry as a direct start, carrying the
      // open batch it just read. A refused or failed takeover keeps the backup job, so the run is
      // looked at again later; a run that no longer owns that open batch is left to its new state.
      if (!options) {
        await start(workId);
        return;
      }
      const expected = await readGoalAttemptStart(prisma, workId, generation);
      if (expected && !(await options.takeOver(expected))) throw stopped();
    },
  };
  // The routine may already have advanced by the time the consumer retries a lost response.
  // Use its original scheduled instant and current binding, never the next occurrence.
  async function recoverGoalRoutine(routineId: string, scheduledFor: string) {
    const when = new Date(scheduledFor);
    if (!Number.isFinite(when.getTime())) return;
    const eventKey = routineTimerNonce(routineId, when.toISOString());
    await receive(async (tx) => {
      const source = await tx.goalSource.findUnique({
        where: { routineId },
        select: { goalId: true, enabled: true },
      });
      if (!source?.enabled) return;
      const { goalId } = source;
      await requireTrialGoal(tx, goalId);
      if (!producing) throw stopped();
      if (!(await lockGoalForWork(tx, goalId))) return;
      const [goal] = await tx.$queryRaw<Array<{ generation: bigint }>>`
        SELECT "generation" FROM "goals" WHERE "id"=${goalId} FOR UPDATE`;
      if (!goal) return;
      const occurrence = await tx.$queryRaw<Array<{ seq: bigint }>>`
        SELECT i."seq" FROM "goal_sources" s
        JOIN "goals" g ON g."id"=s."goalId"
        JOIN "routines" r ON r."id"=s."routineId" AND r."spaceId"=g."spaceId"
          AND r."userId"=g."ownerId" AND r."botId"=g."botId"
          AND (r."memberUserId" IS NULL OR r."memberUserId"=g."ownerId")
        JOIN "goal_inbox" i
          ON i."goalId"=s."goalId" AND i."sourceId"=s."sourceId" AND i."epoch"=s."epoch"
        WHERE s."goalId"=${goalId} AND s."routineId"=${routineId} AND s."enabled"
          AND i."generation"=${goal.generation} AND i."kind"='scheduled'
          AND i."eventKey"=${eventKey} AND i."state"='ready' FOR SHARE OF s`;
      if (!occurrence.length) return;
      const opened = await batch.startBatchIn(tx, {
        goalId,
        generation: String(goal.generation),
        stage: "attempt",
        eventKey,
      });
      if ("runId" in opened) return opened.runId;
    });
  }
  return {
    handlers: { goalJobHandlers, recoverGoalRoutine },
    refreshNearestWake: () => refresh(),
    disposeGoalWakes() {
      disposed = true;
      revision++;
      wakes.dispose();
    },
  };
}

/** The run executor and the background job handlers that drive it. */
export function createRunRuntime(
  env: RunRuntimeEnv,
  connectors: ConnectorRuntime,
  deps: Omit<ExecutorDeps, SetByRunRuntime> & {
    /** Also keeps one sender's direct-message settles in order. */
    jobs: JobPublisher & JobQueueOrder;
    artifacts: ArtifactStore;
    pageRevisionRuntime: AgentRuntime;
    /** Mounts the existing recovery handlers when no trial is configured. */
    goalRecoveryEnabled?: boolean;
    /** Server-owned configuration for one read-only trial Space. */
    goalTrial?: GoalRunTrial;
    messaging?: MessagingSurface;
    /** Whether a connected workspace still has its bot installed. */
    isMessagingInstallationActive?: (installationId: string) => Promise<boolean>;
    /** Answers the lifecycle-mail job where account mail is configured. */
    meetingWork?: (job: BackgroundJobPayloads["meeting.work"]) => Promise<unknown>;
    lifecycleEmail?: (job: BackgroundJobPayloads["email.lifecycle"]) => Promise<void>;
  },
) {
  const {
    messaging,
    isMessagingInstallationActive,
    lifecycleEmail,
    meetingWork,
    pageRevisionRuntime,
    goalRecoveryEnabled,
    goalTrial: configuredGoalTrial,
    ...executorDeps
  } = deps;
  const { meetingCalendar } = deps;
  const runtime = cliModelRuntime(env, deps.runtime, deps);
  const messagingDelivery = messaging
    ? new MessagingDelivery({
        prisma: deps.prisma,
        messaging,
        events: deps.events,
        jobs: deps.jobs,
        artifacts: deps.artifacts,
        webOrigin: env.webOrigin,
      })
    : undefined;
  const teamChat = messaging
    ? new TeamChat({
        prisma: deps.prisma,
        events: deps.events,
        jobs: deps.jobs,
        isInstallationActive: isMessagingInstallationActive,
        judge: new ModelTeamChatEngagementJudge({
          prisma: deps.prisma,
          runtime,
          secrets: deps.secretStore,
          deploymentProvider: env.defaultProvider,
          deploymentModel: env.defaultModel,
          deploymentModelKey: env.deploymentModelKey,
          allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
          ...(env.teamChatJudgeProvider && env.teamChatJudgeModel
            ? {
                providerOverride: env.teamChatJudgeProvider,
                modelOverride: env.teamChatJudgeModel,
              }
            : {}),
        }),
      })
    : undefined;
  const goalTrial = enabledGoalTrial(configuredGoalTrial);
  const runDeps: GoalTrialDeps = {
    ...executorDeps,
    goalTrial,
    runtime,
    browserEgress: browserEgressRouteIssuer(
      deps.prisma,
      deps.userDevices,
      env.webOrigin,
      env.encryptionKey,
    ),
    maxUploadSizeBytes: env.maxUploadSizeBytes,
    maxAttachmentsPerMessage: env.maxAttachmentsPerMessage,
    connector: connectors.stack.connector,
    connectors: connectors.stack.connector,
    mcpSourcePresets: async () => {
      const configured = await connectors.integrationSettings.configuredIds();
      const paidProvider = paidServicesProviderId();
      return mcpSourcePresetsFor(
        env.webOrigin,
        paidProvider ? [...configured, paidProvider] : configured,
      );
    },
    hasDefaultMcpOAuthClient: async (endpoint) =>
      defaultListsServer(await connectors.mcpOAuthDefaults.load(), endpoint),
    searchPublicMcpCatalog:
      executorDeps.searchPublicMcpCatalog ??
      ((query, signal) =>
        searchIntegrationCatalog({
          baseUrl: env.integrationsCatalogUrl ?? PUBLIC_INTEGRATION_CATALOG_URL,
          query,
          signal,
          fetch: connectors.networkFetch,
        })),
    mcpEvents: connectors.mcpEvents,
    userCloudAgents: connectors.userCloudAgents,
    listConnectedPlugins: (userId) => connectors.integrationSettings.listConnectedPlugins(userId),
    secrets: [
      env.deploymentModelKey ?? "",
      localModelsApiKey() ?? "",
      env.composioApiKey ?? "",
      env.cursorApiKey ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    dataDir: env.dataDir,
    deploymentLabs: env.deploymentLabs,
    phoneCallsEnabled: env.phoneCallsEnabled,
    browserSyncEnabled: env.browserSyncEnabled,
    phoneCallRingSeconds: env.phoneCallRingSeconds,
    phoneCallCooldownMinutes: env.phoneCallCooldownMinutes,
    inboundEmailDomain: env.inboundEmailDomain,
    messaging: messaging
      ? {
          ...createMessagingContextLoader(deps.prisma),
          surface: messaging,
          chatApps: () =>
            availableChatApps(
              messaging.platforms().map((platform) => platform.provider),
              Boolean(isMessagingInstallationActive),
            ).map(messagingProviderName),
        }
      : undefined,
    messagingDelivery,
    web: executorDeps.web ?? createWebProvider(),
  };
  const executor = createRunExecutor(runDeps);
  const pageRevisions = createPageRevisions({
    prisma: deps.prisma,
    events: deps.events,
    jobs: deps.jobs,
    runtime: cliModelRuntime(env, pageRevisionRuntime, deps),
    resolveModel: executor.resolveModel,
  });
  // Every container runs node as the same pid, and deploys run old and new side by side.
  const workerId = `${hostname()}:${process.pid}`;
  // One restricted entry for a goal run's next attempt. A backup hands its due run over here and
  // an authorized flow starts a continuation here; each call carries its own frozen identity.
  // "started" says only that the continuation was triggered: the claim is decided under the
  // claim's own locks, so a caller learns whether the run was taken from the database.
  async function takeGoalAttempt(
    identity: Readonly<GoalClaimIdentity>,
  ): Promise<"started" | GoalClaimRefusal> {
    goalIdentityOf(identity, identity.runId);
    const run = await runAsSystem("read the goal run an attempt starts", () =>
      runDeps.prisma.run.findUnique({
        where: { id: identity.runId },
        select: {
          id: true,
          spaceId: true,
          userId: true,
          threadId: true,
          botId: true,
          leaseFence: true,
          batch: {
            select: { batchId: true, generation: true, goal: { select: { policyRef: true } } },
          },
        },
      }),
    );
    if (!run?.userId) return "batch";
    const refusal = await goalClaimRefusal({ ...runDeps, goalClaim: identity }, run);
    if (refusal) return refusal;
    // A dedicated executor bound to this call's identity: no shared state is marked, and the
    // claim `claimRun` verifies in its locks names the batch and generation this call carried.
    // Like the `run.continue` job, the continuation runs as the run's own tenant.
    const dedicated = createRunExecutor(Object.freeze({ ...runDeps, goalClaim: identity }));
    try {
      await runAsTenant({ spaceId: run.spaceId, userId: run.userId }, () =>
        dedicated.continueRun(identity.runId, workerId),
      );
    } finally {
      await Promise.resolve(deps.events.publishSpaceChange?.(run.spaceId, "runs")).catch(
        () => undefined,
      );
    }
    return "started";
  }
  const startGoalAttempt = goalTrial
    ? async (input: GoalAttemptStart): Promise<void> => {
        if (
          typeof input.runId !== "string" ||
          input.runId === "" ||
          typeof input.batchId !== "string" ||
          input.batchId === "" ||
          typeof input.generation !== "string" ||
          input.generation === "" ||
          typeof input.backupKey !== "string" ||
          input.backupKey === ""
        )
          throw new TypeError(
            "A goal attempt start names its run, batch, generation and backup key",
          );
        const identity: Readonly<GoalClaimIdentity> = Object.freeze({
          runId: input.runId,
          batchId: input.batchId,
          generation: input.generation,
          backupKey: input.backupKey,
        });
        await takeGoalAttempt(identity);
      }
    : undefined;
  const legacyRecovery = configuredGoalTrial === undefined && goalRecoveryEnabled === true;
  const goals =
    goalTrial || legacyRecovery
      ? goalRecoveryHandlers(
          deps.prisma,
          deps.jobs,
          goalTrial
            ? {
                trial: goalTrial,
                takeOver: async (expected) => (await takeGoalAttempt(expected)) === "started",
              }
            : undefined,
        )
      : undefined;
  const jobHandlers = createBackgroundJobHandlers({
    ...goals?.handlers,
    pageRevisionWork: pageRevisions.work,
    executor,
    prisma: deps.prisma,
    sandbox: deps.sandbox,
    home: deps.home,
    dataDir: env.dataDir,
    artifacts: deps.artifacts,
    jobs: deps.jobs,
    events: deps.events,
    workerId,
    runtime,
    notifications: deps.notifications instanceof ExpoPushProvider ? deps.notifications : undefined,
    secretStore: deps.secretStore,
    memoryProviders: deps.memoryProviders,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    messagingDelivery,
    teamChat,
    connectors: connectors.stack.connector,
    cloudAgent: deps.cloudAgent,
    userCloudAgents: connectors.userCloudAgents,
    paymentWallet: deps.paymentWallet,
    mediaGeneration: deps.mediaGeneration,
    phoneCalls: deps.phoneCalls,
    maxUploadSizeBytes: env.maxUploadSizeBytes,
    lifecycleEmail,
    meetingWork,
    meetingCalendarSync:
      meetingCalendar && (({ connectionId }) => meetingCalendar.sync(connectionId)),
    taskCallbackRootKey: taskCallbackRootKey(env.encryptionKey),
  });
  return {
    runtime,
    executor,
    jobHandlers,
    messagingDelivery,
    teamChat,
    pageRevisions,
    ...(startGoalAttempt ? { goal: { startAttempt: startGoalAttempt } } : {}),
    refreshNearestWake: () => goals?.refreshNearestWake() ?? Promise.resolve(),
    disposeGoalWakes: () => goals?.disposeGoalWakes(),
  };
}

type JobReconcilerDeps = Parameters<typeof createJobReconciler>[0];

/** The periodic recovery and cleanup passes; the worker adds the ones that need its pool. */
export function createRunReconciler(
  deps: Pick<
    ExecutorDeps,
    | "analytics"
    | "phoneCalls"
    | "prisma"
    | "jobs"
    | "events"
    | "notifications"
    | "billingEnabled"
    | "mediaGeneration"
    | "secretStore"
  > & {
    cloudAgent: NonNullable<ExecutorDeps["cloudAgent"]> | null;
    userCloudAgents?: ExecutorDeps["userCloudAgents"];
    paymentWallet: NonNullable<ExecutorDeps["paymentWallet"]> | null;
  },
  workerOnly: Pick<
    JobReconcilerDeps,
    | "leadership"
    | "reconcileRoutineRetryNotices"
    | "reconcileHomeCache"
    | "reconcileHomeStorage"
    | "reconcileDeadJobs"
  > = {},
  chat: { messagingDelivery?: MessagingDelivery; teamChat?: TeamChat } = {},
) {
  const { prisma, jobs, cloudAgent, paymentWallet, mediaGeneration } = deps;
  const { messagingDelivery, teamChat } = chat;
  const chatHistoryDays = chatHistoryRetentionDays();
  return createJobReconciler({
    prisma,
    jobs,
    events: deps.events,
    notifications: deps.notifications,
    ...workerOnly,
    reconcilePhoneCallWakes: deps.phoneCalls
      ? createPhoneCallWakeReconciler(prisma, jobs)
      : undefined,
    reconcileChatDelivery:
      messagingDelivery && teamChat
        ? async () => {
            await messagingDelivery.sweepStalled();
            await teamChat.sweepStalled();
          }
        : undefined,
    reconcileModelCredits: createModelCreditReconciler({
      analytics: deps.analytics,
      prisma,
      lookup: deploymentModelUsageLookup(),
      lookupForOffering: (offering) => modelCreditUsageLookup(prisma, deps.secretStore, offering),
    }),
    reconcileStrategicInitiatives: createStrategicInitiativeReconciler({
      prisma,
      jobs,
      billingEnabled: deps.billingEnabled,
    }),
    reconcileCloudAgents: () =>
      reconcileCloudAgents({ prisma, jobs, cloudAgent, userCloudAgents: deps.userCloudAgents }),
    reconcilePurchases: () => reconcilePurchases({ prisma, jobs, paymentWallet }),
    reconcileMediaVideos: () => reconcileMediaVideos({ prisma, jobs, mediaGeneration }),
    reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs, events: deps.events }),
    reconcileSecurityEventRetention: createSecurityEventPruner(
      prisma,
      securityEventRetentionDays(),
    ),
    reconcileAuditLog: createAuditLogReconciler(prisma, auditLogConfig()),
    reconcileChatHistoryRetention: createChatHistoryPruner(prisma, chatHistoryDays, {
      onChange: (spaceId, kind) => deps.events.publishSpaceChange?.(spaceId, kind),
    }),
    reconcileNativeCalendarRetention: createRetentionPruner(
      "native_calendar_requests",
      (now) => pruneExpiredNativeCalendarRequests(prisma, now),
      { intervalMs: 60_000 },
    ),
    reconcileRoutineItemRetention: createRetentionPruner(
      "routine_items",
      (now) => pruneRoutineItems(prisma, now),
      { intervalMs: 60_000 },
    ),
    reconcileIdleComputers: createIdleComputerSweeper({ prisma, jobs }),
    reconcileEndedRoutines: () => deleteStrandedEndedRoutines({ prisma, events: deps.events }),
  });
}
