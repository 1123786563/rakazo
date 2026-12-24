import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { approval } from "./approval.mjs";
import { budget } from "./budget.mjs";
import { commands } from "./commands.mjs";
import { continuity } from "./continuity.mjs";
import { delivery } from "./delivery.mjs";
import { events } from "./events.mjs";
import { handoff } from "./handoff.mjs";
import { isolated, repo } from "./postgres.mjs";
import { product } from "./product.mjs";
import { races } from "./races.mjs";
import { recovery } from "./recovery.mjs";
import { regression } from "./regression.mjs";
import { databaseRestart } from "./restart.mjs";
import { install } from "./role.mjs";
import { isolation } from "./scope.mjs";

const base = join(repo, ".tmp");
mkdirSync(base, { recursive: true });
const folder = mkdtempSync(join(base, "always-on-run-"));
const write = (name, raw) =>
  writeFileSync(join(folder, `${name}.json`), `${JSON.stringify(raw, null, 2)}\n`);
console.error("Output", relative(repo, folder));
await isolated(async (raw) => {
  const h = await install(raw);
  write("environment", h.environment);
  const groups = {
    events,
    handoff,
    races,
    recovery,
    continuity,
    isolation,
    approval,
    delivery,
    budget,
    product,
    commands,
  };
  if (process.argv.includes("--regression")) groups.regression = regression;
  groups.databaseRestart = databaseRestart;
  for (const [name, fn] of Object.entries(groups)) {
    console.error("Checking", name);
    const result = await fn(h);
    write(name, result);
  }
});
console.error("Passed", relative(repo, folder));
