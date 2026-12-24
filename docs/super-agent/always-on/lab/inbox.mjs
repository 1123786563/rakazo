import { createHash } from "node:crypto";
import { one, stamp } from "./seed.mjs";

export const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function accept(
  c,
  g,
  { source, key, epoch = 1, version = null, kind = "change", value = key },
) {
  const id = g.id;
  const stream = await one(
    c,
    "SELECT * FROM ao.sources WHERE goal_id=$1 AND source_id=$2 FOR UPDATE",
    [id, source],
  );
  if (
    g.expired ||
    !stream?.enabled ||
    Number(stream.epoch) !== epoch ||
    ["paused", "stopped"].includes(g.phase)
  )
    return "disabled";
  const mode = stream.mode;
  if (mode === "append" ? version !== null : !Number.isSafeInteger(version) || version <= 0)
    return "invalid";
  const hash = digest([kind, version, value]);
  const previous = await one(
    c,
    `SELECT event_key,payload_hash FROM ao.inbox
   WHERE goal_id=$1 AND source_id=$2 AND epoch=$3 AND (event_key=$4 OR source_version=$5)
   ORDER BY (event_key=$4) DESC LIMIT 1`,
    [id, source, epoch, key, version],
  );
  if (previous) {
    if (previous.payload_hash === hash) return "duplicate";
    const incident = digest([source, epoch, key, hash]);
    if (
      !(await one(c, "SELECT 1 FROM ao.journal WHERE goal_id=$1 AND command_key=$2", [
        id,
        incident,
      ]))
    )
      await stamp(c, id, incident, hash, "conflict");
    return "conflict";
  }
  const cursor = Number(stream.cursor_version);
  const state =
    mode === "append"
      ? "ready"
      : version <= cursor
        ? "obsolete"
        : mode === "delta" && version !== cursor + 1
          ? "gap"
          : "ready";
  if (mode === "snapshot" && state === "ready") {
    await c.query(
      `UPDATE ao.inbox SET state='obsolete' WHERE goal_id=$1 AND source_id=$2 AND epoch=$3
    AND state='ready' AND source_version<$4`,
      [id, source, epoch, version],
    );
  }
  const { seq } = await one(
    c,
    "UPDATE ao.goals SET next_seq=next_seq+1 WHERE id=$1 RETURNING next_seq-1 AS seq",
    [id],
  );
  await c.query(
    `INSERT INTO ao.inbox(goal_id,seq,source_id,epoch,event_key,kind,input_ref,payload_hash,source_version,state,generation)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, seq, source, epoch, key, kind, `fixture:${key}`, hash, version, state, g.generation],
  );
  if (state === "ready" && mode !== "append") {
    let through = version;
    if (mode === "delta") {
      const promoted = await c.query(
        `WITH ahead AS (SELECT seq,source_version,
        row_number() OVER (ORDER BY source_version) AS position FROM ao.inbox
        WHERE goal_id=$1 AND source_id=$2 AND epoch=$3 AND state='gap' AND source_version>$4)
       UPDATE ao.inbox i SET state='ready' FROM ahead a
       WHERE i.goal_id=$1 AND i.seq=a.seq AND a.source_version=a.position+$4
       RETURNING i.source_version`,
        [id, source, epoch, version],
      );
      for (const row of promoted.rows) through = Math.max(through, Number(row.source_version));
    }
    await c.query("UPDATE ao.sources SET cursor_version=$3 WHERE goal_id=$1 AND source_id=$2", [
      id,
      source,
      through,
    ]);
  }
  await stamp(c, id, digest([source, epoch, key]), hash, state, `event:${seq}`);
  return state;
}

export async function fire(c, g, expectedVersion) {
  const timer = await one(
    c,
    `UPDATE ao.timers SET state='fired'
   WHERE goal_id=$1 AND timer_id='reminder' AND version=$2 AND state='armed'
   AND due_at<=clock_timestamp() AND $3 NOT IN ('paused','stopped') RETURNING version,due_at`,
    [g.id, expectedVersion, g.phase],
  );
  if (!timer) return "ignored";
  const result = await accept(c, g, {
    source: "reminder",
    key: `${timer.version}:${timer.due_at.toISOString()}`,
    kind: "followup",
  });
  if (result !== "ready" && result !== "duplicate") throw Error("Timer source unavailable");
  return result;
}
