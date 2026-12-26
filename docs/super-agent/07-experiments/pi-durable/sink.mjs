import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// A separate durable sink. No session, transaction or rollback is shared with either driver.
export const variants = [
  "default",
  "blind",
  "dedup",
  "lookup",
  "unknown",
  "revoked",
  "expired",
  "changed",
  "inconclusive",
];
export const request = { to: "owner", document: "comparison-v1" };
export const instant = "2026-12-25T00:00:00.000Z";
export const deadline = "2026-12-25T00:01:00.000Z";
export const kill = () => process.kill(process.pid, "SIGKILL");

export function sink(path) {
  const db = new DatabaseSync(join(path, "receiver.sqlite"));
  db.exec(
    "PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS events (kind TEXT, value TEXT); CREATE TABLE IF NOT EXISTS effects (k TEXT, digest TEXT);",
  );
  const mark = (kind, value = "") =>
    db.prepare("INSERT INTO events VALUES(?,?)").run(kind, String(value));
  const count = (kind) => db.prepare("SELECT count(*) n FROM events WHERE kind=?").get(kind).n;
  const present = (key, digest) =>
    !!db.prepare("SELECT 1 FROM effects WHERE k=? AND digest=?").get(key, digest);
  function post(key, digest, dedup) {
    mark("post", key);
    db.exec("BEGIN IMMEDIATE");
    if (!dedup || !present(key, digest))
      db.prepare("INSERT INTO effects VALUES(?,?)").run(key, digest);
    db.exec("COMMIT");
  }
  function report() {
    const trace = db.prepare("SELECT kind,value FROM events ORDER BY rowid").all();
    return {
      models: count("model"),
      bodies: count("body"),
      posts: count("post"),
      effects: db.prepare("SELECT count(*) n FROM effects").get().n,
      keys: new Set(trace.filter((e) => e.kind === "post").map((e) => e.value)).size,
      lookups: count("lookup"),
      trace: trace.map(({ kind, value }) =>
        kind === "post" || !value ? kind : `${kind}.${value}`,
      ),
    };
  }
  return { mark, count, post, present, report, close: () => db.close() };
}

export function identity(api) {
  return {
    key: api.goalActionKey("research", "deliver", { file: "r1" }, "first"),
    digest: api.goalActionRequestDigest(request),
  };
}

// Trusted recovery policy, never consulted by the synthetic model. A single lookup per wake.
export function decide(api, s, mode, prior) {
  if (mode === "blind") return "retrySameKey";
  if (mode === "default") return "review";
  const evidence = {
    state: "uncertain",
    conflict:
      mode === "changed" &&
      api.goalActionRequestDigest({ ...request, to: "other" }) !== prior.digest,
  };
  const caps = {
    lookup: ["lookup", "revoked", "inconclusive"].includes(mode),
    readPermitted: mode !== "revoked",
    writePermitted: mode !== "revoked",
    dedupUntil: mode === "dedup" ? deadline : mode === "expired" ? instant : null,
  };
  const choice = api.chooseEffectRecovery(evidence, caps, instant);
  if (choice !== "lookup") return choice;
  const result =
    mode === "inconclusive"
      ? "unknown"
      : s.present(prior.key, prior.digest)
        ? "applied"
        : "definitelyAbsent";
  s.mark("lookup", result);
  const next = api.chooseEffectRecovery({ ...evidence, lookupResult: result }, caps, instant);
  return next === "lookup" ? "review" : next;
}

export function dispatch(api, s, mode, point, prior, resume) {
  const action = resume ? decide(api, s, mode, prior) : "send";
  s.mark("body", action);
  if (action === "review") return "review";
  if (action === "done") return "confirmed";
  if (!resume && point === "before") kill();
  s.post(prior.key, prior.digest, mode === "dedup");
  if (!resume && point === "after") kill();
  return "confirmed";
}

export function verifyEffect(t) {
  const before = t.point === "before";
  const guarded = t.mode === "dedup" || t.mode === "lookup";
  const initial = before ? 0 : 1;
  assert.equal(t.signal, "SIGKILL");
  assert.equal(t.effects, t.mode === "blind" ? initial + 1 : guarded ? 1 : initial);
  assert.equal(
    t.posts,
    t.mode === "blind" || t.mode === "dedup" ? initial + 1 : t.mode === "lookup" ? 1 : initial,
  );
  assert.equal(t.lookups, Number(t.mode === "lookup" || t.mode === "inconclusive"));
  assert.equal(t.keys, Number(t.posts > 0));
  assert.equal(t.outcome, guarded || t.mode === "blind" ? "confirmed" : "review");
}
