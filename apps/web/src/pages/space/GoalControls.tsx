import { t } from "@lingui/core/macro";
import type { GoalView } from "@rakazo/contracts";
import type {
  ClientCommandIntent,
  ClientReply,
  ClientScope,
  ClientSettlement,
  GoalScope,
  PendingClientCommand,
} from "@rakazo/core";
import { newClientId, prepareClientCommand, settleClientCommand } from "@rakazo/core";
import { Button } from "@rakazo/ui-web";
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";

/** A reply the server sent for a command this component handed to its host. */
export type GoalControlReply = { readonly reply: ClientReply };

export type GoalControlsProps = {
  /** The authorized projection the controls act on. A command targets its id, never its title. */
  view: GoalView;
  /** Who is acting: server, login and space, taken by the host from the verified session. */
  scope: ClientScope;
  /** The newest reply for a pending command. Each distinct object is settled once. */
  reply?: GoalControlReply | null;
  /** Called with the request the host sends. A repeat of the same intent hands back the same request. */
  onCommand?: (request: ClientCommandIntent) => void;
  /** Called when the goal must be read again before another intent is taken. Nothing is sent then. */
  onReadBack?: () => void;
  /** Called once per settled reply with the shared strategy's result. */
  onSettled?: (settlement: ClientSettlement) => void;
};

type GoalControlOp = "pause" | "resume" | "stop";

/** The controls in the order they always appear. */
const OPS: readonly GoalControlOp[] = ["pause", "resume", "stop"];

function controlLabel(op: GoalControlOp): string {
  if (op === "pause") return t`Pause`;
  if (op === "resume") return t`Resume`;
  return t`Stop`;
}

/**
 * Pause, Resume and Stop for one goal projection. A click becomes an intent that the shared
 * client command strategy sends or replays through the host; Stop asks first. Nothing here
 * reads or writes the goal itself.
 */
export function GoalControls({
  view,
  scope,
  reply,
  onCommand,
  onReadBack,
  onSettled,
}: GoalControlsProps): ReactElement | null {
  // The marker of the command still waiting for its first receipt. It changes nothing on
  // screen, so it lives in a ref rather than state.
  const pending = useRef<PendingClientCommand | null>(null);
  const settledReply = useRef<GoalControlReply | null>(null);
  // The projection that opened the confirmation: confirming stops the goal the user saw then.
  const [stopTarget, setStopTarget] = useState<GoalView | null>(null);

  useEffect(() => {
    if (!reply || reply === settledReply.current) return;
    settledReply.current = reply;
    const active: GoalScope = [...scope, view.id];
    const settlement = settleClientCommand(active, pending.current, reply.reply, {
      scope: active,
      revision: view.revision,
    });
    pending.current = settlement.pending;
    onSettled?.(settlement);
    if (settlement.readBack) onReadBack?.();
  }, [reply, scope, view.id, view.revision, onSettled, onReadBack]);

  const take = (op: GoalControlOp, target: GoalView) => {
    const marker = pending.current;
    const request = marker?.request;
    const intent: ClientCommandIntent =
      request &&
      request.goalId === target.id &&
      request.op === op &&
      request.expectedRevision === target.revision
        ? request
        : {
            goalId: target.id,
            commandId: newClientId(),
            expectedRevision: target.revision,
            op,
          };
    const plan = prepareClientCommand(scope, intent, marker);
    if (plan.action === "refresh") {
      pending.current = null;
      onReadBack?.();
      return;
    }
    pending.current = plan.pending;
    onCommand?.(plan.request);
  };

  const allowed = new Set<string>(view.allowedCommands);
  const canStop = view.phase !== "stopped" && allowed.has("stop");
  // A confirmation whose controls are gone is closed for good: it never returns with a later view.
  if (stopTarget !== null && !canStop) setStopTarget(null);

  const visible: readonly GoalControlOp[] =
    view.phase === "stopped" ? [] : OPS.filter((op) => allowed.has(op));
  if (visible.length === 0) return null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {visible.map((op) => (
          <Button
            key={op}
            type="button"
            variant={op === "stop" ? "destructive-secondary" : "outline"}
            onClick={() => {
              if (op === "stop") setStopTarget(view);
              else take(op, view);
            }}
          >
            {controlLabel(op)}
          </Button>
        ))}
      </div>
      {stopTarget ? (
        <ConfirmDialog
          onCancel={() => setStopTarget(null)}
          title={t`Stop ${stopTarget.title}?`}
          description={t`This stops only this goal. A stopped goal cannot be resumed.`}
          confirmLabel={t`Stop goal`}
          onConfirm={() => {
            const target = stopTarget;
            setStopTarget(null);
            take("stop", target);
          }}
        />
      ) : null}
    </>
  );
}
