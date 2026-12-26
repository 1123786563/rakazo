import { isDeepStrictEqual } from "node:util";
import { epochs } from "../06-contracts/fixtures.ts";
import { revision } from "../06-contracts/types.ts";
import { FakeAgentRuntime, FakeConnector, FakeSandbox, requireThat } from "./fakes.ts";
import {
  assignment,
  initial,
  now,
  preview,
  proposal,
  records,
  report,
  run,
  save,
  sha,
  text,
} from "./fixtures.ts";
import type { Output, Services } from "./interfaces.ts";
import { draft, envelope, goalSignal, runtimeEvent } from "./schemas.ts";

const next = (value: string) => String(revision(value) + 1n);
const eventTime = new Date(now).toISOString();

function propose(selection: string[]) {
  requireThat(
    selection.every((ref) => records.has(ref)),
    "MISSING_SCOPE",
  );
  const steps = proposal.steps.filter((s) => !records.has(s.key) || selection.includes(s.key));
  return draft.parse({
    criteriaRef: proposal.criteriaRef,
    steps: steps.map((s) => (s.key === "compare" ? { ...s, requires: selection } : s)),
  });
}

export async function scenario() {
  const connector = new FakeConnector();
  const sandbox = new FakeSandbox();
  const runtime = new FakeAgentRuntime();
  await sandbox.acquire(run.runId, new AbortController().signal);
  const state = {
    member: true,
    graph: structuredClone(proposal),
    planRevision: epochs.planRevision,
    version: "10",
    running: new Set(["A"]),
    finished: new Set<string>(),
    decision: null as null | "approve" | "deny",
    evidence: new Map<string, string>(),
    artifacts: new Map<string, Uint8Array>(),
    memory: { revision: "3", paper: "A4" },
    events: structuredClone(initial),
    signals: [] as { type: "goals" }[],
  };

  function planChanged(label: string) {
    state.version = next(state.version);
    publish(label);
  }

  function publish(label: string) {
    const number = state.events.length + 1;
    const frame = envelope.parse({
      schema: 1,
      goalId: "g1",
      eventId: `e${number}`,
      revision: next(state.events.at(-1)!.revision),
      cursor: `cursor-e${number}`,
      at: eventTime,
      runId: run.runId,
      event: {
        kind: "progress",
        label,
        completed: state.finished.size,
        total: state.graph.steps.length,
      },
    });
    state.events.push(frame);
    state.signals.push(goalSignal.parse({ type: "goals" }));
  }

  function checkEpochs(input: typeof epochs) {
    requireThat(
      input.planRevision === state.planRevision &&
        input.generation === epochs.generation &&
        input.grantEpoch === epochs.grantEpoch &&
        input.fence === epochs.fence,
      "STALE_REVISION",
    );
  }

  const handlers: Services = {
    async "agentRuntime.run"(input, signal) {
      const stream = runtime.run(
        {
          ...input,
          history: [],
          tools: [],
          instructions: "",
          model: { provider: "fixture", id: "fixture" },
        },
        { signal },
      );
      const events: Output<"agentRuntime.run"> = [];
      for await (const item of stream) events.push(runtimeEvent.parse(item));
      return events;
    },

    async "taskPlanner.propose"(input) {
      return propose(input.sourceSelections);
    },

    async "taskService.commitPlan"(input) {
      requireThat(
        input.goalId === "g1" && input.batchId === "b1" && input.taskId === "t1",
        "NOT_VISIBLE",
      );
      requireThat(
        input.generation === epochs.generation && input.expectedVersion === state.version,
        "STALE_REVISION",
      );
      const selection = input.draft.steps.find((s) => s.key === "compare")?.requires;
      requireThat(
        selection?.length && isDeepStrictEqual(input.draft, propose(selection)),
        "INVALID_PLAN",
      );
      state.graph = structuredClone(input.draft);
      state.planRevision++;
      state.running.clear();
      state.finished.clear();
      planChanged("已更新计划");
      return {
        goalId: input.goalId,
        taskId: input.taskId,
        revision: state.planRevision,
        version: state.version,
        phase: "active",
        steps: state.graph.steps.map((s) => ({
          key: s.key,
          label: records.has(s.key) ? "核对材料" : "处理报告",
          state: s.requires.length ? "blocked" : "ready",
          requires: s.requires,
        })),
      };
    },

    async "taskExecutor.startStep"(input) {
      requireThat(input.taskId === "t1", "NOT_VISIBLE");
      checkEpochs(input);
      const step = state.graph.steps.find((s) => s.key === input.key);
      requireThat(step && step.sourceDigest === input.sourceDigest, "EVIDENCE_INVALID");
      requireThat(
        !state.running.has(step.key) &&
          !state.finished.has(step.key) &&
          step.requires.every((key) => state.finished.has(key)),
        "RESOURCE_BUSY",
      );
      requireThat(step.mode === "tool", "MISSING_SCOPE");
      state.running.add(step.key);
      planChanged("开始核对材料");
      return {
        taskId: input.taskId,
        key: step.key,
        planRevision: state.planRevision,
        runId: run.runId,
        attemptNo: 1,
        state: "running",
      };
    },

    async "agentDelegation.acceptChild"(input) {
      requireThat(
        input.taskId === assignment.taskId &&
          input.childRunId === assignment.childRunId &&
          input.key === assignment.key,
        "NOT_VISIBLE",
      );
      checkEpochs(input);
      requireThat(
        state.running.has(input.key) && Date.parse(assignment.expiresAt) > now,
        "STALE_REVISION",
      );
      requireThat(
        input.sourceDigest === assignment.sourceDigest &&
          input.evidence.every(
            (e) =>
              assignment.inputRefs.includes(e.sourceRef) &&
              e.digest === assignment.sourceDigest &&
              Date.parse(e.observedAt) <= now &&
              e.resultRef === undefined,
          ),
        "EVIDENCE_INVALID",
      );
      state.running.delete(input.key);
      for (const item of input.evidence) state.evidence.set(item.key, item.digest);
      if (input.status === "success") state.finished.add(input.key);
      planChanged("已收到子运行的核对结果");
      return {
        childRunId: input.childRunId,
        evidenceKeys: input.evidence.map((e) => e.key),
        disposition:
          input.status === "success" ? "joined" : input.status === "error" ? "failed" : "partial",
      };
    },

    async "eventStore.read"({ goalId, after, limit }) {
      requireThat(goalId === "g1", "NOT_VISIBLE");
      const start = after === null ? 0 : state.events.findIndex((f) => f.cursor === after) + 1;
      requireThat(after === null || start > 0, "STALE_REVISION");
      const items = state.events.slice(start, start + limit);
      return {
        items,
        nextCursor: start + items.length < state.events.length ? items.at(-1)!.cursor : null,
      };
    },

    async "agUiAdapter.project"(frame) {
      const index = state.events.findIndex((f) => f.eventId === frame.eventId);
      requireThat(index !== -1 && isDeepStrictEqual(state.events[index], frame), "NOT_VISIBLE");
      return {
        type: "CUSTOM",
        name: "rakazo.goal",
        value: frame.event,
        metadata: {
          scope: run.threadId,
          runId: run.runId,
          eventId: frame.eventId,
          seq: String(index + 1),
        },
      };
    },

    "computerProvider.perform": ({ ticket, call }, signal) => sandbox.perform(ticket, call, signal),
    "connectorProvider.execute": (input, signal) => connector.execute(input, signal),

    async "toolRegistry.resolve"(input, signal) {
      requireThat(input.runId === run.runId, "NOT_VISIBLE");
      const catalogue = await connector.discover(save.bindingRef, signal);
      const tools = catalogue.filter((tool) => input.requested.includes(tool.capability));
      requireThat(tools.length > 0, "MISSING_SCOPE");
      return { tools };
    },

    async "approvalService.answer"(input) {
      requireThat(
        input.goalId === preview.goalId &&
          input.runId === preview.runId &&
          input.messageId === preview.messageId &&
          input.actionId === preview.actionId,
        "NOT_VISIBLE",
      );
      requireThat(
        input.approvalVersion === preview.approvalVersion &&
          input.previewDigest === preview.previewDigest,
        "STALE_REVISION",
      );
      requireThat(state.decision === null, "ALREADY_ANSWERED");
      state.decision = input.decision;
      publish(input.decision === "approve" ? "已批准" : "已拒绝");
      return {
        runId: input.runId,
        actionId: input.actionId,
        approvalVersion: input.approvalVersion,
        decision: input.decision,
      };
    },

    async "workspaceService.read"(input) {
      requireThat(
        input.workspaceRef === "workspace1" && input.entryRef === report.entryRef,
        "NOT_VISIBLE",
      );
      requireThat(input.maxBytes >= report.bytes, "INVALID_INPUT");
      return { ...report, utf8: text };
    },

    async "artifactService.publish"(input) {
      requireThat(input.runId === run.runId && input.entryRef === report.entryRef, "NOT_VISIBLE");
      const bytes = Buffer.from(text);
      requireThat(sha(bytes) === input.expectedDigest, "EVIDENCE_INVALID");
      const artifactRef = `artifact-${input.resultVersion}`;
      state.artifacts.set(artifactRef, bytes);
      const saved = state.artifacts.get(artifactRef)!;
      return {
        artifactRef,
        resultVersion: input.resultVersion,
        digest: sha(saved),
        bytes: saved.length,
      };
    },

    async "memoryService.write"(input) {
      requireThat(input.documentRef === "prefs", "NOT_VISIBLE");
      requireThat(input.proposalRef === "consent1", "MISSING_SCOPE");
      requireThat(input.expectedRevision === state.memory.revision, "STALE_REVISION");
      state.memory = { revision: next(state.memory.revision), paper: "B5" };
      return {
        kind: "memberNote",
        documentRef: input.documentRef,
        revision: state.memory.revision,
      };
    },
  };

  return { state, handlers, sandbox, connector, runtime };
}

export type Scenario = Awaited<ReturnType<typeof scenario>>;
