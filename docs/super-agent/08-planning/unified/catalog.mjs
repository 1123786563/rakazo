// Read-only import manifest. This tool never opens a live ledger or issues work.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replayBase } from "../../../../tools/orchestration/reconcile.mjs";
import { compile, hash, root } from "../../always-on/plan/plan.mjs";
import { effective, manifest } from "../agents/handoff.mjs";
import { book, convert, early, pilot, rows, seeds, tasks } from "./convert.mjs";
import { probe } from "./probe.mjs";
import { extraPaths, gated, isolated, nativeSupport, staging } from "./sandbox.mjs";

export function checkSource(plan) {
  const current = manifest(plan);
  assert.deepEqual(
    new Set(Object.keys(current)),
    new Set(Object.keys(book.imports)),
    "上游增减，先核对编号",
  );
  for (const [id, spec] of Object.entries(current)) {
    const { cards, groupChecks: _checks, ...pin } = book.imports[id];
    assert.deepEqual(pin, spec, id + " 规格已变化");
    assert.deepEqual(
      cards,
      book.tasks.filter((t) => t.upstream === id).map((t) => t.id),
    );
  }
}
export function phase(t) {
  if (seeds.has(t.id)) return "首批候选";
  if (t.milestone === "M0") return t.preconditions ? "试点凭据" : "试点后继";
  return t.acceptance_role === "TL" ? "负责人凭据" : "交接后";
}
function tsv(table) {
  return (
    table
      .map((row) =>
        row
          .map((x) => {
            const value = Array.isArray(x) ? x.join(" ") : String(x);
            assert(!/[\t\n\r]/.test(value));
            return /^[=+@-]/.test(value) ? "'" + value : value || "—";
          })
          .join("\t"),
      )
      .join("\n") + "\n"
  );
}
function auditEdges(conversion, plan) {
  const { mapped, draft, specs } = conversion;
  const origins = new Map([...mapped].flatMap(([k, ids]) => ids.map((id) => [id, k])));
  const lines = [["来源", "原前置", "候选", "候选前置", "依据", "处理", "传递见证或共享路径"]];
  const depId = (id) => rows.get(id).upstream || mapped.get(id).at(-1);
  for (const spec of specs) {
    const t = rows.get(origins.get(spec.id)),
      c = plan.map.get(spec.id);
    const first = spec.id === mapped.get(t.id)[0];
    const original = first ? t.depends_on : [];
    if (first && early.has(t.id)) {
      assert.deepEqual(original, [pilot]);
      lines.push([t.id, pilot, c.id, "", "阶段", "移至后继", "仅无公开导出的隔离文件"]);
    }
    for (const id of draft.map.get(spec.id).deps) {
      const previous = rows.get(origins.get(id)),
        d = plan.map.get(id);
      const paths = c.files.filter(
        (f) => d.files.includes(f) || conversion.original.map.get(id).files.includes(f),
      );
      const sources = original.filter((k) => depId(k) === id);
      const why = paths.length
        ? paths.some((f) => d.files.includes(f))
          ? "文件写入"
          : "发布规格占用"
        : previous?.id === pilot
          ? "阶段"
          : !previous
            ? "上游交付"
            : previous.mode === "schema"
              ? "数据库结构"
              : previous.id === t.id
                ? "拆分交接"
                : previous.phase.includes("契约")
                  ? "接口契约"
                  : previous.kind === "verification"
                    ? "集成验收"
                    : previous.preconditions
                      ? "环境或外部凭据"
                      : "实现";
      const direct = c.deps.includes(id);
      const via = c.deps.filter((key) => plan.ancestors.get(key).has(id));
      assert(direct || via.length > 0);
      assert(direct || !paths.length);
      lines.push([
        t.id,
        sources,
        c.id,
        id,
        why,
        direct ? "保留" : "传递约简",
        direct ? paths : via,
      ]);
    }
    if (first)
      for (const k of original)
        assert(
          (early.has(t.id) && k === pilot) || draft.map.get(c.id).deps.includes(depId(k)),
          t.id,
        );
  }
  return tsv(lines);
}
function diagram(disk, plan, conversion) {
  const table = [
    [
      "来源或只读分片",
      "目标编号（增量未分配）",
      "职责",
      "处理",
      "接入批次",
      "直接前置（实时图）",
      "同文件前序",
      "写入与回归路径",
      "分钟",
      "验证命令",
      "依据",
      "原任务书",
    ],
  ];
  const origins = new Map(conversion.audit.flatMap((a) => a.targets.map((k) => [k, a])));
  for (const c of plan.cards) {
    const a = origins.get(c.id);
    const conflicts = c.deps.filter((id) =>
      plan.map.get(id).files.some((f) => c.files.includes(f)),
    );
    if (!a) {
      const upstream = book.imports[c.id];
      assert.deepEqual(disk.map.get(c.id).text, c.text);
      table.push([
        upstream.cards.length ? upstream.cards : c.id,
        c.id,
        c.title,
        upstream.cards.length ? "MERGE" : "KEEP",
        "上游原卡",
        c.deps,
        conflicts,
        c.files,
        c.minutes,
        c.command,
        c.suppliedBy ? c.suppliedBy + " 已提供导出，仅复验" : "保留原编号与证据，禁止重派",
        upstream.path,
      ]);
      continue;
    }
    const t = rows.get(a.source);
    const why =
      a.action === "SPLIT"
        ? "按原生写入上限分成两步"
        : a.bypass
          ? "新私有文件已做正反例验证"
          : a.locks.length
            ? "保留上游写入顺序"
            : t.mode === "schema"
              ? "补业务回归文件"
              : t.acceptance_role === "TL"
                ? "凭据到位后接入"
                : "使用原生编译和验收";
    assert(c.command && c.good && c.bad && c.mutation && c.minutes <= 60);
    const path = "docs/super-agent/09-tasks/" + t.owner + "/" + a.source + ".md";
    assert(existsSync(join(root, path)));
    table.push([
      a.source,
      c.id,
      c.title,
      a.action,
      phase(t),
      c.deps,
      conflicts,
      c.files,
      c.minutes,
      c.command,
      why,
      path,
    ]);
  }
  return tsv(table);
}
const totals = (values) =>
  Object.fromEntries([...Map.groupBy(values, (x) => x)].map(([k, v]) => [k, v.length]));
