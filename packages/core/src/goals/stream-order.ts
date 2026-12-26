const MAX_VERSION = 9223372036854775807n;

function parseVersion(value: string): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,18})$/.test(value)) {
    throw new TypeError("A source version must be a decimal integer");
  }
  const version = BigInt(value);
  if (version > MAX_VERSION)
    throw new TypeError("A source version must fit a signed 64-bit integer");
  return version;
}

/**
 * Decide what to do with an incoming source event whose version follows the one already applied.
 * Snapshots replace only on a newer version, deltas must follow `contiguous` one by one, and
 * appends carry no version, so they are always independent facts.
 */
export function classifyEvent(
  mode: "append" | "snapshot" | "delta",
  contiguous: string,
  incoming: string,
): "ready" | "obsolete" | "gap" {
  if (mode === "append") return "ready";
  if (mode !== "snapshot" && mode !== "delta") throw new TypeError("Unknown source mode");
  const boundary = parseVersion(contiguous);
  const version = parseVersion(incoming);
  if (version === 0n) throw new TypeError("A source version starts at 1");
  if (mode === "snapshot") return version > boundary ? "ready" : "obsolete";
  if (version <= boundary) return "obsolete";
  return version === boundary + 1n ? "ready" : "gap";
}
