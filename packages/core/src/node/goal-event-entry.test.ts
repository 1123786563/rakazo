import * as coreRoot from "@rakazo/core";
import type { EventFingerprint } from "@rakazo/core/node/goal-event-key";
import {
  classifyEventDelivery as deliveryViaEntry,
  eventIdentity as identityViaEntry,
} from "@rakazo/core/node/goal-event-key";
import { classifyEvent as orderViaEntry } from "@rakazo/core/node/goal-stream-order";
import { describe, expect, it } from "vitest";
import {
  classifyEventDelivery as deliveryImplementation,
  eventIdentity as identityImplementation,
} from "../goals/event-key.js";
import { classifyEvent as orderImplementation } from "../goals/stream-order.js";

describe("@rakazo/core/node/goal-stream-order", () => {
  it("reaches B02's classifyEvent itself, not a copy", () => {
    expect(orderViaEntry).toBe(orderImplementation);
  });

  it("exposes exactly what B02's module exports", async () => {
    const entry = await import("@rakazo/core/node/goal-stream-order");
    const direct = await import("../goals/stream-order.js");

    expect(Object.keys(entry).sort()).toEqual(Object.keys(direct).sort());
  });

  it("orders a source event through the public entry", () => {
    expect(orderViaEntry("delta", "4", "5")).toBe("ready");
    expect(orderViaEntry("delta", "4", "6")).toBe("gap");
    expect(orderViaEntry("snapshot", "4", "4")).toBe("obsolete");
    expect(orderViaEntry("append", "0", "0")).toBe("ready");
  });
});

describe("@rakazo/core/node/goal-event-key", () => {
  it("reaches B01's eventIdentity and classifyEventDelivery themselves, not copies", () => {
    expect(identityViaEntry).toBe(identityImplementation);
    expect(deliveryViaEntry).toBe(deliveryImplementation);
  });

  it("exposes exactly what B01's module exports", async () => {
    const entry = await import("@rakazo/core/node/goal-event-key");
    const direct = await import("../goals/event-key.js");

    expect(Object.keys(entry).sort()).toEqual(Object.keys(direct).sort());
  });

  it("carries EventFingerprint as a type a consumer can name", () => {
    const incoming: EventFingerprint = {
      key: identityViaEntry("g1", "s1", 3, "e1"),
      payloadHash: "h1",
    };
    const stored: EventFingerprint | null = { key: incoming.key, payloadHash: "h0" };

    expect(incoming.key).toBe(identityImplementation("g1", "s1", 3, "e1"));
    expect(deliveryViaEntry(incoming, stored)).toBe("conflict");
    expect(deliveryViaEntry(incoming, { ...stored, payloadHash: "h1" })).toBe("replay");
    expect(deliveryViaEntry(incoming, null)).toBe("new");
  });

  it("keeps the three functions out of the cross-platform root entry", () => {
    // Imported statically above: the root barrel is large, so loading it must not run inside this test's timeout.
    for (const name of ["classifyEvent", "classifyEventDelivery", "eventIdentity"]) {
      expect(name in coreRoot).toBe(false);
    }
  });
});
