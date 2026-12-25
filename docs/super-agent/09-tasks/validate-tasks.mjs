import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./plan.py", import.meta.url));
const run = spawnSync("python3", ["-B", script, ...process.argv.slice(2)], { stdio: "inherit" });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
