import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// The repo root has no workspace dependencies. Use testkit's declared package graph.
const testkit = createRequire(
  new URL("../../../../packages/testkit/package.json", import.meta.url),
);

export function workspace(name) {
  return import(pathToFileURL(testkit.resolve(name)).href);
}
