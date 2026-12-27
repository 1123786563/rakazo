import assert from "node:assert/strict";
import { bookPath, lanes, reviewer, taskName } from "./plan.mjs";

export const initialMembers = () => new Map(lanes.map((lane) => [lane, [lane]]));
export const expansion = new Map([
  ["F", ["C", "E"]],
  ["G", ["A", "C"]],
  ["H", ["D", "E"]],
  ["I", ["B", "D"]],
  ["J", ["A", "B"]],
]);

export function reviewerFor(card, actor, members, row) {
  const role = reviewer[card.lane];
  const author = row?.prepared ? row.owner : row?.preparedBy;
  if (actor !== role && author !== role) return role;
  return [...members].find(
    ([name, roles]) => name !== actor && name !== author && roles.includes(role),
  )?.[0];
}

// Augment earlier matches so choosing a generalist first cannot strand a specialist.
export function matchCards(
  ready,
  members,
  minutes,
  reserved = new Map(),
  slices = new Map(),
  eligibleFor,
) {
  const picks = new Map();
  const actors = [...members.keys()].sort((a, b) => minutes.get(a) - minutes.get(b));
  function place(card, seen) {
    const owner = reserved.get(card.id);
    const eligible = actors.filter((a) =>
      owner
        ? a === owner
        : members.get(a).includes(card.lane) && (!eligibleFor || eligibleFor(a, card)),
    );
    // Leave multi-role members available for arriving full cards where possible.
    if (slices.has(card)) {
      const previous = slices.get(card);
      eligible.sort(
        (a, b) =>
          Number(b === previous) - Number(a === previous) ||
          members.get(a).length - members.get(b).length,
      );
    }
    for (const actor of eligible.toSorted((a, b) => Number(picks.has(a)) - Number(picks.has(b)))) {
      if (seen.has(actor)) continue;
      seen.add(actor);
      if (!picks.has(actor) || place(picks.get(actor), seen)) {
        picks.set(actor, card);
        return true;
      }
    }
    return false;
  }
  for (const card of ready) {
    if (picks.size === members.size) break;
    place(card, new Set());
  }
  // Keep the original lane owner's baseline task ahead of additions when both can run.
  for (const [actor, card] of picks) {
    const other = picks.get(card.lane);
    if (
      !card.extension &&
      other?.extension &&
      other.lane === card.lane &&
      !reserved.has(card.id) &&
      !reserved.has(other.id)
    ) {
      picks.set(card.lane, card);
      picks.set(actor, other);
    }
  }
  return picks;
}

export function simulateTeam(
  plan,
  members,
  { pinned = new Map(), reserved = new Map(), withheld = new Set() } = {},
) {
  const actors = [...members.keys()];
  const minutes = new Map(actors.map((a) => [a, 0]));
  for (const [id, actor] of pinned)
    minutes.set(actor, minutes.get(actor) + plan.map.get(id).minutes);
  const done = new Set(pinned.keys()),
    waves = [];
  const pending = plan.ordered.filter((c) => !withheld.has(c.id) && !done.has(c.id));
  while (done.size < pinned.size + pending.length) {
    const ready = pending.filter((c) => !done.has(c.id) && c.deps.every((d) => done.has(d)));
    ready.sort((a, b) => Number(reserved.has(b.id)) - Number(reserved.has(a.id)));
    const picks = matchCards(ready, members, minutes, reserved);
    assert(picks.size, "排程停滞，检查工作组覆盖和依赖");
    waves.push(actors.map((a) => picks.get(a)?.id ?? null));
    for (const [actor, card] of picks) {
      done.add(card.id);
      minutes.set(actor, minutes.get(actor) + card.minutes);
    }
  }
  const widths = waves.map((w) => w.filter(Boolean).length);
  return {
    actors,
    waves,
    minutes: Object.fromEntries(minutes),
    peak: Math.max(0, ...widths),
    full: widths.filter((n) => n === actors.length).length,
  };
}

export function tenPersonSchedule(plan) {
  const team = new Map([...initialMembers(), ...expansion]);
  const { actors, waves, minutes, full } = simulateTeam(plan, team);
  const link = (id, label = id) =>
    "[" + label + "](../08-tasks/" + bookPath(plan.map.get(id)) + ")";
  const lines = [
    "# 十人分工与逐批交接",
    "",
    "[启动提示词](agents/README.md) · [实时领取](README.md) · [五人排期和共享文件](schedule.md) · [对照实验](experiments.md)",
    "",
    "以 " +
      plan.cards.length +
      " 张基础卡从零模拟。五人 " +
      plan.waves.length +
      " 批，十人 " +
      waves.length +
      " 批，其中 " +
      full +
      " 批十人同时开工。最长依赖链 " +
      plan.critical.length +
      " 张。每批假设所有入选卡在下一批前通过复核。分钟取自任务书估算，未计审核等待、返工或集成耗时。",
    "",
    "按人员查建议分工。卡号链接到原任务书。实时运行以 `board.mjs team` 和 `handoff` 为准。已领取、退回和审核中的记录保留原责任人。增补卡自动进入实时队列。",
    "",
    "| 开发者 | 可领组 | 张数 | 预计分钟 | 任务清单 |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const [i, actor] of actors.entries()) {
    const ids = waves.map((wave) => wave[i]).filter(Boolean);
    lines.push(
      "| [" +
        actor +
        "](agents/" +
        actor +
        ".md) | " +
        team.get(actor).join("、") +
        " | " +
        ids.length +
        " | " +
        minutes[actor] +
        " | " +
        "[按批次查看](#" +
        actor.toLowerCase() +
        ")" +
        " |",
    );
  }
  lines.push(
    "",
    "## 同批可并行的卡",
    "",
    "空位表示当批无可分配的新卡。审核由每位作者另派空白上下文。真实进度按每张卡的依赖解锁，无需整批等待。",
    "",
    "| 批次 | " + actors.join(" | ") + " |",
    "| --- |" + " --- |".repeat(actors.length),
  );
  for (const [i, wave] of waves.entries())
    lines.push("| " + (i + 1) + " | " + wave.map((id) => (id ? link(id) : "·")).join(" | ") + " |");
  lines.push("", "## 按人查任务书", "");
  for (const [i, actor] of actors.entries()) {
    lines.push("### " + actor, "");
    for (const [j, wave] of waves.entries()) {
      const id = wave[i];
      if (!id) continue;
      const card = plan.map.get(id);
      lines.push(
        "- 第 " +
          (j + 1) +
          " 批 · " +
          link(id, taskName(card) + " " + id + " " + card.title) +
          " · " +
          card.minutes +
          " 分钟 · 前置 " +
          (card.deps.join("、") || "无"),
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
