import { once } from "node:events";
import { claim } from "./engine.mjs";
import { Pool } from "./postgres.mjs";
import { one } from "./seed.mjs";

const [{ url, job, index, arm }] = await once(process, "message");
const address = new URL(url);
if (address.hostname !== "127.0.0.1" || address.pathname !== "/ao_lab")
  throw Error("Disposable database required");
const pool = new Pool({ connectionString: url, max: 1, statement_timeout: 10000 });
try {
  const { fence, status, backend } = await one(
    pool,
    `SELECT "leaseFence" AS fence,status,pg_backend_pid() AS backend FROM runs WHERE id=$1`,
    [job.run],
  );
  const released = once(process, "message");
  process.send({ backend, status, fence });
  await released;
  const lease =
    arm === "B"
      ? await claim(pool, job)
      : await one(
          pool,
          `UPDATE runs SET "leaseOwner"=$2,
   "leaseFence"=$3,"leaseExpiresAt"=clock_timestamp()+interval '300 seconds',status='running'
   WHERE id=$1 RETURNING "leaseFence" AS fence,"leaseOwner" AS worker`,
          [job.run, `actor-${index}`, fence + 1],
        );
  process.send({ lease });
} finally {
  await pool.end();
  process.disconnect();
}
