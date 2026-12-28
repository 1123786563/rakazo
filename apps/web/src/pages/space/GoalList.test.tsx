// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { GoalNotFound, GoalView } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { emptyActivityFilters } from "../../lib/activity-list-filters";
import { QueryUserProvider, queryClient, spaceQueries } from "../../lib/query/query";
import { applyGoalSignal, spaceChanged } from "../../lib/query/space-changes";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { useBrowserNotifications } from "../shell/use-browser-notifications";
import { ActivityList } from "./ActivityList";
import type { GoalListProps } from "./GoalList";
import { GoalList, goalStatusLabel } from "./GoalList";

const transport = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  notifications: { subscribe: vi.fn() },
  selectedSpace: null as string | null,
  connections: { list: vi.fn() },
  goals: {
    list: vi.fn(),
    get: vi.fn(),
    command: vi.fn(),
    answer: vi.fn(),
    markRead: vi.fn(),
    review: vi.fn(),
    preview: vi.fn(),
    draftPermit: vi.fn(),
    createPermittedDraft: vi.fn(),
  },
  runs: { list: vi.fn(async () => ({ runs: [] })) },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: transport,
  createSpaceRpc: () => transport,
  rpcForSpace: () => transport,
  selectedSpaceId: () => transport.selectedSpace,
}));

const ON = { goals: true } as const;

/** Source strings for every phase a projection can carry. */
const PHASES: ReadonlyArray<readonly [GoalView["phase"], string]> = [
  ["idle", "Idle"],
  ["ready", "Ready"],
  ["running", "Running"],
  ["waiting_input", "Needs your answer"],
  ["waiting_resource", "Waiting for a device"],
  ["paused", "Paused"],
  ["budget", "Budget limit reached"],
  ["review", "Waiting for a check"],
  ["stopped", "Stopped"],
];

const IDS = [
  "goal-aaa-111",
  "goal-bbb-222",
  "goal-ccc-333",
  "goal-ddd-444",
  "goal-eee-555",
  "goal-fff-666",
  "goal-ggg-777",
  "goal-hhh-888",
  "goal-iii-999",
] as const;

let revisionCount = 0;

function labelOf(phase: GoalView["phase"]): string {
  return PHASES.find(([candidate]) => candidate === phase)![1];
}

/**
 * A complete projection. Every value a viewer must never see is distinct from the titles and
 * labels, so a render can be searched for it.
 */
function goal(
  id: string,
  title: string,
  phase: GoalView["phase"],
  changes: Partial<GoalView> = {},
): GoalView {
  revisionCount += 1;
  return {
    id,
    revision: String(revisionCount),
    title,
    phase,
    lastProgress: { summary: `progress-${id}`, at: "2026-01-02T03:04:05.000Z" },
    upcoming: { at: "2026-01-06T07:08:09.000Z", timezone: "Asia/Shanghai" },
    waiting: [
      {
        kind: "approval",
        actionId: `action-${id}`,
        runId: `run-${id}`,
        messageId: `message-${id}`,
        approvalVersion: `approval-version-${id}`,
        previewDigest: `digest-${id}`,
        expiresAt: "2026-01-07T00:00:00.000Z",
        preview: `preview-${id}`,
      },
      {
        kind: "clarify",
        runId: `run-${id}`,
        messageId: `message-${id}`,
        question: `question-${id}`,
      },
      { kind: "device", detail: `device-${id}`, retryAt: null },
      { kind: "uncertain", actionId: `action-${id}`, lastEvidence: `evidence-${id}` },
    ],
    latestResult: {
      version: "result-version-8",
      title: `result-${id}`,
      artifactRef: `artifact-${id}`,
    },
    delivery: "accepted",
    budget: {
      unit: "credit-unit",
      cap: "cap-100",
      held: "held-20",
      spent: "spent-35",
      unknownCalls: 7,
    },
    // "answer" is left out: it is also a word of the waiting_input label, not a raw value here.
    allowedCommands: ["pause", "resume", "stop", "review", "revise"],
    ...changes,
  };
}

