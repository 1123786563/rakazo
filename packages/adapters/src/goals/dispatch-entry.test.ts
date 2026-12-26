import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { claimActionIn } from "./dispatch-permission.js";

const entry = "@rakazo/adapters/goal-dispatch";

it("resolves the server subpath directly to the approved dispatch implementation", () => {
  const require = createRequire(import.meta.url);
  const implementation = fileURLToPath(new URL("./dispatch-permission.ts", import.meta.url));
  expect(require.resolve(entry)).toBe(implementation);
});

it("loads the original D19 claimActionIn function through the package entry", async () => {
  const dispatch = await import("@rakazo/adapters/goal-dispatch");
  expect(dispatch.claimActionIn).toBe(claimActionIn);
});
