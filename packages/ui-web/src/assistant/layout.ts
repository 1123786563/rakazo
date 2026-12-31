/**
 * Page structure for the main assistant workspace, chosen from the shell's
 * effective width. See docs/super-agent/05-platforms/web.md.
 */
export type Layout = "single" | "drawer" | "wide";

export interface LayoutOptions {
  /** The user saved the detail pane collapsed; widening must not reopen it. */
  detailCollapsed?: boolean;
}

export interface LayoutPlan {
  layout: Layout;
  /** Detail pane: its own page at single width, a drawer, docked or collapsed. */
  detail: "page" | "drawer" | "docked" | "collapsed";
  /** Whether the back entry to the conversation list is reachable. */
  backEntry: boolean;
}

const WIDE_MIN_WIDTH = 1160;
const DRAWER_MIN_WIDTH = 760;

const WIDER_STRUCTURES = [
  { minWidth: WIDE_MIN_WIDTH, layout: "wide" },
  { minWidth: DRAWER_MIN_WIDTH, layout: "drawer" },
] as const;

/**
 * Widths below the drawer breakpoint, including extreme narrow or unmeasured
 * values, select the single column. That structure always keeps a back entry
 * reachable, so no width can strand the user in the detail view.
 */
export function selectLayout(width: number): Layout {
  return WIDER_STRUCTURES.find(({ minWidth }) => width >= minWidth)?.layout ?? "single";
}

export function resolveLayout(
  width: number,
  { detailCollapsed = false }: LayoutOptions = {},
): LayoutPlan {
  const layout = selectLayout(width);
  if (layout === "single") return { layout, detail: "page", backEntry: true };
  if (layout === "drawer") return { layout, detail: "drawer", backEntry: false };
  return { layout, detail: detailCollapsed ? "collapsed" : "docked", backEntry: false };
}
