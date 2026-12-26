import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL("../../../../../", import.meta.url));
const projects = [
  "package.json",
  "{packages,apps}/*/package.json",
  "infra/{updater,sandboxes/*}/package.json",
];
const read = (path) => readFileSync(path, "utf8");

// Give each clean checkout its own workspace links, bin shims, caches and generated code.
// Only the installed third-party package directories are shared. Never run an install here.
export function linkDependencies(destination, source = workspace) {
  const target = realpathSync(destination);
  const origin = realpathSync(source);
  assert.notEqual(target, origin, "目标必须是独立检出");
  const store = join(origin, "node_modules/.pnpm");
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs"]) {
    assert(read(join(target, file)) === read(join(origin, file)), file + " 不一致");
  }
  const installed = read(join(store, "lock.yaml"));
  assert(installed && read(join(origin, "pnpm-lock.yaml")).endsWith(installed), "依赖与锁文件不符");
  const directories = [];
  for (const file of globSync(projects, { cwd: target })) {
    const path = dirname(file);
    const from = JSON.parse(read(join(origin, file)));
    const to = JSON.parse(read(join(target, file)));
    for (const name of [
      "name",
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      assert.deepEqual(to[name], from[name], file + " 依赖不一致");
    }
    const modules = join(path, "node_modules");
    assert.equal(realpathSync(join(target, path)), resolve(target, path), "拒绝通过目录链接写入");
    assert(!lstatSync(join(target, modules), { throwIfNoEntry: false }), modules + " 已存在");
    if (existsSync(join(origin, modules))) directories.push(modules);
  }
  assert(directories.includes("node_modules"), "缺少根项目或已安装的依赖");

  const copy = { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true };
  for (const modules of directories) {
    const from = join(origin, modules);
    const to = join(target, modules);
    mkdirSync(to);
    for (const entry of readdirSync(from)) {
      if (!entry.startsWith(".") || entry === ".bin") {
        cpSync(join(from, entry), join(to, entry), copy);
      }
    }
  }
  const local = join(target, "node_modules/.pnpm");
  mkdirSync(local);
  for (const entry of readdirSync(store, { withFileTypes: true })) {
    const path = join(store, entry.name);
    const dest = join(local, entry.name);
    // Hoisted @rakazo links are relative to this checkout, just like direct workspace links.
    if (entry.name === "node_modules" || entry.name === "lock.yaml") cpSync(path, dest, copy);
    else if (entry.isDirectory()) symlinkSync(path, dest, "dir");
  }
  return directories.length;
}

if (import.meta.main) {
  assert(process.argv.length === 3, "用法 deps.mjs 全新检出目录");
  console.log("已准备独立的项目依赖链接", linkDependencies(process.argv[2]));
}