/** Every projection value that is neither a goal title nor a status label. */
function privateValues(entry: GoalView): string[] {
  const waits = entry.waiting.flatMap((wait): string[] => {
    switch (wait.kind) {
      case "approval":
        return [
          wait.actionId,
          wait.runId,
          wait.messageId,
          wait.approvalVersion,
          wait.previewDigest,
          wait.expiresAt,
          wait.preview,
        ];
      case "clarify":
        return [wait.runId, wait.messageId, wait.question];
      case "device":
      case "source":
      case "budget":
        return [wait.detail, wait.retryAt ?? ""];
      case "uncertain":
        return [wait.actionId, wait.lastEvidence ?? ""];
      default: {
        const unknown: never = wait;
        return [unknown];
      }
    }
  });
  return [
    entry.id,
    entry.revision,
    entry.lastProgress?.summary ?? "",
    entry.lastProgress?.at ?? "",
    entry.upcoming?.at ?? "",
    entry.upcoming?.timezone ?? "",
    ...waits,
    entry.latestResult?.version ?? "",
    entry.latestResult?.title ?? "",
    entry.latestResult?.artifactRef ?? "",
    entry.delivery ?? "",
    entry.budget.unit,
    entry.budget.cap,
    entry.budget.held,
    entry.budget.spent,
    String(entry.budget.unknownCalls),
    ...entry.allowedCommands,
  ].filter((value) => value.length > 0);
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  revisionCount = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

async function render(node: ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function rowButtons(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("ul > li button")];
}

function allButtons(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button")];
}

function normalize(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function squash(text: string | null): string {
  return (text ?? "").replace(/\s+/g, "");
}

/** The visible title and status label of each row, in DOM order. */
function rowTexts(): string[] {
  return rowButtons().map((button) => normalize(button.textContent));
}

/** The two spans inside a row button: the goal title and its status label. */
function rowSpans(button: HTMLButtonElement): Array<string | undefined> {
  return [...button.querySelectorAll("span")]
    .filter((span) => (span.textContent ?? "").trim().length > 0)
    .map((span) => span.textContent?.trim());
}

/**
 * Text and HTML attribute values a reader or assistive technology can get. Styling, focus order
 * and icon geometry stay out: they carry layout numbers that say nothing about the projection.
 */
function shownTokens(): string[] {
  const tokens: string[] = [];
  for (const element of container.querySelectorAll("*")) {
    if (element instanceof SVGElement) continue;
    for (const attribute of [...element.attributes]) {
      if (["class", "style", "tabindex"].includes(attribute.name)) continue;
      tokens.push(...attribute.value.split(/\s+/).filter(Boolean));
    }
  }
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      tokens.push(...(node.textContent ?? "").split(/\s+/).filter(Boolean));
    }
    node.childNodes.forEach(visit);
  };
  visit(container);
  return tokens;
}

it("leaves the existing activity list untouched and never selects when the goals capability is off", async () => {
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  const items = [goal(IDS[0], "报价审批", "waiting_input"), goal(IDS[1], "查证投递", "review")];
  const props: GoalListProps = { items, capabilities: { goals: false }, onSelect };
  await render(
    <div>
      <p>existing activity</p>
      <GoalList {...props} />
    </div>,
  );
  expect(container.innerHTML).toBe("<div><p>existing activity</p></div>");
  expect(allButtons()).toHaveLength(0);
  expect(onSelect).not.toHaveBeenCalled();
});

it("never reports selection changes while the goals capability is off", async () => {
  const first = goal(IDS[0], "报价审批", "waiting_input");
  const second = goal(IDS[1], "查证投递", "review");
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  const list = (next: readonly (GoalView | GoalNotFound)[], goals: boolean) => (
    <GoalList items={next} capabilities={{ goals }} onSelect={onSelect} />
  );

  await render(list([first, second], true));
  await click(rowButtons()[0]!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0]?.[0]).toBe(first);

  await render(list([second], false));
  expect(container.innerHTML).toBe("");
  expect(onSelect).toHaveBeenCalledTimes(1);

  await render(list([second], true));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onSelect.mock.calls[1]?.[0]).toBeNull();
  expect(rowTexts()).toEqual(["查证投递 Waiting for a check"]);
  expect(rowButtons()[0]?.hasAttribute("aria-current")).toBe(false);
});

it("renders the sample goals in server order with their titles and status labels", async () => {
  const items = [
    goal(IDS[2], "报价审批", "waiting_input", { revision: "3" }),
    goal(IDS[0], "查证投递", "review", { revision: "1" }),
    goal(IDS[1], "日程", "idle", { revision: "2" }),
  ];
  await render(<GoalList items={items} capabilities={ON} />);
  expect(allButtons()).toHaveLength(3);
  expect(rowTexts()).toEqual([
    "报价审批 Needs your answer",
    "查证投递 Waiting for a check",
    "日程 Idle",
  ]);
  expect(rowSpans(rowButtons()[0]!)).toEqual(["报价审批", "Needs your answer"]);
  expect(rowSpans(rowButtons()[1]!)).toEqual(["查证投递", "Waiting for a check"]);
  expect(rowSpans(rowButtons()[2]!)).toEqual(["日程", "Idle"]);
  const list = container.querySelector("ul");
  expect(container.querySelectorAll("ul")).toHaveLength(1);
  expect(list?.getAttribute("aria-label")).toBe("Goals");
  expect(list?.querySelectorAll(":scope > li")).toHaveLength(3);
  expect(rowButtons().every((button) => button.getAttribute("type") === "button")).toBe(true);
  expect(rowButtons().every((button) => !button.hasAttribute("aria-current"))).toBe(true);
});

it("reports the clicked goal object, keeps one row current and stays quiet on re-render", async () => {
  const first = goal(IDS[2], "报价审批", "waiting_input");
  const second = goal(IDS[0], "查证投递", "review");
  const third = goal(IDS[1], "日程", "idle");
  const items = [first, second, third];
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  const list = (next: readonly (GoalView | GoalNotFound)[]) => (
    <GoalList items={next} capabilities={ON} onSelect={onSelect} />
  );
  const currents = () => rowButtons().map((button) => button.getAttribute("aria-current"));

  await render(list(items));
  expect(currents()).toEqual([null, null, null]);

  await click(rowButtons()[0]!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0]).toHaveLength(1);
  expect(onSelect.mock.calls[0]?.[0]).toBe(first);
  expect(currents()).toEqual(["true", null, null]);

  await click(rowButtons()[1]!);
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onSelect.mock.calls[1]).toHaveLength(1);
  expect(onSelect.mock.calls[1]?.[0]).toBe(second);
  expect(currents()).toEqual([null, "true", null]);

  await render(list(items));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(currents()).toEqual([null, "true", null]);

  const refreshed = items.map((entry) => ({ ...entry }));
  await render(list(refreshed));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(currents()).toEqual([null, "true", null]);
});

