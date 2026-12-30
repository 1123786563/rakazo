import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { newlyUnreferenced } from "../../../../scripts/checks/no-unreferenced-exports.mjs";
import {
  loadRules,
  readBaseline,
  report,
  scan,
  violations,
} from "../../../../scripts/checks/ratchets.mjs";
import { validateDatabase } from "./agents/pg.mjs";
import { dir, hash, root } from "./plan.mjs";

import { countReportedTests, integrationEntry } from "./run-report.mjs";

const [sizeRule] = await loadRules(undefined, "max-file-lines");
const integrationHarness = join(dir, "../../../..", integrationEntry);

function snapshot(card, read) {
  return hash(JSON.stringify(card.files.map((file) => [file, hash(read(file))])));
}

// The card files as Git stores them at one exact commit, independent of the checkout.
export function revisionFiles(card, cwd, head) {
  return snapshot(card, (file) =>
    execFileSync("git", ["show", `${head}:${file}`], { cwd, maxBuffer: 16 * 1024 * 1024 }),
  );
}

export function workspaceFiles(card, cwd = root) {
  return snapshot(card, (file) => {
    const path = join(cwd, file);
    assert(
      lstatSync(path).isFile() && realpathSync(path) === join(realpathSync(cwd), file),
      "拒绝链接或非普通文件 " + file,
    );
    return readFileSync(path);
  });
}

export function countPassed(raw) {
  const log = stripVTControlCharacters(raw);
  const counts = Array.from(log.matchAll(/^\s*Tests\s+(\d+) passed \((\d+)\)\s*$/gm));
  assert.equal(counts.length, 1, "无法证明所有测试通过。检查跳过项和 Vitest 输出");
  assert.equal(counts[0][1], counts[0][2], "存在未运行用例");
  assert(
    Number(counts[0][1]) >= 2 && /^\s*Test Files\s+1 passed \(1\)\s*$/m.test(log),
    "正反例应在指定文件中实际通过",
  );
  return Number(counts[0][1]);
}

export function verify(card, cwd = root, pgOwner, head = git(cwd, "rev-parse", "HEAD")) {
  assert.equal(git(cwd, "rev-parse", "HEAD"), head, "测试提交已变化");
  const files = workspaceFiles(card, cwd);
  const args = card.pg
    ? ["test:integration", "--spec=" + card.test]
    : ["exec", "vitest", "run", card.test];
  assert.equal(card.command, ["pnpm", ...args].join(" "), "自测命令与测试类型不符");
  const postgresUrl = card.pg
    ? validateDatabase(process.env.RAKAZO_BOARD_POSTGRES_URL, pgOwner)
    : undefined;
  const { result, raw, launch } = runSuite(card, cwd, args, postgresUrl);
  const passed = countReportedTests(JSON.parse(raw), cwd, card.test);
  assert.equal(passed, countPassed(result.stdout), "测试报告与日志数量不符");
  const regression = card.regression
    ? verify({ ...card.regressionSuite, files: [card.regression] }, cwd, pgOwner, head)
    : null;
  const companions = card.companionSuites?.map((entry) =>
    verify({ ...entry, files: [entry.test] }, cwd, pgOwner, head),
  );
  assert.equal(files, workspaceFiles(card, cwd), "测试期间卡内文件发生变化");
  assert.equal(git(cwd, "rev-parse", "HEAD"), head, "测试提交已变化");
  return {
    execution: { head, suite: card.test, report: hash(raw), ...(launch ? { launch } : {}) },
    command: card.command,
    exit: 0,
    passed,
    skipped: 0,
    files,
    output: hash(result.stdout + result.stderr),
    ...(regression ? { regression } : {}),
    ...(companions ? { companions } : {}),
  };
}

