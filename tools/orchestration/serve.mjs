// Local read-only viewer. Change notifications carry no card data.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { createServer } from "node:http";

import { join, resolve } from "node:path";
import { promisify } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const [, , port, python, state, ...options] = process.argv;
const live = options.includes("--live");
const clients = new Set();
let cached,
  scheduled,
  version = 0;
function invalidate() {
  cached = undefined;
  version++;
  if (scheduled) return;
  scheduled = setTimeout(() => {
    scheduled = undefined;
    for (const client of clients) client.write("data: refresh\n\n");
  }, 150);
}
function observe(folder, relevant, recursive = false) {
  if (!existsSync(folder)) return;
  watch(folder, { recursive }, (_event, name) => {
    if (!name || relevant(name)) invalidate();
  });
}
observe(
  common,
  (name) =>
    /^(?:always-on-plan|orchestration)\.sqlite(?:-wal)?$/.test(name) || name === "packed-refs",
);
observe(join(root, "docs/projects"), (name) => name.endsWith(".json"), true);
observe(join(root, "docs/engineering"), (name) => ["team.json", "acceptance.json"].includes(name));
for (const path of [
  "docs/billing-cny",
  "docs/super-agent/always-on/08-tasks",
  "docs/super-agent/08-planning",
  "docs/super-agent/09-tasks",
  "docs/super-agent/always-on/plan/specs",
]) {
  observe(join(root, path), (name) => /\.(?:json|tsv|csv|md)$/.test(name), true);
}
if (live) {
  observe(
    join(common, "always-on-drafts"),
    (name) => /(?:notes\.md|change\.patch)$/.test(name),
    true,
  );
  observe(state, (name) => /\.(?:jsonl?|csv|md)$/.test(name));
  observe(
    join(common, "refs/heads"),
    (name) =>
      ["main", "pay/integration", "always-on/integration", "integration/unified"].includes(name),
    true,
  );
}
const run = promisify(execFile);
async function build() {
  const args = [join(import.meta.dirname, "cli.py"), "board", "--stdout", ...options];
  const { stdout } = await run(python, ["-B", ...args], {
    cwd: root,
    maxBuffer: 128 * 1024 * 1024,
    encoding: "utf8",
    timeout: 120000,
  });
  const start = '<script type="application/json" id="snapshot">';
  const index = stdout.indexOf(start);
  if (index < 0) throw Error("Missing dashboard payload");
  const payload = stdout.slice(index + start.length, stdout.indexOf("</script>", index));
  return { html: stdout, payload };
}
const server = createServer(async (req, res) => {
  const host = `127.0.0.1:${server.address().port}`;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  if (
    req.headers.host !== host ||
    req.method !== "GET" ||
    (req.headers.origin && req.headers.origin !== `http://${host}`)
  ) {
    res.writeHead(403).end();
    return;
  }
  if (req.url === "/events") {
    clients.add(res);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: refresh\n\n");
    res.on("close", () => clients.delete(res));
    return;
  }
  if (req.url !== "/" && req.url !== "/snapshot") {
    res.writeHead(404).end();
    return;
  }
  try {
    let snapshot, at;
    do {
      at = version;
      cached ??= build();
      snapshot = await cached;
    } while (at !== version);
    const html = req.url === "/";
    res.writeHead(200, {
      "Content-Type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    });
    res.end(html ? snapshot.html : snapshot.payload);
  } catch (error) {
    cached = undefined;
    console.error(error.message);
    res.writeHead(503).end("Snapshot unavailable. Check pnpm orchestrate validate.");
  }
});
server.listen(Number(port), "127.0.0.1", () =>
  console.log(`http://127.0.0.1:${server.address().port}`),
);
