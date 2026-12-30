// Read the isolated gallery's combined API and Maestro log. The custom server
// form is signed out, even if an earlier account left a selected Space on disk.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const directory = process.argv[2];
assert.ok(directory, "Provide the results directory from run-ios-catalog.sh");
const log = await readFile(path.join(directory, "run.log"), "utf8");
const form = log.indexOf("Take screenshot 02-email-sign-in");
const from = log.indexOf("Take screenshot 03-sign-in-error");
const to = log.indexOf("Take screenshot 05-server-error", from);
assert.ok(form >= 0 && from > form && to > from, "Missing authentication flow markers");
assert.match(
  log.slice(form, from),
  /security\.event\.type=auth\.sign_in\.failed\b.*INVALID_EMAIL_OR_PASSWORD/,
  "The API did not confirm the rejected credentials",
);
const requests = { "spaces/list": 0, "computer/updates": 0, "notifications/subscribe": 0 };
for (const line of log.slice(from, to).split("\n")) {
  if (!line.includes("http.request.completed") || !line.includes("http.status=401 ")) continue;
  const procedure = line.match(/rpc\.procedure=(\S+)/)?.[1];
  if (Object.hasOwn(requests, procedure)) requests[procedure]++;
}
await writeFile(
  path.join(directory, "auth-requests.json"),
  JSON.stringify(requests, null, 2) + "\n",
);
console.log(requests);
assert.equal(requests["spaces/list"], 0, "A signed-out lookup started Space recovery");
assert.ok(requests["computer/updates"] <= 1, "The computer watcher restarted while signed out");
assert.ok(requests["notifications/subscribe"] <= 1, "The rejected subscription restarted");
