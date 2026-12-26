import { flush } from "@rakazo/core/test-async";
import { getLogger } from "@rakazo/logging";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoalLocation } from "./deep-link.js";
import {
  extractDeepLinkFromArgv,
  extractMcpOAuthLinkFromArgv,
  extractSsoLinkFromArgv,
  navigateWindowToDeepLink,
  parseDeepLink,
  parseMcpOAuthLink,
  parseSsoLink,
  resolveDeepLinkTarget,
} from "./deep-link.js";

describe("parseDeepLink", () => {
  it("parses valid rakazo://app/<botId> links with optional query and hash", () => {
    expect(parseDeepLink("rakazo://app/c000000000000000000000001")).toEqual({
      botId: "c000000000000000000000001",
      search: "",
      hash: "",
    });
    expect(parseDeepLink("rakazo://app/bot_1-Alpha?m=msg_42&routine=r1#bottom")).toEqual({
      botId: "bot_1-Alpha",
      search: "?m=msg_42&routine=r1",
      hash: "#bottom",
    });
    expect(parseDeepLink("RAKAZO://APP/BotCase123")).toEqual({
      botId: "BotCase123",
      search: "",
      hash: "",
    });
  });

  it.each([
    ["empty string", ""],
    ["non-rakazo scheme", "https://example.com/app/bot-1"],
    ["javascript scheme", "javascript:alert(1)"],
    ["opaque rakazo without slashes", "rakazo:app/bot-1"],
    ["unknown host billing", "rakazo://billing"],
    ["unknown host sign-in", "rakazo://sign-in"],
    ["unknown host mcp-oauth", "rakazo://mcp-oauth?code=123"],
    ["arbitrary origin host", "rakazo://evil.example/app/bot-1"],
    ["missing bot id", "rakazo://app"],
    ["empty bot id", "rakazo://app/"],
    ["trailing slash", "rakazo://app/bot-1/"],
    ["extra path segments", "rakazo://app/bot-1/settings"],
    ["protocol-relative path", "rakazo://app//evil.example"],
    ["dot traversal", "rakazo://app/.."],
    ["nested dot traversal", "rakazo://app/bot-1/../billing"],
    ["encoded traversal", "rakazo://app/..%2Fbilling"],
    ["encoded slash", "rakazo://app/bot%2Fother"],
    ["backslash in path", "rakazo://app/bot\\other"],
    ["embedded credentials", "rakazo://user:pass@app/bot-1"],
    ["embedded user only", "rakazo://user@app/bot-1"],
    ["explicit port", "rakazo://app:8443/bot-1"],
    ["reserved route board", "rakazo://app/board"],
    ["reserved route artifacts", "rakazo://app/artifacts"],
    ["reserved route group prefix", "rakazo://app/g"],
    ["reserved route nav link prefix", "rakazo://app/x"],
    ["reserved route case-insensitive", "rakazo://app/BOARD"],
    ["control char newline", "rakazo://app/bot-1\n"],
    ["control char null", "rakazo://app/bot-1\u0000"],
    ["leading whitespace", " rakazo://app/bot-1"],
    ["embedded space", "rakazo://app/bot 1"],
    ["overlong bot id", `rakazo://app/${"a".repeat(201)}`],
  ])("rejects %s", (_label, input) => {
    expect(parseDeepLink(input)).toBeNull();
  });
});

describe("extractDeepLinkFromArgv", () => {
  it("picks the last valid deep link and ignores invalid rakazo links or flags", () => {
    expect(
      extractDeepLinkFromArgv([
        "/usr/bin/rakazo",
        "rakazo://app/bot-first",
        "rakazo://billing",
        "--flag=rakazo://app/ignored",
        "rakazo://app/bot-second",
      ]),
    ).toEqual({
      botId: "bot-second",
      search: "",
      hash: "",
    });
  });

  it("returns null when no valid deep link is present", () => {
    expect(
      extractDeepLinkFromArgv(["Rakazo.exe", "--headless", "rakazo://billing", "https://x.test"]),
    ).toBeNull();
  });
});

