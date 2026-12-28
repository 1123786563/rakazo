import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import notes from "./sources.json" with { type: "json" };

// Local, single-report fixture only. No accounts, external destinations or production API.
export async function fixture(port = 0, record = () => {}) {
  // Serve only regular files found in the built fixture. The request never supplies a disk path.
  const files = new Map();
  const index = resolve("dist", "index.html");
  if (lstatSync(index, { throwIfNoEntry: false })?.isFile()) files.set("/", index);
  const assets = resolve("dist", "assets");
  if (lstatSync(assets, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(assets, { withFileTypes: true })) {
      if (entry.isFile() && /^[\w.-]+\.(js|css|woff2?)$/.test(entry.name)) {
        files.set("/assets/" + entry.name, resolve(assets, entry.name));
      }
    }
  }
  const clients = new Set();
  const receipts = [];
  let allowed = true;
  let loseReceipt = false;
  let view = { phase: "waiting", revision: "1", version: 1, notes };
  function signal() {
    for (const stream of clients) stream.write("data: goal.changed\n\n");
    record({ event: "goal.changed", listeners: clients.size });
  }
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    const output = (status, data = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
      record({ path, status, phase: allowed ? view.phase : "denied", writes: receipts.length });
    };
    if (path === "/snapshot" && req.method === "GET") {
      return allowed ? output(200, view) : output(403);
    }
    if (path === "/signal" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.flushHeaders();
      clients.add(res);
      res.on("close", () => clients.delete(res));
      return;
    }
    if (path === "/answer" && req.method === "POST") {
      if (req.headers["content-type"] !== "application/json") return output(415);
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 256) return output(413);
      }
      let command;
      try {
        command = JSON.parse(body);
      } catch {
        return output(400);
      }
      if (!allowed) return output(403);
      if (
        !command ||
        !["approve", "reject"].includes(command.decision) ||
        Object.keys(command).length !== 2
      )
        return output(400);
      if (command.expectedRevision !== view.revision || view.phase !== "waiting")
        return output(409);
      let phase = "rejected";
      if (command.decision === "approve") {
        receipts.push({ version: view.version, rows: structuredClone(view.notes) });
        phase = loseReceipt ? "unknown" : "saved";
      }
      view = { ...view, phase, revision: String(Number(view.revision) + 1) };
      output(200);
      signal();
      return;
    }
    if (path === "/favicon.ico") return res.writeHead(204).end();
    const file = files.get(path);
    if (!file) return output(404);
    const mime = {
      ".js": "text/javascript",
      ".css": "text/css",
      ".html": "text/html",
      ".woff2": "font/woff2",
      ".woff": "font/woff",
    };
    res.writeHead(200, { "Content-Type": mime[extname(file)], "Cache-Control": "no-store" });
    res.end(readFileSync(file));
  });
  await new Promise((ready, fail) => server.on("error", fail).listen(port, "127.0.0.1", ready));
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    receipts,
    signal,
    refreshVersion() {
      view = { ...view, revision: "2", version: 2 };
    },
    dropReceipt() {
      loseReceipt = true;
    },
    revoke() {
      allowed = false;
      signal();
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lab = await fixture(41290, (event) => console.log(JSON.stringify(event)));
  console.log(JSON.stringify({ ready: true }));
  process.once("SIGTERM", () => lab.close());
}
