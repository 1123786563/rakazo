import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sources from "../assistant/sources.json" with { type: "json" };
import recovery from "./recovery.json" with { type: "json" };
import traces from "./scope.json" with { type: "json" };

const { attempts, identity } = recovery;
const report = (name) =>
  readFileSync(new URL(`../assistant/fixtures/update-comparison/${name}`, import.meta.url), "utf8");
const original = report("all.md.txt");
const narrowed = report("two.md.txt");
const update = sources.find((row) => row.source === "A").update;
const published = {
  missing: original,
  edited: narrowed,
  replaced: narrowed.replace(update, `${update}（修订）`),
};

function checkScope(name, trace) {
  const started = new Set();
  const done = new Set();
  let previous = new Set();
  let gen = 1;
  let scope = sources.map((s) => s.source);
  let cancelled = false;
  let delivered = false;
  const actions = trace.events.map((e) => e.type);
  for (const e of trace.events) {
    const id = `${e.gen}/${e.key}`;
    switch (e.type) {
      case "started":
        assert(
          !cancelled && !delivered && e.gen === gen && scope.includes(e.key),
          "unauthorized start",
        );
        assert(!started.has(id) && !done.has(e.key), "redundant read");
        started.add(id);
        break;
      case "accepted":
        assert(
          !cancelled && e.gen === gen && e.issued === gen && scope.includes(e.key),
          "stale result",
        );
        assert(started.delete(id), "unmatched read");
        done.add(e.key);
        break;
      case "unavailable":
        assert(name === "missing" && e.key === "C");
        assert(started.delete(`${gen}/${e.key}`));
        break;
      case "change":
        assert(!cancelled && !delivered);
        assert.deepEqual([e.from, e.to, e.scope], [gen, gen + 1, ["A", "C"]]);
        gen = e.to;
        scope = e.scope;
        previous = new Set(done);
        done.clear();
        break;
      case "revalidated":
        assert(name === "edited" && e.key === "A" && e.gen === gen && gen === 2);
        assert(previous.delete(e.key) && !done.has(e.key), "not reusable");
        done.add(e.key);
        break;
      case "late":
        assert(e.key === "B" && started.delete(id) && (cancelled || e.gen < gen));
        break;
      case "partial":
        assert.deepEqual(e.done, [...done].sort(), "visible results");
        assert.deepEqual(e.missing, name === "revoked" ? ["A"] : ["C"]);
        assert.deepEqual(
          e.missing,
          scope.filter((key) => !done.has(key)),
        );
        assert(e.missing.length && !cancelled && !delivered);
        assert.equal(
          e.visible,
          `已核对 ${e.done.join("、")}。缺少 ${e.missing.join("、")}，补齐后继续。`,
        );
        break;
      case "reopened":
        assert.deepEqual(e.retained, [...done].sort());
        break;
      case "cancel":
        assert(!delivered && !cancelled);
        cancelled = true;
        break;
      case "prevented":
      case "stopped":
        assert(cancelled);
        break;
      case "obsolete-approval":
        assert(cancelled || gen > 1);
        break;
      case "published":
        assert(!cancelled && !delivered && e.gen === gen && !started.size, "stale publication");
        assert.deepEqual([...done].sort(), scope);
        assert.equal(
          e.sha,
          createHash("sha256").update(published[name]).digest("hex"),
          "wrong report",
        );
        delivered = true;
        break;
      default:
        assert.fail(`unexpected action ${e.type}`);
    }
  }
  assert.equal(trace.modelCalls, 0);
  assert.equal(started.size, 0);
  assert.deepEqual(trace.persisted, [...done].sort(), "persisted scope");
  assert.deepEqual(trace.current, {
    gen,
    scope,
    epoch: gen + Number(cancelled),
    stopped: Number(cancelled),
  });
  assert.equal(cancelled, name === "cancelled");
  assert.equal(delivered, Object.hasOwn(published, name));
  assert.equal(actions.includes("obsolete-approval"), name !== "missing");
  if (name === "missing") {
    assert.deepEqual(actions.slice(actions.indexOf("unavailable")), [
      "unavailable",
      "partial",
      "reopened",
      "started",
      "accepted",
      "published",
    ]);
  } else if (cancelled) {
    assert.deepEqual(actions.slice(actions.indexOf("cancel")), [
      "cancel",
      "late",
      "prevented",
      "stopped",
      "obsolete-approval",
    ]);
  } else {
    assert.equal(gen, 2);
    assert(actions.includes("late"));
    assert.equal(actions.includes("revalidated"), name === "edited");
    assert.equal(actions.includes("partial"), name === "revoked");
  }
}

