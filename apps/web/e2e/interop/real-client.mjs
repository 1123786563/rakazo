import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertSimulator, runMaestro } from "./native-flow.mjs";

process.umask(0o077);
const [directory, platform, option, ...extra] = process.argv.slice(2);
assert.ok(["desktop", "ios", "android"].includes(platform));
assert.ok(!extra.length && (option === undefined || option === "--verify"));
const verify = option === "--verify";
const root = await realpath(directory);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^real-agent\.[a-zA-Z0-9]+$/);
const read = async (file) => JSON.parse(await readFile(path.join(root, file), "utf8"));
const { email, password, bot } = await read("private/account.json");
assert.match(email, /^qa[a-f0-9]+@example[.]test$/);
assert.equal(bot, "Chief");
const rounds = await read("rounds.json");
assert.deepEqual(
  rounds.map((turn) => turn.client),
  ["web", "desktop", "ios", "android"],
);
const index = rounds.findIndex((turn) => turn.client === platform);
const sends = await read("sends.json");
assert.equal(sends.length, verify ? rounds.length : index, "This client is out of turn");
assert.equal(new Set(sends).size, sends.length, "Repeated send receipt");
const { prompt, expectedReply } = verify ? rounds.at(-1) : rounds[index];
const priorReply = rounds[verify ? rounds.length - 2 : index - 1].expectedReply;
const dir = path.join(root, platform);
await mkdir(dir, { recursive: true });
const out = await mkdtemp(path.join(dir, verify ? "verify-" : "send-"));
console.log("Results in", out);

if (platform === "desktop") {
  const { runRealDesktop } = await import("./real-desktop.mjs");
  const profile = path.join(root, "private", "desktop-profile");
  if (!verify) await mkdir(profile, { recursive: true });
  const options = {
    origin: "http://127.0.0.1:5195",
    email,
    password,
    bot,
    priorReply,
    storedPrompt: rounds[index].prompt,
    expectedReply,
    out,
    profile,
  };
  const live = verify ? undefined : await runRealDesktop({ ...options, prompt });
  const restored = await runRealDesktop(options);
  if (live) {
    assert.equal(live.storedSendId, restored.storedSendId);
    assert.deepEqual(live.displayOrder, restored.displayOrder);
  }
  await writeFile(
    path.join(out, "desktop.json"),
    JSON.stringify({ live, restored }, null, 2) + "\n",
  );
} else {
  const ios = platform === "ios";
  const device = ios ? process.env.INTEROP_IOS : process.env.INTEROP_ANDROID;
  assertSimulator(platform, device);
  const flow = verify ? "real-verify" : "real-model";
  const screenshots = verify
    ? ["real-verify-final.png"]
    : [
        "01-server.png",
        "real-model-live.png",
        "real-model-previous-client.png",
        "real-model-restarted.png",
      ];
  await runMaestro({
    device,
    out,
    yaml: "apps/mobile/.maestro/interop/" + flow + ".yaml",
    variables: {
      APP_ID: ios ? "com.rakazo.app.interop" : "com.rakazo.app",
      BOT: bot,
      EXPECTED_REPLY: expectedReply,
      ...(!verify && {
        API_PORT: "3195",
        QA_EMAIL: email,
        QA_PASSWORD: password,
        PREVIOUS_REPLY: priorReply,
        PHONE_MESSAGE: prompt,
      }),
    },
    expected: screenshots.sort(),
  });
}
