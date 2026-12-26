export function readerView(group: string[], inventory: string[]) {
  const allowed = new Set(inventory);
  if (!group.length || group.some((name) => !allowed.has(name))) throw new Error("source");
  return { tools: ["read_file"], files: [...new Set(group)] };
}

export function recoverRow(saved: { key: string; digest: string }[], key: string) {
  const receipts = new Set(saved.filter((r) => r.key === key).map((r) => r.digest));
  if (receipts.size > 1) throw new Error("conflict");
  return receipts.values().next().value ?? null;
}

export function nextLocal(online: boolean, granted: boolean, match: boolean) {
  if (!online || !granted) return "resource";
  return match ? "ready" : "input";
}
