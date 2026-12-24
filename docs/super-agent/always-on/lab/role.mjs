import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

export async function install(h) {
  const { provisionRuntimeRole } = await tsImport(
    "../../../../packages/db/src/index.ts",
    import.meta.url,
  );
  const api = new URL(h.url);
  api.username = "lab_api";
  api.password = randomBytes(20).toString("hex");
  const result = await provisionRuntimeRole(h.url, api.href);
  if (result.warning) throw Error("Runtime role not ready");
  await h.pool.query(readFileSync(new URL("schema.sql", import.meta.url), "utf8"));
  await h.pool.query(
    "GRANT USAGE ON SCHEMA ao TO lab_api; GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA ao TO lab_api",
  );
  return { ...h, apiUrl: api.href };
}
