import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

const evidence = resolve(import.meta.dirname, "evidence");
const input = process.argv.slice(2);
const archived = input.length === 0;
const dirs = archived ? ["one", "two"].map((s) => resolve(evidence, s)) : input;
assert.equal(dirs.length, 2, "Expected two records directories");
assert.notEqual(realpathSync(dirs[0]), realpathSync(dirs[1]));
const read = (dir, name) => JSON.parse(readFileSync(resolve(dir, `${name}.json`), "utf8"));
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
assert.notEqual(read(dirs[0], "environment").date, read(dirs[1], "environment").date);
const expected = {
  "wide-reject": 0,
  responsive: 0,
  stale: 1,
  uncertain: 1,
  revoked: 0,
  cascade: 0,
  "electron-save": 1,
  "electron-reject": 0,
  "native-save": 1,
  "native-reject": 0,
};
const runs = dirs.map((dir, index) => {
  const env = read(dir, "environment");
  const sessions = read(dir, "interactions");
  const negative = read(dir, "negative");
  const css = read(dir, "cascade");
  assert(sessions.pass);
  assert.deepEqual(sessions.errors, []);
  assert.deepEqual(sessions.warnings, []);
  assert.equal(sessions.browser, env.browser);
  assert.equal(negative.browser, env.browser);
  assert.equal(sessions.scenarios.flatMap((s) => s.frames).length, 24);
  assert.equal(Object.keys(env.images).length, 18);
  assert.equal(env.nativeControl.results, 1);
  assert.equal(env.nativeControl.status, "passed");
  assert.match(negative.error, /stylex\.create/i);
  assert.equal(negative.visible, 0);
  assert.equal(negative.receipts, 0);
  assert.equal(read(dir, "first").checks.extracted, true);
  assert.equal(read(dir, "disabled").checks.extracted, false);
  assert.equal(sessions.scenarios.length, Object.keys(expected).length);
  assert.deepEqual(
    Object.fromEntries(sessions.scenarios.map((s) => [s.name, s.receipts.length])),
    expected,
  );
  for (const theme of ["dark", "light"]) {
    const { alone, late, ordered, frame } = css[theme];
    assert.notEqual(late.input.borderTopWidth, alone.input.borderTopWidth);
    for (const slot of ["input", "button", "outline"]) {
      assert.deepEqual(ordered[slot], alone[slot]);
      assert.deepEqual(css[theme]["no-reset"][slot], alone[slot]);
    }
    assert.notEqual(css[theme]["no-reset"].heading.fontSize, alone.heading.fontSize);
    assert.notDeepEqual(ordered.paragraph, alone.paragraph);
    assert.deepEqual(frame, alone);
  }
  const locations = {
    "main.tsx": "e2e/main.tsx",
    "workspace.tsx": "e2e/workspace.tsx",
    "host.css": "../../../../apps/web/src/styles.css",
    "state.mjs": "../surfaces/state.mjs",
    "sources.json": "../surfaces/sources.json",
    "fixture.mjs": "../surfaces/fixture.mjs",
    "shell.cjs": "../surfaces/shell.cjs",
    "tailwind.css": "../fusion/tailwind.css",
    "design-tokens.json": "../../04-platforms/design-tokens.json",
    "lingui.config.mjs": "catalog.mjs",
  };
  assert.equal(
    env.priorSummarySha256,
    digest(resolve(import.meta.dirname, "../fusion/summary.tsx")),
  );
  for (const [key, hash] of Object.entries(env.sourceSha256)) {
    if (key === "summary.tsx") continue;
    const filename = resolve(import.meta.dirname, locations[key] ?? key);
    assert.equal(digest(filename), hash, key);
  }
  for (const [key, hash] of Object.entries(env.nativeSourceSha256)) {
    const filename = resolve(
      import.meta.dirname,
      "../surfaces",
      key === "state.mjs" ? key : `native/${key}`,
    );
    assert.equal(digest(filename), hash, key);
  }
  const shared = archived && index === 0 ? read(dirs[1], "environment").images : {};
  for (const [name, image] of Object.entries(env.images)) {
    const useShared = archived && (index === 1 || shared[name]?.sha256 === image.sha256);
    const png = resolve(useShared ? resolve(evidence, "screens") : dir, name);
    const bytes = readFileSync(png);
    assert.equal(bytes.readUInt32BE(16), image.width, name);
    assert.equal(bytes.readUInt32BE(20), image.height, name);
    assert.equal(digest(png), image.sha256, name);
  }
  return {
    base: env.base,
    sources: env.sourceSha256,
    nativeSources: env.nativeSourceSha256,
    compiledMessages: env.compiledMessages,
    electron: env.electron,
    doctor: env.doctor,
    build: read(dir, "first"),
    controls: read(dir, "disabled"),
    web: env.web,
    mobile: env.mobile,
    css,
    negative,
    cases: sessions.scenarios.map((s) => {
      assert(s.pass, s.name);
      const decisions = s.network.filter((e) => e.path === "/answer").map((e) => e.status);
      const expectedDecisions =
        s.name === "stale"
          ? [409, 200]
          : ["revoked", "responsive", "cascade"].includes(s.name)
            ? []
            : [200];
      assert.deepEqual(decisions, expectedDecisions, s.name);
      if (s.name === "stale") assert.equal(s.receipts[0].version, 2);
      if (s.name.startsWith("electron-") || s.name.startsWith("native-")) {
        assert(s.host.sandbox && s.host.contextIsolation && !s.host.nodeIntegration);
        assert.deepEqual(s.globals, ["undefined", "undefined"]);
        assert(s.observers);
        if (s.name.startsWith("native-")) assert(s.native);
      }
      if (s.observers) {
        assert.equal(s.observers.web, s.observers.electron);
        if (s.native) assert.equal(s.native.final, s.observers.web);
        assert(s.network.some((e) => e.event === "goal.changed" && e.listeners === 2));
      }
      return {
        name: s.name,
        decisions,
        receipts: s.receipts,
        observers: s.observers,
        native: s.native,
        frames: s.frames.map(({ label, width, height, theme, overflow, layout }) => {
          assert.equal(overflow, 0, label);
          return [label, width, height, theme, layout.chat?.w, layout.inspector?.w];
        }),
      };
    }),
  };
});
assert.deepEqual(runs[0], runs[1]);
console.log(
  JSON.stringify({
    rounds: 2,
    scenariosPerRound: runs[0].cases.length,
    framesPerRound: runs[0].cases.flatMap((s) => s.frames).length,
    receipts: Object.fromEntries(runs[0].cases.map((s) => [s.name, s.receipts.length])),
    host: "shared typography changed",
    status: "PASS",
  }),
);
