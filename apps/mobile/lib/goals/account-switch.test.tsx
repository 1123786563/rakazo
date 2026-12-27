// @vitest-environment jsdom

import type { GoalView } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { currentApiBase, selectedSpaceId } from "../api/api";
import { selectSpace, switchAccount } from "../api/api-server";
import { jsonResponse, rpcErrorResponse } from "../api/api-test-helpers";
import { noteSessionAccount, saveServerSession } from "../api/server-sessions";
import {
  currentSessionGeneration,
  loadSessionToken,
  registerSessionDiskCache,
  saveSessionToken,
} from "../api/session";
import { artifactContentRead } from "../artifacts/artifact-detail-read";
import { clearQueries, queryClient, rpcQuery } from "../query/query";
import { AuthorizedGoalSheet, GoalActivity } from "./GoalList";

vi.mock("../api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../settings/ai-consent", () => ({
  promptAiConsent: vi.fn(),
  promptPageRevisionConsent: vi.fn(),
}));
vi.mock("../notifications/watch-chat", () => ({ invalidateWatchChat: vi.fn() }));
vi.mock("../notifications/live-notifications", () => ({
  resumeLiveNotifications: vi.fn(async () => undefined),
  stopLiveNotifications: vi.fn(async () => undefined),
}));
vi.mock("../native/native", () => ({ useMobileTokens: () => ({ background: "white" }) }));
vi.mock("../layout/side-insets", () => ({ useSheetPadding: () => ({}) }));
vi.mock("../../components/native/sheet-bar", () => ({
  SheetBar: () => null,
  SheetBarClose: () => null,
}));
vi.mock("../../components/native/native-action-button", () => ({ NativeActionButton: () => null }));
vi.mock("./NativeCreateGoal", () => ({ NativeCreateGoal: () => null }));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => children,
  SettingsRow: ({ title, onPress }: { title: string; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {title}
    </button>
  ),
}));

