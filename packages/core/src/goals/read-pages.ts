/** Read one authorized projection. Discard all pages if the scope changes mid-read. */
export async function readGoalPages<Item>(
  read: (input: {
    limit: number;
    after?: string;
  }) => Promise<{ items: readonly Item[]; nextCursor: string | null; canCreateDraft?: boolean }>,
  current: () => boolean,
) {
  const items: Item[] = [];
  const cursors = new Set<string>();
  let canCreateDraft = true;
  let after: string | undefined;
  while (current()) {
    const page = await read({ limit: 50, ...(after && { after }) });
    if (!current()) break;
    canCreateDraft &&= page.canCreateDraft === true;
    items.push(...page.items);
    if (!page.nextCursor)
      return { items, nextCursor: null, ...(canCreateDraft && { canCreateDraft }) };
    if (cursors.has(page.nextCursor)) throw new Error("Repeated goal list cursor");
    after = page.nextCursor;
    cursors.add(after);
  }
  throw new Error("Goal list scope changed");
}