it("skips not_found entries between goals, keeps server order and never reports a hidden entry", async () => {
  const notFound: GoalNotFound = { code: "not_found" };
  const zeta = goal(IDS[2], "Zeta brief", "ready", { revision: "3" });
  const alpha = goal(IDS[0], "Alpha brief", "running", { revision: "1" });
  const mike = goal(IDS[1], "Mike brief", "paused", { revision: "2" });
  const items: readonly (GoalView | GoalNotFound)[] = [
    notFound,
    zeta,
    notFound,
    alpha,
    mike,
    notFound,
  ];
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  await render(<GoalList items={items} capabilities={ON} onSelect={onSelect} />);

  expect(rowTexts()).toEqual(["Zeta brief Ready", "Alpha brief Running", "Mike brief Paused"]);
  expect(container.innerHTML).not.toContain("not_found");

  await click(rowButtons()[0]!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0]?.[0]).toBe(zeta);

  await click(rowButtons()[2]!);
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onSelect.mock.calls[1]?.[0]).toBe(mike);
  for (const call of onSelect.mock.calls) {
    expect(call[0]).not.toEqual(notFound);
  }
});

it("keeps duplicate projections as separate rows in server order", async () => {
  const first = goal(IDS[0], "报价审批", "waiting_input");
  const copy = goal(IDS[0], "报价审批", "review");
  const second = goal(IDS[1], "查证投递", "running");
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  await render(<GoalList items={[first, copy, second]} capabilities={ON} onSelect={onSelect} />);

  expect(rowTexts()).toEqual([
    "报价审批 Needs your answer",
    "报价审批 Waiting for a check",
    "查证投递 Running",
  ]);
  await click(rowButtons()[1]!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0]?.[0]).toBe(copy);
});

it("renders nothing for an empty list and for a list of only not_found entries", async () => {
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  await render(<GoalList items={[]} capabilities={ON} onSelect={onSelect} />);
  expect(container.innerHTML).toBe("");
  await render(
    <GoalList
      items={[{ code: "not_found" }, { code: "not_found" }]}
      capabilities={ON}
      onSelect={onSelect}
    />,
  );
  expect(container.innerHTML).toBe("");
  expect(onSelect).not.toHaveBeenCalled();
});

it("shows only titles and status labels: no goal id, revision, artifact or other raw value reaches the DOM", async () => {
  const items = [
    goal(IDS[2], "报价审批", "waiting_input", { revision: "3" }),
    goal(IDS[0], "查证投递", "review", { revision: "1" }),
    goal(IDS[1], "日程", "idle", { revision: "2" }),
  ];
  await render(<GoalList items={items} capabilities={ON} onSelect={vi.fn()} />);
  const raw = items.flatMap(privateValues);
  const html = container.innerHTML;

  const shown = shownTokens();
  for (const value of raw) {
    expect(shown).not.toContain(value);
  }
  // Revisions are one digit, so they are looked up as whole text or attribute values above;
  // class names and icon geometry hold digits of their own.
  for (const value of raw.filter((entry) => /[a-z]/i.test(entry))) {
    expect(html).not.toContain(value);
  }

  expect(squash(container.textContent)).toBe(
    squash(items.map((entry) => `${entry.title} ${labelOf(entry.phase)}`).join("")),
  );
  for (const entry of items) {
    expect(html).toContain(entry.title);
    expect(html).toContain(labelOf(entry.phase));
  }
});

it("clears the selection and reports null once when the selected goal stops being visible", async () => {
  const first = goal(IDS[0], "报价审批", "waiting_input");
  const second = goal(IDS[1], "查证投递", "review");
  const onSelect = vi.fn<(goal: GoalView | null) => void>();
  const list = (next: readonly (GoalView | GoalNotFound)[]) => (
    <GoalList items={next} capabilities={ON} onSelect={onSelect} />
  );
  const removed: readonly (GoalView | GoalNotFound)[] = [{ code: "not_found" }, second];

  await render(list([first, second]));
  await click(rowButtons()[0]!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0]?.[0]).toBe(first);
  expect(rowButtons()[0]?.getAttribute("aria-current")).toBe("true");

  await render(list(removed));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onSelect.mock.calls[1]).toHaveLength(1);
  expect(onSelect.mock.calls[1]?.[0]).toBeNull();
  expect(rowButtons()).toHaveLength(1);
  expect(rowTexts()).toEqual(["查证投递 Waiting for a check"]);
  expect(container.innerHTML).not.toContain("报价审批");
  expect(container.innerHTML).not.toContain("Needs your answer");
  expect(rowButtons()[0]?.hasAttribute("aria-current")).toBe(false);
  expect(container.innerHTML).not.toContain("not_found");
  const shown = shownTokens();
  for (const value of [...privateValues(first), ...privateValues(second)]) {
    expect(shown).not.toContain(value);
  }

  await render(list(removed));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(rowTexts()).toEqual(["查证投递 Waiting for a check"]);
  expect(rowButtons()[0]?.hasAttribute("aria-current")).toBe(false);

  await render(list([first, second]));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(rowTexts()).toEqual(["报价审批 Needs your answer", "查证投递 Waiting for a check"]);
  expect(rowButtons().every((button) => !button.hasAttribute("aria-current"))).toBe(true);
});

