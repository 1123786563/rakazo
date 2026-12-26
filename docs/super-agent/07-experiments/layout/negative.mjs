import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { fixture } from "./fixture.mjs";

const lab = await fixture();
const browser = await chromium.launch(
  existsSync(chromium.executablePath())
    ? { executablePath: chromium.executablePath() }
    : { channel: "chrome" },
);
try {
  const page = await browser.newPage();
  const error = page.waitForEvent("pageerror", { timeout: 15000 });
  await page.goto(lab.origin);
  const failure = await error;
  const result = {
    browser: browser.version(),
    error: failure.message.split("\n")[0],
    visible: await page.getByRole("button", { name: "核对并答复" }).count(),
    receipts: lab.receipts.length,
  };
  writeFileSync("../records/negative.json", `${JSON.stringify(result, null, 2)}\n`);
  assert.match(result.error, /stylex\.create/i);
  assert.equal(result.visible, 0);
  assert.equal(result.receipts, 0);
  console.log("PASS", result);
} finally {
  await browser.close();
  lab.close();
}
