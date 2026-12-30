// Print a read-only expression to evaluate in the dedicated T3 Code tab. Paste only its
// returned object on stdin with --save. Login, clicks, reloads and sends stay in the UI.
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { json } from "node:stream/consumers";

async function inspect({ step, code, personal, shared, removed }) {
  if (location.origin !== "http://127.0.0.1:5195") throw Error("Unexpected QA origin");
  // biome-ignore lint/performance/useDomNodeTextContent: count rendered text and line breaks only.
  const visibleText = (node) => (node?.checkVisibility() ? node.innerText.trim() : "");
  const request = async (proc, botId, spaceId) => {
    const result = await fetch(`/rpc/${proc}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
      },
      body: JSON.stringify({ json: botId ? { botId } : {} }),
    });
    return { status: result.status, body: (await result.json()).json };
  };
  const bot = location.pathname.split("/").at(-1);
  const composer = document.querySelector('textarea[name="chat-message"]');
  const transcript = document.querySelector('[data-testid="transcript"]');
  const doc = performance.timeOrigin;
  if (step.startsWith("role-") && step !== "role-personal") {
    const log = document.querySelector('[data-testid="audit-log"]');
    const body = visibleText(log);
    const marker = "Review" + code;
    return {
      doc,
      visibility: document.visibilityState,
      loaded:
        !!log &&
        !log.querySelector('[role="alert"]') &&
        [...log.querySelectorAll("button")].some(
          (b) => !b.disabled && /^(Export|导出)$/.test(visibleText(b)),
        ),
      own: body.includes("organization.member.joined"),
      marker: body.includes(marker),
      ownerEvent: [...(log?.querySelectorAll("li") ?? [])].some(
        (el) => visibleText(el).includes(marker) && visibleText(el).includes("space.created"),
      ),
    };
  }
  if (step === "signed-in" || step === "signed-out") {
    const { status } = await request("threads/get", personal.botId);
    return {
      status,
      signIn: [...document.querySelectorAll("h1,h2,[role=heading]")].some((el) =>
        ["Sign in to Rakazo", "登录 Rakazo"].includes(el.textContent?.trim()),
      ),
      chat: !!transcript,
    };
  }
  if (step === "authorized" || step === "revoked") {
    const { spaceId, botId, name, text, threadId } = shared;
    const { status, body } = await request("threads/get", botId, spaceId);
    const kept = await request("threads/get", personal.botId);
    return {
      doc,
      status,
      personal: kept.status === 200 && kept.body?.threadId === personal.threadId,
      marker: !!body?.messages?.some((m) =>
        m.blocks.some((b) => b.kind === "text" && b.text === text),
      ),
      original: body?.threadId === threadId,
      noMessages: !body?.messages,
      roster: [...document.querySelectorAll("[data-roster-bot-id]")].some(
        (row) => row.dataset.rosterBotId === botId,
      ),
      shown: visibleText(transcript).includes(text),
      composer: [`Message ${name}`, `给 ${name} 发消息`].includes(composer?.placeholder),
      ...(shared.file && {
        navigation: performance.getEntriesByType("navigation")[0]?.type,
        visibility: document.visibilityState,
        preview: visibleText(document.body)
          .split("\n")
          .some((s) => s.trim() === `Sample${code}`),
        file:
          body?.messages?.some((m) =>
            m.blocks.some((b) => b.kind === "file" && b.artifactId === shared.file.id),
          ) ?? false,
      }),
    };
  }
  if (step === "deleted-requests") {
    const result = {};
    for (const proc of ["bots/get", "threads/get", "bots/list"]) {
      const list = proc === "bots/list";
      const { status, body } = await request(
        proc,
        list ? undefined : removed.botId,
        removed.spaceId,
      );
      result[proc] = {
        status,
        code: body?.code,
        absent: list ? !body.some((b) => b.id === removed.botId) : !body?.messages && !body?.id,
      };
    }
    return result;
  }
  if (!composer || !transcript || bot !== personal.botId) throw Error("Open the personal QA bot");
  if (step === "file") {
    const { body } = await request("threads/get", bot);
    const files = body.messages
      .filter((m) => m.role === "user")
      .flatMap((m) => m.blocks.filter((b) => b.kind === "file"));
    if (files.length !== 1 || files[0].name !== `Proof${code}.txt`)
      throw Error("Expected the QA file");
    const { artifactId, name, size, mimeType } = files[0];
    const result = await fetch(
      `/api/artifacts/${encodeURIComponent(artifactId)}?${new URLSearchParams({ botId: bot })}`,
      { cache: "no-store" },
    );
    const data = new Uint8Array(await result.arrayBuffer());
    return {
      name,
      size,
      mimeType,
      artifactId,
      status: result.status,
      bytes: data.length,
      exact: new TextDecoder().decode(data) === `Sample${code}`,
      sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join(""),
      dialog: visibleText(document.querySelector("[role=dialog]"))
        .split("\n")
        .includes(`Sample${code}`),
    };
  }
  const persisted = /^(retry|account|role)-/.test(step)
    ? await request("threads/get", bot)
    : undefined;
  return {
    origin: location.origin,
    apiIds: persisted?.body.messages.map((row) => row.id),
    doc,
    visibility: document.visibilityState,
    bot,
    order: [...transcript.querySelectorAll("[data-message-id]")].map((n) => n.dataset.messageId),
    users: [...transcript.querySelectorAll('[data-testid="message-user-bubble"]')].map(visibleText),
    composer: composer.placeholder,
    empty: composer.value === "",
  };
}

const [directory, step, mode] = process.argv.slice(2);
const root = await realpath(directory);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
const transcript = [
  "web-offline",
  "web-online",
  "phones-synced",
  "after-reload",
  "renamed",
  "retry-web",
  "retry-ios",
  "retry-android",
  "retry-desktop",
  "retry-restart",
  "account-before",
  "account-after",
  "role-personal",
];
assert.ok(
  [
    ...transcript,
    "role-activity",
    "role-limited",
    "role-admin",
    "role-demote",
    "authorized",
    "revoked",
    "file",
    "deleted-requests",
    "signed-in",
    "signed-out",
  ].includes(step),
);
const read = async (name) => JSON.parse(await readFile(path.join(root, `${name}.json`), "utf8"));
const { code } = await read("plan");
const { botId, threadId, ids, users } = await read("history");
const out = path.join(root, "web");
if (!mode || mode === "--retained") {
  if (mode) assert.ok(["signed-in", "signed-out"].includes(step));
  const args = {
    step,
    code,
    personal: mode ? await read("retained") : { botId, threadId },
    shared: ["authorized", "revoked"].includes(step) ? await read("shared") : undefined,
    removed: step === "deleted-requests" ? await read("remove") : undefined,
  };
  console.log(`(${inspect.toString()})(${JSON.stringify(args)})`);
} else {
  assert.equal(mode, "--save");
  let value = await json(process.stdin);
  if (step.startsWith("role-") && step !== "role-personal") {
    const admin = step === "role-activity" || step === "role-admin";
    assert.equal(value.loaded, true);
    assert.equal(value.own, true);
    assert.equal(value.marker, admin);
    assert.equal(value.ownerEvent, admin);
  }
  if (transcript.includes(step)) {
    assert.equal(value.bot, botId);
    assert.deepEqual(value.order, ids);
    if (/^(retry|account|role)-/.test(step)) assert.deepEqual(value.apiIds, ids);
    assert.deepEqual(value.users, users);
    assert.equal(value.empty, true);
  }
  if (step === "signed-in") assert.deepEqual(value, { status: 200, chat: true, signIn: false });
  if (step === "signed-out") {
    const before = await read("web/signed-in");
    assert.equal(before.status, 200);
    assert.deepEqual(value, { status: 401, chat: false, signIn: true });
    value = { before: before.status, after: value.status };
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  await writeFile(path.join(out, `${step}.json`), `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
}