describe("parseSsoLink", () => {
  it("reads the attempt, the page to open, the provider's refusal and the one-time code", () => {
    expect(
      parseSsoLink(
        "rakazo://sso?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example%2Fapp&code=code_1",
      ),
    ).toEqual({
      nonce: "6f1c",
      returnTo: "https://rakazo.example/app",
      error: null,
      code: "code_1",
    });
    expect(
      parseSsoLink(
        "RAKAZO://SSO?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example%2Fsign-in&error=access_denied",
      ),
    ).toEqual({
      nonce: "6f1c",
      returnTo: "https://rakazo.example/sign-in",
      error: "access_denied",
      code: null,
    });
    // A code the server would not have issued is dropped, so the page lands without a session.
    expect(
      parseSsoLink(
        "rakazo://sso?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example&code=has%20spaces",
      ),
    ).toMatchObject({ code: null });
  });

  it.each([
    ["empty string", ""],
    ["a bot deep link", "rakazo://app/bot-1"],
    ["no nonce", "rakazo://sso?returnTo=https%3A%2F%2Frakazo.example"],
    ["no page to open", "rakazo://sso?nonce=6f1c"],
    [
      "a nonce with other characters",
      "rakazo://sso?nonce=6f%2Fc&returnTo=https%3A%2F%2Frakazo.example",
    ],
    ["two slashes", "rakazo://sso//?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"],
    ["a path under sso", "rakazo://sso/done?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"],
    ["a port", "rakazo://sso:8443?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"],
    ["credentials", "rakazo://u:p@sso?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"],
    ["leading whitespace", " rakazo://sso?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"],
  ])("rejects %s", (_label, input) => {
    expect(parseSsoLink(input)).toBeNull();
  });

  it("is not a bot deep link", () => {
    expect(
      parseDeepLink("rakazo://sso?nonce=6f1c&returnTo=https%3A%2F%2Frakazo.example"),
    ).toBeNull();
  });
});

describe("extractSsoLinkFromArgv", () => {
  it("picks the last valid sign-in return and ignores flags and bot links", () => {
    expect(
      extractSsoLinkFromArgv([
        "Rakazo.exe",
        "--flag=rakazo://sso?nonce=ignored&returnTo=https%3A%2F%2Frakazo.example",
        "rakazo://app/bot-1",
        "rakazo://sso?nonce=first&returnTo=https%3A%2F%2Frakazo.example",
        "rakazo://sso?nonce=&returnTo=https%3A%2F%2Frakazo.example",
      ]),
    ).toEqual({
      nonce: "first",
      returnTo: "https://rakazo.example",
      error: null,
      code: null,
    });
    expect(extractSsoLinkFromArgv(["Rakazo.exe", "rakazo://app/bot-1"])).toBeNull();
  });
});

describe("resolveDeepLinkTarget", () => {
  it("resolves against the configured server origin and never lets the link pick an origin", () => {
    const link = parseDeepLink("rakazo://app/bot-123?m=msg-9#top");
    expect(link).not.toBeNull();
    expect(resolveDeepLinkTarget(link!, "https://rakazo.example:8443/some/old/path")).toBe(
      "https://rakazo.example:8443/app/bot-123?m=msg-9#top",
    );
    expect(resolveDeepLinkTarget(link!, "http://127.0.0.1:45173")).toBe(
      "http://127.0.0.1:45173/app/bot-123?m=msg-9#top",
    );
  });

  it("returns null when no valid http(s) target server is configured", () => {
    const link = parseDeepLink("rakazo://app/bot-123")!;
    expect(resolveDeepLinkTarget(link, null)).toBeNull();
    expect(resolveDeepLinkTarget(link, "")).toBeNull();
    expect(resolveDeepLinkTarget(link, "not-a-url")).toBeNull();
    expect(resolveDeepLinkTarget(link, "file:///tmp/index.html")).toBeNull();
    expect(resolveDeepLinkTarget(link, "data:text/html,hi")).toBeNull();
  });
});

