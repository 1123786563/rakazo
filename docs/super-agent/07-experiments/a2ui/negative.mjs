import assert from "node:assert/strict";
import { layout } from "../../05-contracts/surface.ts";
import { pending } from "./decision.mjs";
import { activity, checked, project, reader } from "./profile.mjs";
import { load } from "./wire.mjs";

export function probe() {
  const { start, next, sections } = load();
  const snapshot = activity(start, sections),
    delta = activity(next, sections, true);
  const result = [];
  const reject = (name, works) => {
    assert(works, name);
    result.push(name);
  };
  for (const [name, value] of Object.entries({
    unknownLayout: { sections: ["iframe"] },
    mockSuccess: { sections: ["sources"], completed: true },
    ownAction: { sections: ["format"], name: "approve" },
    duplicateSection: { sections: ["sources", "sources"] },
    longLayout: { sections: ["x".repeat(300)] },
  }))
    reject(name, layout(JSON.stringify(value)) === null);
  const empty = project(next, []);
  const essential = empty[1].updateComponents.components;
  assert(
    essential.some((n) => n.id === "progress") &&
      essential.some((n) => n.id === "brief") &&
      !essential.some((n) => n.id === "source0"),
  );
  assert.equal(project({ ...next, visible: false }, sections), null);
  for (const [name, patch] of Object.entries({
    link: { sources: ["[查看](https://fixture.invalid)"] },
    hiddenDirection: { sources: ["ab\u202ecd"] },
    script: { sources: ["<script>"] },
    overLimit: { total: 0 },
    untrustedSelection: { selected: "approve", ordinaryQuestion: false },
    collision: { target: { ...next.target, surfaceId: next.target.messageId } },
    invalidRevision: { target: { ...next.target, revision: 0 } },
  })) {
    assert.throws(() => project({ ...next, ...patch }, sections), /invalid_surface/, name);
    result.push(name);
  }
  const safe = project(next, sections);
  for (const [name, change] of Object.entries({
    wrongVersion: (x) => (x[0].version = "v0.9"),
    catalog: (x) => (x[0].createSurface.catalogId = "foreign"),
    remoteFunction: (_, n) => (n[1].text = { "@call": "unknown" }),
    extraWidget: (_, n) => n.push({ id: "x", component: "Image" }),
    cycle: (_, n) => n[0].children.push("root"),
    duplicateId: (_, n) => (n[1].id = "root"),
    forbiddenAction: (_, n) =>
      (n.find((m) => m.component === "Button").action.event.name = "approve"),
    oversize: (_, n) => (n[1].text = "x".repeat(8210)),
    hiddenSource: (_, n) => (n[3].text = "foreign"),
    terminalClaim: (_, n) => (n[2].text = "成功"),
    excessNodes: (_, n) => {
      while (n.length < 13) n.push(n[2]);
    },
  })) {
    const x = structuredClone(safe);
    change(x, x[1].updateComponents.components);
    assert.throws(() => checked(x, next, sections), /invalid_surface/, name);
    result.push(name);
  }
  const s = reader();
  reject("beforeSnapshot", s.apply(delta, next, sections) === "reload");
  assert.equal(s.apply(snapshot, start, sections), "accepted");
  assert.equal(s.apply(delta, next, sections), "accepted");
  assert.equal(s.apply(delta, next, sections), "duplicate");
  assert.equal(s.peek().ops.length, 2);
  reject("late", s.apply(snapshot, start, sections) === "reload" && !s.peek());
  for (const [name, change] of Object.entries({
    wrongThread: (e) => (e.metadata.threadId = "wrong"),
    wrongRun: (e) => (e.metadata.runId = "wrong"),
    wrongMessage: (e) => (e.metadata.messageId = "wrong"),
    otherMember: (e) => (e.metadata.scope = "another"),
    wrongSurface: (e) => (e.messageId = "another"),
    changedPatch: (e) => (e.patch[0].path = "/anything"),
    extraField: (e) => (e.rawEvent = { secret: "fake" }),
    missingId: (e) => delete e.metadata.eventId,
    repeatedIdChangedBody: (e) => (e.patch[0].value[0].version = "0.7"),
  })) {
    assert.equal(s.apply(snapshot, start, sections), "accepted");
    if (name === "repeatedIdChangedBody") assert.equal(s.apply(delta, next, sections), "accepted");
    const copy = structuredClone(delta);
    change(copy);
    reject(name, s.apply(copy, next, sections) === "reload" && !s.peek());
  }
  const gap = { ...next, target: { ...next.target, revision: 5 } };
  s.apply(snapshot, start, sections);
  reject("gap", s.apply(activity(gap, sections, true), gap, sections) === "reload" && !s.peek());
  assert.equal(s.apply(activity(gap, sections), gap, sections), "accepted");
  reject(
    "revoked",
    s.apply(activity(gap, sections), { ...gap, visible: false }, sections) === "reload" &&
      !s.peek(),
  );
  const db = pending(next);
  const input = {
    version: "1.0",
    action: {
      name: "chooseFormat",
      sourceComponentId: "table",
      surfaceId: next.target.surfaceId,
      context: {},
      timestamp: "2026-12-25T00:00:00.000Z",
    },
    nonce: "key",
    target: next.target,
  };
  const submit = (overrides, actor = "owner") =>
    db.answer(actor, { ...input, ...overrides }).status;
  reject("permission", submit({}, "someone") === 404);
  reject("stale", submit({ target: start.target }) === 409);
  reject("otherScope", submit({ target: { ...next.target, scope: "elsewhere" } }) === 404);
  reject("sensitive", submit({ action: { ...input.action, name: "approve" } }) === 400);
  reject(
    "extraContext",
    submit({ action: { ...input.action, context: { approval: true } } }) === 400,
  );
  reject("extraGrant", submit({ approvalEffectId: "effect" }) === 400);
  reject(
    "noQuestion",
    pending({ ...next, ordinaryQuestion: false }).answer("owner", input).status === 409,
  );
  assert.equal(db.commands.length, 0);
  assert.equal(submit({}), 200);
  assert.equal(db.answer("owner", input).replayed, true);
  reject(
    "changedChoice",
    submit({ action: { ...input.action, sourceComponentId: "brief" } }) === 409,
  );
  reject("secondDevice", submit({ nonce: "second" }) === 409);
  db.revoke();
  reject("revokedReplay", submit({}) === 404);
  assert.equal(db.commands.length, 1);
  return {
    rejected: result,
    commands: db.commands.length,
    fallback: true,
    production: "NOT_VERIFIED",
  };
}