it.each(["before", "after"] as const)(
  "drops the previous account’s data when a late reply arrives %s foreground refresh",
  async (arrival) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const a: GoalView = {
      id: "41d65634-4d33-40d6-882b-e658beac56ec",
      revision: "1",
      title: "synthetic-q3",
      phase: "running",
      lastProgress: null,
      upcoming: null,
      waiting: [],
      latestResult: null,
      delivery: null,
      budget: { unit: "micros", cap: "0", held: "0", spent: "0", unknownCalls: 0 },
      allowedCommands: ["stop"],
    };
    const b = { ...a, id: "8d2687a1-ecaa-4d8d-a807-152aacd882e7", title: "synthetic-b-control" };
    const late = { ...a, title: `${a.title} late`, revision: "3" };
    const file = { id: "old-file", name: a.title, contentBase64: btoa(a.title) };
    const updated = { ...b, revision: "2", title: `${b.title} refreshed` };
    const page = (goal: GoalView) => jsonResponse({ json: { items: [goal], nextCursor: null } });
    const held = deferred<Response>();
    const lists = vi
      .fn()
      .mockResolvedValueOnce(page(a))
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(page(b))
      .mockResolvedValueOnce(page(updated));
    const details = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ json: { ...a, title: `${a.title} detail` } }))
      .mockResolvedValueOnce(rpcErrorResponse(404, "NOT_FOUND", "Not found"));
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const frame = new TextEncoder().encode('data: {"json":{"type":"goals"}}\n\n');
    const requests: {
      path: string;
      auth: string | null;
      space: string | null;
      signal?: AbortSignal | null;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === "/rpc/notifications/unregisterPush") return jsonResponse({});
        const headers = new Headers(init?.headers);
        const auth = headers.get("authorization");
        requests.push({
          path,
          auth,
          space: headers.get("x-rakazo-space-id"),
          signal: init?.signal,
        });
        if (path === "/rpc/notifications/subscribe") {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streams.push(controller);
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        if (path === "/rpc/goals/list") return lists();
        if (path === "/rpc/goals/get") return details(JSON.parse(String(init?.body)).json);
        if (path === "/rpc/memory/list")
          return jsonResponse({
            json: [{ content: auth === "Bearer fake-a" ? a.title : b.title }],
          });
        if (path === "/rpc/artifacts/getById" && auth === "Bearer fake-a")
          return jsonResponse({ json: file });
        return rpcErrorResponse(404, "NOT_FOUND", "Not found");
      }),
    );
    const notes = () => rpcQuery("memory/list", { scope: "member", botId: "shared-bot" });
    const server = { apiBase: currentApiBase(), headers: {} };
    // Same registration as the Expo root layout. Only the session change may clear these reads.
    registerSessionDiskCache(clearQueries);
    try {
      await saveSessionToken("fake-a");
      noteSessionAccount(currentSessionGeneration(), server.apiBase, {
        userId: "a",
        email: "a@example.test",
      });
      expect(await selectSpace("shared")).toBe(true);
      expect(
        await saveServerSession(
          server.apiBase,
          server.headers,
          { token: "fake-b", spaceId: "shared", organizationSpaces: {} },
          { userId: "b", email: "b@example.test" },
        ),
      ).toBe(true);
      const oldNotes = notes();
      const oldFile = artifactContentRead(file.id);
      await queryClient.fetchQuery(oldNotes);
      await queryClient.fetchQuery(oldFile);
      expect(queryClient.getQueryData(oldNotes.queryKey)).toEqual([{ content: a.title }]);
      expect(queryClient.getQueryData(oldFile.queryKey)).toMatchObject(file);
      const show = (link?: string) =>
        root.render(
          <>
            <GoalActivity enabled />
            {link && <AuthorizedGoalSheet goalId={link} spaceId="shared" close={vi.fn()} />}
          </>,
        );
      await act(async () => show());
      await act(flush);
      expect(host.textContent).toContain(a.title);
      await act(async () => host.querySelector("button")!.click());
      expect(document.body.textContent).toContain(`${a.title} detail`);

      await act(async () => {
        streams[0]!.enqueue(frame);
        await flush();
      });
      expect(lists).toHaveBeenCalledTimes(2);
      const old = requests.filter(({ path }) => path === "/rpc/goals/list")[1]!;
      expect(old.auth).toBe("Bearer fake-a");
      expect(old.signal?.aborted).toBe(false);
      visibility.mockReturnValue("hidden");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(
        requests.find(({ path }) => path === "/rpc/notifications/subscribe")?.signal?.aborted,
      ).toBe(true);
      expect(document.body.textContent).not.toContain(a.title);
      expect(old.signal?.aborted).toBe(false);

      const beforeSwitch = requests.length;
      await act(async () => {
        expect(await switchAccount(server, "b")).toMatchObject({ ok: true });
      });
      expect(await loadSessionToken()).toBe("fake-b");
      expect(selectedSpaceId()).toBe("shared");
      expect(requests).toHaveLength(beforeSwitch);
      expect(old.signal?.aborted).toBe(true);
      expect(queryClient.getQueriesData({})).toHaveLength(0);
      async function releaseOldReply() {
        const response = page(late);
        await act(async () => {
          held.resolve(response);
          await flush();
        });
        expect(response.bodyUsed).toBe(true);
      }
      if (arrival === "before") {
        await releaseOldReply();
        expect(queryClient.getQueriesData({})).toHaveLength(0);
      }
      visibility.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(flush);
      expect(host.textContent).toContain(b.title);
      expect(streams).toHaveLength(2);
      await act(async () => {
        streams[1]!.enqueue(frame);
        await flush();
      });
      expect(host.textContent).toContain(updated.title);
      await act(async () => show(a.id));
      await act(flush);
      expect(details.mock.calls).toEqual([[{ goalId: a.id }], [{ goalId: a.id }]]);
      expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
      expect(document.body.textContent).not.toContain(a.title);
      const currentNotes = notes();
      await queryClient.fetchQuery(currentNotes);
      await expect(queryClient.fetchQuery(artifactContentRead(file.id))).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });

      if (arrival === "after") await releaseOldReply();
      expect(lists).toHaveBeenCalledTimes(4);
      for (const request of requests.slice(beforeSwitch)) {
        expect(request).toMatchObject({ auth: "Bearer fake-b", space: "shared" });
      }
      expect(queryClient.getQueryState(oldNotes.queryKey)).toBeUndefined();
      expect(queryClient.getQueryState(oldFile.queryKey)).toBeUndefined();
      const cached = queryClient.getQueriesData({});
      for (const marker of [a.title, file.contentBase64]) {
        expect(cached.filter((entry) => JSON.stringify(entry).includes(marker))).toHaveLength(0);
      }
      expect(queryClient.getQueryData(currentNotes.queryKey)).toEqual([{ content: b.title }]);
      expect(document.body.textContent).not.toContain(a.title);
      expect(document.body.textContent).toContain(updated.title);
    } finally {
      held.resolve(page(a));
      await act(async () => root.unmount());
      host.remove();
      queryClient.clear();
      visibility.mockRestore();
    }
  },
);
