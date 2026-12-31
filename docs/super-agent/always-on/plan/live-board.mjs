import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, watch } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { handoff, restartProgram, trackProgram } from "./handoff.mjs";
import { developmentHead, openLedger, teamPreview } from "./ledger.mjs";
import { activePreparation, preparation } from "./parallel.mjs";
import { dir, loadPlan, root, taskName } from "./plan.mjs";
import { sprint } from "./sprint.mjs";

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
    const agenda = sprint(snapshot, location, undefined, team);
    const drafts = new Map(
      Object.entries(agenda.members).flatMap(([actor, lane]) =>
        lane.artifacts.map((id) => [id, actor]),
      ),
    );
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
        draft: drafts.get(card.id),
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
          drafts: agenda.members[id].artifacts,
          suggested: view.suggested ?? view.parallel.suggested,
          depends: view.depends.map((dep) => dep.id),
          items: view.items
            .filter((item) => item.owner === id && item.action !== "await-ci")
            .map(({ id, action }) => ({ id, action })),
        };
      }),
      totals: {
        total: team.total,
        drafts: drafts.size,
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

if (process.argv[2] === "--summary") {
  const { totals, agents } = boardData();
  process.stdout.write(JSON.stringify({ totals, agents }));
} else if (process.argv[2] === "--snapshot") {
  process.stdout.write(render(boardData()));
} else {
  const clients = new Set();
  const outdated = trackProgram();
  // File events carry no work data. A burst leads to a single snapshot shared across viewers.
  let cached;
  let scheduled;
  const watchers = new Set();
  const drafts = join(directory, "always-on-drafts");
  let draftWatcher;
  function invalidate() {
    cached = undefined;
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = undefined;
      if (outdated()) {
        for (const item of watchers) item.close();
        for (const client of clients) client.end();
        server.close(restartProgram);
        return;
      }
      for (const client of clients) client.write("data: refresh\n\n");
    }, 80);
  }
  function listen(path, relevant, recursive = false) {
    const watcher = watch(path, { recursive }, (_, name) => {
      if (!name || relevant(name)) invalidate();
    });
    watchers.add(watcher);
    watcher.on("error", (error) => {
      console.error(error.message);
      for (const client of clients) client.end();
      for (const item of watchers) item.close();
      process.exitCode = 1;
      server.close();
    });
    return watcher;
  }
  function watchDrafts() {
    if (draftWatcher) {
      draftWatcher.close();
      watchers.delete(draftWatcher);
      draftWatcher = undefined;
    }
    if (lstatSync(drafts, { throwIfNoEntry: false })?.isDirectory()) {
      draftWatcher = listen(
        drafts,
        (name) => /^(?:[A-E]\d{2}|X\d{4,})(?:[\\/](?:change\.patch|notes\.md))?$/.test(name),
        true,
      );
    }
  }
  listen(directory, (entry) => {
    if (entry === basename(drafts)) watchDrafts();
    return entry === basename(drafts) || entry.startsWith(basename(location));
  });
  listen(dir, (name) => name === "preparations.json" || name.endsWith(".mjs"));
  listen(join(dir, "specs"), (name) => name.endsWith(".json"));
  watchDrafts();
  const port = Number(process.argv[2] ?? 4378);
  const server = createServer((req, res) => {
    const host = `127.0.0.1:${server.address().port}`;
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.host !== host || req.method !== "GET") {
      res.writeHead(403).end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      clients.add(res);
      res.on("close", () => clients.delete(res));
      res.write("data: refresh\n\n");
    } else if (req.url === "/" || req.url === "/snapshot") {
      try {
        cached ??= boardData();
        if (req.url === "/snapshot") {
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(cached));
          return;
        }
        const html = render(cached);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      } catch {
        res.writeHead(503).end("Ledger unavailable");
      }
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
}
