import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { origin, trace } from "./boot.mjs";
import { goal } from "./team.prompt.ts";

export async function gateway(lab, log) {
  const { rpc, post, botId, app, handles, sessions } = lab;
  const sessionsByKey = new Map(["desktop", "web", "mobile"].map((role) => [randomUUID(), role]));
  const listeners = new Set();
  const effect = Promise.withResolvers();
  const viewed = Promise.withResolvers();
  const phoneViewed = Promise.withResolvers();
  let first, approval, sourceThread;
  const download = (who, id, headers = {}) =>
    app.request("/api/artifacts/" + encodeURIComponent(id), {
      headers: { origin, ...(who ? { cookie: sessions[who] } : {}), ...headers },
    });
  const signal = () => {
    for (const c of listeners) c.write("data: {}\n\n");
  };
  const read = async (role) => {
    const data = await rpc("threads/get", { botId }, role);
    const message = data.messages.find((m) => m.blocks.some((b) => b.approvalEffectId));
    const ask = message?.blocks.find((b) => b.approvalEffectId);
    const ref =
      ask?.status === "pending"
        ? {
            botId,
            runId: message.runId,
            messageId: message.id,
            expectedThreadId: data.threadId,
            approvalEffectId: ask.approvalEffectId,
          }
        : null;
    const blocks = data.messages.flatMap((m) => m.blocks);
    const attached = blocks.filter((b) => b.kind === "file" && b.artifactId);
    assert(attached.length <= 1);
    const question = blocks.find((b) => b.kind === "text" && b.text === goal)?.text;
    if (question && sourceThread) assert.equal(data.threadId, sourceThread);
    if (question) sourceThread = data.threadId;
    const status =
      ask?.status === "answered"
        ? ask.answer === "allow"
          ? lab.composio.notes.length === 1
            ? "报告已交付，已添加备注。"
            : "已授权，正在确认写入。"
          : "报告已交付，未添加备注。"
        : ref
          ? "两组资料已核对，等待你确认备注。"
          : question
            ? "正在核对资料…"
            : "";
    return {
      role,
      hasGoal: !!question,
      question,
      status,
      ref,
      file: attached[0]?.artifactId,
      thread: data.threadId,
    };
  };
  const serve = async (req, res) => {
    const loc = new URL(req.url, "http://127.0.0.1");
    const [, key, route] = loc.pathname.split("/");
    const who = sessionsByKey.get(key);
    const json = (body, code = 200) => {
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (!who || req.headers.host !== new URL(base).host) return json({}, 404);
    if (req.headers.origin && req.headers.origin !== base) return json({}, 403);
    if (req.method === "GET") {
      if (!route) {
        res.writeHead(200, {
          "content-type": "text/html;charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "content-security-policy":
            "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(readFileSync(new URL("client.html", import.meta.url)));
        return;
      }
      if (route === "changes") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        listeners.add(res);
        res.write(": connected\n\n");
        res.once("close", () => listeners.delete(res));
        return;
      }
      if (route === "view") {
        const { thread, ...state } = await read(who);
        if (who === "mobile" && state.ref) {
          assert.deepEqual(state.ref, approval);
          log.mobileRead = true;
          log.mobileChannel = /iPhone/.test(req.headers["user-agent"]) ? "ios-web" : "rn-component";
        }
        return json(state);
      }
      if (route === "download") {
        const { file } = await read(who);
        if (!file) return json({}, 404);
        const doc = await download(who, file);
        const bytes = Buffer.from(await doc.arrayBuffer());
        if (doc.status === 200)
          (who === "mobile" ? phoneViewed : viewed).resolve({
            bytes,
            file,
            who,
            etag: doc.headers.get("etag"),
          });
        res.writeHead(doc.status, {
          "content-type": "text/plain;charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(bytes);
        return;
      }
    }
    if (req.method !== "POST" || req.headers["content-type"] !== "application/json")
      return json({}, 403);
    let body = "";
    for await (const piece of req) {
      body += piece;
      if (body.length > 8192) return json({}, 413);
    }
    const msg = JSON.parse(body);
    if (who === "desktop" && route === "start" && msg.text === goal && !first) {
      log.start = Date.now();
      const send = { botId, text: msg.text, clientNonce: "first-cross-device" };
      first = await rpc("threads/send", send);
      const again = await rpc("threads/send", send);
      assert.equal(first.runId, again.runId);
      log.sameRun = true;
      signal();
      return json({ accepted: true });
    }
    if (
      who === "mobile" &&
      route === "answer" &&
      approval &&
      ["allow", "deny"].includes(msg.answer)
    ) {
      assert.deepEqual(msg.ref, approval);
      const body = { ...approval, answer: msg.answer };
      const result = await post("mobile", "threads/answer", body);
      if (result.status !== 200) return json({}, result.status);
      log.approvedAt = Date.now() - log.start;
      const replay = await post("web", "threads/answer", body);
      assert.equal(replay.status, 409);
      log.replay = replay.status;
      await handles.awaitIdle();
      assert.equal(lab.composio.notes.length, msg.answer === "allow" ? 1 : 0);
      log.decision = msg.answer;
      log.effects = lab.composio.notes.length;
      signal();
      effect.resolve(msg.answer);
      return json({ accepted: true });
    }
    return json({}, 403);
  };
  const server = createServer((req, res) =>
    serve(req, res).catch((e) => {
      trace("gateway", e.message.slice(0, 120));
      res.writeHead(500).end();
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const url = Object.fromEntries(
    [...sessionsByKey].map(([key, role]) => [role, base + "/" + key + "/"]),
  );
  return {
    url,
    read,
    download,
    phoneViewed: phoneViewed.promise,
    viewed: viewed.promise,
    effect: effect.promise,
    first: () => first.runId,
    async waiting() {
      const state = await read("web");
      assert(state.ref);
      const foreign = await post("foreign", "threads/answer", { ...state.ref, answer: "allow" });
      assert.equal(foreign.status, 404);
      const stale = await post("mobile", "threads/answer", {
        ...state.ref,
        approvalEffectId: randomUUID(),
        answer: "allow",
      });
      assert.equal(stale.status, 409);
      assert.equal(lab.composio.notes.length, 0);
      approval = state.ref;
      log.pendingAt = Date.now() - log.start;
      log.before = 0;
      log.foreignApproval = foreign.status;
      log.staleApproval = stale.status;
      signal();
    },
    close() {
      for (const res of listeners) res.end();
      server.closeAllConnections();
      server.close();
    },
  };
}
