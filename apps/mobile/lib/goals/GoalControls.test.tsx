import type { GoalRecord, GoalView, GoalViewer } from "@rakazo/contracts";
import { projectGoalView } from "@rakazo/contracts";
import type { ClientCommandPlan, ClientScope, PendingClientCommand } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GoalControl,
  GoalControlsEntry,
  GoalControlsMenu,
  GoalControlsOptions,
  GoalControlsTarget,
} from "./GoalControls";
import { GoalControls } from "./GoalControls";

// The session store imports react-native, which cannot load under Vitest; the account generation is
// all this module asks of it. The projection, the command policy and the menu text run for real, and
// nothing is sent anywhere, so there is no network to spy on.
const session = vi.hoisted(() => {
  const state = { account: 7 };
  return { state, current: () => state.account };
});
vi.mock("../api/session", () => ({ currentSessionAccountGeneration: session.current }));

const goalId = "41d65634-4d33-40d6-882b-e658beac56ec";
const replacedGoalId = "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31";
const title = "Renew the domain by Friday";
const scope: ClientScope = ["server1", "u1", "s1"];
const owner: GoalViewer = { accountId: "acct-1", entries: [{ kind: "private", id: "chat-1" }] };

/** The card's fixture: the owner may pause or stop a running private goal. */
function storedGoal(overrides: Partial<GoalRecord> = {}): GoalRecord {
  return {
    id: goalId,
    revision: "1",
    ownerId: "acct-1",
    audience: "private",
    entryId: "chat-1",
    phase: "running",
    title,
    lastProgress: null,
    upcoming: null,
    waiting: [],
    latestResult: null,
    delivery: null,
    deliveryReceipt: null,
    budget: { unit: "USD", cap: "10", held: "0", spent: "0", unknownCalls: 0 },
    allowedCommands: ["pause", "stop"],
    ...overrides,
  };
}

/** The fixture as the server shows it to a viewer; a viewer who cannot see it gets no view. */
function projected(overrides: Partial<GoalRecord> = {}, viewer: GoalViewer = owner): GoalView {
  const view = projectGoalView(storedGoal(overrides), viewer);
  if ("code" in view) throw new Error(`the goal is not visible to ${viewer.accountId}`);
  return view;
}

/** The projection as the host read it under the account that is signed in. */
const target = (goal: GoalView, account = session.state.account): GoalControlsTarget => ({
  goal,
  account,
});

/** The commands the user asks for; the host's id stub pins the command id. */
const pauseRequest = { goalId, commandId: "cmd-1", expectedRevision: "1", op: "pause" };
const resumeRequest = { goalId, commandId: "cmd-1", expectedRevision: "1", op: "resume" };
const stopRequest = { goalId, commandId: "cmd-1", expectedRevision: "1", op: "stop" };

/** Where the host acts, with a stub that names every new command `cmd-1`. */
function host() {
  const newCommandId = vi.fn(() => "cmd-1");
  const options: GoalControlsOptions = { scope, newCommandId };
  return { options, newCommandId };
}

type MenuScript = {
  /** What a tap resolves; `pause` unless a test decides. */
  open?: GoalControlsMenu["open"];
  /** What the system answers; confirmed unless a test decides. */
  confirmStop?: GoalControlsMenu["confirmStop"];
};

/** A host menu that records what it was asked and answers from the script. */
function fakeMenu(script: MenuScript = {}) {
  const calls: string[] = [];
  const offered: Array<readonly GoalControlsEntry[]> = [];
  const confirmations: string[] = [];
  const open = vi.fn<GoalControlsMenu["open"]>(async (entries) => {
    calls.push("open");
    offered.push(entries);
    return script.open ? script.open(entries) : "pause";
  });
  const confirmStop = vi.fn<GoalControlsMenu["confirmStop"]>(async (goalTitle) => {
    calls.push("confirmStop");
    confirmations.push(goalTitle);
    return script.confirmStop ? script.confirmStop(goalTitle) : true;
  });
  return {
    menu: { open, confirmStop },
    open,
    confirmStop,
    calls,
    offered,
    confirmations,
  };
}

/** One menu answer the test holds back: `step` reports the question and waits for `answer`. */
function held<T>() {
  const asked = deferred<void>();
  const answer = deferred<T>();
  return {
    asked: asked.promise,
    answer: answer.resolve,
    step: () => {
      asked.resolve();
      return answer.promise;
    },
  };
}

/** An entry as the host reads it; an entry is destructive only when it says so. */
type ShownEntry = { id: GoalControl; title: string; destructive: boolean };
const asShown = (entries: readonly GoalControlsEntry[]): ShownEntry[] =>
  entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    destructive: entry.destructive === true,
  }));

/** The plan's command; a cancel or a read-back has none. */
function command(plan: ClientCommandPlan | null) {
  if (plan === null || plan.action === "refresh")
    throw new Error(`expected a command, got ${plan?.action ?? "cancel"}`);
  return plan;
}

