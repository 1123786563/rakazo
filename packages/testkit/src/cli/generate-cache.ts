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

const format = 1;
// Generator packages whose installed copy, not only the version, decides the output.
const generatorPackages = ["prisma", "@prisma/client"];
// What prisma.config.ts and the generator can read. Values are hashed where they are read.
const generatorVariable =
  /^(PRISMA_[A-Z0-9_]+|DATABASE_(URL|MIGRATION_URL)|RAKAZO_(ENV_FILE|MIGRATIONS_PATH))$/;

type Environment = Record<string, string | undefined>;

export function generatorEnvironment(env: Environment): Environment {
  return Object.fromEntries(Object.entries(env).filter(([name]) => generatorVariable.test(name)));
}

// A hit needs the record for this tree, these inputs and the whole output still on disk.
// Anything unreadable, changed or from another checkout is a miss, never an error.
export function reusedGeneratedClient(tree: string, env: Environment): boolean {
  try {
    const recordFile = path.join(tree, "test-report", "generate-cache.json");
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    const key = inputKey(tree, env);
    const output = key && outputDirectory(tree);
    return record.format === format && record.key === key && output
      ? record.output === outputDigest(path.join(tree, output))
      : false;
  } catch {
    return false;
  }
}

// Records a finished generation; the temporary file and rename keep readers off a half record.
export function recordGeneratedClient(tree: string, env: Environment): void {
  try {
    const output = outputDirectory(tree);
    const key = inputKey(tree, env);
    const digest = output && key ? outputDigest(path.join(tree, output)) : null;
    if (!digest) return;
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
  return output ? path.posix.normalize(path.posix.join("packages/db/prisma", output)) : null;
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
    // The only other file the generator's configuration loads.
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
    walk(directory);
    return hash.digest("hex");
  } catch {
    return null;
  }
}
