import { readFileSync } from "node:fs";
import { claim, finish, receive, work } from "./engine.mjs";
import { Pool } from "./postgres.mjs";

const { url, id, arm, point } = JSON.parse(readFileSync(0, "utf8"));
const address = new URL(url);
if (address.hostname !== "127.0.0.1" || address.pathname !== "/ao_lab")
  throw Error("Disposable database required");
const pool = new Pool({ connectionString: url });
const stop = () => process.kill(process.pid, "SIGKILL");
const candidate = arm === "B";
const { job } = await receive(
  pool,
  id,
  { source: "a", key: "request" },
  {
    protect: candidate || point !== "accepted",
    precommit: point === "receiving" ? stop : undefined,
  },
);
if (point === "accepted") stop();
const lease = await claim(pool, job);
const progress = await work(pool, lease, candidate || point !== "progress");
if (point === "progress") stop();
await finish(pool, progress, {
  split: !candidate && point === "closing",
  protect: candidate || point !== "closed",
  precommit: candidate && point === "closing" ? stop : undefined,
});
if (point === "closing" || point === "closed") stop();
throw Error("Missed injection point");
