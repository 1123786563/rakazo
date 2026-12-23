import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "board-test-"));
let server, url;
async function start() {
  server = spawn(process.execPath, [fileURLToPath(new URL("server.mjs", import.meta.url))], {
    env: {
      ...process.env,
      BOARD_HOME: dir,
      BOARD_HOST: "127.0.0.1",
      BOARD_PORT: "0",
      BOARD_CERT: "",
      BOARD_KEY: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [line] = await once(server.stdout, "data");
  url = "http://127.0.0.1:" + String(line).trim().split(" ").at(-1);
}
const owners = Array.from({ length: 10 }, (_, i) => "D" + String(i + 1).padStart(2, "0"));
const headers = (owner) => ({
  Authorization: "Bearer " + readFileSync(join(dir, owner + ".txt"), "utf8").trim(),
});
const state = (o) => fetch(url + "/state", { headers: headers(o) }).then((r) => r.json());
const post = (o, id, action, version = 0) =>
  fetch(url + "/change", {
    method: "POST",
    headers: headers(o),
    body: JSON.stringify({ id, action, version }),
  });
async function stop() {
  server.kill();
  await once(server, "exit");
}
try {
  await start();
  assert.equal((await fetch(url + "/state")).status, 401);
  const card = "/tasks/D05/D05-013.md";
  assert.equal((await fetch(url + card)).status, 401);
  const book = await fetch(url + card, { headers: headers("D05") });
  assert.equal(book.status, 200);
  assert.equal(await book.text(), readFileSync(new URL(".." + card, import.meta.url), "utf8"));
  const missing = await fetch(url + "/tasks/D05/D05-999.md", { headers: headers("D05") });
  assert.equal(missing.status, 404);
  const streams = await Promise.all(
    owners.map(async (o) => {
      const r = await fetch(url + "/notifications.subscribe", {
        headers: headers(o),
        signal: AbortSignal.timeout(15000),
      });
      const s = r.body.getReader();
      await s.read();
      return s;
    }),
  );
  const a = "D01-001";
  assert.equal((await post("D02", a, "start")).status, 403);
  assert.equal((await post("D01", "D01-002", "start")).status, 409);
  assert.equal((await post("D01", a, "finish")).status, 409);
  const race = await Promise.all([post("D01", a, "start"), post("D01", a, "start")]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  await Promise.all(
    streams.map(async (s) => {
      assert.match(new TextDecoder().decode((await s.read()).value), /data: {}/);
      await s.cancel();
    }),
  );
  assert.equal((await post("D01", a, "undo", 1)).status, 200);
  assert.equal((await post("D01", a, "start", 0)).status, 409);
  assert.equal((await post("D01", a, "start", 2)).status, 200);
  assert.equal((await post("D01", a, "finish", 3)).status, 200);
  await stop();
  await start();
  assert.equal((await state("D10")).marks[a], "done");
  for (let i = 1; i <= 4; i++)
    for (const o of owners) {
      const id = o + "-00" + i;
      if (id === a) continue;
      if (i === 4 && o === "D10") assert.equal((await post("D01", "D01-005", "start")).status, 409);
      const res = await post(o, id, "start");
      assert.equal(res.status, 200);
      assert.equal((await post(o, id, "finish", (await res.json()).versions[id])).status, 200);
    }
  await Promise.all(
    owners.map(async (o) => assert.equal((await post(o, o + "-005", "start")).status, 200)),
  );
  console.log(
    "PASS: ten streams, ownership, duplicate and stale claims, restart, cross-owner dependency barrier",
  );
} finally {
  if (server?.exitCode === null) server.kill();
  rmSync(dir, { recursive: true, force: true });
}
