import { ClientError } from "@rakazo/core";
import { recoverRow } from "./readback.js";

type SavedRow = { key: string; digest: string };

const noDigest = "";

function invalidInput(message: string): ClientError {
  return new ClientError("BAD_REQUEST", `invalid_input: ${message}`, "invalid_input");
}

function isKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSavedRow(value: unknown): value is SavedRow {
  return (
    typeof value === "object" &&
    value !== null &&
    "key" in value &&
    isKey(value.key) &&
    "digest" in value &&
    typeof value.digest === "string"
  );
}

function arrival(text: string): SavedRow {
  if (!isKey(text)) throw invalidInput("an arrival must be a non-empty key or a saved row");
  if (!text.startsWith("{")) return { key: text, digest: noDigest };
  let row: unknown;
  try {
    row = JSON.parse(text);
  } catch {
    row = undefined;
  }
  if (!isSavedRow(row)) throw invalidInput("a saved row needs a non-empty key and a digest");
  return row;
}

/**
 * Whether the results of one version may join: true only when every expected key has arrived
 * with one agreed digest. An arrival is a bare key, which records no digest, or the JSON text of
 * a saved row `{ key, digest }`. Keys that are not expected, including those of another revision,
 * fill no gap. A key whose digests disagree refuses with CONFLICT.
 */
export function canJoin(expected: string[], arrived: string[]): boolean {
  if (!Array.isArray(expected) || expected.length === 0) {
    throw invalidInput("expected must be a non-empty array of keys");
  }
  if (!expected.every(isKey)) throw invalidInput("expected keys must be non-empty strings");
  if (new Set(expected).size !== expected.length) {
    throw invalidInput("expected lists a key more than once");
  }
  if (!Array.isArray(arrived)) throw invalidInput("arrived must be an array");
  const saved = arrived.map(arrival);
  return expected.every((key) => recoverRow(saved, key) !== null);
}
