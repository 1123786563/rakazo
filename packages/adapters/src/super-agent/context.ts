import { ClientError } from "@rakazo/core";

/** A material a step may receive, identified by an authorized reference. */
export interface ContextPart {
  ref: string;
  content?: string;
}

type MaterialInput =
  | string
  | {
      ref: string;
      content?: string;
      [key: string]: unknown;
    };

export interface ContextSpec {
  /** Reference ids this step is authorized to read. */
  allowed: readonly string[];
  /** Materials visible in the parent thread; only entries whose ref is allowed are kept. */
  visible: readonly MaterialInput[];
  /** Parent-thread tool history. Never copied into a step context. */
  toolHistory?: readonly unknown[];
  /** Parent-thread credentials. Never copied into a step context. */
  credentials?: readonly unknown[];
  /** Approval token held by the parent thread. Never forwarded to the step. */
  parentApprovalToken?: string;
}

const REDACTED = "[redacted]";

function refuse(message: string): never {
  throw new ClientError("BAD_REQUEST", message);
}

function requireRefs(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) refuse(`${field} must be an array of reference ids`);
  return value.map((entry) => {
    if (typeof entry !== "string" || entry.length === 0)
      refuse(`${field} entries must be non-empty strings`);
    return entry;
  });
}

function materialOf(entry: MaterialInput): { ref: string; content?: string } {
  if (typeof entry === "string") {
    if (entry.length === 0) refuse("visible material references must be non-empty strings");
    return { ref: entry };
  }
  if (entry === null || typeof entry !== "object") refuse("visible material is invalid");
  if (typeof entry.ref !== "string" || entry.ref.length === 0)
    refuse("visible material references must be non-empty strings");
  if (entry.content !== undefined && typeof entry.content !== "string")
    refuse("visible material content must be a string");
  return entry.content === undefined
    ? { ref: entry.ref }
    : { ref: entry.ref, content: entry.content };
}

/**
 * Rebuilds a step's input from materials visible in the parent thread, keeping only
 * authorized references. Parent tool history, credentials and approval tokens stay behind.
 */
export function stepContext(request: ContextSpec): ContextPart[] {
  if (request === null || typeof request !== "object") refuse("context request is required");
  const allowed = new Set(requireRefs(request.allowed, "allowed"));
  const visible = request.visible;
  if (!Array.isArray(visible)) refuse("visible must be an array of materials");
  const token =
    typeof request.parentApprovalToken === "string" && request.parentApprovalToken.length > 0
      ? request.parentApprovalToken
      : undefined;
  const parts: ContextPart[] = [];
  for (const entry of visible) {
    const { ref, content } = materialOf(entry);
    if (!allowed.has(ref)) continue;
    if (content === undefined) {
      parts.push({ ref });
      continue;
    }
    parts.push({
      ref,
      content: token === undefined ? content : content.split(token).join(REDACTED),
    });
  }
  return parts;
}
