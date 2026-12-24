import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { json } from "node:stream/consumers";

export async function withReceiver({ kind, capability, loss }, work) {
  const posts = [];
  const lookups = [];
  const effects = [];
  const server = createServer(async (req, res) => {
    const key = req.headers["x-operation"];
    const run = req.headers["x-run"];
    const input = req.method === "POST" ? await json(req) : undefined;
    const previous = effects.find((effect) => effect.key === key);
    const respond = (status, body) => res.writeHead(status).end(JSON.stringify(body));
    if (req.method === "GET") {
      lookups.push({ key, run });
      if (capability !== "lookup") return respond(405, null);
      return respond(previous ? 200 : 404, previous ?? null);
    }

    posts.push({ key, run, input });
    if (posts.length === 1 && loss === "before") return res.destroy();
    if (capability === "idempotent" && previous) {
      if (JSON.stringify(previous.input) !== JSON.stringify(input)) return respond(409, null);
      return respond(200, previous);
    }
    const status = kind === "tool" ? "applied" : "accepted";
    const effect = { key, input, status, receipt: `r${effects.length + 1}` };
    effects.push(effect);
    if (posts.length === 1 && loss === "after") return res.destroy();
    respond(200, effect);
  });

  const host = "127.0.0.1";
  server.listen(0, host);
  await once(server, "listening");
  try {
    const { port } = server.address();
    async function exchange(run, key, input) {
      const req = request({
        host,
        port,
        agent: false,
        method: input ? "POST" : "GET",
        headers: { "x-operation": key, "x-run": run },
        signal: AbortSignal.timeout(5000),
      });
      const response = once(req, "response");
      req.end(input ? JSON.stringify(input) : undefined);
      const [res] = await response;
      const result = await json(res);
      if (!input && res.statusCode === 404) return null;
      assert.equal(res.statusCode, 200);
      return result;
    }
    return await work({ exchange, posts, lookups, effects });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}
