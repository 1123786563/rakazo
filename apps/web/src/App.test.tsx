// @vitest-environment jsdom
import type { AuthCapabilities, GoalView } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";

interface SessionState {
  isPending: boolean;
  data: { user: { id: string } } | null;
  error: { status: number } | null;
}

const signedIn: SessionState = { isPending: false, data: { user: { id: "user-1" } }, error: null };
const capability = vi.hoisted(() => ({
  enabled: false,
  goalGet: vi.fn(),
  memoryList: vi.fn(),
  artifact: vi.fn(),
  subscribe: vi.fn(),
  boardLoaded: vi.fn(),
  screen: vi.fn(async () => ({ ok: true })),
  session: null as SessionState | null,
  authMounts: 0,
  fetchAuthCapabilities: vi.fn<() => Promise<AuthCapabilities>>(),
  syncCallIdentity: vi.fn(),
}));
vi.mock("./lib/bootstrap", () => ({
  getLabs: () => (capability.enabled ? ["board"] : []),
  subscribeLabs: () => () => {},
}));
vi.mock("./lib/auth/auth", () => ({
  authClient: {
    useSession: () => ({ ...(capability.session ?? signedIn), refetch: vi.fn() }),
  },
}));
vi.mock("./pages/auth/Auth", async () => {
  const { useEffect } = await import("react");
  return {
    AuthPage: ({ mode }: { mode: string }) => {
      useEffect(() => {
        capability.authMounts += 1;
      }, []);
      return <div>Auth {mode}</div>;
    },
  };
});
vi.mock("./lib/auth/auth-capabilities", () => ({
  fetchAuthCapabilities: capability.fetchAuthCapabilities,
}));
vi.mock("./lib/calls/call-session", () => ({ syncCallIdentity: capability.syncCallIdentity }));
vi.mock("./lib/preferences/remote-images-preference", () => ({
  remoteImagesPreference: { use: () => false },
}));
vi.mock("./lib/platform/performance", () => ({ markOnce: () => {}, markAfterPaint: () => {} }));
vi.mock("./lib/query/rpc", () => ({
  rpc: { analytics: { screen: capability.screen } },
  selectedSpaceId: () => null,
  subscribeSpaceSelection: () => () => {},
  createSpaceRpc: () => ({
    goals: { get: capability.goalGet },
    memory: { list: capability.memoryList },
    artifacts: { getById: capability.artifact },
    notifications: { subscribe: capability.subscribe },
  }),
}));
vi.mock("./components/billing/SubscriptionGate", () => ({
  SubscriptionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./pages/Shell", () => ({ ShellPage: () => <div>Shell</div> }));
vi.mock("./components/call/CallLayout", async () => {
  const { Outlet } = await import("react-router-dom");
  return { CallLayout: () => <Outlet /> };
});
vi.mock("./components/messages/markdown-link-prompt", () => ({
  MarkdownLinkPrompt: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./pages/space/Board", () => {
  capability.boardLoaded();
  return { BoardPage: () => <div>Board page</div> };
});
vi.mock("./pages/integrations/IntegrationSetup", () => ({ IntegrationSetupPage: () => null }));
vi.mock("./pages/integrations/McpOAuthCallback", () => ({
  McpOAuthCallbackPage: () => <div>MCP callback</div>,
}));

vi.mock("./pages/PageAppPage", () => ({
  default: ({ printOnly }: { printOnly: boolean }) => (printOnly ? "Print view" : "Page view"),
}));

import { App } from "./App";
import { queryClient, spaceQueries } from "./lib/query/query";

it.each([
  signedIn,
  { isPending: true, data: null, error: null },
  { isPending: false, data: null, error: null },
])(
  "closes the integration callback without loading the app or requiring a web session (%j)",
  async (session) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    window.history.replaceState(null, "", "/integrations/callback?status=success");
    capability.session = session;
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <App />
          </MemoryRouter>,
        ),
      );
      expect(close).toHaveBeenCalledOnce();
      expect(container.textContent).toBe("You can close this window.");
      expect(container.querySelector("[data-rakazo-app-state]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      close.mockRestore();
      capability.session = null;
      window.history.replaceState(null, "", "/");
      vi.unstubAllGlobals();
    }
  },
);

it("loads the board chunk only after bootstrap enables the route", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => (
    <MemoryRouter initialEntries={["/app/board"]}>
      <App />
    </MemoryRouter>
  );
  try {
    await act(async () => root.render(render()));
    expect(container.textContent).toBe("Shell");
    expect(capability.screen).toHaveBeenCalledExactlyOnceWith({ screen: "board", surface: "web" });
    expect(capability.boardLoaded).not.toHaveBeenCalled();
    capability.enabled = true;
    await act(async () => {
      root.render(render());
      await flush();
    });
    expect(capability.boardLoaded).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("Board page");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["hands a mobile sign-in back to the app", "mobile-session-1", "MCP callback"],
  ["sends a signed-out browser sign-in to sign in first", "session-1", "Auth in"],
])("on the MCP OAuth callback, %s", async (_name, state, text) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  capability.session = { isPending: false, data: null, error: null };
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[`/mcp/oauth/callback?code=code-1&state=${state}`]}>
          <App />
        </MemoryRouter>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toBe(text));
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["/?next=%2Fintegrations%2Fsetup", false, "/sign-in?next=%2Fintegrations%2Fsetup"],
  ["/redeem/example", false, "/sign-in?next=%2Fredeem%2Fexample"],
  ["/", true, "/sign-up"],
])(
  "routes a first visit to %s with registration open=%s",
  async (entry, registrationOpen, target) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    capability.session = { isPending: false, data: null, error: null };
    const lookup = deferred<AuthCapabilities>();
    capability.fetchAuthCapabilities.mockReturnValue(lookup.promise);
    const container = document.createElement("div");
    const root = createRoot(container);
    function CurrentUrl() {
      const { pathname, search } = useLocation();
      return <output>{pathname + search}</output>;
    }
    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={[entry]}>
            <CurrentUrl />
            <App />
          </MemoryRouter>,
        ),
      );
      expect(container.querySelector("output")?.textContent).toBe(entry);
      await act(async () =>
        lookup.resolve({
          sso: null,
          passwordAuth: true,
          passwordReset: false,
          resetUrl: null,
          registrationOpen,
        }),
      );
      expect(container.querySelector("output")?.textContent).toBe(target);
    } finally {
      await act(async () => root.unmount());
      capability.session = null;
      capability.fetchAuthCapabilities.mockReset();
      vi.unstubAllGlobals();
    }
  },
);