function runSuite(card, cwd, args, postgresUrl) {
  const directory = mkdtempSync(join(tmpdir(), "rakazo-board-report-"));
  try {
    const report = join(directory, "vitest.json");
    const reporters = ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`];
    // Older checkouts lack JSON reporting. Use the board's harness with the checkout's cwd.
    const command = card.pg
      ? ["exec", "tsx", integrationHarness, "--integration", ...args.slice(1)]
      : [...args, ...reporters];
    const launch = card.pg
      ? {
          boardHead: git(dir, "rev-parse", "HEAD"),
          harnessHash: hash(readFileSync(integrationHarness)),
          argv: [
            "pnpm",
            ...command.map((arg) =>
              arg === integrationHarness ? "$BOARD_ROOT/" + integrationEntry : arg,
            ),
          ],
        }
      : undefined;
    const result = spawnSync("pnpm", command, {
      cwd,
      env: {
        ...process.env,
        CI: "1",
        NO_COLOR: "1",
        CI_POSTGRES_URL: postgresUrl ?? "",
        VERIFY_PROVIDERS: "",
        RAKAZO_BOARD_VITEST_REPORT: card.pg ? report : "",
      },
      maxBuffer: 16 * 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.stderr.write((result.stdout + result.stderr).slice(-3000));
      throw Error("自测未通过，保留原领取状态");
    }
    assert(existsSync(report), "缺少 Vitest JSON 报告");
    if (launch) {
      assert.equal(git(dir, "rev-parse", "HEAD"), launch.boardHead, "测试期间看板提交已变化");
      assert.equal(
        hash(readFileSync(integrationHarness)),
        launch.harnessHash,
        "测试期间入口已变化",
      );
    }
    return { result, raw: readFileSync(report, "utf8"), launch };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trimEnd();
}

export function validateScope(card, files) {
  assert(files.includes(card.test), "差异中缺少本卡测试");
  if (card.regression)
    assert(files.includes(card.regression), "缺少配套回归变更 " + card.regression);
  for (const entry of card.companionSuites ?? [])
    if (entry.readOnly) assert(!files.includes(entry.test), "配套回归必须保持原样 " + entry.test);
    else assert(files.includes(entry.test), "缺少配套回归变更 " + entry.test);
  if (card.scope.length)
    assert(
      card.scope.some((s) => files.includes(s.file)),
      "实现文件没有改动",
    );
  const extra = files.filter((f) => !card.files.includes(f));
  assert.equal(extra.length, 0, "超出卡片写入范围 " + extra.join(" "));
  if (card.neverRemoteAddition)
    assert(files.includes(card.neverRemoteAddition.file), "缺少密封列登记");
  for (const file of card.required ?? []) assert(files.includes(file), "完整集成缺少变更 " + file);
}

export function validateNeverRemoteAddition(card, before, after) {
  if (!card.neverRemoteAddition) return;
  const { column } = card.neverRemoteAddition;
  const prior = JSON.parse(before);
  const next = JSON.parse(after);
  assert(!prior.neverRemote.includes(column), "密封列已登记，请核对领取基线");
  assert.equal(
    next.neverRemote.filter((entry) => entry === column).length,
    1,
    "密封列须仅登记一次",
  );
  assert.deepEqual(
    { ...next, neverRemote: next.neverRemote.filter((entry) => entry !== column) },
    prior,
    "范围补遗只允许在 neverRemote 新增本卡密封列",
  );
}

export function verifyChanges(card, { base, preparing, preparedHead }, cwd = root, source) {
  assert(typeof base === "string" && /^[a-f0-9]{40}$/.test(base), "缺少领取时的基线");
  if (source) base = source.base;
  const changed = source
    ? source.files.join("\0")
    : git(cwd, "diff", "--name-only", "--no-renames", "-z", base, "--");
  const added = git(cwd, "ls-files", "--others", "--exclude-standard", "-z", "--", ...card.files);
  const files = (changed + added).split("\0").filter(Boolean);
  validateScope(card, files);
  if (card.neverRemoteAddition) {
    const { file } = card.neverRemoteAddition;
    validateNeverRemoteAddition(
      card,
      git(cwd, "show", base + ":" + file),
      readFileSync(join(cwd, file)),
    );
  }
  const sizes = scan([sizeRule], files, cwd).get(sizeRule.name);
  const oversized = violations(readBaseline(sizeRule), sizes);
  if (oversized.length) throw Error(report(sizeRule, oversized));
  // Both rounds must pass scoped lint before the wider CI run.
  if (preparing || preparedHead || card.required) {
    const checked = spawnSync(
      "pnpm",
      ["exec", "biome", "check", "--diagnostic-level=error", ...card.files],
      { cwd, encoding: "utf8" },
    );
    if (checked.error) throw checked.error;
    if (checked.status !== 0) {
      const log = (checked.stdout + checked.stderr).slice(-3000);
      throw Error(log + "\n本卡文件未通过 Biome 检查，请修复后重跑 check-changes " + card.id);
    }
  }
  const sources = files.filter((file) => /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/.test(file));
  if (!sources.some((file) => !file.includes(".test."))) return;
  const prior = new Set(
    git(cwd, "ls-tree", "-r", "-z", "--name-only", base, "--", ...sources).split("\0"),
  );
  const before = new Map(
    sources.map((file) => [file, prior.has(file) ? git(cwd, "show", base + ":" + file) : ""]),
  );
  const entries = newlyUnreferenced(cwd, before);
  assert(
    !entries.length,
    "本卡新增未引用导出，请移除多余导出或接入真实调用方 " + entries.join(" "),
  );
}

export function verifyRevision(card, proof, cwd = root, source) {
  const { base, head } = proof;
  assert(
    /^[a-f0-9]{40}$/.test(base) &&
      /^[a-f0-9]{40}$/.test(head) &&
      (base !== head || (source && base === head && source.base !== head)),
    "提交号无效",
  );
  assert.equal(git(cwd, "rev-parse", "HEAD"), head, "请在被验收提交上复验");
  assert.equal(
    git(cwd, "status", "--porcelain", "--untracked-files=no"),
    "",
    "复核时请使用干净的提交",
  );
  assert.equal(git(cwd, "merge-base", base, head), base, "基线不是被验收提交的祖先");
  const changed = source
    ? source.files
    : git(cwd, "diff", "--name-only", "--no-renames", "-z", base, head, "--")
        .split("\0")
        .filter(Boolean);
  validateScope(card, changed);
  if (card.neverRemoteAddition) {
    const { file } = card.neverRemoteAddition;
    validateNeverRemoteAddition(
      card,
      git(cwd, "show", base + ":" + file),
      git(cwd, "show", head + ":" + file),
    );
  }
  const committed = revisionFiles(card, cwd, head);
  assert.equal(committed, workspaceFiles(card, cwd), "工作文件与验收提交不一致");
  return committed;
}
