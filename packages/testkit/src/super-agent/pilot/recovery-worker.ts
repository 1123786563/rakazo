import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { claim } from "./claim.js";
import { createTestApp, mountTrial } from "./server.js";
import { pilotTestDatabase } from "./trial-database.js";

/**
 * One pilot process of `recovery.postgres.test.ts`, which starts it as its own child on the
 * test's database. Nothing else imports this file.
 *
 * - `mount` boots the trial application and mounts the card's one round. The test kills the
 *   process with SIGKILL at its breakpoint, so the crashing process never reports.
 * - `claim <task> <revision>` asks the join function for the right and changes nothing else.
 */
type Mode = "mount" | "claim";

type Report = {
  mode: Mode;
  ok: boolean;
  error?: string;
  claim?: boolean;
  readers?: number;
  approval?: boolean;
  failures?: string[];
  requests?: number;
  sdkAttempts?: number;
};

/** The line the test reads; every other output of the application goes past it. */
const marker = "@pilot-recovery ";
const redact = (text: string) =>
  text.replaceAll(/postgres:\/\/[^@\s]*@/g, "postgres://<redacted>@");

async function run(mode: Mode, task: string, revision: string): Promise<Report> {
  pilotTestDatabase();
  if (mode === "claim") {
    return { mode, ok: true, claim: await claim(task, Number(revision)) };
  }
  const app = await createTestApp({ fault: true });
  try {
    const observation = await mountTrial(app, { synthetic: true, readers: 2 });
    return {
      mode,
      ok: true,
      readers: observation.readers,
      approval: observation.approval,
      failures: app.failures,
      requests: app.endpoint.requests.length,
      sdkAttempts: app.sdkAttempts(),
    };
  } finally {
    await app.close();
  }
}

async function main(mode: string, task: string, revision: string): Promise<number> {
  let report: Report;
  try {
    if (mode !== "mount" && mode !== "claim") {
      throw new Error(`unknown pilot process mode: ${mode}`);
    }
    report = await run(mode, task, revision);
  } catch (error) {
    report = { mode: mode as Mode, ok: false, error: redact(String(error)) };
  }
  await new Promise<void>((resolve) =>
    process.stdout.write(`${marker}${JSON.stringify(report)}\n`, () => resolve()),
  );
  return report.ok ? 0 : 1;
}

const entered = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (entered) {
  process.exitCode = await main(
    process.argv[2] ?? "",
    process.argv[3] ?? "",
    process.argv[4] ?? "",
  );
  // A handle the application left open must not keep the test waiting for this process.
  setTimeout(() => process.exit(3), 30_000).unref();
}
