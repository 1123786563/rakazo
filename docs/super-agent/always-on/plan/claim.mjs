import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { git } from "./evidence.mjs";
import { current, developmentHead } from "./ledger.mjs";
import { preparationInputs, workCard } from "./parallel.mjs";
import { hash } from "./plan.mjs";

// Compile away TypeScript syntax and comments, then accept only a static barrel.
export function hasOriginalReadSignal(source) {
  const { transformSync } = createRequire(import.meta.url)("esbuild");
  const code = transformSync(source, {
    loader: "ts",
    format: "esm",
    minifyWhitespace: true,
    legalComments: "none",
  }).code.trim();
  const statement =
    /(?:import\{([^{}]*)\}from"([^"\\]*)"|export\{([^{}]*)\}|export\*from"[^"\\]*");/gy;
  const bindings = new Set();
  const namedExports = new Set();
  let offset = 0;
  for (const [text, imports, path, exports] of code.matchAll(statement)) {
    offset += text.length;
    if (path === "./goals/signal.js") {
      for (const name of imports.split(",")) {
        const [original, local = original] = name.split(" as ");
        if (original === "publishGoalChangeIn") bindings.add(local);
      }
    }
    if (exports) {
      for (const name of exports.split(",")) {
        const [local, exported = local] = name.split(" as ");
        if (exported === "publishGoalChangeIn") namedExports.add(local);
      }
    }
  }
  return offset === code.length && [...namedExports].some((local) => bindings.has(local));
}

// This integrated commit already carries the independently reviewed A31 preparation.
export function hasIntegratedA31Preparation(cwd, card, base, preparedHead) {
  if (card.id !== "A31" || preparedHead !== "c2509e919346727982bd9ef77a0ec9a78e135759")
    return false;
  const integrated = "b47e3aa5139109bdd3141eebfe5a2a7a1d1319bf";
  return (
    git(cwd, "merge-base", integrated, base) === integrated &&
    !git(
      cwd,
      "diff",
      "--name-only",
      integrated,
      base,
      "--",
      "apps/web/src/pages/space/CreateGoal.tsx",
      "apps/web/src/pages/space/CreateGoal.test.tsx",
    )
  );
}

export function checkBaseline({ plan, state }, c, op, base, cwd) {
  const before = current(state, c.id);
  const integrating = op === "claim" && (before.preparing || before.prepared);
  if (integrating || (op === "prepare" && !before.preparing)) {
    const slice = workCard(plan, c, { preparing: true });
    const files = [...slice.scope, { file: slice.test, add: !slice.existingTest }];
    const added = files.filter((s) => s.add).map((s) => s.file);
    const present = integrating && hasIntegratedA31Preparation(cwd, c, base, before.prepared?.head);
    if (added.length && !present)
      assert(
        !git(cwd, "ls-tree", "--name-only", base, "--", ...added),
        "须使用未包含预做文件的干净新基线，领取后再移植改动",
      );
    for (const s of files) {
      if (s.add && !present) continue;
      assert(git(cwd, "ls-tree", "--name-only", base, "--", s.file), "缺少已有文件 " + s.file);
      if (integrating && !s.add)
        assert(
          !git(cwd, "diff", "--name-only", before.base, base, "--", s.file),
          "预做基线文件已变，请核实上游改动 " + s.file,
        );
    }
  }
  if (!integrating && before.base && before.status === "ready" && before.op !== "release") {
    assert.equal(
      git(cwd, "merge-base", before.base, base),
      before.base,
      "重新领取时请使用包含原基线的分支",
    );
  }
  const inputs = {};
  for (const d of op === "prepare" ? preparationInputs(plan, c) : c.deps) {
    const accepted = state.get(d);
    const head = developmentHead(accepted);
    assert(head, "前置尚未通过 " + d);
    inputs[d] = head;
    assert.equal(accepted.cardHash, hash(plan.map.get(d).text), "前置规格已变 " + d);
    assert.equal(git(cwd, "merge-base", head, base), head, "请先集成前置验收提交 " + d);
  }
  if (c.suppliedBy) {
    const producer = inputs[c.suppliedBy];
    const integrated = git(cwd, "rev-parse", "--verify", "refs/heads/always-on/integration");
    assert.equal(git(cwd, "merge-base", producer, integrated), producer, "已兑现前置尚未归集");
    for (const ref of new Set([producer, integrated, base])) {
      const rootExport = JSON.parse(git(cwd, "show", ref + ":packages/db/package.json")).exports[
        "."
      ];
      const conditionTargets =
        typeof rootExport === "string" ? [rootExport] : Object.values(rootExport);
      assert(
        conditionTargets.length && conditionTargets.every((target) => target === "./src/index.ts"),
        "数据库包根入口已变化",
      );
      assert(hasOriginalReadSignal(git(cwd, "show", ref + ":" + c.path)), "缺少原函数具名转出");
    }
  }
  return inputs;
}
