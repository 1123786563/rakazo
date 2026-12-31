import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const format = 2;
// Generator packages whose installed copy, not only the version, decides the output.
const generatorPackages = ["prisma", "@prisma/client"];
// What prisma.config.ts and the generator can read. Values are hashed where they are read.
const generatorVariable =
  /^(PRISMA_[A-Z0-9_]+|DATABASE_(URL|MIGRATION_URL)|RAKAZO_(ENV_FILE|MIGRATIONS_PATH))$/;

type Environment = Record<string, string | undefined>;

export function generatorEnvironment(env: Environment): Environment {
  const inputs = Object.fromEntries(
    Object.entries(env).filter(([name]) => generatorVariable.test(name)),
  );
  // The wrapper rotates these URLs with every disposable database. They configure
  // the migration, not the generated client. Keep any separate override in the key.
  const database = env.RAKAZO_BOARD_POSTGRES_URL;
  if (database && database === env.CI_POSTGRES_URL) {
    if (inputs.DATABASE_URL === database) delete inputs.DATABASE_URL;
    if (inputs.DATABASE_MIGRATION_URL === database) delete inputs.DATABASE_MIGRATION_URL;
  }
  return inputs;
}

// A hit needs the record for this tree, these inputs and the whole output still on disk.
// Anything unreadable, changed or from another checkout is a miss, never an error.
export function reusedGeneratedClient(tree: string, env: Environment): boolean {
  try {
    const recordFile = path.join(tree, "test-report", "generate-cache.json");
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    const key = inputKey(tree, env);
    const output = key && outputDirectory(tree);
    if (
      !output ||
      record.format !== format ||
      record.key !== key ||
      typeof record.output !== "string"
    )
      return false;
    return record.output === outputDigest(path.join(tree, output)) && key === inputKey(tree, env);
  } catch {
    return false;
  }
}

// Do not associate output generated from an older schema with a newer input.
export function generateAndRecordClient(
  tree: string,
  env: Environment,
  generate: () => void,
): void {
  const key = inputKey(tree, env);
  generate();
  if (!key) return;
  try {
    const output = outputDirectory(tree);
    const digest = output && outputDigest(path.join(tree, output));
    if (!digest || key !== inputKey(tree, env)) return;
    const recordDir = path.join(tree, "test-report");
    mkdirSync(recordDir, { recursive: true });
    const recordFile = path.join(recordDir, "generate-cache.json");
    const temporary = `${recordFile}.${process.pid}-${randomBytes(6).toString("hex")}`;
    writeFileSync(temporary, JSON.stringify({ format, key, output: digest }));
    renameSync(temporary, recordFile);
  } catch (error) {
    console.warn("Could not record the generated Prisma client:", error);
  }
}

function outputDirectory(tree: string): string | null {
  const schema = readFileSync(path.join(tree, "packages/db/prisma/schema.prisma"), "utf8");
  // One generator, with a quoted output path relative to the schema file.
  const generators = [...schema.matchAll(/^generator\s+\w+\s*\{[^}]*\}/gm)];
  const block = generators.length === 1 ? generators[0]![0] : "";
  const output = /^\s*output\s*=\s*"([^"]+)"/m.exec(block)?.[1];
  return output === "../src/generated/prisma" ? "packages/db/src/generated/prisma" : null;
}

function inputKey(tree: string, env: Environment): string | null {
  try {
    const hash = createHash("sha256").update(`${format}\n${realpathSync(tree)}\n`);
    hash.update(`${process.version} ${process.platform} ${process.arch}\n`);
    for (const file of [
      "pnpm-lock.yaml",
      "packages/db/package.json",
      "packages/db/prisma/schema.prisma",
      "packages/db/prisma.config.ts",
    ]) {
      hash.update(`${file}\0`).update(readFileSync(path.join(tree, file)));
    }
    // Package-local config can add variables after the harness loaded the root environment.
    const localEnv = "packages/db/.env";
    if (lstatSync(path.join(tree, localEnv), { throwIfNoEntry: false })) {
      hash.update(`${localEnv}\0`).update(readFileSync(path.join(tree, localEnv)));
    }
    const resolve = createRequire(path.join(tree, "packages/db/package.json")).resolve;
    for (const name of generatorPackages) {
      const manifest = realpathSync(resolve(`${name}/package.json`));
      hash.update(`${name}\0${manifest}\0${JSON.parse(readFileSync(manifest, "utf8")).version}\n`);
    }
    for (const [name, value] of Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))) {
      hash.update(`${name}=${value}\n`);
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

function outputDigest(directory: string): string | null {
  try {
    const hash = createHash("sha256");
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const file = path.join(dir, name);
        if (lstatSync(file).isDirectory()) walk(file);
        else if (!lstatSync(file).isFile()) throw new Error("Not a generated file");
        else {
          hash.update(`${path.relative(directory, file)}\0`);
          hash.update(readFileSync(file));
        }
      }
    };
    if (
      !lstatSync(directory).isDirectory() ||
      !lstatSync(path.join(directory, "client.ts")).isFile()
    )
      return null;
    walk(directory);
    return hash.digest("hex");
  } catch {
    return null;
  }
}
