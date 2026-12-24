import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isolated } from "./postgres.mjs";
import { install } from "./role.mjs";

const source = new URL("./approval.mjs", import.meta.url);
const changed = readFileSync(source, "utf8")
  .replaceAll('from "./', `from "${new URL("./", source).href}`)
  .replace(
    "clock_timestamp()>=expires_at AS expired",
    "transaction_timestamp()>=expires_at AS expired",
  );
assert(changed.includes("transaction_timestamp()>=expires_at AS expired"));
const mod = await import(`data:text/javascript;base64,${Buffer.from(changed).toString("base64")}`);
await isolated(async (h) => {
  const base = await install(h);
  await assert.rejects(
    () => mod.approval(base),
    (err) => {
      assert.equal(err.code, "ERR_ASSERTION");
      assert.match(err.message, /deadline.beforeAnswer/);
      assert.deepEqual(err.actual, ["approved", "conflict"]);
      assert.deepEqual(err.expected, ["expired", "conflict"]);
      console.log(
        JSON.stringify({
          case: "deadline.beforeAnswer",
          mutatedClock: "transaction_timestamp",
          observed: err.actual,
          expected: err.expected,
        }),
      );
      return true;
    },
  );
});