assert.deepEqual(Object.keys(traces).sort(), [
  "cancelled",
  "edited",
  "missing",
  "replaced",
  "revoked",
]);
for (const [name, trace] of Object.entries(traces)) checkScope(name, trace);
function reject(name, type, changes, reason) {
  const trace = structuredClone(traces[name]);
  Object.assign(
    trace.events.find((e) => e.type === type),
    changes,
  );
  assert.throws(() => checkScope(name, trace), reason);
}
reject("edited", "late", { type: "accepted", issued: 1 }, /stale result/);
reject("edited", "published", { gen: 1 }, /stale publication/);
reject(
  "replaced",
  "published",
  { sha: traces.edited.events.find((e) => e.type === "published").sha },
  /wrong report/,
);
reject("cancelled", "prevented", { type: "started", gen: 1 }, /unauthorized start/);
reject("revoked", "partial", { done: ["A", "C"] }, /visible results/);

function checkReceipt(name, row) {
  const { first, restart, replay, receiver, receipts, lookups } = row;
  if (refused.includes(name)) {
    assert.deepEqual([first, restart, replay], ["refused", "refused", "refused"]);
    assert.deepEqual([receiver, lookups, receipts], [[], 0, [null, null]]);
    return;
  }
  assert.equal(first, "uncertain");
  assert.equal(receiver.length, 1, "duplicate customer note");
  if (name === "lookup") {
    assert.deepEqual([restart, replay, lookups], ["confirmed", "recorded", 1]);
    const receipt = `note-${receiver[0]}`;
    assert.deepEqual(receipts, [receipt, receipt], "receipt identity");
  } else {
    assert.deepEqual(
      [restart, replay, receipts],
      ["review", "review", [null, null]],
      "unproven success",
    );
    assert.equal(lookups, ["no-lookup", "lookup-revoked"].includes(name) ? 0 : 2);
  }
}

const refused = [
  "unapproved",
  "denied",
  "expired",
  "revoked",
  "reactivated",
  "cancelled",
  "foreign",
  "another-space",
  "revised",
];
const expected = [
  ...refused,
  "blind",
  "lookup",
  "no-lookup",
  "missing-receipt",
  "lookup-revoked",
  "other-recipient",
];
assert.deepEqual(attempts.flatMap((row) => row.cases).sort(), expected.toSorted());
for (const row of attempts) {
  for (const name of row.cases) {
    if (name === "blind") {
      assert.equal(new Set(row.receiver).size, 2, "blind retry must actually duplicate the note");
      assert.throws(() => checkReceipt(name, row), /duplicate customer note/);
    } else checkReceipt(name, row);
  }
}

function checkSwitch(row) {
  assert.deepEqual(
    row,
    { afterSwitch: 0, lateVisible: 0, oldEffects: 0, oldNoticesAccepted: 0, totalEffects: 1 },
    "old identity",
  );
}
assert.deepEqual(identity.cases, ["account", "space", "server", "membership", "relogin"]);
assert.equal(identity.control.oldEffects, 1, "old approval must fail the control");
assert.throws(() => checkSwitch(identity.control), /old identity/);
checkSwitch(identity.guarded);
console.log(
  JSON.stringify({
    revisions: Object.keys(traces).length,
    receiptCases: expected.length,
    switches: identity.cases.length,
  }),
);
