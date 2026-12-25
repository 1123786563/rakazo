import assert from "node:assert/strict";
import { invoke } from "../../05-contracts/enterprise.ts";
import { fixture } from "./fixture.mjs";

const checks = [];
async function test(
  label,
  expected,
  configure = () => {},
  op = "propose",
  calls = 0,
  loads = calls,
) {
  let invoked = 0,
    loaded = 0;
  const answer = async () => {
    invoked++;
    return ctx.reply();
  };
  const provider = {
    propose: answer,
    start: answer,
    resume: answer,
    inspect: answer,
    cancel: answer,
  };
  async function load() {
    loaded++;
    ctx.onLoad();
    return provider;
  }
  const fx = fixture({ agent: load, workflow: load });
  const ctx = {
    ...fx,
    cmd: fx.command(op),
    visible: true,
    controller: new AbortController(),
    onLoad: () => {},
    reply: () => fx.output,
  };
  configure(ctx);
  const result = await invoke(
    ctx.pin,
    ctx.cmd,
    () => (ctx.visible ? ctx.permit : null),
    ctx.controller.signal,
  );
  assert.equal(result.ok ? result.value.kind : result.code, expected, label);
  assert.equal(invoked, calls, label);
  assert.equal(loaded, loads, label);
  checks.push([label, expected, invoked]);
}
await test("absent", "DISABLED", (x) => {
  x.permit.binding = {};
});
await test(
  "agentOnly",
  "DISABLED",
  (x) => {
    delete x.permit.binding.workflow;
  },
  "start",
);
await test("noMembership", "NOT_VISIBLE", (x) => {
  x.visible = false;
});
for (const key of [
  "organizationId",
  "spaceId",
  "actorRef",
  "grantEpoch",
  "generation",
  "planRevision",
  "fence",
  "attemptNo",
  "inputDigest",
  "actionId",
  "bindingRef",
  "bindingRevision",
  "definitionVersion",
  "instanceRef",
])
  await test(key, "STALE_REVISION", (x) => {
    x.permit.current[key] = key === "planRevision" || key === "attemptNo" ? 2 : "9";
  });
await test("forgedSource", "NOT_VISIBLE", (x) => {
  x.cmd.request.inputRefs.push("secret");
});
await test("extraCredentials", "INVALID_INPUT", (x) => {
  x.cmd.request.credentialRef = "outside";
});
await test("excessBudget", "NOT_VISIBLE", (x) => {
  x.cmd.request.budgetMicros = "81";
});
await test(
  "wrongReceipt",
  "STALE_REVISION",
  (x) => {
    x.cmd.request.decisionReceipt = "other";
  },
  "resume",
);
await test(
  "editedDecision",
  "STALE_REVISION",
  (x) => {
    x.cmd.request.decision = "deny";
  },
  "resume",
);
await test(
  "oldApproval",
  "STALE_REVISION",
  (x) => {
    x.cmd.request.checkpoint.approvalVersion = "1";
  },
  "resume",
);
await test(
  "editedPreview",
  "STALE_REVISION",
  (x) => {
    x.cmd.request.checkpoint.previewDigest = "f".repeat(64);
  },
  "resume",
);
await test(
  "replayedResume",
  "STALE_REVISION",
  (x) => {
    x.permit.op = "inspect";
  },
  "resume",
);
await test("cancelled", "CANCELLED", (x) => x.controller.abort());
await test("expired", "TIMEOUT", (x) => {
  x.cmd.request.deadline = new Date(0).toISOString();
});
await test(
  "revokedWhileLoading",
  "NOT_VISIBLE",
  (x) => {
    x.onLoad = () => {
      x.visible = false;
    };
  },
  "propose",
  0,
  1,
);
await test(
  "rotatedWhileLoading",
  "STALE_REVISION",
  (x) => {
    x.onLoad = () => {
      x.permit.current.bindingRevision = "2";
    };
  },
  "start",
  0,
  1,
);
await test(
  "disabledWhileLoading",
  "DISABLED",
  (x) => {
    x.onLoad = () => {
      delete x.permit.binding.workflow;
    };
  },
  "start",
  0,
  1,
);
await test(
  "freshRegistrySnapshot",
  "candidate",
  (x) => {
    x.onLoad = () => {
      x.permit = { ...x.permit, binding: { ...x.permit.binding } };
    };
  },
  "propose",
  1,
);
await test(
  "rotatedWhileRunning",
  "UNCERTAIN",
  (x) => {
    x.reply = () => {
      x.permit.current.bindingRevision = "2";
      return x.output;
    };
  },
  "resume",
  1,
);
await test(
  "untrustedWorkflowOutput",
  "UNCERTAIN",
  (x) => {
    x.output.outputSlot = "other";
  },
  "start",
  1,
);
await test("enterpriseAgent", "candidate", undefined, "propose", 1);
await test(
  "wrongInstance",
  "EVIDENCE_INVALID",
  (x) => {
    x.output.instanceRef = "foreign";
  },
  "propose",
  1,
);
await test(
  "unknownOutput",
  "EVIDENCE_INVALID",
  (x) => {
    x.output.outputSlot = "other";
  },
  "propose",
  1,
);
await test(
  "foreignSource",
  "EVIDENCE_INVALID",
  (x) => {
    x.output.sourceRefs = ["outside"];
  },
  "propose",
  1,
);
await test(
  "appendTool",
  "EVIDENCE_INVALID",
  (x) => {
    x.output.execute = true;
  },
  "propose",
  1,
);
await test(
  "lateAgent",
  "STALE_REVISION",
  (x) => {
    x.reply = () => {
      x.permit.current.fence = "9";
      return x.output;
    };
  },
  "propose",
  1,
);
await test(
  "lostReply",
  "UNCERTAIN",
  (x) => {
    x.reply = () => {
      throw Error("lost");
    };
  },
  "start",
  1,
);
await test(
  "revokedAfterSend",
  "UNCERTAIN",
  (x) => {
    x.reply = () => {
      x.visible = false;
      return x.output;
    };
  },
  "resume",
  1,
);
await test(
  "cooperativeCancelMissing",
  "UNCERTAIN",
  (x) => {
    x.reply = () => {
      x.controller.abort();
      return new Promise(() => {});
    };
  },
  "start",
  1,
);
await test(
  "queryUnavailable",
  "UNAVAILABLE",
  (x) => {
    x.reply = () => {
      throw Error("offline");
    };
  },
  "inspect",
  1,
);
console.log(JSON.stringify({ checks, production: "NOT_VERIFIED" }, null, 2));
