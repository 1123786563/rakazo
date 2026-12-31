import { describe, expect, it } from "vitest";
import type { Layout, LayoutOptions, LayoutPlan } from "./layout.js";
import { resolveLayout, selectLayout } from "./layout.js";

describe("selectLayout", () => {
  it("chooses single, drawer, drawer and wide at the design breakpoints", () => {
    const widths = [759, 760, 1159, 1160];
    expect(widths.map(selectLayout)).toEqual(["single", "drawer", "drawer", "wide"]);
    expect([selectLayout(759), selectLayout(760), selectLayout(1159), selectLayout(1160)]).toEqual([
      "single",
      "drawer",
      "drawer",
      "wide",
    ]);
  });

  it("keeps a back entry reachable at extreme narrow and unmeasured widths", () => {
    for (const width of [0, 1, 120, 320, 759, -1, Number.NaN]) {
      const plan: LayoutPlan = resolveLayout(width);
      expect(plan.layout).toBe("single");
      expect(plan.detail).toBe("page");
      expect(plan.backEntry).toBe(true);
    }
  });

  it("keeps the user's collapsed detail preference when the shell widens", () => {
    const collapsed: LayoutOptions = { detailCollapsed: true };
    expect(resolveLayout(1160).detail).toBe("docked");
    expect(resolveLayout(1160).backEntry).toBe(false);
    expect(resolveLayout(1159).detail).toBe("drawer");

    const kept: Layout = resolveLayout(1160, collapsed).layout;
    expect(kept).toBe("wide");
    expect(resolveLayout(760, collapsed).detail).toBe("drawer");
    expect(resolveLayout(1160, collapsed)).toEqual({
      layout: "wide",
      detail: "collapsed",
      backEntry: false,
    });
    expect(resolveLayout(1160, collapsed).detail).toBe("collapsed");
  });
});
