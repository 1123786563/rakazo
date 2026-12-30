import { spawn } from "node:child_process";
import { copyFile, glob, mkdir } from "node:fs/promises";
import path from "node:path";
import { test } from "@playwright/test";

const flows = path.resolve(import.meta.dirname, "../../../mobile/.maestro/interop");

export function simulators() {
  const { INTEROP_IOS, INTEROP_ANDROID } = process.env;
  const devices: { platform: "ios" | "android"; id: string; appId: string; scheme: string }[] = [];
  const release = { appId: "com.rakazo.app", scheme: "rakazo" };
  if (INTEROP_IOS) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(INTEROP_IOS))
      throw new Error("Expected a simulator UDID");
    const target =
      process.env.INTEROP_IOS_VARIANT === "isolated"
        ? { appId: "com.rakazo.app.interop", scheme: "rakazointerop" }
        : release;
    devices.push({ platform: "ios", id: INTEROP_IOS, ...target });
  }
  if (INTEROP_ANDROID) {
    if (!/^emulator-\d+$/.test(INTEROP_ANDROID)) throw new Error("Expected an emulator serial");
    devices.push({ platform: "android", id: INTEROP_ANDROID, ...release });
  }
  if (!devices.length)
    throw new Error("Set INTEROP_IOS or INTEROP_ANDROID to a dedicated simulator");
  return devices;
}

export async function runFlow(
  device: ReturnType<typeof simulators>[number],
  flow: string,
  variables: Record<string, string>,
  output: string,
) {
  const dir = test.info().outputPath(device.platform, flow);
  await mkdir(dir, { recursive: true });
  const args = [
    "--device",
    device.id,
    "test",
    "--test-output-dir",
    dir,
    "--debug-output",
    path.join(dir, "debug"),
    "--format",
    "junit",
    "--output",
    path.join(dir, "result.xml"),
    "-e",
    `APP_ID=${device.appId}`,
    "-e",
    `APP_SCHEME=${device.scheme}`,
    ...Object.entries(variables).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    path.join(flows, `${flow}.yaml`),
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn("maestro", args, {
      stdio: "inherit",
      timeout: 360000,
      env: {
        ...process.env,
        MAESTRO_CLI_NO_ANALYTICS: "1",
        MAESTRO_DRIVER_STARTUP_TIMEOUT: "180000",
      },
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${device.platform} ${flow} failed (${signal ?? code}), see ${dir}`));
    });
  });
  await copyFile(path.join(dir, "result.xml"), path.join(output, `${device.platform}-${flow}.xml`));
  let shots = 0;
  for await (const file of glob("**/takeScreenshot/*.png", { cwd: dir })) {
    await copyFile(
      path.join(dir, file),
      path.join(output, `${device.platform}-${path.basename(file)}`),
    );
    shots++;
  }
  if (!shots) throw new Error(`No screenshots captured for ${flow}`);
}
