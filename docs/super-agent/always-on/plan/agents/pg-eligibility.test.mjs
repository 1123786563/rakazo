import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrationPrefix, temporaryDatabase, testTemplate } from "./pg.mjs";

const file = join(tmpdir(), "pg-eligibility-" + process.pid + ".json");
// A name that passes the wrapper's own ownership rule.
const id = temporaryDatabase("PlanTemplate");
const board = join(import.meta.dirname, "../board.mjs");

function checkout(t, files = { "0001_init": "", "0002_bot_parent": "" }) {
  const tree = mkdtempSync(join(tmpdir(), "pg-eligibility-tree-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const directory = join(tree, "packages/db/prisma/migrations");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "migration_lock.toml"), 'provider = "postgresql"\n');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(directory, name), { recursive: true });
    writeFileSync(join(directory, name, "migration.sql"), text);
  }
  return tree;
}

function baseline(tree) {
  return migrationPrefix(join(tree, "packages/db/prisma/migrations"));
}

function writeRecord(t, tree, overrides = {}) {
  rmSync(file, { force: true });
  writeFileSync(
    file,
    JSON.stringify({ id, ...baseline(tree), expires: Date.now() + 60_000, ...overrides }),
  );
}

function sealedClient({ rowCount = 1, error } = {}) {
  const calls = [];
  return {
    calls,
    query: async (text, values) => {
      calls.push({ text, values });
      if (error) throw error;
      return { rowCount };
    },
  };
}

const lookup = (client, command, args, env, options) =>
  testTemplate(client, command, args, env, { file, ...options });

test("board acceptance and both integration spellings copy a matching template", async (t) => {
  const tree = checkout(t);
  writeRecord(t, tree);
  const client = sealedClient();
  const options = { cwd: tree, boardRoot: tree };

  for (const [command, args] of [
    ["node", [board, "accept", "C", "A01", "2", "proof.json"]],
    ["node", [board, "verify", "A01"]],
    ["node", [board, "submit", "A01", "proof.json"]],
    ["node", [board, "review-local", "A01", "proof.json"]],
    ["pnpm", ["test:integration"]],
    ["pnpm", ["test:integration", "--spec=x.test.ts"]],
    ["pnpm", ["run", "test:integration"]],
    ["pnpm", ["run", "test:integration", "--spec=x.test.ts"]],
  ]) {
    assert.deepEqual(
      await lookup(client, command, args, {}, options),
      { reason: "hit", id },
      [command, ...args].join(" "),
    );
  }
  assert.equal(client.calls.length, 8);
  assert.deepEqual(
    client.calls[0].values[1],
    "always-on-clean-prefix-" + baseline(tree).fingerprint,
  );
});

test("the board matches its own root, not the caller's directory", async (t) => {
  const drifted = checkout(t, { "0001_init": "-- changed", "0002_bot_parent": "" });
  const clean = checkout(t);
  writeRecord(t, clean);
  const client = sealedClient();
  const args = [board, "accept", "C", "A01", "2", "proof.json"];

  assert.deepEqual(await lookup(client, "node", args, {}, { cwd: drifted, boardRoot: clean }), {
    reason: "hit",
    id,
  });
  assert.deepEqual(await lookup(client, "node", args, {}, { cwd: clean, boardRoot: drifted }), {
    reason: "incompatible",
  });
  // An integration run reads the history where it starts.
  assert.deepEqual(
    await lookup(
      client,
      "pnpm",
      ["run", "test:integration"],
      {},
      { cwd: drifted, boardRoot: clean },
    ),
    { reason: "incompatible" },
  );
  // A tree without migrations is never a hit.
  assert.deepEqual(
    await lookup(
      client,
      "node",
      args,
      {},
      { cwd: drifted, boardRoot: join(tmpdir(), "pg-eligibility-absent") },
    ),
    { reason: "incompatible" },
  );
});

test("a board from another checkout cannot borrow this plan's migration history", async (t) => {
  const tree = checkout(t);
  writeRecord(t, tree);
  const client = sealedClient();
  const foreign = join(tree, "board.mjs");
  writeFileSync(foreign, "");
  for (const path of [foreign, "./board.mjs", "missing/board.mjs"]) {
    assert.deepEqual(
      await lookup(client, "node", [path, "accept"], {}, { cwd: tree, boardRoot: tree }),
      { reason: "ineligible" },
    );
  }
  assert.deepEqual(
    await lookup(client, "node", ["probe.mjs"], { RAKAZO_BOARD_PG_PREFIX: "0" }, { cwd: tree }),
    { reason: "ineligible" },
  );
  assert.equal(client.calls.length, 0);
});

test("other worktrees hit only while their own history matches", async (t) => {
  const main = checkout(t);
  const other = checkout(t);
  writeRecord(t, main);
  const client = sealedClient();

  // Same history in a different checkout: the record prepared here applies there too.
  assert.deepEqual(await lookup(client, "pnpm", ["run", "test:integration"], {}, { cwd: other }), {
    reason: "hit",
    id,
  });
  assert.deepEqual(
    await lookup(
      client,
      "node",
      [board, "accept", "C", "A01"],
      {},
      { cwd: other, boardRoot: other },
    ),
    { reason: "hit", id },
  );

  const directory = join(other, "packages/db/prisma/migrations");
  writeFileSync(join(directory, "0001_init/migration.sql"), "-- changed\n");
  assert.deepEqual(
    await lookup(client, "pnpm", ["run", "test:integration"], {}, { cwd: other }),
    { reason: "incompatible" },
    "historical file changed",
  );

  writeFileSync(join(directory, "0001_init/migration.sql"), "");
  mkdirSync(join(directory, "0003_goals"));
  writeFileSync(join(directory, "0003_goals/migration.sql"), "-- deferred\n");
  assert.deepEqual(
    await lookup(client, "pnpm", ["run", "test:integration"], {}, { cwd: other }),
    { reason: "incompatible" },
    "deferred migration added",
  );

  rmSync(join(directory, "0003_goals"), { recursive: true });
  rmSync(join(directory, "0002_bot_parent"), { recursive: true });
  assert.deepEqual(
    await lookup(client, "pnpm", ["run", "test:integration"], {}, { cwd: other }),
    { reason: "incompatible" },
    "historical file removed",
  );
});

test("unsupported commands, opt-outs and opt-ins keep their exact meaning", async (t) => {
  const tree = checkout(t);
  writeRecord(t, tree);
  const client = sealedClient();
  const options = { cwd: tree, boardRoot: tree };

  for (const [command, args] of [
    ["node", [board, "integrate", "A01"]],
    ["node", [board, "review-source", "A01"]],
    ["node", [board, "take", "A"]],
    ["node", ["scripts/migrate-all.mjs"]],
    ["node", ["harness.mjs", "accept", "C", "A01"]],
    ["bun", [board, "accept", "C", "A01"]],
    ["pnpm", ["--filter", "@rakazo/api", "test:integration"]],
    ["pnpm", ["exec", "test:integration"]],
    ["pnpm", ["run", "test:e2e"]],
    ["pnpm", ["run", "--silent", "test:integration"]],
    ["pnpm", ["run", "run", "test:integration"]],
    ["pnpm", ["test:integration:special"]],
    ["npx", ["test:integration"]],
    ["sh", ["-c", "pnpm run test:integration"]],
  ]) {
    assert.deepEqual(
      await lookup(client, command, args, {}, options),
      { reason: "ineligible" },
      [command, ...args].join(" "),
    );
  }
  assert.equal(client.calls.length, 0);

  for (const key of [
    "RAKAZO_BOARD_PG_FRESH",
    "RAKAZO_DB_PACKAGE_DIR",
    "RAKAZO_DEPLOYED_MIGRATIONS",
  ]) {
    for (const [command, args] of [
      ["pnpm", ["run", "test:integration"]],
      ["node", [board, "accept", "C", "A01"]],
    ]) {
      assert.deepEqual(
        await lookup(client, command, args, { [key]: "1" }, options),
        { reason: "fresh" },
        key,
      );
    }
  }

  // A custom script shares only with an explicit opt-in, from its own directory.
  for (const [command, args] of [
    ["node", ["fault-probe.mjs"]],
    ["pnpm", ["run", "test:e2e"]],
    ["node", [board, "integrate", "A01"]],
  ]) {
    assert.deepEqual(
      await lookup(client, command, args, { RAKAZO_BOARD_PG_PREFIX: "1" }, options),
      { reason: "hit", id },
    );
  }
});

test("a missing, expired or malformed record falls back", async (t) => {
  const tree = checkout(t);
  const client = sealedClient();
  const options = { cwd: tree, boardRoot: tree };
  const run = () => lookup(client, "pnpm", ["run", "test:integration"], {}, options);

  rmSync(file, { force: true });
  assert.deepEqual(await run(), { reason: "missing" });
  writeRecord(t, tree, { expires: Date.now() - 1 });
  assert.deepEqual(await run(), { reason: "expired" });
  writeRecord(t, tree, { expires: "soon" });
  assert.deepEqual(await run(), { reason: "expired" });
  writeRecord(t, tree, { expires: undefined });
  assert.deepEqual(await run(), { reason: "expired" });
  writeFileSync(file, "null");
  assert.deepEqual(await run(), { reason: "incompatible" });
  writeFileSync(file, "{not json");
  assert.deepEqual(await run(), { reason: "incompatible" });

  writeRecord(t, tree);
  for (const overrides of [
    { id: "postgres" },
    { id: "" },
    { fingerprint: "b".repeat(64) },
    { fingerprint: "short" },
    { last: undefined },
    { last: "9999_later" },
    { count: baseline(tree).count + 1 },
  ]) {
    writeRecord(t, tree, overrides);
    assert.deepEqual(await run(), { reason: "incompatible" }, JSON.stringify(overrides));
  }
});

test("only a sealed database with the same name and marker is copied", async (t) => {
  const tree = checkout(t);
  writeRecord(t, tree);
  const options = { cwd: tree, boardRoot: tree };
  const run = (client) => lookup(client, "pnpm", ["run", "test:integration"], {}, options);

  // Same name, wrong marker or connectable: the catalog query matches nothing.
  assert.deepEqual(await run(sealedClient({ rowCount: 0 })), { reason: "unverified" });
  const client = sealedClient({ rowCount: 0 });
  await run(client);
  assert.deepEqual(client.calls[0].values, [
    id,
    "always-on-clean-prefix-" + baseline(tree).fingerprint,
  ]);
  // A failing catalog check is not an error the run should surface.
  assert.deepEqual(await run(sealedClient({ error: Error("refused") })), { reason: "unverified" });
});
