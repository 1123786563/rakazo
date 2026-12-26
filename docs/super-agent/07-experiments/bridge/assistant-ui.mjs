import assert from "node:assert/strict";

const { JSDOM } = await import("jsdom");

import { act, createContext, createElement as h, useContext } from "react";
import { createRoot } from "react-dom/client";
import { decode, interruptEvents, replay, turnEvents } from "./ag-ui.mjs";
import { approvedTurn } from "./mastra.mjs";

function message(id, parts) {
  return { role: "assistant", id, content: parts };
}

function fromWire({ seen, messages }) {
  const outcome = seen.at(-1).outcome;
  if (outcome.type === "cancelled") return [message("stop", [{ type: "text", text: "已停止" }])];
  if (outcome.type === "interrupt") {
    const [pending] = outcome.interrupts;
    assert.equal(pending.reason, "approval");
    return [
      message("preview", [
        {
          type: "tool-call",
          toolName: "review",
          toolCallId: pending.id,
          args: { title: pending.message },
        },
      ]),
    ];
  }
  const receipts = new Map(
    messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId, JSON.parse(m.content)]),
  );
  return messages
    .filter((m) => m.role === "assistant")
    .map((m) => {
      const parts = (m.toolCalls ?? []).map((call) => {
        const result = receipts.get(call.id);
        if (!result?.receipt) throw new Error("missing receipt");
        return {
          type: "tool-call",
          toolCallId: call.id,
          toolName: call.function.name,
          args: JSON.parse(call.function.arguments),
          result,
        };
      });
      if (m.content) parts.push({ type: "text", text: m.content });
      return message(m.id, parts);
    });
}

// 从服务端记录另建一份快照，断线恢复时不读流缓存。
function fromRecord({ call, result, text }) {
  return [
    message(`message/${call.id}`, [
      {
        type: "tool-call",
        toolCallId: call.id,
        toolName: call.name,
        args: { title: call.args.title },
        result,
      },
    ]),
    message(`text/${call.id}`, [{ type: "text", text }]),
  ];
}

const DeviceContext = createContext(null);
function Card({ toolName, toolCallId, args, result }) {
  const { approve, version } = useContext(DeviceContext);
  if (toolName === "review") {
    return h(
      "button",
      { type: "button", onClick: () => approve(toolCallId, version) },
      `批准存档${args.title}`,
    );
  }
  return h("aside", { "aria-label": args.title, "data-receipt": result.receipt }, "已收回执");
}

function AssistantMessage() {
  const { MessagePrimitive } = useContext(DeviceContext).ui;
  return h(
    MessagePrimitive.Root,
    null,
    h(MessagePrimitive.Parts, { components: { tools: { Fallback: Card } } }),
  );
}

const convertMessage = (m) => m;
function Thread({ messages }) {
  const { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } =
    useContext(DeviceContext).ui;
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isRunning: false,
    onNew: async () => assert.fail("read-only"),
  });
  return h(
    AssistantRuntimeProvider,
    { runtime },
    h(
      ThreadPrimitive.Root,
      null,
      h(ThreadPrimitive.Messages, { components: { AssistantMessage } }),
    ),
  );
}

function device(ui, mount, approve) {
  const root = createRoot(mount);
  let version = 0n;
  let epoch = 0;
  const render = async (messages) =>
    act(() => {
      const value = { ui, approve, version: version.toString() };
      root.render(messages ? h(DeviceContext.Provider, { value }, h(Thread, { messages })) : null);
    });
  const view = () => ({
    version: version.toString(),
    text: mount.textContent,
    cards: [...mount.querySelectorAll("aside")].map((c) => [
      c.getAttribute("aria-label"),
      c.dataset.receipt,
    ]),
    buttons: mount.querySelectorAll("button").length,
  });
  return {
    view,
    click: () => act(() => mount.querySelector("button").click()),
    async stream(response) {
      const start = epoch;
      const wire = await response;
      if (start !== epoch) return "obsolete";
      const checked = replay(wire.seen, wire.seen[0].runId);
      if (checked.read) return checked.read;
      const clean =
        checked.accepted.length === wire.seen.length ? wire : await decode(checked.accepted);
      if (start !== epoch) return "obsolete";
      await render(fromWire(clean));
      return view();
    },
    async read(response) {
      const start = epoch;
      const snapshot = await response;
      if (start !== epoch) return "obsolete";
      if (snapshot.status === 403) {
        epoch++;
        version = 0n;
        await render(null);
        return "clear";
      }
      if (snapshot.scope !== "thread" || BigInt(snapshot.version) <= version) return "discard";
      version = BigInt(snapshot.version);
      await render(snapshot.messages);
      return "accept";
    },
    close: () => act(() => root.unmount()),
  };
}