it("maps all nine phases to their exact labels in goalStatusLabel and in rendered rows", async () => {
  const titles = [
    "Alpha plan",
    "Bravo plan",
    "Charlie plan",
    "Delta plan",
    "Echo plan",
    "Foxtrot plan",
    "Golf plan",
    "Hotel plan",
    "India plan",
  ];
  const items = PHASES.map(([phase], index) => goal(IDS[index]!, titles[index]!, phase));
  await render(<GoalList items={items} capabilities={ON} />);

  const expectedRows = PHASES.map(([, label], index) => `${titles[index]} ${label}`);
  expect(rowTexts()).toEqual(expectedRows);
  for (const [index, [phase, label]] of PHASES.entries()) {
    expect(goalStatusLabel(phase)).toBe(label);
    expect(rowSpans(rowButtons()[index]!)).toEqual([titles[index], label]);
    expect(label).not.toBe(phase);
  }
  const statuses = rowButtons().map((button) => rowSpans(button)[1]);
  expect(statuses).toEqual(PHASES.map(([, label]) => label));
  expect(container.innerHTML).not.toContain("waiting_input");
  expect(container.innerHTML).not.toContain("waiting_resource");
  expect(container.innerHTML).not.toContain("stopped");
});

it("renders one plain button per row and no commands, links, inputs, forms or disabled controls", async () => {
  for (const allowedCommands of [
    [],
    ["pause", "resume", "stop", "review", "answer", "revise"],
  ] as const) {
    const commands = [...allowedCommands];
    const items = [
      goal(IDS[0], "报价审批", "waiting_input", { allowedCommands: commands }),
      goal(IDS[1], "查证投递", "review", { allowedCommands: commands }),
    ];
    await render(<GoalList items={items} capabilities={ON} onSelect={vi.fn()} />);

    const rows = [...container.querySelectorAll("ul > li")];
    expect(rows).toHaveLength(items.length);
    for (const row of rows) {
      const buttons = [...row.querySelectorAll("button")];
      expect(buttons).toHaveLength(1);
      expect(buttons[0]?.getAttribute("type")).toBe("button");
      expect(buttons[0]?.hasAttribute("disabled")).toBe(false);
    }
    expect(allButtons()).toHaveLength(items.length);
    expect(
      container.querySelectorAll(
        "a, form, input, select, textarea, [role='button'], [role='link'], [role='textbox'], [role='menuitem']",
      ),
    ).toHaveLength(0);
    expect(
      container.querySelectorAll(
        "[disabled], [aria-disabled='true'], [placeholder], [aria-placeholder], [contenteditable]",
      ),
    ).toHaveLength(0);
    for (const button of allButtons()) {
      expect(button.disabled).toBe(false);
    }
  }
});

it("is presentational: rendering and selecting start no timer, request or storage write", async () => {
  const timers = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
  const requests = typeof globalThis.fetch === "function" ? [vi.spyOn(globalThis, "fetch")] : [];
  const writes = [
    vi.spyOn(Storage.prototype, "setItem"),
    vi.spyOn(Storage.prototype, "removeItem"),
  ];
  const first = goal(IDS[0], "报价审批", "waiting_input");
  const second = goal(IDS[1], "查证投递", "review");
  const onSelect = vi.fn<(goal: GoalView | null) => void>();

  await render(<GoalList items={[first, second]} capabilities={ON} onSelect={onSelect} />);
  await click(rowButtons()[0]!);
  await render(<GoalList items={[second]} capabilities={ON} onSelect={onSelect} />);

  for (const spy of [...timers, ...requests, ...writes]) {
    expect(spy).not.toHaveBeenCalled();
  }
});

function activity(client: QueryClient, userId: string, spaceId: string) {
  return (
    <QueryClientProvider client={client}>
      <QueryUserProvider value={userId}>
        <SpaceRpcProvider spaceId={spaceId}>
          <ActivityList
            bots={[]}
            groups={[]}
            toggledSections={new Set()}
            onToggleSection={() => undefined}
            onOpenRun={() => undefined}
            onOpenBot={() => undefined}
            onOpenGroup={() => undefined}
            filters={emptyActivityFilters()}
            onFiltersChange={() => undefined}
            filtersExpanded={false}
            filtersId="filters"
          />
        </SpaceRpcProvider>
      </QueryUserProvider>
    </QueryClientProvider>
  );
}

async function settled(assertion: () => void) {
  await vi.waitFor(
    async () => {
      await act(async () => {});
      assertion();
    },
    { timeout: 5_000 },
  );
}

