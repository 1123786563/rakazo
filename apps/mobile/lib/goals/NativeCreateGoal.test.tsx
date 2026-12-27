// @vitest-environment jsdom

import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NativeCreateGoal } from "./NativeCreateGoal";

const env = vi.hoisted(() => ({
  account: 1,
  foreground: true,
  version: "1",
  revoked: false,
  rpc: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("../api/api", () => ({
  rpc: env.rpc,
  selectedSpaceId: () => "space",
  currentApiBase: () => "server",
  captureApiRequestContext: async () => ({}),
  currentSpaceSelectionGeneration: () => 1,
}));
vi.mock("../api/session", () => ({
  currentSessionAccountGeneration: () => env.account,
  subscribeSessionGeneration: () => () => {},
}));
vi.mock("../platform/app-foreground", () => ({
  currentForeground: () => env.foreground,
  useAppForeground: () => env.foreground,
}));
vi.mock("../routines/routine", () => ({ deviceTimeZone: () => "UTC" }));
vi.mock("../../components/settings/settings-group", async () => {
  const { createElement: el } = await import("react");
  return {
    SettingsGroup: ({ children }: { children: ReactNode }) => children,
    SettingsRow: ({
      title,
      onPress,
      disabled,
    }: {
      title: string;
      onPress: () => void;
      disabled: boolean;
    }) => el("button", { disabled, onClick: onPress }, title),
    SettingsInputRow: ({ onChangeText }: { onChangeText: (value: string) => void }) =>
      el("input", { onInput: () => onChangeText("Check the calendar") }),
    SettingsSwitch: ({
      label,
      onChange,
      value,
    }: {
      label: string;
      value: boolean;
      onChange: (value: boolean) => void;
    }) => el("button", { onClick: () => onChange(!value) }, label),
  };
});
const created = vi.fn();
const send = vi.fn();
let root: Root;
let host: HTMLDivElement;
async function render() {
  await act(async () =>
    root.render(
      createElement(NativeCreateGoal, {
        botId: "bot",
        threadId: "chat",
        spaceId: "space",
        onCreated: created,
        onCancel: vi.fn(),
      }),
    ),
  );
}
function click(name: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!button) throw new Error(host.innerHTML);
  button.click();
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  send.mockReset();
  vi.spyOn(Alert, "alert").mockImplementation(env.alert);
  env.version = "1";
  env.revoked = false;
  env.account = 1;
  env.foreground = true;
  env.rpc.mockImplementation(async (path: string, input: unknown) => {
    if (path === "goals/draftPermit")
      return env.revoked
        ? null
        : {
            version: env.version,
            sources: ["c1", "c2", "c3"],
            capMicros: "0",
            currency: "USD",
            endsAt: "2099-01-01T00:00:00Z",
          };
    if (path === "connections/list")
      return ["Mail", "Calendar", "Tasks", "Unshared"].map((displayName, i) => ({
        displayName,
        id: `c${i + 1}`,
        status: "connected",
      }));
    if (path === "goals/createPermittedDraft") return send(input);
    throw new Error(path);
  });
  host = document.createElement("div");
  root = createRoot(host);
  await render();
  expect(host.textContent).not.toContain("Unshared");
  act(() => {
    host.querySelector("input")?.dispatchEvent(new Event("input", { bubbles: true }));
    for (const label of ["Mail", "Calendar", "Tasks"]) click(label);
  });
  await act(async () => click("Review draft"));
  expect(env.alert).toHaveBeenCalledTimes(1);
});
afterEach(() => {
  vi.mocked(Alert.alert).mockRestore();
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each(["1", "2"])(
  "replays a lost receipt after foregrounding with permit version %s",
  async (version) => {
    send.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce({ id: "private-goal" });
    expect(env.alert.mock.calls[0]?.[1]).toContain("Mail, Calendar, Tasks");
    await act(async () => env.alert.mock.calls[0]?.[2][1].onPress());
    env.foreground = false;
    await render();
    env.foreground = true;
    env.version = version;
    await render();
    await act(async () => click("Retry"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toEqual(send.mock.calls[1]?.[0]);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      draftPermitVersion: "1",
      draft: {
        threadId: "chat",
        botId: "bot",
        sourceSelections: ["c1", "c2", "c3"],
        budgetSelection: { capMicros: "0" },
      },
    });
    expect(env.alert).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledWith("private-goal");
  },
);

it.each(["account", "permit", "cancel", "sources"])(
  "does not send after %s changes the confirmation",
  async (change) => {
    if (change === "sources") act(() => click("Mail"));
    if (change === "account") env.account++;
    if (change === "permit") env.version = "2";
    await act(async () => env.alert.mock.calls[0]?.[2][change === "cancel" ? 0 : 1].onPress());
    expect(send).not.toHaveBeenCalled();
    expect(created).not.toHaveBeenCalled();
  },
);

it("does not open a late background receipt in another account", async () => {
  const receipt = deferred<{ id: string }>();
  send.mockReturnValueOnce(receipt.promise);
  await act(async () => env.alert.mock.calls[0]?.[2][1].onPress());
  expect(send).toHaveBeenCalledOnce();
  env.foreground = false;
  await render();
  const createCall = env.rpc.mock.calls.find(([path]) => path === "goals/createPermittedDraft");
  expect(createCall?.[2]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(createCall?.[2].signal.aborted).toBe(true);
  await act(async () => receipt.resolve({ id: "private-goal" }));
  expect(created).not.toHaveBeenCalled();
  env.account++;
  env.foreground = true;
  await render();
  expect(created).not.toHaveBeenCalled();
});

it.each(["revocation", "account"])("blocks retry after %s", async (change) => {
  send.mockRejectedValueOnce(new Error("lost"));
  await act(async () => env.alert.mock.calls[0]?.[2][1].onPress());
  env.foreground = false;
  await render();
  if (change === "revocation") env.revoked = true;
  else env.account++;
  env.foreground = true;
  await render();
  expect(
    [...host.querySelectorAll("button")].some((button) => button.textContent === "Retry"),
  ).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["1", "2"])(
  "asks for fresh confirmation when the server refuses a retry after reading version %s",
  async (version) => {
    const reply = deferred<{ id: string }>();
    send
      .mockRejectedValueOnce(new Error("lost"))
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce({ id: "fresh-goal" });
    await act(async () => env.alert.mock.calls[0]?.[2][1].onPress());
    env.foreground = false;
    await render();
    env.version = version;
    env.foreground = true;
    await render();
    await act(async () => {
      click("Retry");
      click("Retry");
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toEqual(send.mock.calls[0]?.[0]);
    env.version = "3";
    await act(async () =>
      reply.reject(Object.assign(new Error("Not found"), { status: 404, code: "NOT_FOUND" })),
    );
    await act(async () => click("Review draft"));
    expect(env.alert).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => env.alert.mock.calls[1]?.[2][1].onPress());
    expect(send).toHaveBeenCalledTimes(3);
    const fresh = send.mock.calls[2]![0];
    expect(fresh.draftPermitVersion).toBe("3");
    expect(fresh.draft.commandId).not.toBe(send.mock.calls[0]![0].draft.commandId);
    expect(created).toHaveBeenCalledWith("fresh-goal");
  },
);

it("keeps the same request when a proxy returns a bare 404 on replay", async () => {
  send
    .mockRejectedValueOnce(new Error("lost"))
    .mockRejectedValueOnce(Object.assign(new Error("No route"), { status: 404 }))
    .mockResolvedValueOnce({ id: "original-goal" });
  await act(async () => env.alert.mock.calls[0]?.[2][1].onPress());
  env.foreground = false;
  await render();
  env.version = "2";
  env.foreground = true;
  await render();
  await act(async () => click("Retry"));
  await act(async () => click("Retry"));
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls[2]?.[0]).toEqual(send.mock.calls[0]?.[0]);
  expect(env.alert).toHaveBeenCalledTimes(1);
  expect(created).toHaveBeenCalledWith("original-goal");
});
