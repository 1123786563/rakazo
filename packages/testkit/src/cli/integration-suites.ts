// These refuse anything but the temporary database the shared PostgreSQL wrapper creates
// (docs/super-agent/always-on/plan/agents/pg.mjs), so only an explicit --spec= selects them.
const wrapperOnly = new Set([
  "packages/testkit/src/super-agent/pilot/server.postgres.test.ts",
  "packages/testkit/src/super-agent/pilot/recovery.postgres.test.ts",
]);

/** The suites to run: all of them, or those a filter names, never silently skipping a missing one. */
export function selectIntegrationSuites(suites: string[], specs: string[]): string[] {
  const selected = new Set(specs.length ? [] : suites.filter((suite) => !wrapperOnly.has(suite)));
  for (const spec of specs) {
    const matches = suites.filter((suite) => suite.includes(spec));
    if (!matches.length) throw new Error(`No integration suite matches ${spec}`);
    for (const suite of matches) selected.add(suite);
  }
  return [...selected];
}