export async function catalog(work, mode) {
  const disk = replayBase();
  const upstream = effective(disk);
  checkSource(upstream);
  const old = JSON.parse(readFileSync(new URL("../../09-tasks/tasks.json", import.meta.url)));
  assert(old.tasks.every((t) => rows.has(t.id)));
  const conversion = convert(upstream, true, disk),
    { specs, audit, mapped } = conversion;
  assert.deepEqual(
    [...book.source_rules.path_gates].toSorted(),
    [...extraPaths].toSorted(),
    "计划限制的路径已变，重新核查接入前置",
  );
  const native = specs.some(gated) ? nativeSupport(specs[0]) : [];
  const blocked = [];
  for (const spec of specs) {
    if (gated(spec) && !native.length) {
      assert.throws(
        () => compile(spec, true),
        /限定实现文件路径/,
        "路径规则已变，重新核查接入前置",
      );
      blocked.push(spec.id);
    } else compile(spec, true);
  }
  const api = await staging(work, upstream, specs, native);
  const published = api.extend(disk, specs);
  const plan = api.livePlan(published, null);
  const seen = new Set();
  for (const a of audit) {
    assert(!seen.has(a.source));
    seen.add(a.source);
    const t = rows.get(a.source),
      last = a.targets.at(-1);
    const ancestors = plan.ancestors.get(last);
    if (t.milestone !== "M0" && !a.bypass) assert(ancestors.has(mapped.get(pilot).at(-1)));
    for (const id of a.targets) {
      const c = plan.map.get(id);
      api.preflight(plan, c, { allowPlannedSource: true });
      assert.deepEqual(plan.ancestors.get(id), conversion.draft.ancestors.get(id));
      assert.deepEqual(published.ancestors.get(id), conversion.original.ancestors.get(id));
    }
    assert(
      t.allowed_files.every((f) => a.targets.some((id) => plan.map.get(id).files.includes(f))),
    );
  }
  assert.deepEqual(seen, new Set(tasks.map((t) => t.id)));
  const end = mapped.get("TASK-1534").at(-1);
  assert.equal(plan.ancestors.get(end).size, plan.cards.length - 1, "最终验收遗漏任务");
  const map = diagram(upstream, plan, conversion),
    edges = auditEdges(conversion, plan);
  if (mode === "--map") return map;
  if (mode === "--edges") return edges;
  if (mode === "--specs")
    return (
      JSON.stringify(
        { mode: "REHEARSAL_ONLY", upstream: hash(JSON.stringify(manifest(upstream))), specs },
        null,
        2,
      ) + "\n"
    );
  for (const [file, content] of [
    ["mapping.tsv", map],
    ["dependencies.tsv", edges],
  ])
    assert.equal(
      hash(readFileSync(new URL(file, import.meta.url))),
      hash(content),
      file + " 需要重新生成",
    );
  const review = probe();
  const all = specs.map((c) => plan.map.get(c.id));
  const figures = {
    production: "NOT_IMPORTED",
    archived: old.tasks.length,
    mapped: seen.size,
    upstream: disk.cards.length,
    merged: book.tasks.length - seen.size,
    actions: totals(audit.map((a) => a.action)),
    groups: totals(audit.flatMap((a) => a.targets.map(() => phase(rows.get(a.source))))),
    candidates: specs.length,
    pathBlocked: blocked.length,
    includingDependents: specs.filter((s) =>
      blocked.some((key) => key === s.id || plan.ancestors.get(s.id).has(key)),
    ).length,
    minutes: all.reduce((n, c) => n + c.minutes, 0),
    reviewMinutes: all.length * 15,
    upstreamEdges: upstream.cards.reduce((n, c) => n + c.deps.length, 0),
    before: conversion.rawCount,
    after: all.reduce((n, c) => n + c.deps.length, 0),
    probes: Object.values(review).reduce((a, b) => a + b, 0),
    rootCount: all.filter((c) => !c.deps.length).length,
    privateOnly: early.size,
    landed: audit.filter((a) => a.landed).map((a) => a.targets[0]),
    pendingLanding: audit.filter((a) => a.pendingLanding).map((a) => a.targets[0]),
    types: totals(
      edges
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.split("\t")[4]),
    ),
    source: hash(map),
    edges: hash(edges),
  };
  return JSON.stringify(figures, null, 2) + "\n";
}

if (import.meta.main) {
  const [mode = "--check", ...rest] = process.argv.slice(2);
  assert(!rest.length && ["--check", "--map", "--edges", "--specs"].includes(mode));
  process.stdout.write(await isolated((work) => catalog(work, mode)));
}
