import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { digest } from "./plan.mjs";

// The board and user-supplied notes must never become shell input.
function run(program, args, cwd = ".", expected = 0) {
  const result = spawnSync(program, args, {
    cwd,
    encoding: "utf8",
    timeout: 480000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: "1" },
  });
  if (result.status !== expected)
    throw Error(
      `校验未通过。请在仓库根目录按卡片命令检查结果，任务保持原状态。${result.error?.code || ""}`,
    );
  return result.stdout;
}

export function fileHash(file, optional = false) {
  if (
    !/^(apps|packages|docs\/super-agent\/implementation)\/[\w./()-]+$/.test(file) ||
    file.split("/").includes("..")
  )
    throw Error("文件超出计划范围");
  let at = ".";
  for (const part of file.split("/")) {
    at = join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat && optional) return null;
    if (!stat || stat.isSymbolicLink()) throw Error(`请核对文件或交接记录：${file}`);
  }
  const bytes = readFileSync(file);
  if (!optional && !bytes.toString().trim()) throw Error(`缺少交付内容：${file}`);
  return digest(bytes);
}

export function deliveryHash(task, guide, optional = false) {
  const main = fileHash(task.file, optional);
  if (!guide.companions?.length) return main;
  const associated = guide.companions.map((file) => [file, fileHash(file)]);
  return digest(JSON.stringify([main, associated]));
}

export function preflight(task, guide) {
  const [location, symbol] = guide.anchor.split(" · ");
  const source = location.split(":")[0];
  const hashes = [...new Set([task.read, source])].map((file) => fileHash(file));
  if (!readFileSync(source, "utf8").includes(symbol))
    throw Error(`源码入口已变化，请核对 ${guide.anchor}`);
  return hashes.join(":");
}

export function parseCheck(task) {
  const [cmd] = task.verify.split("；");
  if (cmd === `git diff --no-index /dev/null ${task.file} | head -40`)
    return ["git", "diff", "--no-index", "--", "/dev/null", task.file];
  if (
    cmd === "git rev-parse HEAD" ||
    cmd === "pnpm --filter @rakazo/db exec prisma validate" ||
    /^pnpm exec tsc --noEmit -p (apps|packages)\/[\w-]+\/tsconfig\.json$/.test(cmd) ||
    (/^pnpm exec vitest run(?: (?:apps|packages)\/[\w./-]+)+$/.test(cmd) && !cmd.includes(".."))
  )
    return cmd.split(" ");
  const poc = /^cd docs\/super-agent\/poc && node (check|lab|server|ui|compare)\.mjs$/.exec(cmd);
  if (poc) return [process.execPath, `${poc[1]}.mjs`];
  throw Error(`未知验证方式，请交负责人复核：${task.id}`);
}

export function requirePassingTargets(targets, suites) {
  for (const target of targets) {
    const absolute = resolve(target);
    const passed = suites.some(
      (test) =>
        (test.name === absolute || test.name.startsWith(absolute + sep)) &&
        test.status === "passed" &&
        test.assertionResults.some((item) => item.status === "passed"),
    );
    if (!passed) throw Error(`该验证路径没有实际通过的测试：${target}`);
  }
}

function vitest(argv) {
  const dir = mkdtempSync(join(tmpdir(), "rakazo-check-"));
  try {
    const path = join(dir, "result.json");
    run("pnpm", [...argv, "--reporter=json", `--outputFile=${path}`]);
    const result = JSON.parse(readFileSync(path, "utf8"));
    if (
      !result.success ||
      !result.numPassedTests ||
      result.numPassedTests !== result.numTotalTests ||
      result.numPendingTestSuites ||
      result.numPendingTests ||
      result.numTodoTests
    )
      throw Error("测试未完整通过，不能用空测试或跳过测试交付");
    requirePassingTargets(argv.slice(3), result.testResults);
    return result.numPassedTests;
  } finally {
    rmSync(dir, { recursive: true });
  }
}

export function verify(task, guide, baseline, existing) {
  const inputs = preflight(task, guide);
  const sha256 = deliveryHash(task, guide);
  if (sha256 === baseline && !existing)
    throw Error("交付文件与领取时相同。已存在等价实现时请先核实验收条件。");
  const [bin, ...args] = parseCheck(task);
  let tests;
  if (args[1] === "vitest") tests = vitest(args);
  else if (bin === process.execPath) run(bin, args, "docs/super-agent/poc");
  else run(bin, args, ".", args[0] === "diff" ? 1 : 0);
  if (sha256 !== deliveryHash(task, guide) || inputs !== preflight(task, guide))
    throw Error("验证期间交付文件或源码入口变化，请复核后重跑");
  return { sha256, check: task.verify.split("；")[0], tests };
}
