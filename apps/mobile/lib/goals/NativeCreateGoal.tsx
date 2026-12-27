import { useLingui } from "@lingui/react/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { RpcOutput } from "@rakazo/contracts";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings/settings-group";
import {
  captureApiRequestContext,
  currentApiBase,
  currentSpaceSelectionGeneration,
  rpc,
  selectedSpaceId,
} from "../api/api";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";
import { currentForeground, useAppForeground } from "../platform/app-foreground";
import { deviceTimeZone } from "../routines/routine";
import type { CreateGoalPending } from "./CreateGoal";
import { CreateGoal } from "./CreateGoal";

type Props = {
  botId: string;
  threadId: string;
  spaceId: string;
  onCancel: () => void;
  onCreated: (goalId: string) => void;
};

type Access = {
  permit: NonNullable<RpcOutput<"goals/draftPermit">>;
  labels: Map<string, string>;
  signal: AbortSignal;
};

export function NativeCreateGoal(props: Props) {
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const server = currentApiBase();
  const key = JSON.stringify([
    server,
    account,
    currentSpaceSelectionGeneration(),
    props.spaceId,
    props.botId,
    props.threadId,
  ]);
  return <PrivateDraft key={key} {...props} account={account} server={server} />;
}

function PrivateDraft({
  botId,
  threadId,
  spaceId,
  onCancel,
  onCreated,
  account,
  server,
}: Props & { account: number; server: string }) {
  const { t } = useLingui();
  const foreground = useAppForeground();
  const [access, setAccess] = useState<Access | null>();
  const [reload, setReload] = useState(0);
  const [instruction, setInstruction] = useState("");
  const [at, setAt] = useState("09:00");
  const [sources, setSources] = useState<string[]>([]);
  const pending = useRef<CreateGoalPending | null>(null);
  const edits = useLatestGate();
  function edited() {
    edits.invalidate();
    setFailed(false);
  }
  // Keep a confirmed write alive across foreground access checks for this private draft.
  const submission = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => submission.current?.abort(), []);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [generation] = useState(currentSpaceSelectionGeneration);
  const sameScope = () =>
    server === currentApiBase() &&
    account === currentSessionAccountGeneration() &&
    spaceId === selectedSpaceId() &&
    generation === currentSpaceSelectionGeneration();
  const live = () => sameScope() && currentForeground();

  useLayoutEffect(() => {
    if (!foreground || !live()) return;
    const controller = new AbortController();
    const { signal } = controller;
    function clearPending() {
      submission.current?.abort();
      pending.current = null;
      setCreated(null);
      setFailed(false);
    }
    async function read() {
      const requestContext = await captureApiRequestContext(spaceId);
      if (signal.aborted || !live()) return;
      const options = { requestContext, signal, skipSpaceAuthRecovery: true };
      const permit = await rpc("goals/draftPermit", { threadId, botId }, options);
      if (signal.aborted || !live()) return;
      if (!permit || Date.parse(permit.endsAt) <= Date.now()) {
        clearPending();
        return setAccess(null);
      }
      if (pending.current?.intent.sourceSelections.some((id) => !permit.sources.includes(id)))
        clearPending();
      const connections = await rpc("connections/list", {}, options);
      if (signal.aborted || !live()) return;
      const labels = new Map<string, string>();
      for (const { id, displayName, status } of connections) {
        if (
          permit.sources.includes(id) &&
          status === "connected" &&
          displayName.trim() &&
          displayName !== id
        )
          labels.set(id, displayName.trim());
      }
      if (Date.parse(permit.endsAt) <= Date.now()) {
        clearPending();
        return setAccess(null);
      }
      // A temporary connection error does not cancel an already submitted command.
      if (!labels.size || pending.current?.intent.sourceSelections.some((id) => !labels.has(id)))
        return setAccess(null);
      setSources((old) => old.filter((id) => labels.has(id)));
      setAccess({ permit, labels, signal });
    }
    setAccess(undefined);
    void read().catch(() => {
      // A failed read can be retried with the receipt still waiting for authorization.
      if (!signal.aborted) setAccess(null);
    });
    return () => controller.abort();
  }, [foreground, generation, spaceId, botId, threadId, reload]);

  useLayoutEffect(() => {
    if (!created || !pending.current || !foreground || !live()) return;
    if (!access || access.signal.aborted) return;
    if (Date.parse(access.permit.endsAt) <= Date.now()) return setReload((n) => n + 1);
    pending.current = null;
    setCreated(null);
    onCreated(created);
  }, [created, foreground, access, onCreated]);

  if (!foreground || !live()) return null;
  if (!access || access.signal.aborted)
    return (
      <SettingsGroup
        footer={access === null ? t`No authorized sources available in this chat.` : undefined}
      >
        {access === null ? (
          <SettingsRow title={t`Try again`} onPress={() => setReload((n) => n + 1)} />
        ) : (
          <SettingsRow title={t`Checking access…`} />
        )}
        <SettingsRow title={t`Cancel`} onPress={onCancel} />
      </SettingsGroup>
    );
  const { permit, labels, signal } = access;
  const zone = deviceTimeZone() ?? "UTC";
  const valid = instruction.trim() && sources.length && /^([01]\d|2[0-3]):[0-5]\d$/.test(at);
  async function submit() {
    if (submission.current || !valid) return;
    const latest = edits.begin();
    const allowed = () =>
      latest() && live() && !signal.aborted && Date.parse(permit.endsAt) > Date.now();
    if (!allowed()) return setReload((n) => n + 1);
    const controller = new AbortController();
    submission.current = controller;
    const currentSubmission = () => !controller.signal.aborted && latest() && sameScope();
    setSending(true);
    setFailed(false);
    let submitted: CreateGoalPending | undefined;
    try {
      const result = await CreateGoal(
        {
          botId,
          threadId,
          instruction,
          sources,
          capMicros: "0",
          audience: ["self"],
          schedule: { at, zone },
          confirm: ({ sources: checked, currency, endsAt }) =>
            new Promise<boolean>((resolve) => {
              const names = checked.map((id) => labels.get(id)).join(", ");
              const deadline = new Date(endsAt).toLocaleString();
              Alert.alert(
                t`Create private draft?`,
                t`${instruction}\nRead only: ${names}\nOnly you\n0 ${currency}\nDaily at ${at} (${zone})\nAccess ends ${deadline}`,
                [
                  { text: t`Cancel`, style: "cancel", onPress: () => resolve(false) },
                  { text: t`Create draft`, onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              );
            }),
        },
        () =>
          allowed() ? { account, scope: [server, String(account), spaceId], grants: permit } : null,
        { pending: pending.current },
      );
      if (!result?.draftPermitVersion || !allowed()) return;
      const requestContext = await captureApiRequestContext(spaceId);
      if (!allowed()) return;
      if (!result.replay) {
        const current = await rpc(
          "goals/draftPermit",
          { threadId, botId },
          { requestContext, signal, skipSpaceAuthRecovery: true },
        );
        if (!allowed()) return;
        if (!current || current.version !== result.draftPermitVersion) {
          setReload((n) => n + 1);
          return;
        }
      }
      pending.current = result;
      submitted = result;
      const goal = await rpc(
        "goals/createPermittedDraft",
        {
          draft: result.intent,
          draftPermitVersion: result.draftPermitVersion,
        },
        { requestContext, signal: controller.signal, skipSpaceAuthRecovery: true },
      );
      if (!currentSubmission()) return;
      setInstruction("");
      setSources([]);
      setCreated(goal.id);
    } catch (error) {
      if (!currentSubmission() || (!submitted && signal.aborted)) return;
      if (
        submitted &&
        pending.current === submitted &&
        error instanceof Error &&
        "status" in error &&
        error.status === 404 &&
        "code" in error &&
        error.code === "NOT_FOUND"
      ) {
        pending.current = null;
        setReload((n) => n + 1);
        return;
      }
      setFailed(true);
    } finally {
      submission.current = null;
      setSending(false);
    }
  }
  return (
    <SettingsGroup
      label={t`Private goal draft`}
      footer={failed ? t`Couldn’t confirm creation. Retry with the same details.` : undefined}
    >
      <SettingsInputRow
        accessibilityLabel={t`Goal`}
        placeholder={t`What should I watch?`}
        editable={!sending}
        value={instruction}
        onChangeText={(value) => {
          edited();
          setInstruction(value);
        }}
      />
      <SettingsInputRow
        accessibilityLabel={t`Daily time in ${zone} (HH:mm)`}
        placeholder={t`Daily time (HH:mm)`}
        editable={!sending}
        value={at}
        onChangeText={(value) => {
          edited();
          setAt(value);
        }}
      />
      {[...labels].map(([id, name]) => (
        <SettingsSwitch
          key={id}
          label={name}
          value={sources.includes(id)}
          disabled={sending}
          onChange={(checked) => {
            edited();
            setSources((old) => (checked ? [...old, id] : old.filter((item) => item !== id)));
          }}
        />
      ))}
      <SettingsRow
        title={failed ? t`Retry` : t`Review draft`}
        onPress={submit}
        dimmed={sending || !valid}
        disabled={sending || !valid}
      />
      <SettingsRow title={t`Cancel`} disabled={sending} onPress={onCancel} />
    </SettingsGroup>
  );
}
