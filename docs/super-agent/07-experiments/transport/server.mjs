import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";
import { journal, publisher } from "./events.mjs";
import { approval, stream } from "./mastra.mjs";

const encoder = new EventEncoder();
function channel(response, scenario, events, checkpoint) {
  let held;
  let fragments = 0;
  const write = (event) => {
    if (response.destroyed) return;
    const frame = encoder.encode(event);
    events.push(event);
    response.write(frame);
  };
  return async (event) => {
    if (event.type === "TEXT_MESSAGE_CONTENT") {
      if (++fragments === 1) {
        held = event;
        if (scenario === "reorder") return;
        if (scenario === "scope") {
          write({ ...event, metadata: { ...event.metadata, scope: "other" }, delta: "异域" });
          return;
        }
        write(event);
        if (scenario === "duplicate") write(event);
        if (scenario === "conflict") write({ ...event, delta: "冲突" });
        if (scenario === "dialog" || scenario === "rejoin" || scenario === "error") {
          await checkpoint("partial");
        }
        if (scenario === "rejoin") response.destroy();
        return;
      }
      if (scenario === "reorder") {
        write(event);
        write(held);
        return;
      }
    }
    if (scenario === "truncated" && event.type === "RUN_FINISHED") return;
    write(event);
    if (event.type === "TOOL_CALL_END") await checkpoint("tool");
  };
}

export async function serve({ bundle, scenario, path }) {
  const log = journal(path);
  const trace = {
    http: [],
    workflow: [],
    prompts: [],
    mastra: [],
    executions: [],
    domain: [],
    wire: [],
  };
  const errors = [];
  const gates = [];
  const checkpoint = async (name) => {
    const gate = Promise.withResolvers();
    gates.push({ name, ...gate });
    await gate.promise;
  };
  let bytes;
  let nextApproval;
  const upload = { id: "fixture-file", name: "dates.csv" };
  async function run(request, response) {
    const input = RunAgentInputSchema.parse(JSON.parse(await buffer(request)));
    const { threadId, runId, messages, resume } = input;
    assert.equal(threadId, "thread");
    const key = `r${trace.wire.length + 1}`;
    const current = messages.at(-1);
    const content =
      typeof current?.content === "string"
        ? [{ type: "text", text: current.content }]
        : current?.content;
    const filePart = content?.find((p) => p.type === "document");
    const summary = { post: "run", key, roles: messages.map((m) => m.role), resume };
    if (!resume) {
      assert.equal(current.role, "user");
      summary.text = content.find((p) => p.type === "text").text;
      summary.file = filePart;
    }
    trace.http.push(summary);
    const view = log.snapshot();
    const pending = view.turns.at(-1)?.pending;
    if (
      resume &&
      (!pending ||
        resume[0]?.interruptId !== pending.id ||
        resume[0]?.payload?.version !== pending.metadata.version)
    ) {
      summary.status = 409;
      response.writeHead(409).end();
      return;
    }
    const events = [];
    summary.status = 200;
    trace.wire.push({ runId, events });
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
    });
    const send = channel(response, scenario, events, checkpoint);
    const publish = publisher(log, runId, key, trace, send);
    let file;
    if (resume) {
      assert.equal(resume.length, 1);
      assert.equal(resume[0].status, "resolved");
      assert.equal(resume[0].payload.approved, true);
      const result = await nextApproval(upload, { approved: resume[0].payload.approved });
      trace.workflow.push(result);
      file = result.file;
      assert.deepEqual(file, upload);
      await publish({ kind: "approved", waitId: pending.id });
    } else {
      if (filePart) {
        assert(bytes);
        assert.equal(filePart.source.type, "file");
        assert.equal(filePart.source.value, upload.id);
        assert.equal(filePart.metadata.filename, upload.name);
        file = upload;
      }
      await publish({ kind: "asked", text: summary.text, file });
      if (file) {
        nextApproval = approval();
        const result = await nextApproval(file);
        trace.workflow.push(result);
        await publish({ kind: "started" });
        await publish({
          kind: "paused",
          wait: {
            id: "read-dates",
            reason: "confirmation",
            message: `允许读取 ${result.file.name}`,
            metadata: { version: 1 },
          },
        });
        response.end();
        return;
      }
    }
    const prompt = log.snapshot().turns.flatMap((turn) => {
      const entries = [{ role: "user", content: turn.question }];
      if (turn.text) entries.push({ role: "assistant", content: turn.text });
      return entries;
    });
    await stream({ runId, prompt, file, bytes, fail: scenario === "error", trace, publish });
    response.end();
  }
  async function route(request, response) {
    response.setHeader("Cache-Control", "no-store");
    const pathname = request.url.split("?")[0];
    if (pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>日期核对</title><main></main><script src="/app.js"></script></html>',
      );
    } else if (pathname === "/app.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle);
    } else if (pathname === "/favicon.ico") {
      response.writeHead(204).end();
    } else if (pathname === "/report") {
      const result = log.snapshot().turns.at(-1)?.result;
      trace.http.push({ get: "report", status: result ? 200 : 404 });
      if (!result) response.writeHead(404).end();
      else
        response
          .writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": 'attachment; filename="intervals.txt"',
          })
          .end(result.summary);
    } else if (pathname === "/history") {
      const view = log.snapshot();
      trace.http.push({ get: "history", revision: view.revision, turns: view.turns.length });
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(view));
    } else if (pathname === "/files" && request.method === "POST") {
      assert.equal(decodeURIComponent(request.headers["x-filename"]), upload.name);
      bytes = await buffer(request);
      trace.http.push({
        post: "files",
        name: upload.name,
        bytes: bytes.length,
        text: bytes.toString(),
      });
      response.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify(upload));
    } else if (pathname === "/run" && request.method === "POST") {
      await run(request, response);
    } else response.writeHead(404).end();
  }
  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      errors.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    trace,
    errors,
    gates,
    close() {
      for (const gate of gates) gate.resolve();
      server.closeAllConnections();
      server.close();
    },
  };
}
