import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const fromContracts = createRequire(
  new URL("../../../packages/contracts/package.json", import.meta.url),
);
export const { z } = await import(pathToFileURL(fromContracts.resolve("zod")));
