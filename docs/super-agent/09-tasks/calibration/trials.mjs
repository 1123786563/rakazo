import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { child, order } from "../../06-contracts/fixtures.ts";
import {
  calendarGaps,
  checkChild,
  classifyWrite,
  compareRevision,
  offlineView,
  resultFields,
} from "./slices.ts";

const web = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const { createElement: h } = web("react");
const { renderToStaticMarkup } = web("react-dom/server");

test("TASK-1115", () => {
  assert.deepEqual(calendarGaps(["2026-12-08", "2026-12-16", "2026-12-01"]), [7, 8]);
  assert.deepEqual(calendarGaps(["2026-03-08", "2026-03-09"]), [1]);
  assert.throws(() => calendarGaps(["2026-02-30"]));
});
test("TASK-1402", () => {
  assert.equal(compareRevision("9007199254740993", "9007199254740992"), 1);
  assert.equal(compareRevision("2", "10"), -1);
  assert.equal(compareRevision("10", "10"), 0);
  for (const bad of ["010", "-1", "9223372036854775808"])
    assert.throws(() => compareRevision("1", bad));
});
test("TASK-1318", () => {
  assert.equal(checkChild(order, child), "accept");
  for (const k of [
    "taskId",
    "key",
    "childRunId",
    "sourceDigest",
    "generation",
    "grantEpoch",
    "planRevision",
    "fence",
  ]) {
    assert.equal(checkChild(order, { ...child, [k]: "stale" }), "quarantine", k);
  }
});
test("TASK-1720", () => {
  assert.equal(classifyWrite({ phase: "preflight", status: 429 }).retryable, true);
  for (const status of [403, 429, 500, undefined])
    assert.deepEqual(classifyWrite({ phase: "submitted", status }), { kind: "uncertain" });
});
test("TASK-1925", () => {
  const view = { activeScope: "a", draftScope: "a", draft: "尚未提交" };
  assert.deepEqual(offlineView(view), {
    draft: "尚未提交",
    canApprove: false,
    reconnectAction: "refresh",
  });
  assert.equal(offlineView({ ...view, activeScope: "b" }).draft, "");
});
test("TASK-1520", () => {
  function ResultRow(props) {
    const fields = resultFields(props);
    return h(
      "section",
      null,
      h("h2", null, fields.verified ? "已核验" : "部分完成"),
      h("ul", null, ...fields.sources.map((s) => h("li", { key: s }, s))),
      h("p", null, "缺失 " + fields.missing.join("、")),
      h("p", null, fields.notification),
    );
  }
  const html = renderToStaticMarkup(
    h(ResultRow, {
      outcome: "partial",
      delivery: "uncertain",
      sources: ["A", "C"],
      missing: ["B"],
    }),
  );
  assert.match(html, /<li>A<\/li><li>C<\/li>/);
  assert.match(html, /缺失 B/);
  assert.match(html, /通知待核对/);
  assert.doesNotMatch(html, /已送达/);
});
