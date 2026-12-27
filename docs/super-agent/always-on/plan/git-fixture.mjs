import { mkdtempSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./evidence.mjs";

export function gitFixture(t, branch = "main") {
  // Production helpers and the board CLI must see the same isolated repository as the test.
  const env = process.env;
  process.env = {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    RAKAZO_BOARD_WORKTREE: "0",
  };
  t.after(() => {
    process.env = env;
  });
  const cwd = mkdtempSync(join(tmpdir(), "always-on-plan-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-q", "--template=", "-b", branch);
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", "fixture@example.invalid");
  return cwd;
}
