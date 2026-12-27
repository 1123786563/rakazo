import { describe, expect, it } from "vitest";
import { selectBatch } from "./select-batch.js";

/** One event waiting in a goal's inbox, as the prototype's inbox table stores it. */
const item = (
  seq: string,
  source = "p1",
  extra: { generation?: string; state?: string; authorized?: boolean } = {},
) => ({ seq, source, generation: "2", state: "ready", authorized: true, ...extra });

const seqs = (items: { seq: string }[]) => items.map((entry) => entry.seq);

describe("selectBatch", () => {
  it("orders adjacent bigint sequences without letting a later gap hide the first event", () => {
    const first = item("9007199254740992");
    const next = item("9007199254740993");
    expect(selectBatch([next, first], "2", 1).selected).toEqual([first]);
    expect(selectBatch([first, { ...next, state: "gap" }], "2", 1).selected).toEqual([first]);
  });

  it("takes the lowest sequence numbers up to the limit and keeps the rest", () => {
    const { selected, remaining } = selectBatch([item("3", "p2"), item("1"), item("2")], "2", 2);
    expect(seqs(selected)).toEqual(["1", "2"]);
    expect(seqs(remaining)).toEqual(["3"]);
  });

  it("orders by the whole number in seq and gives the same answer in any input order", () => {
    const items = [item("10", "p2"), item("2"), item("9")];
    expect(seqs(selectBatch(items, "2", 2).selected)).toEqual(["2", "9"]);
    for (const order of [
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      expect(
        seqs(
          selectBatch(
            order.map((at) => items[at]!),
            "2",
            2,
          ).selected,
        ),
      ).toEqual(["2", "9"]);
    }
    // A sequence number shared by two sources still sorts the same way.
    const shared = [item("4", "p2"), item("4", "p1")];
    expect(selectBatch(shared, "2", 1).selected[0]?.source).toEqual("p1");
    expect(selectBatch([...shared].reverse(), "2", 1).selected[0]?.source).toEqual("p1");
  });

  it("stops a stream at its gap while another source keeps filling the limit", () => {
    const gap = item("1", "p1", { state: "gap" });
    const behindGap = item("2", "p1");
    const independent = [item("3", "p2"), item("4", "p2")];
    const { selected, remaining } = selectBatch([...independent, behindGap, gap], "2", 2);
    expect(selected).toEqual(independent);
    // Nothing is lost or picked twice: what was not selected comes back in sequence order.
    expect(remaining).toEqual([gap, behindGap]);
  });

  it("blocks a stream only from its gap on, until the gap is filled", () => {
    const items = [item("1"), item("2", "p1", { state: "gap" }), item("3", "p2"), item("4")];
    expect(seqs(selectBatch(items, "2", 4).selected)).toEqual(["1", "3"]);
    const filled = items.map((entry) =>
      entry.state === "gap" ? { ...entry, state: "ready" } : entry,
    );
    expect(seqs(selectBatch(filled, "2", 4).selected)).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves out other generations, unauthorized events and states that are not ready", () => {
    const items = [
      item("1", "p1", { generation: "1" }),
      item("2", "p1", { authorized: false }),
      item("3", "p1", { state: "held" }),
      item("4", "p1", { state: "obsolete" }),
      item("5"),
    ];
    const { selected, remaining } = selectBatch(items, "2", 4);
    expect(seqs(selected)).toEqual(["5"]);
    expect(remaining).toEqual(items.slice(0, 4));
  });

  it("lets the current generation pass a gap that belongs to an older one", () => {
    const items = [item("1", "p1", { generation: "1", state: "gap" }), item("2")];
    expect(seqs(selectBatch(items, "2", 2).selected)).toEqual(["2"]);
  });

  it("selects nothing at limit zero and returns everything as remaining", () => {
    const items = [item("2"), item("1")];
    expect(selectBatch(items, "2", 0)).toEqual({ selected: [], remaining: [items[1], items[0]] });
  });
});