it.each([
  ["absent", {}],
  ["closed", { goalsEnabled: false }],
  ["old protocol", { goalsEnabled: "true" }],
  ["wrong Space", { goalsEnabled: true, me: { userId: "a", spaceId: "old" } }],
  ["wrong account", { goalsEnabled: true, me: { userId: "b", spaceId: "s" } }],
])("keeps Activity goals off for a bootstrap with %s capability", async (_, capability) => {
  transport.bootstrap
    .mockReset()
    .mockResolvedValue({ me: { userId: "a", spaceId: "s" }, ...capability });
  transport.goals.list.mockReset();
  transport.goals.get.mockReset();
  const client = new QueryClient();
  await render(activity(client, "a", "s"));
  await settled(() => expect(client.isFetching()).toBe(0));
  expect(transport.bootstrap).toHaveBeenCalledOnce();
  expect(transport.goals.list).not.toHaveBeenCalled();
  expect(transport.goals.get).not.toHaveBeenCalled();
  expect(rowTexts()).toEqual([]);
});

it("reads the selected authorized row and removes it when a detail refresh is denied", async () => {
  const me = { userId: "a", spaceId: "s" };
  const first = goal(IDS[0], "Quote approval", "waiting_input");
  const second = goal(IDS[1], "Check delivery", "review");
  transport.bootstrap.mockReset().mockResolvedValue({ me, goalsEnabled: true });
  transport.goals.list
    .mockReset()
    .mockImplementation(async ({ after }) =>
      after ? { items: [second], nextCursor: null } : { items: [first], nextCursor: "older" },
    );
  transport.goals.get.mockReset().mockResolvedValue(second);
  const client = new QueryClient();
  await render(activity(client, "a", "s"));
  await settled(() =>
    expect(rowTexts()).toEqual([
      "Quote approval Needs your answer",
      "Check delivery Waiting for a check",
    ]),
  );
  expect(transport.goals.list).toHaveBeenCalledTimes(2);
  expect(transport.goals.list).toHaveBeenLastCalledWith(
    { limit: 50, after: "older" },
    expect.objectContaining({ context: expect.objectContaining({ expectedUserId: "a" }) }),
  );
  expect(transport.goals.get).not.toHaveBeenCalled();
  await click(rowButtons()[1]!);
  await settled(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent ?? "").toContain(second.title),
  );
  expect(transport.goals.get).toHaveBeenLastCalledWith(
    { goalId: second.id },
    expect.objectContaining({ context: expect.objectContaining({ expectedUserId: "a" }) }),
  );

  vi.useFakeTimers();
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
  } finally {
    vi.useRealTimers();
  }
  expect(transport.goals.list).toHaveBeenCalledTimes(2);
  expect(transport.goals.get).toHaveBeenCalledOnce();
  transport.goals.get.mockRejectedValue(Object.assign(new Error("Denied"), { code: "NOT_FOUND" }));
  await act(async () => {
    await applyGoalSignal(client, ["server", "a", "s"], undefined);
  });
  await settled(() => expect(rowTexts()).toEqual(["Quote approval Needs your answer"]));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).not.toContain(second.id);

  transport.bootstrap.mockResolvedValue({ me, goalsEnabled: false });
  await act(async () => {
    await spaceChanged("capabilities", client);
  });
  await settled(() => expect(rowTexts()).toEqual([]));
});

it("drops prior rows on an account or Space change while the new capability is pending", async () => {
  transport.bootstrap
    .mockReset()
    .mockResolvedValueOnce({
      me: { userId: "a", spaceId: "s" },
      goalsEnabled: true,
    })
    .mockImplementation(() => new Promise(() => {}));
  transport.goals.list.mockReset().mockResolvedValue({
    items: [goal(IDS[0], "Private goal", "review")],
    nextCursor: null,
  });
  transport.goals.get.mockReset();
  const client = new QueryClient();
  await render(activity(client, "a", "s"));
  await settled(() => expect(rowTexts()).toEqual(["Private goal Waiting for a check"]));
  await render(activity(client, "b", "s"));
  expect(rowTexts()).toEqual([]);
  await render(activity(client, "b", "other"));
  expect(rowTexts()).toEqual([]);
  expect(transport.goals.list).toHaveBeenCalledOnce();
  expect(transport.goals.get).not.toHaveBeenCalled();
});

