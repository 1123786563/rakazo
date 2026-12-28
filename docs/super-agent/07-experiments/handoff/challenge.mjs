import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sources from "../assistant/sources.json" with { type: "json" };
import { checkJourney, verify } from "./audit.mjs";
import native from "./evidence/ios-native.json" with { type: "json" };
import pilot from "./evidence/pilot.json" with { type: "json" };

const report = readFileSync(
  new URL("../assistant/fixtures/update-comparison/all.md.txt", import.meta.url),
);
const note =
  sources
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .map((row) => `${row.company} ${row.update}`)
    .join("，") +
  "。" +
  report.toString().trimEnd().split("\n").at(-1);

function checkNative(r) {
  assert.equal(r.planner, "pi");
  assert.equal(r.sdkResolutions, 0);
  assert.equal(r.mobileChannel, "ios-native-probe");
  assert.deepEqual(r.desktopProcess, { osGone: true, code: 0 }, "electron exit");
  assert(
    r.runs.some(
      (run) =>
        r.activeAtExit.includes(run.trigger) &&
        run.started <= r.desktopExitMs &&
        r.desktopExitMs < run.finished,
    ),
    "active at exit",
  );
  assert(r.collector && r.retry && r.sameAttachment && r.targetVerified);
  assert.equal(r.decision, "allow");
  assert.equal(r.requestedFileSha, r.download.sha256);
  assert.equal(r.reportSha256, r.download.sha256);
  assert.equal(r.notePreview, note, "note preview");
  return checkJourney(r, report);
}

verify(pilot);
const journey = checkNative(native);
let rejected = 0;
function reject(reason, change, sample = pilot) {
  const row = structuredClone(sample);
  change(row);
  const validate = sample === native ? checkNative : verify;
  assert.throws(() => validate(row), { name: "AssertionError", message: reason });
  rejected++;
}

reject(/displayed report rows/, (r) => (r.download.displayedRows = 0));
reject(/downloaded report bytes/, (r) => r.download.bytes++);
reject(/recorded proposal/, (r) => (r.proposal.groups = [["A.json"]]));
reject(/assigned files/, (r) => (r.groups[1] = ["C.json"]));
reject(/assigned files/, (r) => r.groups.reverse());
reject(/reader assignment/, (r) => {
  r.generations.find((g) => g.role === "select-0").text = '{"tool":"read_file","files":["B.json"]}';
});
reject(/selected vs read/, (r) => {
  const retry = r.generations.findLast((g) => g.role === "select-0");
  retry.text = '{"tool":"read_file","files":["A.json"]}';
});
reject(/retry owner/, (r) => (r.retry.slot = 1));
reject(/extracted facts/, (r) => {
  r.generations.find((g) => g.role === "extract-0").text = '{"date":"2020-01-01","update":"臆测"}';
});
reject(/missing extraction/, (r) => r.generations.pop());
reject(/approval resumes once/, (r) => (r.resumedTurns = 0));
reject(/approval precedes completion/, (r) => {
  r.approvedAt = r.runs.find((run) => run.tools.includes("attach_file")).finished + 1;
});
reject(/nonnegative token counts/, (r) => {
  r.generations[0].output = -1;
  r.outputTokens = r.generations.reduce((sum, g) => sum + g.output, 0);
});

reject(/retry follows failure/, (r) => {
  const i = r.reads.findIndex((read) => read.fault);
  [r.reads[i], r.reads[i + 1]] = [r.reads[i + 1], r.reads[i]];
});
reject(/electron exit/, (r) => (r.desktopProcess.osGone = false), native);
reject(/active at exit/, (r) => (r.activeAtExit = ["helper"]), native);
reject(/phone artifact/, (r) => r.phoneDownload.bytes--, native);
reject(/note preview/, (r) => (r.notePreview += "增长八成。"), native);
console.log(JSON.stringify({ rejected, journey }));
