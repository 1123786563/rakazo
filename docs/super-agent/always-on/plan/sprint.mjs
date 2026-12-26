import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { current, developmentHead, missingDependencies, teamPreview } from "./ledger.mjs";
import { activePreparation, preparation, workCard } from "./parallel.mjs";
import { bookPath, lookup } from "./plan.mjs";

// One contact per draft, never an exclusive claim. Already assigned work follows the ledger.
const contacts = {
  A: "A12 A14 A27 A28 A29 A30 D30 X0189",
  B: "A13 B20 B22 B23 B24 B25 B26 B28 B30 B16 B35",
  C: "A11 C12 C20 C21 C32 C33 C34 C35 C16 C31 E31",
  D: "D14 D16 D19 D20 X0188 D22 D24 D29 D32 D26 D27 D31",
  E: "E19 X0187 E12 E13 E20 E17 E18 E33 E34 E35 E21 E26",
  F: "D17 D18 C24 C25 C26 C27 C28 D34 E22 E27",
  G: "C13 C14 C15 C17 C18 C19 C22 C30 C29 E24",
  H: "D07 D08 D09 D10 D11 D25 D28 D33 D35 D21 E23",
  I: "C11 B14 B15 B17 B18 B12 B27 B32 B33 B34 B31 D12 D15",
  J: "A23 A24 A25 A26 A32 A33 A34 A35 A31 D04",
};
const owners = new Map();
for (const [actor, ids] of Object.entries(contacts)) {
  for (const id of ids.split(" ")) {
    assert(!owners.has(id), id + " 已经有人准备");
    owners.set(id, actor);
  }
}

// A pair of files signals a handoff only. Never load a patch or notes into a review.
export function draftHint(location, id) {
  if (!/^(?:[A-E]\d{2}|X\d{4,})$/.test(id)) return;
  const base = join(dirname(location), "always-on-drafts");
  const directory = join(base, id);
  try {
    const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
    if (!stat(base)?.isDirectory() || !stat(directory)?.isDirectory()) return;
    const exists = (name) => {
      const file = stat(join(directory, name));
      return Boolean(file?.isFile() && file.size);
    };
    const patch = exists("change.patch");
    const notes = exists("notes.md");
    if (!patch && !notes) return;
    return { contact: owners.get(id), patch, notes, directory: "always-on-drafts/" + id };
  } catch {
    // A concurrent cleanup or inaccessible draft must not hide a successful claim.
    return;
  }
}

function split(plan, card, row, stage) {
  const slice = row.preparing
    ? activePreparation(plan, card, row)
    : stage === "prepare"
      ? preparation(plan, card)
      : undefined;
  const files = row.preparing && !slice ? [] : (slice?.files ?? workCard(plan, card, row).files);
  return {
    task: "docs/super-agent/always-on/08-tasks/" + bookPath(card),
    contract: card.contract,
    implementation: {
      files: card.scope.map((s) => s.file).filter((f) => files.includes(f)),
      expected: card.expected,
    },
    ...(slice ? { preparation: slice } : {}),
    tests: { file: card.test, sample: card.input, positive: card.good, negative: card.bad },
    control: card.mutation,
    integration: { method: card.method, limit: card.limit, requiresPostgres: card.pg },
  };
}

export function sprint(snapshot, location, query, view = teamPreview(snapshot)) {
  const { plan, state, members } = snapshot;
  const queue = new Map([...members.keys()].map((name) => [name, []]));
  const selected = query && !members.has(query) ? lookup(plan, query) : undefined;
  const details = (card) => {
    const row = current(state, card.id);
    const waits = missingDependencies(plan, state, card);
    const owner = row.op === "release" ? undefined : row.owner;
    const contact = owner ?? owners.get(card.id);
    const draft = draftHint(location, card.id);
    const stage = view.attention.some((item) => item.id === card.id && item.refreshPlan)
      ? "refresh-plan"
      : developmentHead(row)
        ? "passed"
        : row.status !== "ready"
          ? row.status
          : view.ready.includes(card.id)
            ? "take"
            : view.parallel.ready.includes(card.id)
              ? "prepare"
              : row.prepared
                ? "await-integration"
                : owner
                  ? "rework"
                  : draft?.patch && draft.notes
                    ? "handoff"
                    : "draft";
    return {
      id: card.id,
      title: card.title,
      stage,
      owner,
      contact,
      draft,
      waitingFor: card.deps.filter((d) => waits.includes(d)),
      ...(row.preparing ? { preparing: true } : {}),
      ...(row.prepared ? { preparedHead: row.prepared.head } : {}),
      ...(selected?.id === card.id ? split(plan, card, row, stage) : {}),
    };
  };
  if (selected && developmentHead(state.get(selected.id))) return details(selected);
  const remaining = plan.ordered.filter((card) => !developmentHead(state.get(card.id)));
  const pending = [];
  for (const card of remaining) {
    const item = details(card);
    if (members.has(item.contact)) queue.get(item.contact).push(item);
    else pending.push(item);
  }
  // Give new tasks a contact even when the initial roster has changed.
  for (const item of pending) {
    const names = [...members.keys()];
    const actor = names.sort((a, b) => queue.get(a).length - queue.get(b).length)[0];
    item.contact = actor;
    queue.get(actor).push(item);
  }
  for (const [actor, items] of queue) {
    const order = contacts[actor]?.split?.(" ") ?? [];
    const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
    items.sort((a, b) => rank(a.id) - rank(b.id));
    if (selected) {
      const item = items.find((c) => c.id === selected.id);
      if (item) return item;
    }
  }
  if (query) return queue.get(query);
  return {
    remaining: remaining.length,
    pendingCI: view.pendingCI,
    accepted: view.accepted,
    members: Object.fromEntries(
      [...queue].map(([actor, items]) => [
        actor,
        {
          claimed: view.claimed[actor],
          suggested: view.suggested[actor]?.id ?? view.parallel.suggested[actor]?.id,
          inReview: items.filter((c) => c.stage === "review").map((c) => c.id),
          drafts: items.filter((c) => c.stage === "draft").map((c) => c.id),
          artifacts: items.filter((c) => c.draft?.patch && c.draft.notes).map((c) => c.id),
          assigned: items.map((c) => c.id),
        },
      ]),
    ),
  };
}
