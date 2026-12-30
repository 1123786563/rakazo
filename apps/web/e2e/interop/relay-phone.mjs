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

export const accountSteps = {
  "account-start": ["01-server.png", "02-history.png"],
  "account-return": ["00-expired.png", "01-server.png", "02-history.png"],
  "account-end": ["03-signed-out.png"],
};

export const previewSteps = {
  "shared-preview": ["07-authorized.png", "shared-preview.png"],
  "shared-closed": ["08-revoked.png", "09-personal.png", "shared-closed.png"],
};

export const roleSteps = {
  "role-activity": ["role-activity.png"],
  "role-limited": ["role-limited.png"],
  "role-inventory": ["role-inventory.png"],
  "role-denied": ["role-denied.png"],
  "role-personal": ["role-personal.png"],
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
  const steps = { ...relaySteps, ...retrySteps, ...accountSteps, ...previewSteps, ...roleSteps };
  assert.ok(Object.hasOwn(steps, step));
  const out = await mkdtemp(path.join(dir, `${step}-`));
  const variables = {
    APP_ID: ios ? "com.rakazo.app.interop" : "com.rakazo.app",
    APP_SCHEME: ios ? "rakazointerop" : "rakazo",
    BOT: step === "renamed" ? renamed : bot,
    MARKER: markers[platform],
    PREVIOUS: ios ? markers.desktop : markers.ios,
  };
  const preview = Object.hasOwn(previewSteps, step);
  if (Object.hasOwn(roleSteps, step)) {
    const { name, marker } = await read("role-invite");
    assert.equal(name, "Studio" + code);
    assert.equal(marker, "Review" + code);
    Object.assign(variables, { STUDIO: name, EVENT_NAME: marker, WEB_MESSAGE: `Browser${code}` });
  }
  if (step === "authorized" || step === "revoked" || preview) {
    const shared = await read("shared");
    if (preview) assert.equal(shared.file.name, `Proof${code}.txt`);
    Object.assign(variables, {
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
      BOT: `Clean${code}`,
      MARKER: `Transient${code}`,
      PERSONAL_BOT: `Clean${code}`,
      KEPT_BOT: renamed,
      RETAINED: `Retained${code}`,
    });
  }
  if (step === "file" || preview) {
    Object.assign(variables, {
      PERSONAL_BOT: renamed,
      FILE_STEM: `Proof${code}`,
      FILE_BODY: `Sample${code}`,
      FILE_MESSAGE: `File${code}`,
      FILE_BYTES: String(Buffer.byteLength(`Sample${code}`)),
    });
  }
  const accountLogin = step === "account-start" || step === "account-return";
  if (accountLogin) {
    if (step === "account-return") await read("account-changed");
    Object.assign(variables, {
      REJOIN: String(step === "account-return"),
      WEB_MESSAGE: `Browser${code}`,
    });
  }
  if (step === "exchange" || step === "sign-in" || accountLogin) {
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
  const flow = accountLogin ? "account" : step === "end-session" ? "sign-out" : step;
  await runMaestro({
    device,
    out,
    yaml: `apps/mobile/.maestro/interop/${flow}.yaml`,
    variables,
    expected: steps[step],
  });
}
