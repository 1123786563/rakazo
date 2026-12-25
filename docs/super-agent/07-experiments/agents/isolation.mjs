import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { group, isolated, status } from "../../08-planning/agents/pg.mjs";

const { Client } = createRequire(new URL("../../../../packages/db/package.json", import.meta.url))(
  "pg",
);
const file = (name) => new URL(name, import.meta.url);
const book = JSON.parse(readFileSync(file("../../08-planning/backlog.json"))).agents;
const reviews = JSON.parse(readFileSync(file("reviews.json")));
assert.equal(reviews.codeAgents, 10);
assert.equal(reviews.independentReviewers, 11);
assert.deepEqual(
  reviews.lanes.map((x) => x.id),
  book.code,
);
assert.equal(reviews.lanes.flatMap((x) => x.attempts).length, 11);
for (const { id, receipt, attempts } of reviews.lanes) {
  const sha = createHash("sha256")
    .update(readFileSync(file(`${id}.mjs`)))
    .digest("hex");
  assert.equal(attempts.at(-1).sha256, sha);
  assert.equal(receipt.sha256, sha);
  assert.equal(receipt.pool, group(id).key);
  assert.equal(receipt.lane, id);
  assert(receipt.reviewerRanPg && receipt.negative && receipt.verdict === "pass");
  assert.deepEqual(
    attempts.map((x) => x.verdict),
    id === "D07" ? ["changes_requested", "pass"] : ["pass"],
  );
  assert.equal(new Set(attempts.map((x) => x.sha256)).size, attempts.length);
  assert(
    attempts.every((x) => x.role === "review" && x.mode === "async" && x.isolation === "shared"),
  );
}
if (process.argv.includes("--offline")) {
  console.log(JSON.stringify({ sources: 10, reviews: 11, revisions: 1 }));
  process.exit(0);
}
const pools = status();
assert.deepEqual(
  pools.map((p) => [p.key, p.port, p.name]),
  book.pools.map((p) => [p.id, p.port, p.container]),
);
const entries = book.code.flatMap((owner) => ["code", "review"].map((role) => ({ owner, role })));
const peers = new Map();
const ready = Promise.withResolvers();
const finish = Promise.withResolvers();
const held = Promise.withResolvers();
const release = Promise.withResolvers();
const completed = [];
let peak, usage;
const evidence = {};
async function denied(options, other) {
  const probe = new Client({ ...options, database: other.database });
  try {
    await assert.rejects(probe.connect(), (e) => e.code === "42501");
  } finally {
    await probe.end();
  }
}
async function tryLane({ owner, role }) {
  const key = `${owner}/${role}`;
  return isolated(owner, role, async (opts, pool) => {
    const db = new Client(opts);
    try {
      await db.connect();
      const r = await db.query(
        "SELECT current_database()=current_user AS own, NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS restricted,rolconnlimit FROM pg_roles WHERE rolname=current_user",
      );
      assert.deepEqual(r.rows, [{ own: true, restricted: true, rolconnlimit: 4 }]);
      await db.query("CREATE TABLE lane_marker (id int primary key, marker text not null)");
      await db.query("INSERT INTO lane_marker VALUES (1,$1)", [key]);
      peers.set(key, opts);
      if (peers.size === entries.length) {
        assert.equal(new Set([...peers.values()].map((x) => x.database)).size, entries.length);
        peak = status();
        assert(peak.every((x) => x.databases >= 10 && x.roles >= 10));
        usage = execFileSync(
          "docker",
          [
            "stats",
            "--no-stream",
            "--format",
            "{{.Name}} {{.MemUsage}}",
            ...pools.map((x) => x.name),
          ],
          { timeout: 30000, encoding: "utf8" },
        )
          .trim()
          .split("\n")
          .sort();
        ready.resolve();
      }
      await ready.promise;
      const neighbors = book.pools.find((x) => x.id === pool.key).members;
      const next = neighbors[(neighbors.indexOf(owner) + 1) % 5];
      await denied(opts, peers.get(`${next}/${role}`));
      await denied(opts, peers.get(`${owner}/${role === "code" ? "review" : "code"}`));
      assert.deepEqual((await db.query("SELECT marker FROM lane_marker")).rows, [{ marker: key }]);
      const experiment = await import(file(`${owner}.mjs`));
      evidence[key] = await experiment.default(db);
      if (key === "D01/review") {
        held.resolve();
        await release.promise;
      } else {
        completed.push(key);
        if (completed.length === 19) finish.resolve();
      }
      return key;
    } finally {
      await db.end();
    }
  });
}
const stopped = Promise.withResolvers();
const jobs = entries.map(tryLane);
for (const job of jobs) job.catch(stopped.reject);
const alarm = setTimeout(() => stopped.reject(Error("parallel exercise timeout")), 90000);
let delayed;
try {
  await Promise.race([Promise.all([held.promise, finish.promise]), stopped.promise]);
  delayed = completed.length;
  assert.equal(delayed, 19);
  assert(!completed.includes("D01/review") && completed.includes("D01/code"));
  await assert.rejects(
    isolated("D07", "code", () => {
      throw Error("deliberate-failure");
    }),
    /deliberate-failure/,
  );
} finally {
  clearTimeout(alarm);
  ready.resolve();
  release.resolve();
  await Promise.allSettled(jobs);
}
await Promise.all(jobs);
const after = status();
for (const owner of book.code)
  assert.deepEqual(evidence[`${owner}/code`], evidence[`${owner}/review`]);
const clean = after.every(
  (p, i) => p.databases === pools[i].databases && p.roles === pools[i].roles,
);
console.log(
  JSON.stringify(
    {
      pools,
      peak,
      after,
      usage,
      simultaneous: peers.size,
      deniedCrossDatabase: 40,
      continuedWhileReviewHeld: delayed,
      faultCleanup: clean,
      results: Object.fromEntries(book.code.map((owner) => [owner, evidence[`${owner}/code`]])),
    },
    null,
    2,
  ),
);
