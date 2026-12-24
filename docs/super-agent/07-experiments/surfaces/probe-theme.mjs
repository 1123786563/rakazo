import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { _electron } from "playwright";
import { fixture } from "./fixture.mjs";

const lab = await fixture();
const app = await _electron.launch({
  executablePath: process.env.ELECTRON_BIN,
  args: [resolve("shell.cjs")],
  timeout: 90000,
  env: { ...process.env, LAB_PROFILE: mkdtempSync(resolve("profile-")), LAB_ORIGIN: lab.origin },
});
try {
  const p = await app.firstWindow();
  await p.getByRole("button", { name: "查看进度" }).waitFor();
  for (const mode of ["start", "reset", "light", "dark", "force-dark", "force-light"]) {
    if (mode === "reset") await p.emulateMedia({ colorScheme: null });
    if (mode === "dark" || mode === "light")
      await app.evaluate(({ nativeTheme }, value) => {
        nativeTheme.themeSource = value;
      }, mode);
    if (mode.startsWith("force-")) await p.emulateMedia({ colorScheme: mode.slice(6) });
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    console.log(
      JSON.stringify({
        mode,
        host: await app.evaluate(({ nativeTheme }) => ({
          theme: nativeTheme.themeSource,
          dark: nativeTheme.shouldUseDarkColors,
        })),
        renderer: await p.evaluate(() => ({
          dark: matchMedia("(prefers-color-scheme: dark)").matches,
          ink: getComputedStyle(document.querySelector("h1")).color,
        })),
      }),
    );
  }
} finally {
  await app.close();
  lab.close();
}