it("uses the existing notification stream to recover after disconnect and close revoked Activity goals", async () => {
  const me = { userId: "a", spaceId: "s" };
  const first = goal(IDS[0], "Quote approval", "waiting_input");
  const refreshed = goal(IDS[0], "Updated approval", "review");
  const streams: ReadableStreamDefaultController<{ type: "goals" }>[] = [];
  transport.selectedSpace = "s";
  transport.bootstrap.mockReset().mockResolvedValue({ me, goalsEnabled: true });
  transport.goals.list.mockReset().mockResolvedValue({ items: [first], nextCursor: null });
  transport.goals.get.mockReset().mockResolvedValue(first);
  transport.notifications.subscribe.mockReset().mockImplementation(
    async (_, { signal }) =>
      new ReadableStream<{ type: "goals" }>({
        start(controller) {
          streams.push(controller);
          signal.addEventListener(
            "abort",
            () => {
              if (streams.at(-1) === controller) controller.close();
            },
            { once: true },
          );
        },
      }),
  );
  function Shell() {
    useBrowserNotifications(
      [],
      { current: [] },
      {
        rpc: transport as unknown as Parameters<typeof useBrowserNotifications>[2]["rpc"],
        activeBotId: { current: undefined },
        activeGroupId: { current: undefined },
        openChat: () => undefined,
        meId: me.userId,
      },
    );
    return activity(queryClient, me.userId, me.spaceId);
  }

  try {
    await render(<Shell />);
    await settled(() => expect(rowTexts()).toEqual(["Quote approval Needs your answer"]));
    expect(transport.notifications.subscribe).toHaveBeenCalledWith(
      { capabilities: { version: 1, goals: true } },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await click(rowButtons()[0]!);
    await settled(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent ?? "").toContain(first.title),
    );

    transport.goals.list.mockResolvedValue({ items: [refreshed], nextCursor: null });
    transport.goals.get.mockResolvedValue(refreshed);
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      // The first goals frame on the replacement stream is the E15 catch-up signal.
      const disconnected = streams.shift()!;
      disconnected.close();
      await settled(() => expect(transport.notifications.subscribe).toHaveBeenCalledTimes(2));
      await act(async () => streams[0]!.enqueue({ type: "goals" }));
      await settled(() => {
        expect(rowTexts()).toEqual(["Updated approval Waiting for a check"]);
        expect(document.querySelector('[role="dialog"]')?.textContent ?? "").toContain(
          refreshed.title,
        );
      });
      expect(transport.bootstrap).toHaveBeenCalledTimes(2);
      expect(transport.goals.list).toHaveBeenCalledTimes(2);
      expect(transport.goals.get).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
    }

    transport.bootstrap.mockResolvedValue({ me, goalsEnabled: false });
    await act(async () => streams[0]!.enqueue({ type: "goals" }));
    await settled(() => {
      expect(rowTexts()).toEqual([]);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
    expect(container.textContent).not.toContain(IDS[0]);
    const reads = [transport.goals.list.mock.calls.length, transport.goals.get.mock.calls.length];
    await act(async () => streams[0]!.enqueue({ type: "goals" }));
    await settled(() => expect(queryClient.isFetching()).toBe(0));
    expect([transport.goals.list.mock.calls.length, transport.goals.get.mock.calls.length]).toEqual(
      reads,
    );
  } finally {
    await render(null);
    queryClient.clear();
    transport.selectedSpace = null;
  }
});

function actionButton(text: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
  expect(button).toBeDefined();
  return button!;
}

async function openPauseControl() {
  i18n.load("en", {});
  i18n.activate("en");
  const entry = goal(IDS[0], "Authorized goal", "running", { allowedCommands: ["pause"] });
  transport.bootstrap
    .mockReset()
    .mockResolvedValue({ me: { userId: "a", spaceId: "s" }, goalsEnabled: true });
  transport.goals.list.mockReset().mockResolvedValue({ items: [entry], nextCursor: null });
  transport.goals.get.mockReset().mockResolvedValue(entry);
  transport.goals.command.mockReset();
  const client = new QueryClient();
  await render(activity(client, "a", "s"));
  await settled(() => expect(rowTexts()).toHaveLength(1));
  await click(rowButtons()[0]!);
  await settled(() => actionButton("Pause"));
  return { client, entry };
}

it("retries the pending command after a disconnect and removes the goal on access denial", async () => {
  const { entry } = await openPauseControl();
  transport.goals.command
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockRejectedValueOnce({ status: 403 });
  await click(actionButton("Pause"));
  await click(actionButton("Pause"));
  await settled(() => expect(rowTexts()).toEqual([]));
  expect(transport.goals.command).toHaveBeenCalledTimes(2);
  const input = transport.goals.command.mock.calls[0]![0];
  expect(input).toMatchObject({
    goalId: entry.id,
    expectedRevision: entry.revision,
    op: "pause",
    commandId: expect.any(String),
  });
  expect(transport.goals.command.mock.calls[1]![0]).toEqual(input);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("aborts a pending control on account change and ignores its late receipt", async () => {
  const { client, entry } = await openPauseControl();
  const pending = deferred<{ revision: string }>();
  transport.goals.command.mockReturnValueOnce(pending.promise);
  await click(actionButton("Pause"));
  expect(transport.goals.command).toHaveBeenCalledOnce();
  const { signal } = transport.goals.command.mock.calls[0]![1];
  transport.bootstrap.mockResolvedValue({ me: { userId: "b", spaceId: "s" }, goalsEnabled: false });
  await render(activity(client, "b", "s"));
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve({ revision: "2" }));
  expect(rowTexts()).toEqual([]);
  expect(document.body.textContent).not.toContain(entry.title);
  expect(transport.goals.list).toHaveBeenCalledOnce();
});

it("submits only a reviewed approval and marks the projected result version read", async () => {
  i18n.load("en", {});
  i18n.activate("en");
  const goalId = "aaaaaaaa-1111-4111-8111-111111111111";
  const entry = goal(goalId, "Quote", "waiting_input", {
    waiting: [
      {
        kind: "approval",
        actionId: "a1",
        messageId: "m1",
        runId: "r1",
        approvalVersion: "3",
        previewDigest: "seal",
        preview: "Request quote",
        expiresAt: "2099-06-01T00:00:00Z",
      },
    ],
    allowedCommands: ["answer"],
    latestResult: { title: "Quote available", version: "7", artifactRef: null },
  });
  transport.bootstrap.mockResolvedValue({ me: { userId: "a", spaceId: "s" }, goalsEnabled: true });
  transport.goals.list.mockResolvedValue({ items: [entry], nextCursor: null });
  transport.goals.get.mockResolvedValue(entry);
  transport.goals.answer.mockResolvedValue({});
  transport.goals.markRead.mockResolvedValue({ resultVersion: "7" });
  await render(activity(new QueryClient(), "a", "s"));
  await settled(() => expect(rowButtons()).toHaveLength(1));
  await click(rowButtons()[0]!);
  await settled(() => actionButton("Review"));
  await click(actionButton("Review"));
  expect(transport.goals.answer).not.toHaveBeenCalled();
  await click(actionButton("Approve"));
  await settled(() =>
    expect(transport.goals.answer).toHaveBeenCalledWith({
      goalId,
      actionId: "a1",
      runId: "r1",
      messageId: "m1",
      commandId: expect.any(String),
      approvalVersion: "3",
      previewDigest: "seal",
      decision: "approve",
    }),
  );
  await click(actionButton("Mark as read"));
  await settled(() =>
    expect(transport.goals.markRead).toHaveBeenCalledWith({
      goalId,
      resultVersion: "7",
      commandId: expect.any(String),
    }),
  );
});

async function refreshLostDraft() {
  i18n.load("en", {});
  i18n.activate("en");
  transport.bootstrap.mockResolvedValue({
    me: { userId: "a", spaceId: "s" },
    goalsEnabled: true,
    bots: [{ id: "b1", threadId: "t1", conversationMode: "private", name: "Planner" }],
  });
  transport.goals.list.mockResolvedValue({ items: [], nextCursor: null, canCreateDraft: true });
  const permit = {
    version: "4",
    sources: ["inbox-id"],
    currency: "USD",
    capMicros: "0",
    endsAt: "2099-06-01T00:00:00Z",
  };
  transport.goals.draftPermit.mockResolvedValue(permit);
  transport.connections.list.mockResolvedValue([
    { id: "inbox-id", displayName: "Inbox", status: "connected" },
    { id: "secret-id", displayName: "Secret", status: "connected" },
  ]);
  transport.goals.createPermittedDraft
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValue({ id: "new" });
  const client = new QueryClient();
  await render(activity(client, "a", "s"));
  await settled(() => actionButton("New goal"));
  await click(actionButton("New goal"));
  await settled(() => actionButton("Review goal"));
  expect(document.body.textContent).not.toContain("Secret");
  const dialog = document.querySelector('[role="dialog"]')!;
  await click(dialog.querySelector("[role=checkbox]")!);
  const field = dialog.querySelector("input:not([type]):not([aria-hidden]),input[type=text]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "Check quotes",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(actionButton("Review goal"));
  expect(transport.goals.createPermittedDraft).not.toHaveBeenCalled();
  await click(actionButton("Create goal"));
  await settled(() =>
    expect(transport.goals.createPermittedDraft).toHaveBeenCalledWith(
      {
        draftPermitVersion: "4",
        draft: expect.objectContaining({
          botId: "b1",
          threadId: "t1",
          instruction: "Check quotes",
          sourceSelections: ["inbox-id"],
          policySelection: { mode: "read" },
          budgetSelection: { currency: "USD", capMicros: "0" },
        }),
      },
      expect.anything(),
    ),
  );
  await settled(() => actionButton("Retry"));
  const create = transport.goals.createPermittedDraft;
  const first = structuredClone(create.mock.calls[0]![0]);
  transport.connections.list.mockResolvedValue([
    { id: "inbox-id", displayName: "Renamed inbox", status: "connected" },
    { id: "secret-id", displayName: "Secret", status: "connected" },
  ]);
  transport.goals.draftPermit.mockResolvedValue({ ...permit, version: "5" });
  const queries = spaceQueries("a", "s");
  const context = { expectedUserId: "a" };
  const grant = queries.goals.draftPermit.queryOptions({
    input: { botId: "b1", threadId: "t1" },
    context,
  });
  await act(async () => {
    await client.invalidateQueries({ queryKey: grant.queryKey });
    await client.invalidateQueries({
      queryKey: queries.connections.list.queryOptions({ context }).queryKey,
    });
  });
  expect(client.getQueryData(grant.queryKey)).toMatchObject({ version: "5" });
  await settled(() => expect(dialog.textContent).toContain("Renamed inbox"));
  return { client, grant, create, first };
}

it("retries a lost draft unchanged after a permit refresh and connection rename", async () => {
  const { create, first } = await refreshLostDraft();
  await click(actionButton("Retry"));
  await settled(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1]![0]).toEqual(first);
});

it.each(["revocation", "account change"])(
  "aborts the pending draft retry on %s",
  async (boundary) => {
    const { client, grant, create, first } = await refreshLostDraft();
    const pending = deferred<{ id: string }>();
    create.mockReturnValueOnce(pending.promise);
    await click(actionButton("Retry"));
    await settled(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]![0]).toEqual(first);
    const { signal } = create.mock.calls[1]![1];
    expect(signal.aborted).toBe(false);
    if (boundary === "revocation") {
      transport.goals.draftPermit.mockResolvedValue(null);
      await act(async () => {
        await client.invalidateQueries({ queryKey: grant.queryKey });
      });
    } else {
      transport.bootstrap.mockResolvedValue({
        me: { userId: "b", spaceId: "s" },
        goalsEnabled: true,
        bots: [{ id: "b1", threadId: "t1", conversationMode: "private", name: "Planner" }],
      });
      transport.goals.list.mockResolvedValue({
        items: [goal(IDS[0], "Second account", "review")],
        nextCursor: null,
        canCreateDraft: true,
      });
      await render(activity(client, "b", "s"));
      await settled(() => expect(rowTexts().join(" ")).toContain("Second account"));
    }
    await settled(() => expect(signal.aborted).toBe(true));
    const listReads = transport.goals.list.mock.calls.length;
    await act(async () => pending.resolve({ id: "late" }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(transport.goals.list).toHaveBeenCalledTimes(listReads);
  },
);

it("opens the current result as text and checks an uncertain delivery without sending or marking read", async () => {
  i18n.load("en", {});
  i18n.activate("en");
  const goalId = "aaaaaaaa-1111-4111-8111-111111111111";
  const entry = goal(goalId, "Quote", "review", {
    waiting: [{ kind: "uncertain", actionId: "delivery-attempt", lastEvidence: null }],
    delivery: "uncertain",
    allowedCommands: ["review"],
    latestResult: { title: "Quote available", version: "7", artifactRef: "artifact-7" },
  });
  transport.bootstrap.mockResolvedValue({ me: { userId: "a", spaceId: "s" }, goalsEnabled: true });
  transport.goals.list.mockResolvedValue({ items: [entry], nextCursor: null });
  transport.goals.get.mockReset().mockResolvedValue(entry);
  transport.goals.markRead.mockClear();
  transport.goals.preview.mockResolvedValue({ content: "<b>Quote</b>" });
  transport.goals.review.mockResolvedValue({
    actionId: "delivery-attempt",
    revision: entry.revision,
    resolution: "query",
    delivery: "uncertain",
  });
  await render(activity(new QueryClient(), "a", "s"));
  await settled(() => expect(rowButtons()).toHaveLength(1));
  await click(rowButtons()[0]!);
  await settled(() => actionButton("Open"));
  expect(transport.goals.preview).not.toHaveBeenCalled();
  await click(actionButton("Open"));
  expect(transport.goals.preview).toHaveBeenCalledWith({
    goalId,
    resultVersion: "7",
    artifactRef: "artifact-7",
  });
  await settled(() => expect(document.querySelector("output")?.textContent).toBe("<b>Quote</b>"));
  transport.goals.preview.mockRejectedValueOnce({ status: 403 });
  await click(actionButton("Open"));
  await settled(() => expect(document.querySelector("output")).toBeNull());
  const reads = transport.goals.get.mock.calls.length;
  await click(actionButton("Check"));
  await settled(() => expect(transport.goals.get.mock.calls.length).toBeGreaterThan(reads));
  expect(transport.goals.review).toHaveBeenCalledExactlyOnceWith({
    goalId,
    actionId: "delivery-attempt",
    expectedRevision: entry.revision,
    commandId: expect.any(String),
    resolution: "query",
  });
  expect(document.body.textContent).toContain("Delivery still unconfirmed.");
  expect(transport.goals.markRead).not.toHaveBeenCalled();
});

it("checks a second recipient while the first is pending and isolates their outcomes", async () => {
  i18n.load("en", {});
  i18n.activate("en");
  const goalId = "aaaaaaaa-1111-4111-8111-111111111111";
  const entry = goal(goalId, "Quote", "review", {
    waiting: [
      { kind: "uncertain", actionId: "first-hidden-key", recipientNumber: 1, lastEvidence: null },
      { kind: "uncertain", actionId: "third-hidden-key", recipientNumber: 3, lastEvidence: null },
    ],
    delivery: "uncertain",
    allowedCommands: ["review"],
    latestResult: { title: "Quote available", version: "7", artifactRef: "artifact-7" },
  });
  transport.bootstrap.mockResolvedValue({ me: { userId: "a", spaceId: "s" }, goalsEnabled: true });
  transport.goals.list.mockResolvedValue({ items: [entry], nextCursor: null });
  transport.goals.get.mockReset().mockResolvedValue(entry);
  const first = deferred<unknown>();
  transport.goals.review.mockReset().mockReturnValueOnce(first.promise).mockResolvedValueOnce({
    actionId: "third-hidden-key",
    revision: entry.revision,
    resolution: "query",
    delivery: "uncertain",
  });
  await render(activity(new QueryClient(), "a", "s"));
  await settled(() => expect(rowButtons()).toHaveLength(1));
  await click(rowButtons()[0]!);
  await settled(() => actionButton("Check recipient 1"));
  await click(actionButton("Check recipient 1"));
  await click(actionButton("Check recipient 3"));
  expect(transport.goals.review.mock.calls.map(([request]) => request.actionId)).toEqual([
    "first-hidden-key",
    "third-hidden-key",
  ]);
  expect(document.body.textContent).not.toContain("hidden-key");
  await settled(() =>
    expect(actionButton("Check recipient 3").parentElement?.textContent).toContain(
      "Delivery still unconfirmed.",
    ),
  );
  expect(actionButton("Check recipient 1").parentElement?.textContent).toContain(
    "Checking delivery",
  );
  await act(async () => first.reject(new Error("offline")));
  await settled(() =>
    expect(actionButton("Check recipient 1").parentElement?.textContent).toContain(
      "Could not check delivery",
    ),
  );
  expect(actionButton("Check recipient 3").parentElement?.textContent).toContain(
    "Delivery still unconfirmed.",
  );
});