it("keeps the sign-in page mounted while a signed-out session refetches", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async (session: SessionState) => {
    capability.session = session;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/sign-in"]}>
          <App />
        </MemoryRouter>,
      );
      await flush();
    });
  };
  try {
    capability.authMounts = 0;
    await render({ isPending: false, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    // Better Auth refetches a null session when the tab regains focus.
    await render({ isPending: true, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    await render({ isPending: false, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    expect(capability.authMounts).toBe(1);
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["throw", "reject"])(
  "keeps screen reporting failures out of the app error boundary (%s)",
  async (mode) => {
    if (mode === "throw")
      capability.screen.mockImplementationOnce(() => {
        throw new Error("analytics unavailable");
      });
    else capability.screen.mockRejectedValueOnce(new Error("analytics unavailable"));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={["/app"]}>
            <App />
          </MemoryRouter>,
        ),
      );
      expect(container.textContent).toBe("Shell");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it("tells the call session who is signed in, without counting an unreachable lookup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async (session: SessionState) => {
    capability.session = session;
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/app"]}>
          <App />
        </MemoryRouter>,
      ),
    );
  };
  try {
    capability.syncCallIdentity.mockClear();
    await render(signedIn);
    expect(capability.syncCallIdentity).toHaveBeenLastCalledWith("user-1");
    await render({ isPending: false, data: null, error: { status: 503 } });
    expect(capability.syncCallIdentity).not.toHaveBeenCalledWith(null);
    await render({ isPending: false, data: { user: { id: "user-2" } }, error: null });
    expect(capability.syncCallIdentity).toHaveBeenLastCalledWith("user-2");
    await render({ isPending: false, data: null, error: null });
    expect(capability.syncCallIdentity).toHaveBeenLastCalledWith(null);
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["/page/sample/print/", "Print view"],
  ["/page/sample/PRINT", "Print view"],
  ["/page/print", "Page view"],
  ["/page/email", "Page view"],
  ["/page/sample/print/email/", "Print view"],
])("uses the matched page view for %s", async (entry, expected) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[entry]}>
          <App />
        </MemoryRouter>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toBe(expected));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("reads a desktop goal location under the signed-in identity and clears it on revocation", async () => {
  const goalId = "41d65634-4d33-40d6-882b-e658beac56ec";
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient();
  const changed = deferred<void>();
  const authorized = deferred<void>();
  const key = spaceQueries("user-1", null).goals.get.queryKey({ input: { goalId } });
  client.setQueryData([...key], { id: goalId, title: "Cached report", waiting: [] });
  capability.goalGet
    .mockImplementationOnce(async () => {
      await authorized.promise;
      return { id: goalId, title: "Delivery status", waiting: [], delivery: "confirmed" };
    })
    .mockRejectedValueOnce(new Error("not_found"));
  capability.subscribe.mockImplementation(async function* () {
    await changed.promise;
    yield { type: "goals" };
  });
  try {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/goals/${goalId}`]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(capability.goalGet).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(container.textContent).not.toContain("Cached report");
    expect(capability.goalGet.mock.calls[0]?.[0]).toEqual({ goalId });
    expect(capability.goalGet.mock.calls[0]?.[1]?.context).toMatchObject({
      expectedUserId: "user-1",
    });
    authorized.resolve();
    await vi.waitFor(() => expect(container.textContent).toContain("Delivery confirmed"));
    changed.resolve();
    await vi.waitFor(() => expect(container.textContent).not.toContain("Delivery status"));
    expect(capability.goalGet).toHaveBeenCalledTimes(2);
  } finally {
    root.unmount();
    client.clear();
  }
});

it("keeps only the new account's notes and goal after a disconnected renderer read returns", async () => {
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
  const container = document.createElement("div");
  const root = createRoot(container);
  const open = (path: string) =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter key={path} initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  const notes = (user: string) =>
    spaceQueries(user, null).memory.list.queryOptions({
      input: { scope: "member", botId: "shared-bot" },
      context: { expectedUserId: user },
    });
  const attachment = (user: string) =>
    spaceQueries(user, null).artifacts.getById.queryOptions({ input: { artifactId: file.id } });
  const oldKey = spaceQueries("user-1", null).goals.get.queryKey({ input: { goalId: a.id } });
  const newKey = spaceQueries("user-2", null).goals.get.queryKey({ input: { goalId: b.id } });
  const change = deferred();
  const held = deferred<GoalView>();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  capability.session = signedIn;
  const missing = Object.assign(new Error("not found"), { code: "NOT_FOUND", status: 404 });
  capability.artifact.mockReset().mockResolvedValueOnce(file).mockRejectedValueOnce(missing);
  capability.memoryList
    .mockReset()
    .mockResolvedValueOnce([{ content: a.title }])
    .mockResolvedValueOnce([{ content: b.title }]);
  capability.goalGet
    .mockReset()
    .mockResolvedValueOnce(a)
    .mockReturnValueOnce(held.promise)
    .mockRejectedValueOnce(missing)
    .mockResolvedValue(b);
  capability.subscribe
    .mockReset()
    .mockImplementationOnce(async function* () {
      await change.promise;
      yield { type: "goals" };
    })
    .mockImplementation(
      async (_, { signal }) =>
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => controller.close(), { once: true });
          },
        }),
    );
  try {
    open(`/goals/${a.id}`);
    await vi.waitFor(() => expect(container.textContent).toContain(a.title), { timeout: 10_000 });
    await queryClient.fetchQuery(notes("user-1"));
    await queryClient.fetchQuery(attachment("user-1"));
    expect(queryClient.getQueryData(attachment("user-1").queryKey)).toMatchObject(file);
    expect(queryClient.getQueryData(oldKey)).toMatchObject(a);
    expect(queryClient.getQueryData(notes("user-1").queryKey)).toEqual([{ content: a.title }]);
    change.resolve();
    await vi.waitFor(() => {
      expect(capability.goalGet).toHaveBeenCalledTimes(2);
      expect(capability.subscribe.mock.calls[0]![1].signal.aborted).toBe(true);
    });
    const oldRead = capability.goalGet.mock.calls[1]![1];
    expect(oldRead.context.expectedUserId).toBe("user-1");
    expect(oldRead.signal.aborted).toBe(false);
    visibility.mockReturnValue("hidden");
    window.dispatchEvent(new Event("visibilitychange"));

    // The switch lands on /app. Keep the same client alive across navigation.
    capability.session = { ...signedIn, data: { user: { id: "user-2" } } };
    open("/app");
    await vi.waitFor(() => {
      expect(container.textContent).toBe("Shell");
      expect(oldRead.signal.aborted).toBe(true);
      expect(queryClient.getQueryState(notes("user-1").queryKey)).toBeUndefined();
    });
    expect(queryClient.getQueryState(attachment("user-1").queryKey)).toBeUndefined();
    open(`/goals/${a.id}`);
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
    expect(capability.goalGet).toHaveBeenLastCalledWith(
      { goalId: a.id },
      expect.objectContaining({ context: expect.objectContaining({ expectedUserId: "user-2" }) }),
    );
    expect(container.textContent).not.toContain(a.title);
    open(`/goals/${b.id}`);
    await vi.waitFor(() => expect(container.textContent).toContain(b.title));
    await queryClient.fetchQuery(notes("user-2"));
    await expect(queryClient.fetchQuery(attachment("user-2"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const refreshed = { ...b, revision: "2", title: `${b.title} refreshed` };
    capability.goalGet.mockResolvedValue(refreshed);
    visibility.mockReturnValue("visible");
    window.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(container.textContent).toContain(refreshed.title));
    expect(capability.subscribe.mock.lastCall?.[1].context.expectedUserId).toBe("user-2");
    expect(capability.goalGet).toHaveBeenLastCalledWith(
      { goalId: b.id },
      expect.objectContaining({ context: expect.objectContaining({ expectedUserId: "user-2" }) }),
    );

    // The transport still delivers A's payload despite cancellation.
    held.resolve(late);
    await flush();
    expect(queryClient.getQueryState(oldKey)).toBeUndefined();
    const cached = queryClient.getQueriesData({});
    for (const marker of [a.title, file.contentBase64]) {
      expect(cached.filter((entry) => JSON.stringify(entry).includes(marker))).toHaveLength(0);
    }
    expect(queryClient.getQueryData(newKey)).toMatchObject(refreshed);
    expect(queryClient.getQueryData(notes("user-2").queryKey)).toEqual([{ content: b.title }]);
    expect(container.textContent).toContain(refreshed.title);
    expect(container.textContent).not.toContain(a.title);
  } finally {
    change.resolve();
    held.resolve(late);
    root.unmount();
    capability.session = null;
    queryClient.clear();
    visibility.mockRestore();
  }
});
