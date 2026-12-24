import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";

/** The largest body, in UTF-8 bytes, that one event may carry. */
const MAX_BODY_BYTES = 64 * 1024;
/** The inbox stores an event key in 1 to 192 octets. */
const MAX_EVENT_KEY_BYTES = 192;
const MAX_SOURCE_VERSION = 9223372036854775807n;
const SOURCE_VERSION = /^[1-9][0-9]{0,18}$/;
const SHAPE = "A source event carries only an id, a version and a text body.";

type Stream =
  | { mode: "append" }
  | { mode: "snapshot" | "delta"; sourceVersion: string; partition: string };

/** The internal event a source delivers. The body stays in controlled storage; this names it. */
export type Envelope = {
  schema: 1;
  goalId: string;
  sourceId: string;
  sourceEpoch: string;
  eventKey: string;
  kind:
    | "change"
    | "message"
    | "scheduled"
    | "followup"
    | "answer"
    | "child_result"
    | "device_result"
    | "receipt"
    | "source_invalid";
  receivedAt: string;
  occurredAt: string | null;
  /** The controlled store's address for the body: its digest, never the text itself. */
  payloadRef: string | null;
  payloadHash: string;
  stream: Stream;
  correlation?: { runId: string; actionId?: string; messageId?: string };
};

/** What the server settled from the sender's signature and its own subscription mapping. */
export type VerifiedBinding = {
  goalId: string;
  sourceId: string;
  epoch: string;
  verified: boolean;
  mode: "append" | "snapshot" | "delta";
  /** Named for snapshot and delta streams, whose partitions advance on their own. */
  partition?: string;
};

/** A refusal the sender caused; `kind` is what the protocol boundary answers with. */
export class SourceEventRefused extends ClientError {
  constructor(
    readonly reason: "unverified" | "too_large" | "invalid",
    message: string,
  ) {
    super(reason === "unverified" ? "UNAUTHORIZED" : "BAD_REQUEST", message);
  }
}

type RawEvent = { id: unknown; version: unknown; body: unknown };

function readEvent(raw: unknown): RawEvent {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new SourceEventRefused("invalid", SHAPE);
  }
  if (Object.keys(raw).some((key) => key !== "id" && key !== "version" && key !== "body")) {
    throw new SourceEventRefused("invalid", SHAPE);
  }
  const event = raw as Partial<RawEvent>;
  return { id: event.id, version: event.version, body: event.body };
}

function sourceVersion(version: unknown): string {
  if (
    typeof version === "string" &&
    SOURCE_VERSION.test(version) &&
    BigInt(version) <= MAX_SOURCE_VERSION
  ) {
    return version;
  }
  throw new SourceEventRefused(
    "invalid",
    "A source version is a non-zero decimal string within a signed 64-bit integer.",
  );
}

function streamOf(binding: VerifiedBinding, version: unknown): Stream {
  if (binding.mode === "append") {
    if (version !== undefined && version !== null) {
      throw new SourceEventRefused("invalid", "An appended event carries no source version.");
    }
    return { mode: "append" };
  }
  if (binding.mode !== "snapshot" && binding.mode !== "delta") {
    throw new TypeError("Unknown source mode");
  }
  if (typeof binding.partition !== "string" || binding.partition === "") {
    throw new TypeError("A snapshot or delta binding names its partition");
  }
  return {
    mode: binding.mode,
    sourceVersion: sourceVersion(version),
    partition: binding.partition,
  };
}

/**
 * Builds the envelope of a source event the server verified. The sender supplies only an event
 * key, a source version and a body; identity and stream come from the binding, and the envelope
 * carries the body's digest and store address instead of the text.
 */
export function normalize(
  binding: VerifiedBinding,
  raw: unknown,
  receivedAt: Date = new Date(),
): Envelope {
  if (binding.verified !== true) {
    throw new SourceEventRefused(
      "unverified",
      "The sender's signature did not verify, so the event is refused.",
    );
  }
  const { id, version, body } = readEvent(raw);
  const stream = streamOf(binding, version);
  if (typeof body !== "string") throw new SourceEventRefused("invalid", SHAPE);
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    throw new SourceEventRefused(
      "too_large",
      `A source event body is at most ${MAX_BODY_BYTES} bytes.`,
    );
  }
  if (typeof id !== "string" || id === "" || Buffer.byteLength(id, "utf8") > MAX_EVENT_KEY_BYTES) {
    throw new SourceEventRefused("invalid", SHAPE);
  }
  const payloadHash = createHash("sha256").update(body, "utf8").digest("hex");
  return {
    schema: 1,
    goalId: binding.goalId,
    sourceId: binding.sourceId,
    sourceEpoch: binding.epoch,
    eventKey: id,
    kind: "change",
    receivedAt: receivedAt.toISOString(),
    occurredAt: null,
    payloadRef: `sha256:${payloadHash}`,
    payloadHash,
    stream,
  };
}
