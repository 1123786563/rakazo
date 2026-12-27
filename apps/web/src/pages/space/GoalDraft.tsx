import { t } from "@lingui/core/macro";
import type { CreateGoalIntent, ListedBot } from "@rakazo/contracts";
import { summarizeCreateIntent } from "@rakazo/core/goal-create-summary";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  OptionSelect,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { spaceQueries } from "../../lib/query/query";
import { createSpaceRpc } from "../../lib/query/rpc";
import type { CreateGoalReply } from "./CreateGoal";
import { CreateGoal } from "./CreateGoal";

type Props = {
  userId: string;
  spaceId: string;
  bots: ListedBot[];
  onCreated: (goalId: string) => void;
};

export function GoalDraft({ bots, ...props }: Props) {
  const chats = bots.filter(
    (bot) => bot.conversationMode === "private" && bot.threadId && bot.name.trim(),
  );
  const [selected, setSelected] = useState<string | null>(null);
  const bot = chats.find((chat) => chat.id === selected);
  const id = useId();
  if (!chats.length) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setSelected(chats[0]!.id)}
      >{t`New goal`}</Button>
      {bot ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t`New goal`}</DialogTitle>
            </DialogHeader>
            <Label htmlFor={id}>{t`Private chat`}</Label>
            <OptionSelect
              id={id}
              value={bot.id}
              onValueChange={setSelected}
              options={chats.map((chat) => ({ value: chat.id, label: chat.name }))}
            />
            <PermittedDraft
              key={JSON.stringify([props.userId, props.spaceId, bot.id, bot.threadId])}
              {...props}
              bot={bot}
              onCreated={(goalId) => {
                setSelected(null);
                props.onCreated(goalId);
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function PermittedDraft({
  userId,
  spaceId,
  bot,
  onCreated,
}: Omit<Props, "bots"> & { bot: ListedBot }) {
  const queries = spaceQueries(userId, spaceId);
  const input = { botId: bot.id, threadId: bot.threadId };
  const context = { expectedUserId: userId };
  const permit = useQuery(
    queries.goals.draftPermit.queryOptions({
      input,
      context,
      gcTime: 0,
      retry: false,
      refetchOnMount: "always",
    }),
  );
  const sources = useQuery(
    queries.connections.list.queryOptions({
      context,
      enabled: !!permit.data,
      retry: false,
      refetchOnMount: "always",
    }),
  );
  if (permit.isError || (permit.data && sources.isError))
    return <p role="alert">{t`Could not load goal access. Reopen to try again.`}</p>;
  if (!permit.isFetchedAfterMount || (permit.data && !sources.isFetchedAfterMount))
    return <p role="status">{t`Loading…`}</p>;
  const grant = permit.data;
  const choices =
    sources.data?.filter(
      (item) =>
        item.status === "connected" &&
        item.displayName.trim() &&
        item.displayName.trim() !== item.id &&
        grant?.sources.includes(item.id),
    ) ?? [];
  if (!grant || !choices.length || Date.parse(grant.endsAt) <= Date.now())
    return <p>{t`No sources are authorized for this chat.`}</p>;
  const { version, ...grants } = grant;
  return (
    <DraftForm
      key={JSON.stringify([
        { ...grants, sources: [...grants.sources].sort() },
        choices.map(({ id }) => id).sort(),
      ])}
      names={Object.fromEntries(choices.map((c) => [c.id, c.displayName]))}
      grants={grants}
      permitVersion={version}
      onCreated={onCreated}
      {...input}
      submit={(draft, draftPermitVersion, signal) =>
        createSpaceRpc(spaceId, userId).goals.createPermittedDraft(
          { draft, draftPermitVersion },
          { signal },
        )
      }
    />
  );
}

function DraftForm({
  names,
  grants,
  permitVersion,
  onCreated,
  botId,
  threadId,
  submit,
}: {
  names: Record<string, string>;
  grants: Parameters<typeof summarizeCreateIntent>[1];
  onCreated: Props["onCreated"];
  botId: string;
  threadId: string;
  permitVersion: string;
  submit: (
    draft: CreateGoalIntent,
    draftPermitVersion: string,
    signal: AbortSignal,
  ) => Promise<{ id: string }>;
}) {
  const [instruction, setInstruction] = useState("");
  const [at, setAt] = useState("09:00");
  const [sources, setSources] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [reply, setReply] = useState<CreateGoalReply | null>(null);
  const [refused, setRefused] = useState(false);
  // A retry must match the original request even if the same grant gets a new version.
  const pendingPermit = useRef<{ commandId: string; version: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const created = useRef<string | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const summary = sources.length
    ? summarizeCreateIntent({ sources, capMicros: "0", audience: ["self"] }, grants)
    : null;
  async function create(draft: CreateGoalIntent) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      if (pendingPermit.current?.commandId !== draft.commandId) {
        pendingPermit.current = { commandId: draft.commandId, version: permitVersion };
      }
      const result = await submit(draft, pendingPermit.current.version, controller.signal);
      if (controller.signal.aborted) return;
      created.current = result.id;
      setReply({ kind: "receipt", commandId: draft.commandId });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        typeof error.status === "number" &&
        error.status >= 400 &&
        error.status < 500
      ) {
        setRefused(true);
        setConfirm(false);
      }
      setReply({ kind: "dropped" });
    } finally {
      request.current = null;
    }
  }
  return (
    <>
      <Label>
        {t`What should this goal do?`}
        <Input value={instruction} onChange={(e) => setInstruction(e.target.value)} />
      </Label>
      <Label>
        {t`Daily time (${zone})`}
        <Input type="time" value={at} onChange={(e) => setAt(e.target.value)} />
      </Label>
      <fieldset className="space-y-2">
        <legend>{t`Sources`}</legend>
        {Object.entries(names).map(([id, name]) => (
          <Label key={id}>
            <Checkbox
              checked={sources.includes(id)}
              onCheckedChange={(checked) =>
                setSources((current) =>
                  checked ? [...current, id] : current.filter((item) => item !== id),
                )
              }
            />
            {name}
          </Label>
        ))}
      </fieldset>
      {refused ? (
        <p role="alert">{t`Could not create this goal. Reopen to check access.`}</p>
      ) : null}
      <Button
        type="button"
        disabled={refused || !summary || !instruction.trim() || !at}
        onClick={() => setConfirm(true)}
      >{t`Review goal`}</Button>
      {summary ? (
        <CreateGoal
          open={confirm}
          draft={{ botId, threadId, instruction, schedule: { at, zone } }}
          capabilities={{ ...grants, protocol: 1 }}
          confirmation={summary.confirmation}
          names={names}
          reply={reply}
          onCreate={create}
          onCreated={() => {
            if (created.current) onCreated(created.current);
          }}
          onCancel={() => setConfirm(false)}
        />
      ) : null}
    </>
  );
}
