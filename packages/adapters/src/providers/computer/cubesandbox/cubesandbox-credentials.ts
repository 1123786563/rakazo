import { createHash, hkdfSync, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openAesGcm, sealAesGcm } from "@rakazo/core/node/aes-gcm";

// Cube delivers the private traffic token only at creation. API and worker share DATA_DIR.
export function cubeCredentials(root: string, origin: string, domain: string, apiKey: string) {
  const dir = join(root, "cubesandbox-credentials");
  const key = Buffer.from(hkdfSync("sha256", apiKey, origin, "rakazo:cubesandbox:traffic:v1", 32));
  const scope = (id: string) => Buffer.from(JSON.stringify([origin, domain, id]));
  const file = (id: string) => join(dir, createHash("sha256").update(scope(id)).digest("hex"));
  return {
    async save(id: string, token: string) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, randomUUID());
      try {
        await writeFile(tmp, sealAesGcm(Buffer.from(token), key, scope(id)), {
          flag: "wx",
          mode: 0o600,
        });
        await rename(tmp, file(id));
      } finally {
        await rm(tmp, { force: true });
      }
    },
    async read(id: string) {
      try {
        return openAesGcm(await readFile(file(id)), key, scope(id))?.toString();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
    },
    remove: (id: string) => rm(file(id), { force: true }),
  };
}
