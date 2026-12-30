import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFile, glob, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { sessionCookieHeader } from "@rakazo/testkit";
import { verifyScreenshots } from "@rakazo/testkit/maestro";

// The fixture owns this API session. The app still signs in independently.
export async function fixtureSession({ api, origin, email, password }, name) {
  assert.match(api, /^http:\/\/127[.]0[.]0[.]1:\d+$/);
  assert.match(origin, /^http:\/\/127[.]0[.]0[.]1:\d+$/);
  const post = (route, body, cookie, spaceId) =>
    fetch(api + route, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookie && { cookie }),
        ...(spaceId && { "x-rakazo-space-id": spaceId }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  const auth = name
    ? await post("/api/auth/sign-up/email", { email, password, name })
    : await post("/api/auth/sign-in/email", { email, password });
  assert.equal(auth.status, 200);
  const cookie = sessionCookieHeader(auth);
  assert.ok(cookie);
  const request = (proc, json = {}, spaceId) => post("/rpc/" + proc, { json }, cookie, spaceId);
  async function call(proc, json, spaceId) {
    const result = await request(proc, json, spaceId);
    assert.equal(result.status, 200, proc);
    return (await result.json()).json;
  }
  const logout = async () =>
    assert.equal((await post("/api/auth/sign-out", {}, cookie)).status, 200);
  return { call, request, logout };
}

export async function provisionNativeAccount(options, name = "Mobile QA") {
  const { call, request, logout } = await fixtureSession(options, name);
  const me = await call("me");
  if (me.needsSignupSurvey) await call("onboarding/signupSurvey");
  const { botId } = await call("onboarding/firstBot");
  assert.ok(botId);
  return { call, me, botId, logout, request };
}

export async function runApksim({ out, apk, api, flow, account }) {
  assert.ok(["goal-trial", "smoke", "organizations"].includes(flow));
  const driver = spawn(
    "python3",
    [
      "docs/testing/cross-platform/real-apksim.py",
      flow,
      "--run",
      out,
      "--apk",
      apk,
      "--url",
      api,
      "--instance",
      `rakazo-qa-${flow}-${randomBytes(8).toString("hex")}`,
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  );
  const done = once(driver, "close");
  driver.stdin.end(JSON.stringify(account));
  const [code] = await done;
  assert.equal(code, 0, `APKsim ${flow} failed`);
}

export function assertSimulator(platform, device) {
  assert.ok(platform === "ios" || platform === "android");
  assert.match(
    device,
    platform === "ios" ? /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i : /^emulator-\d+$/,
  );
}

export async function runNativeFlow({
  platform,
  device,
  out,
  flow,
  email,
  password,
  port,
  message,
  expected,
}) {
  assertSimulator(platform, device);
  assert.ok(flow === "goal-trial" || flow === "smoke");
  const ios = platform === "ios";
  const mobileURL = "http://" + (ios ? "127.0.0.1" : "10.0.2.2") + ":" + port;
  const source = "apps/mobile/.maestro";
  const appId = ios ? "com.rakazo.app.catalog" : "com.rakazo.app";
  await mkdir(path.join(out, "helpers"), { recursive: true });
  for (const file of [
    flow + ".yaml",
    "helpers/qa-account.yaml",
    "helpers/server.yaml",
    "helpers/reset-test-app.yaml",
  ]) {
    const body = await readFile(path.join(source, file), "utf8");
    assert.ok(body.startsWith("appId: com.rakazo.app\n"));
    await writeFile(
      path.join(out, file),
      body.replace(/^appId: com.rakazo.app\n/, "appId: " + appId + "\n"),
    );
  }
  await runMaestro({
    device,
    out,
    yaml: path.join(out, flow + ".yaml"),
    variables: {
      RAKAZO_E2E_EMAIL: email,
      RAKAZO_E2E_PASSWORD: password,
      ...(message ? { RAKAZO_E2E_MESSAGE: message } : {}),
      RAKAZO_MOBILE_API_URL: mobileURL,
    },
    expected,
  });
}

export async function runMaestro({ device, out, yaml, variables, expected }) {
  const child = spawn(
    "maestro",
    [
      "--device",
      device,
      "test",
      "--no-ansi",
      "--flatten-debug-output",
      "--test-output-dir",
      path.join(out, "out"),
      "--debug-output",
      path.join(out, "debug"),
      "--format",
      "junit",
      "--output",
      path.join(out, "result.xml"),
      ...Object.entries(variables).flatMap(([key, value]) => ["-e", key + "=" + value]),
      yaml,
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        MAESTRO_CLI_NO_ANALYTICS: "1",
        MAESTRO_DRIVER_STARTUP_TIMEOUT: "180000",
      },
    },
  );
  const [status] = await once(child, "close");
  for await (const file of glob("**/takeScreenshot/*.png", { cwd: out })) {
    await copyFile(path.join(out, file), path.join(out, path.basename(file)));
  }
  assert.equal(status, 0, "Maestro failed. Inspect the local JUnit result and step hierarchy.");
  assert.deepEqual(await verifyScreenshots(path.join(out, "debug"), out), expected);
}
