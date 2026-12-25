import { execFileSync } from "node:child_process";
import { readFileSync, watch } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { handoff } from "./handoff.mjs";
import { developmentHead, openLedger, teamPreview } from "./ledger.mjs";
import { loadPlan, root, taskName } from "./plan.mjs";

const directory = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const location = join(directory, "always-on-plan.sqlite");

function boardData() {
  const db = openLedger(loadPlan(), location, { readOnly: true });
  try {
    const snapshot = db.snapshot();
    const { plan, state, members } = snapshot;
    const team = teamPreview(snapshot);
    const tasks = plan.order.map((card) => {
      const row = state.get(card.id);
      return {
        id: card.id,
        number: taskName(card),
        title: card.title,
        deps: card.deps,
        owner: row?.op === "release" ? undefined : row?.owner,
        status:
          row?.status === "accepted"
            ? "accepted"
            : developmentHead(row)
              ? "pendingCI"
              : row?.prepared
                ? "prepared"
                : team.ready.includes(card.id)
                  ? "ready"
                  : (row?.status ?? "waiting"),
        available: Boolean(developmentHead(row)),
        rev: row?.rev,
        at: row?.at,
      };
    });
    return {
      tasks,
      agents: [...members].map(([id, roles]) => {
        const view = handoff(snapshot, id);
        return {
          id,
          roles,
          suggested: view.suggested ?? view.parallel.suggested?.id,
          depends: view.depends.map((dep) => dep.id),
          items: view.items
            .filter((item) => item.owner === id && item.action !== "await-ci")
            .map(({ id, action, base, swarm }) => ({ id, action, base, inputs: swarm?.inputs })),
        };
      }),
      totals: { total: team.total, accepted: team.accepted, pendingCI: team.pendingCI },
    };
  } finally {
    db.close();
  }
}

const template = readFileSync(new URL("./board.html", import.meta.url), "utf8");
function render(data) {
  return template.replace("/* BOARD_DATA */ null", () =>
    JSON.stringify(data).replaceAll("<", "\\u003c"),
  );
}

if (process.argv[2] === "--snapshot") {
  process.stdout.write(render(boardData()));
} else {
  const clients = new Set();
  let last;
  let scheduled;
  function publish() {
    scheduled = undefined;
    try {
      const current = JSON.stringify(boardData());
      if (current === last) return;
      last = current;
      for (const client of clients) client.write("data: " + current + "\n\n");
    } catch (error) {
      console.error("看板快照读取失败", error.message);
      for (const client of clients) client.end();
    }
  }
  const watcher = watch(dirname(location), (_, entry) => {
    if (!entry || entry.startsWith(basename(location))) scheduled ??= setTimeout(publish, 50);
  });
  watcher.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
    for (const client of clients) client.end();
    server.close();
    watcher.close();
  });
  const port = Number(process.argv[2] ?? 4378);
  const server = createServer((req, res) => {
    const host = "127.0.0.1:" + server.address().port;
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.host !== host || req.method !== "GET") {
      res.writeHead(403).end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      clients.add(res);
      res.on("close", () => clients.delete(res));
      last = undefined;
      publish();
    } else if (req.url === "/") {
      try {
        const html = render(boardData());
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      } catch {
        res.writeHead(503).end("Ledger unavailable");
      }
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
}
