const comparison = { name: "comparison.md", path: "comparison.md" } as const;

/** Whether the one attachment allowed for a round was already handed out. */
let attached = false;

/**
 * Turns the tool receipts of one pilot round into the single attach_file request for the report,
 * or null when no attachment may be sent: the receipt is from a tool other than `save`, the write
 * failed, or the first save success was already handled. The request names the fixed
 * comparison.md file.
 */
export function attachAfterSave(id: string, ok: boolean): { name: string; path: string } | null {
  if (id !== "save" || !ok || attached) return null;
  attached = true;
  return { ...comparison };
}
