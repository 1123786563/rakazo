import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  generatorEnvironment,
  recordGeneratedClient,
  reusedGeneratedClient,
} from "./generate-cache.js";

const output = "packages/db/src/generated/prisma";
const schema = `generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}
`;
let tree = "";
let shared = "";

function write(file: string, content: string) {
  mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
  writeFileSync(path.join(tree, file), content);
}

function generate() {
  write(`${output}/client.ts`, "export const client = 1;\n");
  write(`${output}/models/User.ts`, "export class User {}\n");
  recordGeneratedClient(tree, {});
}

let counter = 0;
beforeEach(() => {
  counter += 1;
  tree = mkdtempSync(path.join(tmpdir(), `rakazo-generate-cache-${counter}-`));
  shared = mkdtempSync(path.join(tmpdir(), `rakazo-generate-dependencies-${counter}-`));
  symlinkSync(shared, path.join(tree, "node_modules"));
  write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  write("packages/db/package.json", '{"name":"@rakazo/db"}\n');
  write("packages/db/prisma.config.ts", "export default {};\n");
  write("packages/db/prisma/schema.prisma", schema);
  write("node_modules/prisma/package.json", '{"name":"prisma","version":"7.10.1"}\n');
  write(
    "node_modules/@prisma/client/package.json",
    '{"name":"@prisma/client","version":"7.10.1"}\n',
  );
});

afterEach(() => {
  rmSync(tree, { recursive: true, force: true });
  rmSync(shared, { recursive: true, force: true });
});

describe("generated client cache", () => {
  it("reuses a recorded generation until the output or an input changes", () => {
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    generate();
    expect(reusedGeneratedClient(tree, {})).toBe(true);

    write(`${output}/models/User.ts`, "export class User { hacked() {} }\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    generate();

    write(`${output}/extra.ts`, "export {};\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    unlinkSync(path.join(tree, output, "extra.ts"));
    expect(reusedGeneratedClient(tree, {})).toBe(true);

    unlinkSync(path.join(tree, output, "client.ts"));
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    generate();

    generate();
    symlinkSync(path.join(tree, "pnpm-lock.yaml"), path.join(tree, output, "link.ts"));
    expect(reusedGeneratedClient(tree, {})).toBe(false);
  });

  it("misses when the schema, configuration, lockfile, generator or runtime changes", () => {
    generate();
    expect(reusedGeneratedClient(tree, {})).toBe(true);

    write("packages/db/prisma/schema.prisma", `${schema}\nmodel Post { id String @id }\n`);
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    write("packages/db/prisma/schema.prisma", schema);

    write("packages/db/prisma.config.ts", "export default { changed: true };\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    write("packages/db/prisma.config.ts", "export default {};\n");

    write("pnpm-lock.yaml", "lockfileVersion: '9.1'\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");

    write("node_modules/prisma/package.json", '{"name":"prisma","version":"7.11.0"}\n');
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    write("node_modules/prisma/package.json", '{"name":"prisma","version":"7.10.1"}\n');
    expect(reusedGeneratedClient(tree, {})).toBe(true);

    write("packages/db/.env", "SECRET=one\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    write("packages/db/.env", "SECRET=two\n");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    unlinkSync(path.join(tree, "packages/db/.env"));
    expect(reusedGeneratedClient(tree, {})).toBe(true);
  });

  it("accounts for generator variables and ignores unrelated ones", () => {
    generate();
    expect(reusedGeneratedClient(tree, generatorEnvironment({ PATH: "/bin" }))).toBe(true);
    expect(
      reusedGeneratedClient(
        tree,
        generatorEnvironment({ PATH: "/bin", PRISMA_CLIENT_ENGINE_TYPE: "binary" }),
      ),
    ).toBe(false);
    expect(
      reusedGeneratedClient(tree, generatorEnvironment({ DATABASE_URL: "postgres://x" })),
    ).toBe(false);
    expect(
      generatorEnvironment({ HOME: "/home", RAKAZO_ENV_FILE: "none", DATABASE_URL: "x" }),
    ).toEqual({
      RAKAZO_ENV_FILE: "none",
      DATABASE_URL: "x",
    });
  });

  it("never reuses a record for another checkout, a damaged record or missing inputs", () => {
    generate();
    const copy = `${tree}-copy`;
    cpSync(tree, copy, { recursive: true, verbatimSymlinks: true });
    try {
      expect(reusedGeneratedClient(copy, {})).toBe(false);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }

    const record = path.join(tree, "test-report/generate-cache.json");
    const saved = readFileSync(record, "utf8");
    writeFileSync(record, saved.slice(0, -3));
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    writeFileSync(record, saved);
    expect(reusedGeneratedClient(tree, {})).toBe(true);

    unlinkSync(path.join(tree, "node_modules/prisma/package.json"));
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    expect(() => recordGeneratedClient(tree, {})).not.toThrow();
    expect(readdirSync(path.join(tree, "test-report"))).toEqual(["generate-cache.json"]);
    expect(readFileSync(record, "utf8")).toBe(saved);
  });

  it("stores neither generator variable values nor temporary files", () => {
    generate();
    const env = generatorEnvironment({ PRISMA_TOKEN: "hunter2", HOME: "/home" });
    recordGeneratedClient(tree, env);
    const record = path.join(tree, "test-report/generate-cache.json");
    expect(readFileSync(record, "utf8")).not.toContain("hunter2");
    expect(reusedGeneratedClient(tree, {})).toBe(false);
    expect(reusedGeneratedClient(tree, env)).toBe(true);
  });
});
