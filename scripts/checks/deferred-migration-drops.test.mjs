import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const migrations = new URL("../../packages/db/prisma/migrations/", import.meta.url);
const historical = new Set([
  "0008_team_computers",
  "0011_voice_credential_provider_unique",
  "20260823200000_generalize_workspace_memory_provider",
  "20260825140000_routine_multi_schedule_and_run_routine_id",
  "20260830200000_space_scope_names_and_user_credentials",
  "20260901120000_messaging_surface",
  "20260908090000_message_reaction",
  "20261021000000_cloud_agent_followup_dispatched_at",
  "20261025140000_drop_space_backup_models",
  "20261025180000_drop_model_preference_default",
  "20261025200000_account_settings",
  "20261102120000_drop_unused_referral_tables",
  "20261103120000_drop_dead_bot_and_referral_columns",
]);

function needsDeferred(sql) {
  return !/^-- deferred\r?(?:\n|$)/.test(sql) && dropsTableOrColumn(sql);
}

function dropsTableOrColumn(sql) {
  const tokens =
    /--[^\r\n]*|\/\*|\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$|e'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|[^"])*"|'(?:''|[^'])*'|[\w\u0080-\uffff][\w$\u0080-\uffff]*|\S/gi;
  const comments = /\/\*|\*\//g;
  let previous = "";
  let alterTable = false;
  let alterColumn = false;
  let statement = "";
  let routine = false;
  for (let match = tokens.exec(sql); match; match = tokens.exec(sql)) {
    const [token] = match;
    if (token.startsWith("--")) continue;
    if (token === "/*") {
      comments.lastIndex = tokens.lastIndex;
      let depth = 1;
      while (depth) {
        const boundary = comments.exec(sql);
        assert.ok(boundary, "Unterminated SQL comment");
        depth += boundary[0] === "/*" ? 1 : -1;
      }
      tokens.lastIndex = comments.lastIndex;
      continue;
    }
    if (token.startsWith("$") && token.length > 1) {
      const end = sql.indexOf(token, tokens.lastIndex);
      assert.notEqual(end, -1, "Unterminated dollar quote");
      const executable = statement === "DO" || (routine && previous === "AS");
      if (executable && dropsTableOrColumn(sql.slice(tokens.lastIndex, end))) return true;
      tokens.lastIndex = end + token.length;
    }
    const word = token.toUpperCase();
    if (previous === "DROP") {
      if (word === "TABLE" || word === "COLUMN") return true;
      // ALTER TABLE also accepts DROP [IF EXISTS] name without COLUMN.
      if (alterTable && !alterColumn && word !== "CONSTRAINT") return true;
    }
    if (!statement) statement = word;
    if (previous === "ALTER" && word === "TABLE") alterTable = true;
    if (alterTable && word === "ALTER") alterColumn = true;
    if (word === "," || word === ";") alterColumn = false;
    if (statement === "CREATE" && (word === "FUNCTION" || word === "PROCEDURE")) routine = true;
    if (word === ";") {
      statement = "";
      routine = false;
      alterTable = false;
    }
    previous = word;
  }
  return false;
}

test("explicit SQL table and column drops use the deferred migration marker", () => {
  const violations = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !historical.has(entry.name))
    .map((entry) => `${entry.name}/migration.sql`)
    .filter((file) => needsDeferred(readFileSync(new URL(file, migrations), "utf8")));
  assert.deepEqual(violations, [], "Put -- deferred on the first line of each listed migration.");
});

test("detects explicit drops and distinguishes quoted text and comments", () => {
  assert.equal(needsDeferred("SELECT $$--$$; DROP TABLE logs;"), true);
  assert.equal(needsDeferred("SELECT $text$/*$text$; ALTER TABLE t DROP old;"), true);
  assert.equal(needsDeferred("SELECT E'it\\'s --'; DROP TABLE t;"), true);
  assert.equal(
    needsDeferred("DO $body$ BEGIN ALTER TABLE t DROP IF EXISTS old; END $body$;"),
    true,
  );
  assert.equal(needsDeferred("SELECT $text$DROP TABLE ignored$text$;"), false);
  assert.equal(
    needsDeferred("ALTER TABLE t ALTER COLUMN v DROP DEFAULT, DROP CONSTRAINT old;"),
    false,
  );
  assert.equal(needsDeferred("ALTER TABLE t ALTER v DROP NOT NULL; DROP INDEX idx;"), false);
  assert.equal(needsDeferred('ALTER TABLE t DROP "old";'), true);
  assert.equal(needsDeferred('ALTER TABLE "items" DROP /* note */ COLUMN "old";'), true);
  assert.equal(needsDeferred("DROP /* -- */ TABLE old;"), true);
  assert.equal(needsDeferred("DO $$ BEGIN DROP TABLE old; END $$;"), true);
  assert.equal(needsDeferred("\n-- deferred\nDROP TABLE old;"), true);
  assert.equal(needsDeferred("-- deferred\r\nDROP TABLE old;"), false);
  assert.equal(
    needsDeferred(`SELECT 'DROP TABLE'; /* DROP /* nested */ COLUMN */ DROP INDEX old;`),
    false,
  );
});

test("distinguishes column names and column attributes in ALTER TABLE", () => {
  assert.equal(needsDeferred("ALTER TABLE t DROP identity;"), true);
  assert.equal(
    needsDeferred("ALTER TABLE t ALTER COLUMN id DROP IDENTITY, DROP expression;"),
    true,
  );
  assert.equal(needsDeferred("ALTER TABLE t ALTER id DROP IDENTITY IF EXISTS;"), false);
  assert.equal(needsDeferred("ALTER TABLE t ALTER COLUMN x DROP EXPRESSION;"), false);
});

test("scans dollar-quoted routines without treating upsert data as a DO block", () => {
  assert.equal(
    needsDeferred(
      "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET body = $$DROP TABLE abc;$$;",
    ),
    false,
  );
  assert.equal(
    needsDeferred("CREATE FUNCTION f() RETURNS void AS $$ DROP TABLE logs; $$ LANGUAGE sql;"),
    true,
  );
});
