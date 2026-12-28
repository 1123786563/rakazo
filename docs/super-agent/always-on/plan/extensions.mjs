import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { comparable, renderCard, writeBook } from "./books.mjs";
import { bookPath, dir, extend, preflight } from "./plan.mjs";

const root = join(dir, "../08-tasks");
const folder = join(root, "extensions");
export function onDisk(base) {
  const rows = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === "README.md") continue;
    assert(entry.isDirectory() && /^X\d{4,}$/.test(entry.name), "检查增补任务目录 " + entry.name);
    const spec = JSON.parse(readFileSync(join(folder, entry.name, "spec.json"), "utf8"));
    assert.equal(spec.id, entry.name, "任务号和目录不符");
    rows.push(spec);
  }
  const plan = extend(base, rows);
  for (const c of plan.cards.slice(base.cards.length)) {
    preflight(plan, c, { allowPlannedSource: true });
    writeBook(plan, c, true);
  }
  return rows;
}
export function publish(plan, c) {
  assert(c.extension, "只能单独导出增补任务");
  const file = join(root, bookPath(c));
  const target = dirname(file);
  const markdown = renderCard(plan, c, { published: true });
  // Keep both files invisible to sync until the whole directory can be published.
  const pending = mkdtempSync(join(root, ".publish-" + c.id + "-"));
  try {
    writeFileSync(join(pending, "spec.json"), JSON.stringify(c.spec, null, 2) + "\n");
    writeFileSync(join(pending, basename(file)), markdown);
    try {
      renameSync(pending, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      const spec = join(target, "spec.json");
      // Compare both before repairing a missing file. An incompatible export stays untouched.
      if (existsSync(spec))
        assert.deepEqual(JSON.parse(readFileSync(spec, "utf8")), c.spec, "已有不同规格，拒绝覆盖");
      if (existsSync(file))
        assert(
          comparable(readFileSync(file, "utf8")) === comparable(markdown),
          "已有不同任务书，拒绝覆盖",
        );
      for (const path of [spec, file]) {
        if (existsSync(path)) continue;
        try {
          linkSync(join(pending, basename(path)), path);
        } catch (conflict) {
          if (conflict.code !== "EEXIST") throw conflict;
        }
      }
      assert.deepEqual(JSON.parse(readFileSync(spec, "utf8")), c.spec);
      writeBook(plan, c, true);
    }
    return bookPath(c);
  } finally {
    rmSync(pending, { recursive: true, force: true });
  }
}