async function journey(ui, dom) {
  const decisions = [];
  const reads = [];
  const allowed = new Set(["a", "b"]);
  let stored;
  let approved = false;
  const command = (id) => (preview, version) => {
    const status = !allowed.has(id)
      ? 403
      : approved || preview !== "preview-1" || version !== stored.version
        ? 409
        : 200;
    decisions.push({ id, status });
    if (status === 200) approved = true;
  };
  const a = device(ui, dom.window.document.getElementById("a"), command("a"));
  const b = device(ui, dom.window.document.getElementById("b"), command("b"));
  const read = (client, id, trigger) => {
    const status = allowed.has(id) ? 200 : 403;
    reads.push({ id, trigger, status });
    return client.read(status === 200 ? structuredClone(stored) : { status });
  };
  const observations = { decisions, reads };
  try {
    const round = await approvedTurn(async (args) => {
      const pending = await decode(interruptEvents(args));
      observations.interrupt = pending.seen.at(-1).outcome;
      stored = { scope: "thread", version: "9007199254740992", messages: fromWire(pending) };
      await read(a, "a", "initial");
      await read(b, "b", "initial");
      observations.before = a.view();
      assert.deepEqual(a.view(), b.view());
      assert.equal(a.view().buttons, 1);
      command("a")("different-preview", stored.version);
      assert.equal(approved, false);
      await b.click();
      await a.click();
      assert.deepEqual(
        decisions.map((d) => d.status),
        [409, 200, 409],
      );
      return approved;
    });
    observations.round = round;
    const old = stored;
    const decoded = await decode(turnEvents(round.turn));
    observations.stream = await a.stream(decoded);
    assert.deepEqual(observations.stream.cards, [["周报", "ack-1"]]);
    assert.equal(observations.stream.text, "已收回执周报已存档");
    stored = { scope: "thread", version: "9007199254740993", messages: fromRecord(round.turn) };
    observations.signal = { topic: "goal.changed" };
    await read(a, "a", observations.signal.topic);
    observations.beforeReconnect = b.view();
    assert.deepEqual(observations.beforeReconnect, observations.before);
    const events = decoded.seen;
    const index = events.findIndex((e) => e.type === "TEXT_MESSAGE_CONTENT");
    const clipped = await decode(events.toSpliced(index, 1));
    observations.gap = await b.stream(clipped);
    assert.equal(observations.gap, "gap");
    assert.deepEqual(b.view(), observations.before);
    if (observations.gap === "gap") await read(b, "b", "reconnect");

    observations.reconnected = b.view();
    assert.deepEqual(b.view(), a.view());
    assert.equal(b.view().text, observations.stream.text);
    assert.equal(b.view().version, stored.version);
    const replayed = await decode(events.toSpliced(index, 0, events[index]));
    observations.replayed = await b.stream(replayed);
    assert.deepEqual(observations.replayed, observations.reconnected);
    observations.duplicate = await read(a, "a", observations.signal.topic);
    observations.stale = await a.read(old);
    observations.wrongScope = await a.read({ ...old, version: "9007199254740994", scope: "other" });
    assert.deepEqual(
      [observations.duplicate, observations.stale, observations.wrongScope],
      ["discard", "discard", "discard"],
    );
    assert.deepEqual(a.view(), observations.reconnected);
    const late = Promise.withResolvers();
    const inFlight = b.read(late.promise);
    const pendingWire = Promise.withResolvers();
    const pendingStream = b.stream(pendingWire.promise);
    allowed.delete("b");
    assert.equal(await read(b, "b", "foreground"), "clear");
    command("b")("preview-1", stored.version);
    assert.equal(decisions.at(-1).status, 403);
    late.resolve(stored);
    observations.late = await inFlight;
    assert.equal(observations.late, "obsolete");
    pendingWire.resolve(decoded);
    observations.lateStream = await pendingStream;
    assert.equal(observations.lateStream, "obsolete");
    observations.revoked = b.view();
    assert.deepEqual(b.view(), { version: "0", text: "", cards: [], buttons: 0 });
    return observations;
  } finally {
    await a.close();
    await b.close();
  }
}

export async function render(ui, routes, branches, cancelled) {
  const dom = new JSDOM('<main id="a"></main><main id="b"></main><main id="probe"></main>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const probe = device(ui, document.getElementById("probe"));
  try {
    const noReceipt = routes.hybrid.messages.filter((m) => m.role !== "tool");
    assert.throws(() => fromWire({ ...routes.hybrid, messages: noReceipt }), /missing receipt/);
    const paths = {};
    for (const [route, wire] of Object.entries(routes)) {
      paths[route] = await probe.stream(wire);
      assert.deepEqual(paths[route].cards, [["周报", "ack-1"]]);
      assert.equal(paths[route].text, "已收回执周报已存档");
    }
    const parallel = await probe.stream(branches);
    assert.deepEqual(parallel.cards, [
      ["附表", "read-b"],
      ["正文", "read-a"],
    ]);
    assert.equal(parallel.text, "已收回执附表已核对已收回执正文已核对");
    const stop = await probe.stream(cancelled);
    assert.deepEqual(stop, { version: "0", text: "已停止", cards: [], buttons: 0 });
    return { paths, missingReceipt: "rejected", parallel, stop, devices: await journey(ui, dom) };
  } finally {
    await probe.close();
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
}

// 单独重放一份真实提案，无需实验中的固定周报断言。
export async function renderObservation(ui, wire) {
  const dom = new JSDOM('<main id="report"></main>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = device(ui, document.getElementById("report"));
  try {
    const first = await root.stream(wire);
    const replayed = await root.stream(wire);
    assert.deepEqual(first, replayed);
    return first;
  } finally {
    await root.close();
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
}