describe("GoalControls", () => {
  beforeEach(() => {
    session.state.account = 7;
  });

  it("offers the allowed control commands and prepares the one the user taps", async () => {
    const { menu, offered, confirmStop } = fakeMenu();
    const { options, newCommandId } = host();

    const plan = await GoalControls(menu, target(projected()), options);

    expect(offered.map(asShown)).toEqual([
      [
        { id: "pause", title: "Pause", destructive: false },
        { id: "stop", title: "Stop", destructive: true },
      ],
    ]);
    expect(command(plan).action).toBe("send");
    expect(command(plan).request).toEqual(pauseRequest);
    expect(command(plan).pending).toEqual({ scope, request: pauseRequest });
    expect(confirmStop).not.toHaveBeenCalled();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it("asks the system to confirm a stop before preparing it", async () => {
    const { menu, calls, confirmations } = fakeMenu({ open: async () => "stop" });
    const { options } = host();

    const plan = await GoalControls(menu, target(projected()), options);
    calls.push("plan");

    expect(calls).toEqual(["open", "confirmStop", "plan"]);
    expect(confirmations).toEqual([title]);
    expect(command(plan).action).toBe("send");
    expect(command(plan).request).toEqual(stopRequest);
  });

  it("prepares a resume without asking for a confirmation", async () => {
    const { menu, confirmStop } = fakeMenu({ open: async () => "resume" });
    const { options } = host();
    const allowed = target(projected({ allowedCommands: ["pause", "resume", "stop"] }));

    const plan = await GoalControls(menu, allowed, options);

    expect(confirmStop).not.toHaveBeenCalled();
    expect(command(plan).action).toBe("send");
    expect(command(plan).request).toEqual(resumeRequest);
  });

  it("prepares nothing when the stop confirmation is cancelled", async () => {
    const { menu, confirmations } = fakeMenu({
      open: async () => "stop",
      confirmStop: async () => false,
    });
    const { options, newCommandId } = host();

    expect(await GoalControls(menu, target(projected()), options)).toBeNull();
    expect(confirmations).toEqual([title]);
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("prepares nothing when the confirmation ends without a yes", async () => {
    // A system gesture can dismiss the confirmation with no answer at all; only an explicit true confirms.
    const { menu } = fakeMenu({
      open: async () => "stop",
      confirmStop: (async () => undefined) as unknown as GoalControlsMenu["confirmStop"],
    });
    const { options, newCommandId } = host();

    expect(await GoalControls(menu, target(projected()), options)).toBeNull();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("prepares nothing when the menu is dismissed", async () => {
    const { menu, confirmStop } = fakeMenu({ open: async () => null });
    const { options, newCommandId } = host();

    expect(await GoalControls(menu, target(projected()), options)).toBeNull();
    expect(confirmStop).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it.each<{ allowed: string; allowedCommands: GoalRecord["allowedCommands"] }>([
    { allowed: "only review and answer", allowedCommands: ["review", "answer"] },
    { allowed: "nothing", allowedCommands: [] },
  ])("opens no menu when the goal allows $allowed", async ({ allowedCommands }) => {
    const { menu, open, confirmStop } = fakeMenu();
    const { options, newCommandId } = host();

    expect(await GoalControls(menu, target(projected({ allowedCommands })), options)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(confirmStop).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("opens no menu without a projection", async () => {
    // The server answers not_found to anyone but the owner of a private goal, so the host holds no view.
    const stranger: GoalViewer = {
      accountId: "acct-2",
      entries: [{ kind: "private", id: "chat-1" }],
    };
    const { menu, open } = fakeMenu();
    const { options, newCommandId } = host();

    expect(projectGoalView(storedGoal(), stranger)).toEqual({ code: "not_found" });
    expect(await GoalControls(menu, null, options)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("keeps the order pause, resume, stop and leaves other commands out", async () => {
    const { menu, offered } = fakeMenu();
    const { options } = host();

    await GoalControls(
      menu,
      target(projected({ allowedCommands: ["stop", "answer", "pause"] })),
      options,
    );
    await GoalControls(
      menu,
      target(projected({ allowedCommands: ["stop", "revise", "resume", "pause"] })),
      options,
    );

    expect(offered.map(asShown)).toEqual([
      [
        { id: "pause", title: "Pause", destructive: false },
        { id: "stop", title: "Stop", destructive: true },
      ],
      [
        { id: "pause", title: "Pause", destructive: false },
        { id: "resume", title: "Resume", destructive: false },
        { id: "stop", title: "Stop", destructive: true },
      ],
    ]);
  });

  it("prepares nothing when another account signs in while the menu is open", async () => {
    const tap = held<string | null>();
    const { menu } = fakeMenu({ open: tap.step });
    const { options, newCommandId } = host();

    const plan = GoalControls(menu, target(projected()), options);
    await tap.asked;
    session.state.account = 8;
    tap.answer("pause");

    expect(await plan).toBeNull();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("opens no menu for a projection read under another account", async () => {
    const { menu, open } = fakeMenu();
    const { options, newCommandId } = host();
    const goal = projected();

    expect(await GoalControls(menu, target(goal, 6), options)).toBeNull();
    expect(await GoalControls(menu, () => target(goal, 8), options)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("prepares nothing for a command revoked while the menu was open", async () => {
    const tap = held<string | null>();
    const { menu, confirmStop } = fakeMenu({ open: tap.step });
    const { options, newCommandId } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await tap.asked;
    current = target(projected({ allowedCommands: ["stop"] }));
    tap.answer("pause");

    expect(await plan).toBeNull();
    expect(confirmStop).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("still prepares a command that stayed allowed while the menu was open", async () => {
    const tap = held<string | null>();
    const { menu, confirmations } = fakeMenu({ open: tap.step });
    const { options } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await tap.asked;
    current = target(projected({ allowedCommands: ["stop"] }));
    tap.answer("stop");

    const prepared = command(await plan);
    expect(confirmations).toEqual([title]);
    expect(prepared.action).toBe("send");
    expect(prepared.request).toEqual(stopRequest);
  });

  it.each<{ change: string; whileOpen: () => GoalControlsTarget | null }>([
    {
      change: "every command is revoked",
      whileOpen: () => target(projected({ allowedCommands: [] })),
    },
    { change: "the goal is replaced", whileOpen: () => target(projected({ id: replacedGoalId })) },
    { change: "the projection is cleared", whileOpen: () => null },
  ])("prepares nothing when $change while the stop confirmation is open", async ({ whileOpen }) => {
    const answer = held<boolean>();
    const { menu } = fakeMenu({ open: async () => "stop", confirmStop: answer.step });
    const { options, newCommandId } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await answer.asked;
    current = whileOpen();
    answer.answer(true);

    expect(await plan).toBeNull();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("prepares nothing when the projection is cleared while the menu is open", async () => {
    const tap = held<string | null>();
    const { menu } = fakeMenu({ open: tap.step });
    const { options, newCommandId } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await tap.asked;
    current = null;
    tap.answer("pause");

    expect(await plan).toBeNull();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("replays the pending command when the same intent is tapped again", async () => {
    const { menu } = fakeMenu();
    const { options, newCommandId } = host();
    const authorized = target(projected());

    const first = command(await GoalControls(menu, authorized, { ...options, pending: null }));
    const second = command(
      await GoalControls(menu, authorized, { ...options, pending: first.pending }),
    );

    expect(first.action).toBe("send");
    expect(second.action).toBe("replay");
    expect(second.request).toEqual(first.request);
    expect(second.request).toEqual(pauseRequest);
    expect(second.pending).toEqual({ scope, request: pauseRequest });
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it("reads back before acting on a pending command from another account", async () => {
    const { menu } = fakeMenu();
    const { options } = host();
    const pending: PendingClientCommand = {
      scope: ["server1", "u2", "s1"],
      request: { ...pauseRequest, commandId: "cmd-u2" },
    };

    expect(await GoalControls(menu, target(projected()), { ...options, pending })).toEqual({
      action: "refresh",
      pending: null,
    });
  });

  it("reads back before a different intent in the same account", async () => {
    const firstMenu = fakeMenu();
    const secondMenu = fakeMenu({ open: async () => "stop" });
    const { options } = host();
    const authorized = target(projected());

    const first = command(
      await GoalControls(firstMenu.menu, authorized, { ...options, pending: null }),
    );
    const second = await GoalControls(secondMenu.menu, authorized, {
      ...options,
      pending: first.pending,
    });

    expect(first.action).toBe("send");
    expect(secondMenu.confirmations).toEqual([title]);
    expect(second).toEqual({ action: "refresh", pending: null });
  });

  it("opens no menu without a scope", async () => {
    const { menu, open } = fakeMenu();

    expect(await GoalControls(menu, target(projected()))).toBeNull();
    expect(await GoalControls(menu, target(projected()), { scope: null })).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("prepares the command against the revision the menu was opened from", async () => {
    const tap = held<string | null>();
    const { menu } = fakeMenu({ open: tap.step });
    const { options } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await tap.asked;
    current = target(projected({ revision: "2" }));
    tap.answer("pause");

    expect(command(await plan).action).toBe("send");
    expect(command(await plan).request).toEqual(pauseRequest);
  });

  it("prepares nothing when the goal is replaced while the menu is open", async () => {
    const tap = held<string | null>();
    const { menu } = fakeMenu({ open: tap.step });
    const { options, newCommandId } = host();
    let current: GoalControlsTarget | null = target(projected());

    const plan = GoalControls(menu, () => current, options);
    await tap.asked;
    current = target(projected({ id: replacedGoalId }));
    tap.answer("pause");

    expect(await plan).toBeNull();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("prepares nothing for a tap that names an entry the menu did not offer", async () => {
    // The server allows a review, but the menu offers no such control.
    const { menu, confirmStop } = fakeMenu({ open: async () => "review" });
    const { options, newCommandId } = host();
    const allowed = target(projected({ allowedCommands: ["pause", "stop", "review"] }));

    expect(await GoalControls(menu, allowed, options)).toBeNull();
    expect(confirmStop).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });
});
