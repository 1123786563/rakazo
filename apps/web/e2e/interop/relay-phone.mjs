import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import path from "node:path";

export const relaySteps = {
  exchange: ["01-server.png", "02-inbox.png", "03-browser-message.png", "04-phone-message.png"],
  offline: ["offline.png"],
  reconnect: ["live-catch-up.png", "restored-catch-up.png"],
  renamed: ["renamed.png"],
  authorized: ["07-authorized.png"],
  revoked: ["08-revoked.png", "09-personal.png"],
  file: ["10-preview.png", "11-resumed.png"],
  "before-remove": ["before-remove.png"],
  removed: ["removed.png"],
  "sign-out": ["12-removed.png", "13-signed-out.png"],
};

export const retrySteps = {
  "sign-in": ["01-server.png"],
  send: ["02-inbox.png", "03-browser-message.png", "04-phone-message.png"],
  retry: ["recovered-send.png"],
  restore: ["05-live-update.png", "06-restored.png"],
  "end-session": ["12-removed.png", "13-signed-out.png"],
};

if (import.meta.main) {
  const { assertSimulator, runMaestro } = await import("./native-flow.mjs");
  const [directory, platform, step] = process.argv.slice(2);
  const root = await realpath(directory);
  assert.equal(path.dirname(root), await realpath(".tmp"));
  assert.match(path.basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
  const read = async (name) => JSON.parse(await readFile(path.join(root, `${name}.json`), "utf8"));
  const { code, bot, renamed, markers } = await read("plan");
  const ios = platform === "ios";
  const device = ios ? process.env.INTEROP_IOS : process.env.INTEROP_ANDROID;
  assertSimulator(platform, device);
  const dir = path.join(root, platform);
  await mkdir(dir, { recursive: true });
  assert.ok(Object.hasOwn(relaySteps, step) || Object.hasOwn(retrySteps, step));
  const out = await mkdtemp(path.join(dir, `${step}-`));
  const variables = {
    APP_ID: ios ? "com.rakazo.app.interop" : "com.rakazo.app",
    BOT: step === "renamed" ? renamed : bot,
    MARKER: markers[platform],
    PREVIOUS: ios ? markers.desktop : markers.ios,
  };
  if (step === "authorized" || step === "revoked") {
    const shared = await read("shared");
    Object.assign(variables, {
      APP_SCHEME: ios ? "rakazointerop" : "rakazo",
      SPACE_ID: shared.spaceId,
      SHARED_ID: shared.botId,
      SHARED_NAME: shared.name,
      SHARED_MESSAGE: shared.text,
      SHARED_LABEL: ios ? `Owner, ${shared.text}` : shared.text,
      PERSONAL_BOT: renamed,
    });
  }
  if (["before-remove", "removed", "sign-out"].includes(step)) {
    const target = await read("remove");
    Object.assign(variables, { SPACE_ID: target.spaceId, CLEAN_ID: target.botId });
    Object.assign(variables, {
      APP_SCHEME: ios ? "rakazointerop" : "rakazo",
      BOT: `Clean${code}`,
      MARKER: `Transient${code}`,
      PERSONAL_BOT: `Clean${code}`,
      KEPT_BOT: renamed,
      RETAINED: `Retained${code}`,
    });
  }
  if (step === "file") {
    Object.assign(variables, {
      PERSONAL_BOT: renamed,
      FILE_STEM: `Proof${code}`,
      FILE_BODY: `Sample${code}`,
      FILE_MESSAGE: `File${code}`,
      FILE_BYTES: String(Buffer.byteLength(`Sample${code}`)),
    });
  }
  if (step === "exchange" || step === "sign-in") {
    const account = await read("private/account");
    Object.assign(variables, {
      API_PORT: ios ? "3196" : "3197",
      QA_EMAIL: account.email,
      QA_PASSWORD: account.password,
    });
  }
  if (step === "exchange" || step === "send") {
    Object.assign(variables, {
      WEB_MESSAGE: `Browser${code}`,
      PHONE_MESSAGE: (ios ? "Iphone" : "Android") + code,
    });
  }
  if (step === "retry" || step === "restore") {
    Object.assign(variables, {
      PHONE_MESSAGE: (ios ? "Iphone" : "Android") + code,
      NEW_BOT: renamed,
      PEER_MESSAGE: ios ? `Android${code}` : "",
      DESKTOP_MESSAGE: markers.web,
    });
  }
  if (step === "end-session") {
    Object.assign(variables, { PERSONAL_BOT: renamed, RETAINED: `Retained${code}` });
  }
  console.log("Results in", out);
  await runMaestro({
    device,
    out,
    yaml: `apps/mobile/.maestro/interop/${step === "end-session" ? "sign-out" : step}.yaml`,
    variables,
    expected: relaySteps[step] ?? retrySteps[step],
  });
}
