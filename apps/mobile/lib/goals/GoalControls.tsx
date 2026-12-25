import { t } from "@lingui/core/macro";
import type { GoalView } from "@rakazo/contracts";
import type {
  ClientCommandIntent,
  ClientCommandPlan,
  ClientScope,
  PendingClientCommand,
} from "@rakazo/core";
import { newClientId, prepareClientCommand } from "@rakazo/core";
import { currentSessionAccountGeneration } from "../api/session";

/** The control commands a goal's native menu can offer. */
export type GoalControl = "pause" | "resume" | "stop";

/** One entry of the native menu, already labelled. */
export type GoalControlsEntry = {
  id: GoalControl;
  title: string;
  destructive?: boolean;
};

/** The native menu and system confirmation the host supplies. */
export type GoalControlsMenu = {
  /** Shows the entries; resolves the tapped id, or null when the menu is dismissed. */
  open: (entries: readonly GoalControlsEntry[]) => Promise<string | null>;
  /** Asks the system to confirm a stop; true only when the user confirms it. */
  confirmStop: (goalTitle: string) => Promise<boolean>;
};

/** One goal as the signed-in account is allowed to act on it now. */
export type GoalControlsTarget = {
  /** The server's authorization projection; its allowedCommands decide the menu. */
  goal: GoalView;
  /** The account generation (currentSessionAccountGeneration) the projection was read under. */
  account: number;
};

export type GoalControlsOptions = {
  /** Server, login and Space acting now; without it no command can be prepared. */
  scope?: ClientScope | null;
  /** A command still waiting for its first receipt. */
  pending?: PendingClientCommand | null;
  /** Fresh id for a new intent; newClientId unless the host injects one. */
  newCommandId?: () => string;
};

function sameScope(a: ClientScope, b: ClientScope): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * Opens the native menu for one authorized goal and returns the command to send, or null when
 * nothing should be sent. The live projection is re-read after every await, so a revocation, an
 * account switch or a replaced goal cancels the old menu.
 */
export async function GoalControls(
  nativeMenu: GoalControlsMenu,
  authorized: GoalControlsTarget | null | (() => GoalControlsTarget | null),
  options?: GoalControlsOptions,
): Promise<ClientCommandPlan | null> {
  const read = typeof authorized === "function" ? authorized : () => authorized;
  const live = (): GoalControlsTarget | null => {
    const target = read();
    return target !== null && target.account === currentSessionAccountGeneration() ? target : null;
  };

  const scope = options?.scope ?? null;
  if (!scope) return null;
  const opened = live();
  if (!opened) return null;

  const allowed = opened.goal.allowedCommands;
  const entries: GoalControlsEntry[] = [];
  if (allowed.includes("pause")) entries.push({ id: "pause", title: t`Pause` });
  if (allowed.includes("resume")) entries.push({ id: "resume", title: t`Resume` });
  if (allowed.includes("stop")) entries.push({ id: "stop", title: t`Stop`, destructive: true });
  if (entries.length === 0) return null;

  const goalId = opened.goal.id;
  const expectedRevision = opened.goal.revision;
  const picked = await nativeMenu.open(entries);
  const offered = entries.find((entry) => entry.id === picked);
  if (!offered) return null;

  const current = (): GoalControlsTarget | null => {
    const now = live();
    return now !== null && now.goal.id === goalId && now.goal.allowedCommands.includes(offered.id)
      ? now
      : null;
  };
  if (!current()) return null;

  if (offered.id === "stop") {
    const shown = current();
    if (!shown || (await nativeMenu.confirmStop(shown.goal.title)) !== true) return null;
    if (!current()) return null;
  }

  const pending = options?.pending ?? null;
  const reuse =
    pending !== null &&
    sameScope(pending.scope, scope) &&
    pending.request.goalId === goalId &&
    pending.request.expectedRevision === expectedRevision &&
    pending.request.op === offered.id;
  const intent: ClientCommandIntent = reuse
    ? pending.request
    : {
        goalId,
        commandId: (options?.newCommandId ?? newClientId)(),
        expectedRevision,
        op: offered.id,
      };
  return prepareClientCommand(scope, intent, pending);
}
