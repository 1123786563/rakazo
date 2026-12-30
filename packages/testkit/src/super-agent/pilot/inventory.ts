import { ClientError } from "@rakazo/core";

const authorizedSources = ["A.json", "B.json", "C.json"] as const;
type AuthorizedSource = (typeof authorizedSources)[number];

function invalidInput(message: string): ClientError {
  return new ClientError("BAD_REQUEST", `invalid_input: ${message}`, "invalid_input");
}

function isRelativeName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes("\0") &&
    !name.startsWith("/") &&
    !name.startsWith("\\") &&
    !/^[A-Za-z]:/.test(name)
  );
}

/** Builds the pilot inventory from source descriptors without reading their content. */
export function inventory(files: { name: string; bytes: number }[]): string[] {
  if (!Array.isArray(files)) throw invalidInput("files must be an array");
  const sources = new Set<AuthorizedSource>();
  for (const file of files) {
    if (!file || typeof file.name !== "string" || typeof file.bytes !== "number") {
      throw invalidInput("each source needs a name and byte count");
    }
    if (!isRelativeName(file.name)) {
      throw invalidInput(`"${file.name}" must be a relative path`);
    }
    if (!authorizedSources.includes(file.name as AuthorizedSource)) {
      throw invalidInput(`"${file.name}" is not an authorized source`);
    }
    if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0) {
      throw invalidInput(`"${file.name}" must have a positive byte count`);
    }
    const name = file.name as AuthorizedSource;
    if (sources.has(name)) {
      throw invalidInput(`"${name}" is listed more than once`);
    }
    sources.add(name);
  }
  return [...sources].sort();
}
