import { zonedDateTime } from "@rakazo/core";

/** A day as the compose writes it, standing alone rather than inside a longer number. */
const DAY = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g;

/**
 * The one write_file request a pilot round issues for its joined report, or null when the round
 * must not write: it lost the claim, the report is empty, or the report names a day that does not
 * exist. The destination is always comparison.md and the content is the report as composed.
 */
export function writeRequest(
  report: string,
  claimed: boolean,
): { path: string; content: string } | null {
  if (!claimed || report.trim() === "") return null;
  for (const [day] of report.matchAll(DAY)) {
    if (zonedDateTime(day) === null) return null;
  }
  return { path: "comparison.md", content: report };
}
