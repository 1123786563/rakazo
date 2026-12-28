import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  asSystem,
  commitGoalAnswerRunInput,
  createDb,
  createThreadEvents,
  expireGoalAnswerIn,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvalPausedToolResult,
  createApprovedEffectReplayQueue,
} from "../../approvals/approval-effect.js";
import type { GoalGroupApproval } from "../../goals/tool-proposal.js";
import { createGoalToolResolver } from "../../goals/tool-service.js";
import type { RunContext } from "../assembly/run-context.js";
import { pauseGoalForDecision } from "../turn/run-turn-pause.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import { offerGoalPost, selectBuiltinToolsForRun } from "./run-tool-selection.js";
import { applyTool } from "./run-tools.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;
const postgres = databaseUrl ? describe : describe.skip;
const bytes = Buffer.from("approved artifact bytes");
const digest = createHash("sha256").update(bytes).digest("hex");

postgres("group approval at the goal tool gate", () => {
  const writer = createDb(databaseUrl || "");
  const reader = createDb(databaseUrl || "");
  const db = asSystem(writer.prisma);
  const readback = asSystem(reader.prisma);
  let fixture: Awaited<ReturnType<typeof seed>>;

  async function seed(suffix = randomUUID()) {
    const user = await db.user.create({
      data: { id: randomUUID(), name: "Owner", email: `${suffix}@example.test` },
    });
    const organization = await db.organization.create({
      data: { id: randomUUID(), name: "Test", slug: suffix, createdAt: new Date() },
    });
    const createSpace = (name: string) =>
      db.space.create({ data: { id: randomUUID(), name, organizationId: organization.id } });
    const space = await createSpace("Owner space");
    const otherSpace = await createSpace("Other space");
    const userId = user.id;
    const spaceId = space.id;
    const bot = await db.bot.create({ data: { spaceId, userId, name: "Bot", color: "blue" } });
    const membershipData = {
      organizationId: organization.id,
      userId,
      role: "owner",
      createdAt: new Date(),
    };
    await db.member.create({ data: { id: randomUUID(), ...membershipData } });
    const membership = await db.spaceMember.create({
      data: { id: randomUUID(), spaceId, ...membershipData },
    });
    const thread = await db.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    const createGroup = (groupSpace: string, name: string) =>
      db.chatGroup.create({
        data: {
          spaceId: groupSpace,
          userId,
          name,
          thread: { create: { spaceId: groupSpace, userId } },
        },
        include: { thread: true },
      });
    const group = await createGroup(spaceId, "Authorized group");
    const otherGroup = await createGroup(otherSpace.id, "Other group");
    await db.chatGroupMember.create({ data: { groupId: group.id, botId: bot.id } });
    const artifactData = {
      spaceId,
      userId,
      groupId: group.id,
      name: "report.txt",
      mimeType: "text/plain",
      size: bytes.length,
      hash: digest,
      storageKey: "synthetic",
    };
    const first = await db.artifact.create({ data: artifactData });
    const artifact = await db.artifact.create({
      data: { ...artifactData, rootArtifactId: first.id, version: 2 },
    });
    const privateArtifact = await db.artifact.create({
      data: { ...artifactData, groupId: null, memberUserId: userId },
    });
    const otherArtifact = await db.artifact.create({
      data: { ...artifactData, spaceId: otherSpace.id, groupId: otherGroup.id },
    });
    const placement = { spaceId, userId, botId: bot.id, threadId: thread.id };
    const task = await db.task.create({
      data: { ...placement, prompt: "Post", status: "running" },
    });
    const run = await db.run.create({
      data: {
        ...placement,
        taskId: task.id,
        trigger: "goal",
        status: "running",
        leaseOwner: "worker",
        leaseFence: 1,
        leaseExpiresAt: new Date(Date.now() + 120_000),
      },
    });
    const attempt = await db.attempt.create({
      data: { runId: run.id, fence: 1, status: "running" },
    });
    const goal = await db.goal.create({
      data: {
        id: randomUUID(),
        spaceId,
        ownerId: userId,
        membershipId: membership.id,
        botId: bot.id,
        threadId: thread.id,
        creationKey: randomUUID(),
        creationHash: "synthetic",
        instructionRef: "synthetic",
        policyRef: "synthetic",
        phase: "running",
      },
    });
    const batch = await db.goalBatch.create({
      data: {
        goalId: goal.id,
        batchId: run.id,
        runId: run.id,
        generation: goal.generation,
        state: "open",
      },
    });
    return {
      goal,
      batch,
      organization,
      user,
      bot,
      group,
      otherGroup,
      artifact,
      privateArtifact,
      otherArtifact,
      run,
      attempt,
    };
  }

  beforeAll(async () => {
    fixture = await seed();
  });
  beforeEach(async () => {
    await db.goalAction.deleteMany({ where: { goalId: fixture.goal.id } });
    await db.externalEffect.deleteMany({ where: { runId: fixture.run.id } });
  });
  afterAll(async () => {
    try {
      if (fixture) {
        await db.organization.delete({ where: { id: fixture.organization.id } });
        await db.user.delete({ where: { id: fixture.user.id } });
      }
    } finally {
      await Promise.all([writer.prisma.$disconnect(), reader.prisma.$disconnect()]);
      await Promise.all([writer.pool.end(), reader.pool.end()]);
    }
  });

  function scenario(overrides: Partial<GoalGroupApproval> = {}) {
    const { artifact, group, run, attempt } = fixture;
    const handedOff: Array<Parameters<GoalGroupApproval["wait"]>[0]> = [];
    const binding: GoalGroupApproval = {
      goalId: fixture.goal.id,
      actionId: "action-fixture",
      producerCallId: "server-call",
      grantEpoch: 1n,
      connectionVersion: 2n,
      inputs: ["sealed-input"],
      connectionBindings: [{ sourceId: "source", bindingRef: "connection" }],
      runId: run.id,
      attemptId: attempt.id,
      fence: 1,
      groupId: group.id,
      message: "Draft report ready",
      artifactId: artifact.id,
      artifactVersion: artifact.version,
      contentDigest: digest,
      currency: "USD",
      expiresAt: "2099-01-01T00:00:00Z",
      wait: async (decision) => {
        handedOff.push(decision);
      },
      ...overrides,
    };
    const args = { group_id: binding.groupId, message: binding.message };
    const executionId = "test-call";
    const request: ToolRequest = {
      name: "post_to_group",
      args,
      effectRequest: args,
      executionId,
      connectorCall: { tool: "post_to_group", args, executionId },
      replayEffectToolName: "post_to_group",
      goalApproval: true,
      heldForApproval: true,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      fleetSummary: undefined,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: {
        prisma: db,
        events: createThreadEvents(db),
        jobs: new GraphileJobPublisher(writer.pool),
        artifacts: { getBounded: async () => bytes },
        runLease: { runId: run.id, owner: "worker", fence: 1 },
      },
      run,
      runId: run.id,
      workerId: "worker",
      fence: 1,
      attempt,
      bot: fixture.bot,
      thread: { id: run.threadId },
      context: { signal: new AbortController().signal },
      privateMemberUserId: fixture.user.id,
      secrets: [],
      source: { ownerStartedRun: true },
      computer: { checkpoint: { flush: async () => {} } },
      settleRunningHelpers: async () => {},
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
        approval: {},
        effects: {
          consumedIds: new Set(),
          counts: new Map(),
          occurrences: [],
          freshChat: true,
          pendingTurnCheckpoints: new Map(),
        },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
      },
    } as unknown as RunContext;
    return { ctx, request, handedOff, binding };
  }

  async function effects() {
    return readback.externalEffect.findMany({ where: { runId: fixture.run.id } });
  }

  async function expectNoMessages() {
    expect(
      await readback.message.count({
        where: { threadId: { in: [fixture.run.threadId, fixture.group.thread!.id] } },
      }),
    ).toBe(0);
  }

  it("takes a private goal through selection and applyTool to the approval port without sending", async () => {
    const { ctx, request, binding, handedOff } = scenario();
    const unexpected = async (): Promise<never> => {
      throw new Error("proposal must not dispatch");
    };
    ctx.deps.resolveGoalTool = createGoalToolResolver(db, ctx.deps.jobs, {
      spaceId: ctx.run.spaceId,
      proposal: async () => binding,
      send: unexpected,
      authorizeRecovered: unexpected,
      readCurrentPolicy: unexpected,
    });
    const builtins = selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      groupId: null,
      trigger: ctx.run.trigger,
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
      privateChat: true,
      hasGroups: true,
      goalGroupProposal: await offerGoalPost(ctx, ctx.privateMemberUserId, 1),
    });
    Object.assign(ctx.tools, {
      disabled: new Set(),
      builtins,
      offered: builtins,
      approvedReplays: createApprovedEffectReplayQueue([]),
    });
    expect(
      await applyTool(ctx, request.name, request.args, JSON.stringify(["pi-tool", "helper", "1"])),
    ).toEqual({ error: "post_to_group is not available in a private chat." });
    expect(handedOff).toHaveLength(0);
    expect(await applyTool(ctx, request.name, request.args, request.executionId)).toEqual(
      approvalPausedToolResult(),
    );
    expect(handedOff).toHaveLength(1);
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });

  it("hands a frozen fixed version to the target port once, before writing any ordinary effect or message", async () => {
    const { ctx, request, binding, handedOff } = scenario();
    expect(await gateToolCall(ctx, request, undefined, binding)).toEqual({
      result: approvalPausedToolResult(),
    });
    expect(handedOff).toHaveLength(1);
    const decision = handedOff[0]!;
    expect(decision).toMatchObject({
      actionId: binding.actionId,
      producerCallId: binding.producerCallId,
      kind: "post_to_group",
      request: {
        recipient: fixture.group.id,
        artifactId: fixture.artifact.id,
        artifactFamilyId: fixture.artifact.rootArtifactId,
        artifactVersion: 2,
        attachment: "report.txt@2",
        artifact: "report.txt@2",
        contentDigest: digest,
        message: binding.message,
        inputs: binding.inputs,
        connectionBindings: binding.connectionBindings,
      },
    });
    expect(Object.isFrozen(decision.request)).toBe(true);
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });

  it.each([
    [
      "path",
      (f: ReturnType<typeof scenario>) => {
        f.request.args.files = ["/tmp/report.txt"];
      },
    ],
    [
      "wrong version",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, artifactVersion: 1 };
      },
    ],
    [
      "wrong digest",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, contentDigest: "0".repeat(64) };
      },
    ],
    [
      "changed bytes",
      (f: ReturnType<typeof scenario>) => {
        f.ctx.deps.artifacts = {
          getBounded: async () => Buffer.alloc(bytes.length),
        } as unknown as typeof f.ctx.deps.artifacts;
      },
    ],
    [
      "private destination",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, groupId: fixture.run.threadId };
        f.request.args.group_id = fixture.run.threadId;
      },
    ],
    [
      "private artifact",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, artifactId: fixture.privateArtifact.id, artifactVersion: 1 };
      },
    ],
    [
      "cross-space artifact",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, artifactId: fixture.otherArtifact.id, artifactVersion: 1 };
      },
    ],
    [
      "cross-space group",
      (f: ReturnType<typeof scenario>) => {
        f.binding = { ...f.binding, groupId: fixture.otherGroup.id };
        f.request.args.group_id = fixture.otherGroup.id;
      },
    ],
    [
      "non-ask",
      (f: ReturnType<typeof scenario>) => {
        f.request.goalApproval = false;
      },
    ],
  ] as const)("refuses %s before side effects", async (_label, change) => {
    const f = scenario();
    change(f);
    expect(await gateToolCall(f.ctx, f.request, undefined, f.binding)).toMatchObject({
      result: { error: expect.any(String) },
    });
    expect(f.handedOff).toEqual([]);
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });

  it("fails closed when the target port is absent", async () => {
    const { ctx, request } = scenario();
    expect(await gateToolCall(ctx, request, undefined)).toMatchObject({
      result: { error: expect.any(String) },
    });
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });

  it("refuses when the bot has lost membership of the authorized group", async () => {
    const { group, bot } = fixture;
    const f = scenario();
    await db.chatGroupMember.delete({
      where: { groupId_botId: { groupId: group.id, botId: bot.id } },
    });
    try {
      expect(await gateToolCall(f.ctx, f.request, undefined, f.binding)).toMatchObject({
        result: { error: expect.any(String) },
      });
      expect(f.handedOff).toEqual([]);
      expect(await effects()).toEqual([]);
      await expectNoMessages();
    } finally {
      await db.chatGroupMember.create({ data: { groupId: group.id, botId: bot.id } });
    }
  });

  it("does not reopen a denied canonical request with a stored result", async () => {
    const f = scenario();
    const original = await db.externalEffect.create({
      data: {
        idempotencyKey: randomUUID(),
        runId: fixture.run.id,
        spaceId: fixture.run.spaceId,
        kind: "post_to_group",
        status: "denied",
        result: { denied: true },
        request: {
          tool: "post_to_group",
          artifactId: fixture.artifact.id,
          recipient: fixture.group.id,
          args: { message: f.binding.message, group_id: fixture.group.id },
        },
      },
    });
    expect(await gateToolCall(f.ctx, f.request, undefined, f.binding)).toMatchObject({
      result: { error: expect.any(String) },
    });
    expect(f.handedOff).toEqual([]);
    expect(await effects()).toEqual([original]);
    await expectNoMessages();
  });

  it("does not reopen a denied goal action without any effect row", async () => {
    const f = scenario();
    await db.goalAction.create({
      data: {
        goalId: fixture.goal.id,
        batchId: fixture.batch.batchId,
        actionId: f.binding.actionId,
        grantEpoch: f.binding.grantEpoch,
        connectionVersion: f.binding.connectionVersion,
        requestHash: digest,
        expiresAt: new Date(f.binding.expiresAt),
        state: "denied",
      },
    });
    expect(await gateToolCall(f.ctx, f.request, undefined, f.binding)).toMatchObject({
      result: { error: expect.any(String) },
    });
    expect(f.handedOff).toEqual([]);
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });

  it("does not fall through to an ordinary effect when the handoff fails", async () => {
    const failure = new Error("transaction rolled back");
    const f = scenario({
      wait: async () => {
        throw failure;
      },
    });
    await expect(gateToolCall(f.ctx, f.request, undefined, f.binding)).rejects.toBe(failure);
    expect(await effects()).toEqual([]);
    await expectNoMessages();
  });
  it("keeps the ordinary run's approval effect and card on its requesting thread", async () => {
    const { ctx, request } = scenario();
    ctx.run = await db.run.update({ where: { id: fixture.run.id }, data: { trigger: "user" } });
    request.goalApproval = false;
    expect(await gateToolCall(ctx, request, undefined)).toEqual({
      result: approvalPausedToolResult(),
    });
    expect(await effects()).toMatchObject([{ status: "intended", kind: "post_to_group" }]);
    expect(await readback.message.findMany({ where: { runId: fixture.run.id } })).toMatchObject([
      { threadId: fixture.run.threadId, blocks: [{ kind: "ask", status: "pending" }] },
    ]);
    expect(await readback.message.count({ where: { threadId: fixture.group.thread!.id } })).toBe(0);
  });

  it.each(["approve", "deny", "expire", "revoked"] as const)(
    "binds the tool gate, deadline backup and original approval card through %s",
    async (decision) => {
      const original = fixture;
      fixture = await seed();
      try {
        const { goal, batch, run, user, group, bot, artifact } = fixture;
        const source = await db.connection.create({
          data: {
            spaceId: run.spaceId,
            userId: user.id,
            connectorId: "mail",
            provider: "imap",
            displayName: "Synthetic input",
            status: "connected",
          },
        });
        await db.goalSource.create({
          data: {
            goalId: goal.id,
            sourceId: "source",
            bindingRef: source.id,
            mode: "append",
            epoch: 2n,
            enabled: true,
          },
        });
        await db.goalInbox.create({
          data: {
            goalId: goal.id,
            seq: 1n,
            sourceId: "source",
            epoch: 2n,
            generation: batch.generation,
            eventKey: "e1",
            kind: "change",
            payloadHash: "synthetic",
            inputRef: "report.txt@2",
            state: "attached",
            batchId: batch.batchId,
          },
        });
        const backupKey = goalJobKey({
          stage: "attempt",
          workId: run.id,
          generation: batch.generation.toString(),
        }).key;
        const backupRows = async () =>
          (
            await reader.pool.query<{ run_at: Date }>(
              "SELECT run_at FROM graphile_worker._private_jobs WHERE key = $1",
              [backupKey],
            )
          ).rows;
        const checkEmpty = async () => {
          expect(await backupRows()).toEqual([]);
          expect(await effects()).toEqual([]);
          await expectNoMessages();
          expect(await readback.goalAction.count({ where: { goalId: goal.id } })).toBe(0);
          expect(await readback.goalCheckpoint.count({ where: { goalId: goal.id } })).toBe(0);
          expect(await readback.event.count({ where: { runId: run.id } })).toBe(0);
          expect(await readback.run.findUnique({ where: { id: run.id } })).toMatchObject({
            status: "running",
            leaseOwner: "worker",
          });
        };
        const call = (
          overrides: Partial<GoalGroupApproval> = {},
          configure?: (f: ReturnType<typeof scenario>) => void,
        ) => {
          const f = scenario({
            inputs: ["report.txt@2"],
            connectionBindings: [{ sourceId: "source", bindingRef: source.id }],
            ...overrides,
          });
          const binding: GoalGroupApproval = {
            ...f.binding,
            wait: async (decision) => {
              await pauseGoalForDecision(
                f.ctx.deps,
                {
                  goalId: goal.id,
                  batchId: batch.batchId,
                  runId: f.ctx.runId,
                  attemptId: f.ctx.attempt.id,
                  holder: f.ctx.workerId,
                  leaseFence: f.ctx.fence,
                },
                decision,
              );
            },
          };
          configure?.(f);
          return gateToolCall(f.ctx, f.request, undefined, binding);
        };

        if (decision === "approve") {
          await expect(call({ contentDigest: "0".repeat(64) })).resolves.toMatchObject({
            result: { error: expect.any(String) },
          });
          await expect(call({ grantEpoch: 2n })).rejects.toMatchObject({ code: "stale" });
          await db.chatGroupMember.delete({
            where: { groupId_botId: { groupId: group.id, botId: bot.id } },
          });
          await expect(call()).resolves.toMatchObject({ result: { error: expect.any(String) } });
          await db.chatGroupMember.create({ data: { groupId: group.id, botId: bot.id } });
          await checkEmpty();

          await expect(
            call({}, ({ ctx }) => {
              vi.spyOn(ctx.deps.jobs, "enqueueIn").mockRejectedValue(
                new Error("deadline backup failed"),
              );
            }),
          ).rejects.toThrow("deadline backup failed");
          await checkEmpty();
        }
        await expect(call()).resolves.toEqual({ result: approvalPausedToolResult() });
        await expect(call()).rejects.toMatchObject({ code: "stale" });
        expect(await backupRows()).toEqual([{ run_at: new Date("2099-01-01T00:00:00Z") }]);
        const [effect] = await effects();
        expect(await effects()).toHaveLength(1);
        expect(effect).toMatchObject({
          status: "intended",
          request: {
            recipient: group.id,
            artifactId: artifact.id,
            artifactFamilyId: artifact.rootArtifactId,
            artifactVersion: 2,
            contentDigest: digest,
          },
        });
        const action = await readback.goalAction.findFirstOrThrow({ where: { goalId: goal.id } });
        const checkpoint = await readback.goalCheckpoint.findFirstOrThrow({
          where: { goalId: goal.id },
        });
        expect(action).toMatchObject({
          effectId: effect!.id,
          state: "pending",
          requestHash: goalActionRequestDigest(effect!.request as Record<string, unknown>),
        });
        expect(action.intentRef).toBe(`ap1:${action.requestHash}`);
        expect(checkpoint.progress).toMatchObject({
          artifactRef: action.waitMessageId,
          digest: action.intentRef,
        });
        expect(await readback.message.findMany({ where: { runId: run.id } })).toMatchObject([
          {
            id: action.waitMessageId,
            blocks: [{ approvalEffectId: effect!.id, status: "pending" }],
          },
        ]);
        expect(await readback.run.findUnique({ where: { id: run.id } })).toMatchObject({
          status: "waiting_input",
          leaseOwner: null,
        });
        const session = {
          userId: user.id,
          spaceId: run.spaceId,
          jobs: new GraphileJobPublisher(writer.pool),
          goalJobKey,
        };
        const command = {
          goalId: goal.id,
          runId: run.id,
          messageId: action.waitMessageId!,
          actionId: action.actionId,
          previewDigest: action.intentRef!,
          approvalVersion: action.grantEpoch.toString(),
          commandId: randomUUID(),
          decision: decision === "approve" ? ("approve" as const) : ("deny" as const),
        };
        const state = async () => ({
          action: await readback.goalAction.findFirstOrThrow({ where: { goalId: goal.id } }),
          effect: await readback.externalEffect.findUniqueOrThrow({ where: { id: effect!.id } }),
          message: await readback.message.findUniqueOrThrow({
            where: { id: action.waitMessageId! },
          }),
          run: await readback.run.findUniqueOrThrow({ where: { id: run.id } }),
          receipts: await readback.goalJournal.findMany({ where: { goalId: goal.id } }),
          backups: await backupRows(),
        });
        const runDecision = (approval = command, jobs = session.jobs) =>
          runAsTenant(session, () =>
            writer.prisma.$transaction(async (tx) => {
              await tx.$queryRaw`SELECT set_config('TimeZone', 'Asia/Shanghai', true)`;
              return commitGoalAnswerRunInput(tx, { ...session, jobs }, approval);
            }),
          );
        const before = await state();
        if (decision === "revoked") {
          await db.connection.update({
            where: { id: source.id },
            data: { status: "disconnected" },
          });
          await expect(runDecision({ ...command, decision: "approve" })).rejects.toMatchObject({
            code: "invalidated",
          });
          expect(await state()).toEqual(before);
        } else if (decision === "expire") {
          const { decision: _, ...pending } = command;
          const expired = await runAsTenant(session, () =>
            writer.prisma.$transaction(async (tx) => {
              await tx.$queryRaw`SELECT set_config('TimeZone', 'America/Los_Angeles', true)`;
              return expireGoalAnswerIn(tx, session, pending, async () => action.expiresAt);
            }),
          );
          expect(expired).toMatchObject({ outcome: "expired" });
          expect(await state()).toMatchObject({
            action: { state: "expired" },
            effect: { status: "denied", result: { expired: true } },
          });
        } else {
          if (decision === "approve") {
            const failingJobs = new GraphileJobPublisher(writer.pool);
            vi.spyOn(failingJobs, "enqueueIn").mockRejectedValueOnce(new Error("T5 backup failed"));
            await expect(runDecision(command, failingJobs)).rejects.toThrow("T5 backup failed");
            expect(await state()).toEqual(before);
          }
          const answered = await runDecision();
          const after = await state();
          expect(after).toMatchObject({
            action: { state: decision === "approve" ? "approved" : "denied", effectId: effect!.id },
            effect: {
              status: decision === "approve" ? "approved" : "denied",
              request: effect!.request,
            },
            run: { status: "queued", leaseOwner: null },
            receipts: [{ commandKey: command.commandId, reason: decision }],
          });
          expect(after.backups).toHaveLength(1);
          expect(after.backups).not.toEqual(before.backups);
          expect(await runDecision()).toEqual({ receipt: answered.receipt, resume: null });
          expect(await state()).toEqual(after);
        }
        expect(await effects()).toHaveLength(1);
        expect(await readback.message.count({ where: { threadId: group.thread!.id } })).toBe(0);
      } finally {
        const joined = fixture;
        fixture = original;
        await db.organization.delete({ where: { id: joined.organization.id } });
        await db.user.delete({ where: { id: joined.user.id } });
      }
    },
  );
});