describe("navigateWindowToDeepLink", () => {
  function fakeWindow(currentUrl = "https://rakazo.example/app/other") {
    const loadURL = vi.fn(() => Promise.resolve());
    return {
      isDestroyed: vi.fn(() => false),
      webContents: {
        getURL: vi.fn(() => currentUrl),
        isLoadingMainFrame: vi.fn(() => false),
        loadURL,
      },
    } as unknown as BrowserWindow & {
      webContents: {
        isLoadingMainFrame: ReturnType<typeof vi.fn>;
        loadURL: ReturnType<typeof vi.fn>;
      };
    };
  }

  it("loads the resolved in-app URL on the existing window", () => {
    const win = fakeWindow("https://rakazo.example/app/other");
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://rakazo.example")).toBe(true);
    expect(win.webContents.loadURL).toHaveBeenCalledWith("https://rakazo.example/app/bot-42");
  });

  it("skips reloading when the window is already on the exact target URL", () => {
    const win = fakeWindow("https://rakazo.example/app/bot-42");
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://rakazo.example")).toBe(true);
    expect(win.webContents.loadURL).not.toHaveBeenCalled();
  });

  it("loads the latest target when a navigation is already in progress", () => {
    const win = fakeWindow("https://rakazo.example/app/bot-42");
    win.webContents.isLoadingMainFrame.mockReturnValue(true);
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://rakazo.example")).toBe(true);
    expect(win.webContents.loadURL).toHaveBeenCalledWith("https://rakazo.example/app/bot-42");
  });

  it("returns false when the window is destroyed or no target server is set", () => {
    const destroyed = fakeWindow();
    (destroyed.isDestroyed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(destroyed, link, "https://rakazo.example")).toBe(false);
    expect(destroyed.webContents.loadURL).not.toHaveBeenCalled();

    const alive = fakeWindow();
    expect(navigateWindowToDeepLink(alive, link, null)).toBe(false);
    expect(alive.webContents.loadURL).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ignores ERR_ABORTED navigation aborts without logging a warning", async () => {
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const win = fakeWindow();
    const aborted = Object.assign(new Error("ERR_ABORTED"), { code: "ERR_ABORTED", errno: -3 });
    win.webContents.loadURL.mockRejectedValueOnce(aborted);
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://rakazo.example")).toBe(true);
    await flush();
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs unexpected load failures through bestEffort", async () => {
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const win = fakeWindow();
    const failure = new Error("ERR_CONNECTION_REFUSED");
    win.webContents.loadURL.mockRejectedValueOnce(failure);
    const link = parseDeepLink("rakazo://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://rakazo.example")).toBe(true);
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith("best effort failed: navigate to desktop deep link", {
        error: failure,
      });
    });
  });
});

describe("parseMcpOAuthLink", () => {
  it("parses desktop MCP OAuth codes and refusals", () => {
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=desktop-1&code=abc")).toEqual({
      state: "desktop-1",
      code: "abc",
    });
    expect(parseMcpOAuthLink("rakazo://mcp-oauth/?state=desktop-1&code=abc")).toEqual({
      state: "desktop-1",
      code: "abc",
    });
    expect(parseMcpOAuthLink("RAKAZO://MCP-OAUTH?state=desktop-1&error=access_denied")).toEqual({
      state: "desktop-1",
      code: null,
    });
    expect(
      extractMcpOAuthLinkFromArgv(["Rakazo", "rakazo://mcp-oauth?state=desktop-2&code=xyz"]),
    ).toEqual({
      state: "desktop-2",
      code: "xyz",
    });
  });

  it("rejects non-desktop states, duplicate parameters, and malformed links", () => {
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=mobile-1&code=abc")).toBeNull();
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=desktop-1&code=a&code=b")).toBeNull();
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=desktop-1&code=a&error=denied")).toBeNull();
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=desktop-1")).toBeNull();
    expect(parseMcpOAuthLink("rakazo://mcp-oauth?state=desktop-1&code=abc\n")).toBeNull();
  });
});

