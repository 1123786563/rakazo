import { execFileSync } from "node:child_process";
import { readFileSync, watch } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { handoff } from "./handoff.mjs";
import { developmentHead, openLedger, teamPreview } from "./ledger.mjs";
import { activePreparation, preparation } from "./parallel.mjs";
import { loadPlan, root, taskName } from "./plan.mjs";

const directory = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const location = join(directory, "always-on-plan.sqlite");

function taskStatus(team, row, id) {
  if (row?.status === "accepted") return "accepted";
  if (developmentHead(row)) return "pendingCI";
  if (team.ready.includes(id)) return row?.prepared ? "integrate" : "ready";
  if (row?.prepared) return "prepared";
  if (team.parallel.ready.includes(id)) return "prepare";
  return row?.status && row.status !== "ready" ? row.status : "waiting";
}

function boardData() {
  const db = openLedger(loadPlan(), location, { readOnly: true });
  try {
    const snapshot = db.snapshot();
    const { plan, state, members } = snapshot;
    const team = teamPreview(snapshot);
    const tasks = plan.order.map((card) => {
      const row = state.get(card.id);
      const slice = row?.preparing
        ? activePreparation(plan, card, row)
        : team.parallel.ready.includes(card.id)
          ? preparation(plan, card)
          : undefined;
      return {
        id: card.id,
        number: taskName(card),
        title: card.title,
        deps: card.deps,
        ...(slice ? { preparation: { needs: slice.needs, scope: slice.scope } } : {}),
        owner: row?.op === "release" ? undefined : row?.owner,
        status: row?.preparing && !slice ? "refresh-plan" : taskStatus(team, row, card.id),
        occupiedBy: team.attention.find((entry) => entry.id === card.id)?.occupiedBy,
        available: Boolean(developmentHead(row)),
        rev: row?.rev,
        at: row?.at,
      };
    });
    return {
      tasks,
      flow: team.flow,
      agents: [...members].map(([id, roles]) => {
        const view = handoff(snapshot, id);
        return {
          id,
          roles,
          suggested: view.suggested ?? view.parallel.suggested,
          depends: view.depends.map((dep) => dep.id),
          items: view.items
            .filter((item) => item.owner === id && item.action !== "await-ci")
            .map(({ id, action }) => ({ id, action })),
        };
      }),
      totals: {
        total: team.total,
        accepted: team.accepted,
        pendingCI: team.pendingCI,
        claimed: Object.keys(team.claimed).length,
        inReview: team.inReview.length,
        blocked: team.blocked.length,
        ready: team.ready.length,
        preparable: team.parallel.ready.length,
      },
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
