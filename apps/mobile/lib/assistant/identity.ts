/**
 * Identity of an on-device assistant cache or draft: the server, the signed-in account session,
 * the Space and the target it belongs to. Reconnecting the same account yields the same key;
 * changing any field yields a different one. Task content is never part of the key.
 */
export type Scope = {
  server: string;
  session: string;
  space: string;
  target: string;
};

/** Opaque storage key safe to use as a cache folder or draft filename. */
export type CacheKey = string;

function requirePart(field: keyof Scope, value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`assistant scope ${field} is required`);
  }
  return value;
}

/** Key for one scope; encodes the fields as a tuple so field boundaries cannot collide. */
export function storageKey(scope: Scope): CacheKey {
  return JSON.stringify([
    requirePart("server", scope.server),
    requirePart("session", scope.session),
    requirePart("space", scope.space),
    requirePart("target", scope.target),
  ]);
}