describe("parseDeepLink(input, trustedOrigin)", () => {
  const ORIGIN = "https://fixture.invalid";
  const GOAL_ID = "41d65634-4d33-40d6-882b-e658beac56ec";
  const GOAL_LINK = `${ORIGIN}/goals/${GOAL_ID}`;

  function parseGoalLocation(input: string, trustedOrigin: string): GoalLocation | null {
    return parseDeepLink(input, trustedOrigin);
  }

  it("locates a goal on the trusted server and returns only its id, origin and path", () => {
    const location: GoalLocation | null = parseDeepLink(
      "https://fixture.invalid/goals/41d65634-4d33-40d6-882b-e658beac56ec",
      "https://fixture.invalid",
    );
    expect(location).toEqual({
      goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
      origin: "https://fixture.invalid",
      path: "/goals/41d65634-4d33-40d6-882b-e658beac56ec",
    });
  });

  it("locates a goal on a local server that listens on a port", () => {
    expect(
      parseGoalLocation(
        "http://127.0.0.1:45173/goals/41d65634-4d33-40d6-882b-e658beac56ec",
        "http://127.0.0.1:45173",
      ),
    ).toEqual({
      goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
      origin: "http://127.0.0.1:45173",
      path: "/goals/41d65634-4d33-40d6-882b-e658beac56ec",
    });
  });

  it("normalizes a trusted origin written with a trailing slash", () => {
    expect(parseGoalLocation(GOAL_LINK, `${ORIGIN}/`)).toEqual({
      goalId: GOAL_ID,
      origin: ORIGIN,
      path: `/goals/${GOAL_ID}`,
    });
  });

  it("accepts an uppercase hexadecimal goal id and returns it as given", () => {
    expect(
      parseGoalLocation(
        "https://fixture.invalid/goals/41D65634-4D33-40D6-882B-E658BEAC56EC",
        "https://fixture.invalid",
      ),
    ).toEqual({
      goalId: "41D65634-4D33-40D6-882B-E658BEAC56EC",
      origin: "https://fixture.invalid",
      path: "/goals/41D65634-4D33-40D6-882B-E658BEAC56EC",
    });
  });

  it("accepts a scheme and host written in another case", () => {
    expect(parseGoalLocation(`HTTPS://FIXTURE.INVALID/goals/${GOAL_ID}`, ORIGIN)).toEqual({
      goalId: GOAL_ID,
      origin: ORIGIN,
      path: `/goals/${GOAL_ID}`,
    });
  });

  it.each([
    ["a goal link on another host", `https://evil.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a subdomain of the trusted host", `https://evil.fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    [
      "a host that carries the trusted host as a suffix",
      `https://fixture.invalid.evil.invalid/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    [
      "a trusted host written with a trailing dot",
      `https://fixture.invalid./goals/${GOAL_ID}`,
      ORIGIN,
    ],
    [
      "a trusted host with a percent-encoded dot",
      `https://fixture%2Einvalid/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    [
      "a goal link with a user before the trusted host",
      `https://user@fixture.invalid/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    [
      "a goal link with the trusted host as userinfo",
      `https://fixture.invalid@evil.invalid/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    [
      "a goal link with embedded credentials on the trusted host",
      `https://user:pass@fixture.invalid/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    ["a protocol downgrade from https to http", `http://fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a trusted origin on http for an https goal link", GOAL_LINK, "http://fixture.invalid"],
    [
      "a non-default port on the trusted host",
      `https://fixture.invalid:8443/goals/${GOAL_ID}`,
      ORIGIN,
    ],
    ["a missing port for a trusted origin with a port", GOAL_LINK, "https://fixture.invalid:8443"],
    [
      "wrong local server port",
      `http://127.0.0.1:45174/goals/${GOAL_ID}`,
      "http://127.0.0.1:45173",
    ],
    [
      "default port instead of the local server port",
      `http://127.0.0.1/goals/${GOAL_ID}`,
      "http://127.0.0.1:45173",
    ],
    [
      "another local host on the trusted port",
      `http://127.0.0.2:45173/goals/${GOAL_ID}`,
      "http://127.0.0.1:45173",
    ],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["an empty trusted origin", GOAL_LINK, ""],
    ["a trusted origin that is not a URL", GOAL_LINK, "not-a-url"],
    ["a trusted origin without a scheme", GOAL_LINK, "fixture.invalid"],
    ["a protocol-relative trusted origin", GOAL_LINK, "//fixture.invalid"],
    ["a hostless https trusted origin", GOAL_LINK, "https://"],
    ["a javascript trusted origin", GOAL_LINK, "javascript:alert(1)"],
    ["a file trusted origin", GOAL_LINK, "file:///tmp/index.html"],
    ["a data trusted origin", GOAL_LINK, "data:text/html,hi"],
    ["a rakazo app trusted origin", GOAL_LINK, "rakazo://app"],
    ["an ftp trusted origin", GOAL_LINK, "ftp://fixture.invalid"],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["an approval query", `${GOAL_LINK}?approve=1`, ORIGIN],
    ["a command query", `${GOAL_LINK}?commandId=cmd-1&op=pause`, ORIGIN],
    [
      "an approval version and preview digest query",
      `${GOAL_LINK}?approvalVersion=2&previewDigest=abc`,
      ORIGIN,
    ],
    ["a pause op query", `${GOAL_LINK}?op=pause`, ORIGIN],
    ["an approval fragment", `${GOAL_LINK}#approve`, ORIGIN],
    ["an empty query marker", `${GOAL_LINK}?`, ORIGIN],
    ["an empty fragment marker", `${GOAL_LINK}#`, ORIGIN],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["a trailing slash after the goal id", `${GOAL_LINK}/`, ORIGIN],
    ["an extra path segment after the goal id", `${GOAL_LINK}/settings`, ORIGIN],
    ["an approval subpath after the goal id", `${GOAL_LINK}/approve`, ORIGIN],
    ["an extra path segment before goals", `${ORIGIN}/app/goals/${GOAL_ID}`, ORIGIN],
    ["a bare goals path without an id", `${ORIGIN}/goals`, ORIGIN],
    ["a goals path with an empty id", `${ORIGIN}/goals/`, ORIGIN],
    ["a capitalized Goals path segment", `${ORIGIN}/Goals/${GOAL_ID}`, ORIGIN],
    ["an encoded g in the goals segment", `${ORIGIN}/%67oals/${GOAL_ID}`, ORIGIN],
    ["an encoded slash instead of the goals separator", `${ORIGIN}/goals%2F${GOAL_ID}`, ORIGIN],
    ["an encoded backslash instead of the goals separator", `${ORIGIN}/goals%5C${GOAL_ID}`, ORIGIN],
    ["an encoded slash after the goal id", `${ORIGIN}/goals/${GOAL_ID}%2F..`, ORIGIN],
    ["an encoded backslash after the goal id", `${ORIGIN}/goals/${GOAL_ID}%5C..`, ORIGIN],
    ["a raw backslash instead of the goals separator", `${ORIGIN}/goals\\${GOAL_ID}`, ORIGIN],
    ["a dot segment before the goal path", `${ORIGIN}/goals/../goals/${GOAL_ID}`, ORIGIN],
    ["a dot segment in place of the goal id", `${ORIGIN}/goals/./${GOAL_ID}`, ORIGIN],
    ["a dot-dot segment after the goal id", `${ORIGIN}/goals/${GOAL_ID}/..`, ORIGIN],
    ["an encoded NUL after the goal id", `${ORIGIN}/goals/${GOAL_ID}%00`, ORIGIN],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["a non-UUID goal id", `${ORIGIN}/goals/not-a-uuid`, ORIGIN],
    [
      "a goal id one character short",
      `${ORIGIN}/goals/41d65634-4d33-40d6-882b-e658beac56e`,
      ORIGIN,
    ],
    [
      "a goal id one character long",
      `${ORIGIN}/goals/41d65634-4d33-40d6-882b-e658beac56ec0`,
      ORIGIN,
    ],
    ["a goal id with version 9", `${ORIGIN}/goals/41d65634-4d33-90d6-882b-e658beac56ec`, ORIGIN],
    ["a goal id with variant c", `${ORIGIN}/goals/41d65634-4d33-40d6-c82b-e658beac56ec`, ORIGIN],
    [
      "a non-nil UUID with an all-zero variant",
      `${ORIGIN}/goals/00000000-0000-4000-0000-000000000000`,
      ORIGIN,
    ],
    [
      "a non-nil UUID with version and variant zero",
      `${ORIGIN}/goals/00000000-0000-0000-0000-000000000001`,
      ORIGIN,
    ],
    ["a goal id without hyphens", `${ORIGIN}/goals/41d656344d3340d6882be658beac56ec`, ORIGIN],
    [
      "a goal id with a non-hex character",
      `${ORIGIN}/goals/41d6563g-4d33-40d6-882b-e658beac56ec`,
      ORIGIN,
    ],
    [
      "a percent-encoded hexadecimal digit in the goal id",
      `${ORIGIN}/goals/41d65634-4d33-40d6-882b-e658beac56e%63`,
      ORIGIN,
    ],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["an existing bot web path on the trusted host", `${ORIGIN}/app/bot-1`, ORIGIN],
    ["an existing rakazo bot deep link", "rakazo://app/bot-1", ORIGIN],
    ["an arbitrary external https URL", "https://example.com/", ORIGIN],
    ["a javascript URL", "javascript:alert(1)", ORIGIN],
    ["a data URL", "data:text/html,hi", ORIGIN],
    ["a mailto URL", "mailto:user@example.com", ORIGIN],
    ["a file URL", `file:///goals/${GOAL_ID}`, ORIGIN],
    ["an ftp URL on the trusted host", `ftp://fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a scheme-relative URL", `//fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a goal path without a scheme", `fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a scheme with one slash", `https:/fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["a scheme with three slashes", `https:///fixture.invalid/goals/${GOAL_ID}`, ORIGIN],
    ["an empty input", "", ORIGIN],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });

  it.each([
    ["a control character NUL after the goal id", `${GOAL_LINK}\u0000`, ORIGIN],
    ["leading whitespace before the URL", ` ${GOAL_LINK}`, ORIGIN],
    ["trailing whitespace after the URL", `${GOAL_LINK} `, ORIGIN],
    [
      "an embedded space in the goal id",
      `${ORIGIN}/goals/41d65634-4d33-40d6-882b-e658beac56e c`,
      ORIGIN,
    ],
    ["a trailing newline", `${GOAL_LINK}\n`, ORIGIN],
    ["a trailing tab", `${GOAL_LINK}\t`, ORIGIN],
    ["a trailing carriage return", `${GOAL_LINK}\r`, ORIGIN],
  ])("rejects %s", (_label, input, trustedOrigin) => {
    expect(parseGoalLocation(input, trustedOrigin)).toBeNull();
  });
});
