const MAX_DATE_MS = 8_640_000_000_000_000;

/**
 * When this attempt's backup protection ends: its start, plus the attempt timeout and the safety
 * margin, all in milliseconds. Rejects a negative margin or a deadline a Date cannot hold.
 */
export function protectUntil(start: Date, timeout: number, margin: number): Date {
  const startMs = start.getTime();
  if (!Number.isFinite(startMs)) throw new RangeError("start must be a valid Date");
  if (!Number.isFinite(timeout) || timeout < 0) {
    throw new RangeError("timeout must be a non-negative finite number of milliseconds");
  }
  if (!Number.isFinite(margin) || margin < 0) {
    throw new RangeError("margin must be a non-negative finite number of milliseconds");
  }
  const deadline = startMs + timeout + margin;
  if (!Number.isFinite(deadline) || deadline > MAX_DATE_MS || deadline < -MAX_DATE_MS) {
    throw new RangeError("protectUntil deadline is outside the Date range");
  }
  return new Date(deadline);
}
