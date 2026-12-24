import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { hash, root } from "./plan.mjs";

function snapshot(card, read) {
  return hash(JSON.stringify(card.files.map((file) => [file, hash(read(file))])));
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

export function verify(card, cwd = root) {
  const files = workspaceFiles(card, cwd);
  const args = card.pg
    ? ["test:integration", "--spec=" + card.test]
    : ["exec", "vitest", "run", card.test];
  assert.equal(card.command, ["pnpm", ...args].join(" "), "自测命令与测试类型不符");
  const postgresUrl = card.pg ? process.env.RAKAZO_BOARD_POSTGRES_URL : undefined;
  if (postgresUrl) {
    const url = new URL(postgresUrl);
    assert(
      url.protocol === "postgres:" &&
        url.hostname === "127.0.0.1" &&
        url.port === "5541" &&
        /^\/rakazo_[a-e]_[a-f0-9]{32}$/.test(url.pathname) &&
        !url.search &&
        !url.hash,
      "使用共享 PostgreSQL 的独立测试库 rakazo_<代号>_<32位十六进制标识>",
    );
  }
  const result = spawnSync("pnpm", args, {
    cwd,
    env: {
      ...process.env,
      CI: "1",
      NO_COLOR: "1",
      CI_POSTGRES_URL: postgresUrl ?? "",
      VERIFY_PROVIDERS: "",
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
  const passed = countPassed(result.stdout);
  const regression = card.regression
    ? verify(
        {
          files: [card.regression],
          test: card.regression,
          command: "pnpm exec vitest run " + card.regression,
        },
        cwd,
      )
    : null;
  assert.equal(files, workspaceFiles(card, cwd), "测试期间卡内文件发生变化");
  return {
    command: card.command,
    exit: 0,
    passed,
    skipped: 0,
    files,
    output: hash(result.stdout + result.stderr),
    ...(regression ? { regression } : {}),
  };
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
  if (card.regression) assert(files.includes(card.regression), "缺少触发器隐私穷举测试变更");
  if (card.scope.length)
    assert(
      card.scope.some((s) => files.includes(s.file)),
      "实现文件没有改动",
    );
  const extra = files.filter((f) => !card.files.includes(f));
  assert.equal(extra.length, 0, "超出卡片写入范围 " + extra.join(" "));
}

export function verifyChanges(card, base, cwd = root) {
  assert(typeof base === "string" && /^[a-f0-9]{40}$/.test(base), "缺少领取时的基线");
  const changed = git(cwd, "diff", "--name-only", "--no-renames", "-z", base, "--");
  const added = git(cwd, "ls-files", "--others", "--exclude-standard", "-z", "--", ...card.files);
  validateScope(card, (changed + added).split("\0").filter(Boolean));
}

export function verifyRevision(card, proof, cwd = root) {
  const { base, head } = proof;
  assert(/^[a-f0-9]{40}$/.test(base) && /^[a-f0-9]{40}$/.test(head) && base !== head, "提交号无效");
  assert.equal(git(cwd, "rev-parse", "HEAD"), head, "请在被验收提交上复验");
  assert.equal(
    git(cwd, "status", "--porcelain", "--untracked-files=no"),
    "",
    "复核时请使用干净的提交",
  );
  assert.equal(git(cwd, "merge-base", base, head), base, "基线不是被验收提交的祖先");
  const changed = git(cwd, "diff", "--name-only", "--no-renames", "-z", base, head, "--")
    .split("\0")
    .filter(Boolean);
  validateScope(card, changed);
  const committed = snapshot(card, (file) =>
    execFileSync("git", ["show", head + ":" + file], { cwd, maxBuffer: 16 * 1024 * 1024 }),
  );
  assert.equal(committed, workspaceFiles(card, cwd), "工作文件与验收提交不一致");
  return committed;
}
