const retrySource = "C.json";
const transientReadError = "TEMPORARY_READ_UNAVAILABLE";

/**
 * Allows one read-only compensation only for C's first temporary read failure.
 */
export function retryRead(name: string, error: string, retries: number): boolean {
  if (error !== transientReadError) return false;
  if (retries !== 0) return false;
  return name === retrySource;
}
