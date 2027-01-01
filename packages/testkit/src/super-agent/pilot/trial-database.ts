import { ClientError } from "@rakazo/core";

/** The shared PostgreSQL container answers on one loopback address with a named database. */
const SHARED_POSTGRES = { host: "127.0.0.1", port: "5541" };
/** A temporary database, optionally followed by the hexadecimal suffix of a test copy. */
const TEMPORARY_DATABASE =
  /^(rakazo_(?:[a-j]_[0-9a-f]{32}|x[0-9a-f]{12}_[0-9a-f]{20}))(?:_([0-9a-f]{21,32}))?$/;

function refuse(message: string): never {
  throw new ClientError(
    "FORBIDDEN",
    `temporary_database_required: ${message}`,
    "temporary_database_required",
  );
}

type TemporaryDatabase = { name: string; template: string; copy: boolean };

/** Reads a shared-PG temporary database URL, or the test copy the framework made of it. */
function temporaryDatabase(url: string | undefined, label: string): TemporaryDatabase {
  if (!url) {
    refuse(`${label} is not set`);
  }
  const parsed = URL.parse(url);
  const match =
    parsed?.protocol === "postgres:" &&
    parsed.hostname === SHARED_POSTGRES.host &&
    parsed.port === SHARED_POSTGRES.port &&
    parsed.search === "" &&
    parsed.hash === ""
      ? TEMPORARY_DATABASE.exec(parsed.pathname.slice(1))
      : null;
  if (!match) {
    refuse(`${label} is not a temporary database`);
  }
  const name = parsed!.pathname.slice(1);
  return { name, template: match[1]!, copy: match[2] !== undefined };
}

/** The wrapper's temporary database must be set and be the database the app is connected to. */
export function trialDatabase(databaseUrl: string | undefined) {
  const wrapper = temporaryDatabase(
    process.env.RAKAZO_BOARD_POSTGRES_URL,
    "the wrapper's temporary database",
  );
  if (wrapper.copy) {
    refuse("the wrapper's temporary database must not be a test copy");
  }
  const trial = temporaryDatabase(databaseUrl, "the trial database");
  if (trial.template !== wrapper.template) {
    refuse("the trial database is not the wrapper's temporary database or its test copy");
  }
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (temporaryDatabase(ownerUrl, "the trial owner database").name !== trial.name) {
    refuse("the owner database is not the trial database");
  }
  // PostgreSQL keeps 63 bytes of an identifier, so a test copy's name may be cut short.
  return { ownerUrl: ownerUrl!, name: trial.name.slice(0, 63), copy: trial.copy };
}

// Pilot tests install triggers and reset fixture tables. Only the per-file
// copy created by the integration harness is disposable.
export function pilotTestDatabase() {
  const database = trialDatabase(process.env.DATABASE_URL);
  if (!database.copy || process.env.COPY_TEST_DATABASE !== "1") {
    refuse("pilot tests require a private copy of the wrapper database");
  }
  return database;
}
