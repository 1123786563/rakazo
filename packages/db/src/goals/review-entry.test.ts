import * as db from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { reviewDeliveryIn } from "./review.js";

describe("goal delivery review package entry", () => {
  it("exports only the original review function through the named subpath", async () => {
    const entry = await import("@rakazo/db/goal-delivery-review");
    expect(Object.keys(entry)).toEqual(["reviewDeliveryIn"]);
    expect(entry.reviewDeliveryIn).toBe(reviewDeliveryIn);
  });

  it("keeps the review and receipt writers off the package root", () => {
    expect(db).not.toHaveProperty("reviewDeliveryIn");
    expect(db).not.toHaveProperty("recordDeliveryReceiptIn");
  });
});
