import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { probe } from "./negative.mjs";
import { activity, attach, checked, project } from "./profile.mjs";
import { dependency, load, stream } from "./wire.mjs";

const [, , dir, out] = process.argv;
const { start, next, sections } = load();
const lib = dependency(dir);
const { MessageProcessor } = await lib("@a2ui/web_core");
const { basicCatalog } = await lib("@a2ui/web_core/catalogs/basic/v1");
const { ActionMessageSchema } = await lib("@a2ui/web_core/v1_0");
const { fromAgUiMessages } = await lib("@assistant-ui/react-ag-ui");
const { renderGenerativeUI, defaultGenerativeUILibrary } = await lib(
  "@assistant-ui/generative-ui/react",
);
const { renderToStaticMarkup } = await lib("react-dom/server");
const { activities, frames, messages, bytes } = await stream(dir, start, next, sections);
const state = checked(project(next, sections), next, sections);
const outbox = [];
const p = new MessageProcessor([basicCatalog], undefined, {
  unifiedOutbound: true,
  outboundListener: (m) => outbox.push(m),
});
p.processMessages(state);
const surface = p.getSurface(next.target.surfaceId);
await surface.dispatchAction(
  state[1].updateComponents.components.find((n) => n.id === "table").action,
  "table",
);
assert.equal(outbox.length, 1);
assert(ActionMessageSchema.safeParse(outbox[0]).success);
assert.equal(outbox[0].action.sourceComponentId, "table");
p.dispose();
function render(records) {
  const op = fromAgUiMessages(records)[0]?.content?.find((c) => c.type === "tool-call");
  if (!op) return null;
  assert.equal(op.toolName, "present");
  const html = renderToStaticMarkup(renderGenerativeUI(op.args, defaultGenerativeUILibrary));
  assert(html.includes("竞品研究"));
  return {
    showsProgress: html.includes("已核对 2 / 3"),
    hasButtons: html.includes("<button"),
    call: op.toolName,
  };
}
const official = render(messages);
assert(official?.showsProgress);
const alone = render(messages.slice(1));
assert.equal(alone, null);
const other = { id: "other", role: "assistant", content: "并行分支" };
const ordered = fromAgUiMessages([messages[0], other, messages[1]]);
const defaultOwner = ordered.find((m) => m.content.some((c) => c.type === "tool-call"))?.id;
assert.equal(defaultOwner, other.id);
const rows = [messages[0], other].map(({ id, role, content }) => ({
  ...next.target,
  id,
  role,
  content: [{ type: "text", text: content }],
}));
const current = { target: next.target, ops: state };
const bound = attach(rows, current);
const guardedOwner = bound.find((m) => m.content.some((c) => c.type === "data"))?.id;
assert.equal(guardedOwner, next.target.messageId);
for (const invalid of [
  rows.slice(1),
  [rows[0], rows[0]],
  [{ ...rows[0], scope: "old" }],
  [{ ...rows[0], role: "user" }],
]) {
  assert.equal(attach(invalid, current), invalid);
}
const interleaved = { defaultOwner, guardedOwner, missingOrAmbiguousHidden: true };
const prior = structuredClone(messages);
// Compatibility control only. Use the original v0.9 shape without interactive operations.
prior[1].content.a2ui_operations = [
  { version: "v0.9", createSurface: { surfaceId: "prior" } },
  {
    version: "v0.9",
    updateComponents: {
      surfaceId: "prior",
      components: [{ id: "root", component: "Text", text: "竞品研究" }],
    },
  },
];
const old = render(prior);
const guarded = probe();
writeFileSync(
  resolve(out, "mobile.json"),
  `${JSON.stringify(
    { start, next, sections, activities, restored: activity(next, sections) },
    null,
    2,
  )}\n`,
);
console.log(
  JSON.stringify(
    {
      versions: { core: "0.19.1", agui: "1.0.7", assistant: "0.16.0" },
      frames: frames.map((x) => x.type),
      bytes,
      official,
      alone,
      interleaved,
      old,
      activityCount: messages.filter((m) => m.role === "activity").length,
      command: outbox[0].action.name,
      guarded,
      production: "NOT_VERIFIED",
    },
    null,
    2,
  ),
);
