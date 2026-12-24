import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { _electron, chromium } from "playwright";
import { fixture } from "./fixture.mjs";

const records = [];
const browser = await chromium.launch(
  existsSync(chromium.executablePath())
    ? { executablePath: chromium.executablePath() }
    : { channel: "chrome" },
);
try {
  for (const choice of ["允许保存", "拒绝"]) {
    const network = [];
    const lab = await fixture(0, (e) => network.push(e));
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    let app;
    try {
      app = await _electron.launch({
        executablePath: process.env.ELECTRON_BIN,
        args: [resolve("shell.cjs")],
        timeout: 90000,
        env: {
          ...process.env,
          LAB_PROFILE: mkdtempSync(resolve("profile-")),
          LAB_ORIGIN: lab.origin,
        },
      });
      const desktop = await app.firstWindow();
      await desktop.emulateMedia({ colorScheme: null });
      await page.goto(lab.origin);
      for (const observer of [page, desktop]) {
        await observer.getByRole("button", { name: "允许保存" }).waitFor();
      }

      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [
          "node_modules/jest/bin/jest.js",
          "--runInBand",
          "--config=jest.config.cjs",
          "host.probe.js",
        ],
        {
          cwd: resolve("../mobile"),
          env: {
            ...process.env,
            EXPO_NO_DOTENV: "1",
            EXPO_OFFLINE: "1",
            EXPO_NO_TELEMETRY: "1",
            LAB_ORIGIN: lab.origin,
            LAB_CHOICE: choice,
          },
        },
      );
      const line = (stdout + stderr)
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith('{"title":'));
      const interaction = JSON.parse(line);
      const expected =
        choice === "允许保存"
          ? "已保存到个人资料库，仅自己可见。"
          : "已拒绝保存。报告仍可在会话中查看。";
      assert.equal(interaction.final, expected);
      const observers = {};
      for (const [name, observer] of [
        ["web", page],
        ["electron", desktop],
      ]) {
        const receipt = observer.getByText(expected, { exact: true });
        await receipt.waitFor();
        assert.equal(await observer.getByRole("button", { name: "允许保存" }).count(), 0);
        observers[name] = await receipt.innerText();
      }
      assert.equal(lab.receipts.length, choice === "允许保存" ? 1 : 0);
      assert.equal(network.filter((row) => row.path === "/answer").length, 1);
      assert.ok(network.some((row) => row.event === "goal.changed" && row.listeners === 2));
      records.push({ interaction, observers, network, writes: lab.receipts.length });
      console.log(choice, lab.receipts.length, observers);
    } catch (error) {
      console.error(error.stdout, error.stderr ?? error.message);
      process.exitCode = 1;
      break;
    } finally {
      await app?.close();
      await page.close();
      lab.close();
    }
  }
} finally {
  await browser.close();
}
if (records.length === 2)
  writeFileSync(process.argv[2] ?? "native.json", JSON.stringify(records, null, 2) + "\n");
