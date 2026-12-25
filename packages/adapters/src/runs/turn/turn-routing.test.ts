import type { DecisionQuestion } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { suggestTurn } from "./turn-routing.js";

describe("turn routing", () => {
  it.each(["answer", "clarify"])("skips the second model for %s", async (label) => {
    const toolRouting = vi.fn(async () => "t0");
    const hint = await suggestTurn(["save_note"], { intent: async () => label, toolRouting });
    expect(toolRouting).not.toHaveBeenCalled();
    expect(hint).toBeDefined();
    expect(hint).not.toContain("save_note");
  });

  it("can use the tool selector alone, with ids bound to this turn's safe subset", async () => {
    const toolRouting = vi.fn(async (_question: DecisionQuestion) => "t1");
    const hint = await suggestTurn(["get_note", "bad\nname", "save_note"], { toolRouting });
    expect(toolRouting.mock.calls[0]![0].criteria).toEqual({
      none: expect.any(String),
      t0: "get_note",
      t1: "save_note",
    });
    expect(hint).toContain("save_note");
  });

  it("ignores unrecognized output, abstentions and tools missing from the current list", async () => {
    for (const key of ["t1", "none", "run_shell", "__proto__", undefined]) {
      expect(await suggestTurn(["save_note"], { toolRouting: async () => key })).toBeUndefined();
    }
    const toolRouting = vi.fn(async () => "t0");
    for (const names of [[], Array.from({ length: 129 }, (_, i) => `tool_${i}`)]) {
      await suggestTurn(names, { intent: async () => "tools", toolRouting });
    }
    expect(toolRouting).not.toHaveBeenCalled();
  });
});
