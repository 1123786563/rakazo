import { DESKTOP_MCP_OAUTH_STATE_PREFIX } from "@rakazo/contracts";
import { isBotChatRouteId, isReservedAppSegment } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { BrowserWindow } from "electron";
import { sessionPartitionForServerUrl } from "../setup/setup-config.js";
import { isOfflineRecovering } from "./offline-recovery.js";

export const DEEP_LINK_SCHEME = "rakazo";

const BOT_LINK = /^rakazo:\/\/app\/([^/?#]+)(?:[?#].*)?$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject raw controls before URL normalization.
const CONTROL_OR_WHITESPACE = /[\u0000-\u0020\u007f\s]/u;
// The scheme is case-insensitive by URL rules; the `/goals/` path literal is case-sensitive.
// Percent encodings never reach URL normalization, which would otherwise accept an encoded host.
const GOAL_URL_SCHEME = /^https?:\/\//i;
const GOAL_URL_PATH = /^(?:[^/?#\\@\s%]+)\/goals\/([^/?#\\\s%]+)$/;
// The shape @rakazo/contracts z.uuid() accepts: RFC 9562/4122 plus the nil and max UUIDs.
const GOAL_ID =
  /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

export type ParsedDeepLink = {
  botId: string;
  pageServer?: string;
  search: string;
  hash: string;
};

/** A goal address on the configured server: the id to read back and its trusted origin. */
export type GoalLocation = {
  goalId: string;
  origin: string;
  path: string;
};

/** A single sign-on the browser finished: the page to open, the provider's refusal, and the one-time code to swap for the session. */
export type ParsedSsoLink = {
  nonce: string;
  returnTo: string;
  error: string | null;
  code: string | null;
};

/** An MCP OAuth sign-in the browser finished: the session state and either a code or refusal. */
export type ParsedMcpOAuthLink = {
  state: string;
  code: string | null;
};

// Windows can add a root slash when launching the protocol handler.
const SSO_LINK = /^rakazo:\/\/sso\/?(?:[?#].*)?$/i;
const MCP_OAUTH_LINK = /^rakazo:\/\/mcp-oauth\/?(?:[?#].*)?$/i;
const SSO_NONCE = /^[a-zA-Z0-9_-]{1,64}$/;
const SSO_CODE = /^[a-zA-Z0-9_-]{1,128}$/;

/** Match the raw address before URL parsing can normalize path segments. */
export function parseDeepLink(raw: string): ParsedDeepLink | null;
/** Match a goal address against its server origin before URL parsing can normalize it. */
export function parseDeepLink(input: string, trustedOrigin: string): GoalLocation | null;
export function parseDeepLink(
  raw: string,
  trustedOrigin?: string,
): ParsedDeepLink | GoalLocation | null {
  if (trustedOrigin !== undefined) return parseGoalLocation(raw, trustedOrigin);
  if (CONTROL_OR_WHITESPACE.test(raw)) return null;
  const botId = BOT_LINK.exec(raw)?.[1];
  if (botId === undefined || !isBotChatRouteId(botId) || isReservedAppSegment(botId.toLowerCase()))
    return null;
  const url = new URL(raw);
  const pageServer = url.searchParams.get("rkPageServer");
  if (pageServer === null) return { botId, search: url.search, hash: url.hash };
  if (!pageServer || !url.searchParams.get("page")) return null;
  url.searchParams.delete("rkPageServer");
  return { botId, pageServer, search: url.search, hash: url.hash };
}

function goalAddressId(input: string): string | null {
  if (CONTROL_OR_WHITESPACE.test(input)) return null;
  const scheme = GOAL_URL_SCHEME.exec(input)?.[0];
  if (scheme === undefined) return null;
  const goalId = GOAL_URL_PATH.exec(input.slice(scheme.length))?.[1];
  if (goalId === undefined || !GOAL_ID.test(goalId)) return null;
  return goalId;
}

function parseGoalLocation(input: string, trustedOrigin: string): GoalLocation | null {
  const goalId = goalAddressId(input);
  if (goalId === null) return null;
  const trusted = URL.parse(trustedOrigin);
  if (trusted === null || (trusted.protocol !== "http:" && trusted.protocol !== "https:"))
    return null;
  const url = URL.parse(input);
  if (
    url === null ||
    url.origin !== trusted.origin ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    return null;
  const path = `/goals/${goalId}`;
  if (url.pathname !== path) return null;
  return { goalId, origin: trusted.origin, path };
}

export function pageAppDeepLink(server: string, botId: string, pageId: string) {
  const url = new URL(`rakazo://app/${encodeURIComponent(botId)}`);
  url.searchParams.set("page", pageId);
  url.searchParams.set("rkPageServer", sessionPartitionForServerUrl(server) ?? "");
  return url.href;
}

// Cold starts have no configured origin yet. Keep the address untrusted until navigation.
export type StartupLink = ParsedDeepLink | { goalAddress: string };

export function extractDeepLinkFromArgv(argv: readonly string[]): StartupLink | null {
  return lastLink<StartupLink>(argv, (raw) =>
    goalAddressId(raw) ? { goalAddress: raw } : parseDeepLink(raw),
  );
}

/** Match the raw address before URL parsing can normalize path segments. */
export function parseSsoLink(raw: string): ParsedSsoLink | null {
  if (CONTROL_OR_WHITESPACE.test(raw) || !SSO_LINK.test(raw)) return null;
  const { searchParams } = new URL(raw);
  const nonce = searchParams.get("nonce");
  const returnTo = searchParams.get("returnTo");
  if (!nonce || !SSO_NONCE.test(nonce) || !returnTo) return null;
  const code = searchParams.get("code");
  return {
    nonce,
    returnTo,
    error: searchParams.get("error"),
    code: code !== null && SSO_CODE.test(code) ? code : null,
  };
}

/** Extracts the last valid `rakazo://sso` return from process/second-instance arguments. */
export function extractSsoLinkFromArgv(argv: readonly string[]): ParsedSsoLink | null {
  return lastLink(argv, parseSsoLink);
}

/** Match the raw address before URL parsing can normalize path segments. */
export function parseMcpOAuthLink(raw: string): ParsedMcpOAuthLink | null {
  if (CONTROL_OR_WHITESPACE.test(raw) || !MCP_OAUTH_LINK.test(raw)) return null;
  const { searchParams } = new URL(raw);
  if (searchParams.getAll("state").length !== 1) return null;
  const state = searchParams.get("state")?.trim();
  if (!state?.startsWith(DESKTOP_MCP_OAUTH_STATE_PREFIX)) return null;
  const codes = searchParams.getAll("code");
  if (codes.length > 1) return null;
  const code = codes[0]?.trim();
  if (code) return searchParams.has("error") ? null : { state, code };
  return searchParams.get("error")?.trim() ? { state, code: null } : null;
}

/** Extracts the last valid `rakazo://mcp-oauth` return from process/second-instance arguments. */
export function extractMcpOAuthLinkFromArgv(argv: readonly string[]): ParsedMcpOAuthLink | null {
  return lastLink(argv, parseMcpOAuthLink);
}

function lastLink<T>(argv: readonly string[], parse: (raw: string) => T | null): T | null {
  for (let i = argv.length - 1; i >= 0; i--) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const parsed = parse(arg);
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * Resolves a parsed deep link against the already-configured server origin.
 * A deep link never chooses or changes the target server origin.
 */
export function resolveDeepLinkTarget(
  deepLink: StartupLink,
  currentTargetUrl: string | null,
): string | null {
  if (currentTargetUrl === null) return null;

  const base = URL.parse(currentTargetUrl);
  if (base === null || (base.protocol !== "http:" && base.protocol !== "https:")) return null;

  if ("goalAddress" in deepLink) {
    const goal = parseDeepLink(deepLink.goalAddress, base.origin);
    return goal && new URL(goal.path, base.origin).href;
  }
  if (deepLink.pageServer && sessionPartitionForServerUrl(base.origin) !== deepLink.pageServer)
    return null;
  const target = new URL(base.origin);
  target.pathname = `/app/${deepLink.botId}`;
  target.search = deepLink.search;
  target.hash = deepLink.hash;
  return target.href;
}

function isNavigationAbort(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, errno } = error as { code?: unknown; errno?: unknown };
  return code === "ERR_ABORTED" || errno === -3;
}

/** Navigates the existing app window in place while preserving its session and partition. */
export function navigateWindowToDeepLink(
  win: BrowserWindow,
  deepLink: StartupLink,
  currentTargetUrl: string | null,
): boolean {
  if (win.isDestroyed() || isOfflineRecovering(win)) return false;
  const targetUrl = resolveDeepLinkTarget(deepLink, currentTargetUrl);
  if (targetUrl === null) return false;
  const contents = win.webContents;
  if (
    !("goalAddress" in deepLink) &&
    contents.getURL() === targetUrl &&
    !contents.isLoadingMainFrame()
  )
    return true;
  void bestEffort(
    "navigate to desktop deep link",
    contents.loadURL(targetUrl).catch((error: unknown) => {
      if (isNavigationAbort(error)) return;
      throw error;
    }),
  );
  return true;
}
