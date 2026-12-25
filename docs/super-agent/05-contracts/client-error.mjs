import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const fromApi = createRequire(new URL("../../../apps/api/package.json", import.meta.url));
export const { ClientError } = await import(pathToFileURL(fromApi.resolve("@rakazo/core")));
