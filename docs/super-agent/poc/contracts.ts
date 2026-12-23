import { z } from "zod";

const id = z.string().min(1);
export const command = z
  .object({
    task: id,
    version: z.number().int().nonnegative(),
    nonce: id,
    action: z.enum(["cancel", "pause", "resume", "approve", "deny"]),
    effect: id.optional(),
  })
  .strict()
  .refine((c) => !["approve", "deny"].includes(c.action) || !!c.effect);
export const graph = z
  .array(z.object({ key: id, requires: z.array(id), objective: id, tools: z.array(id) }).strict())
  .min(1)
  .max(12)
  .refine((rows) => {
    const done = new Set<string>();
    for (const row of rows) {
      if (done.has(row.key) || row.requires.some((k) => !done.has(k))) return false;
      done.add(row.key);
    }
    return true;
  }, "steps must be unique and topologically sorted");
export const phase = z.enum([
  "planning",
  "running",
  "input",
  "approval",
  "resource",
  "paused",
  "completed",
  "partial",
  "failed",
  "cancelled",
]);
export const event = z.object({
  thread: id,
  seq: z.number().int().positive(),
  task: id,
  run: id,
  version: z.number().int().nonnegative(),
  phase,
});
export type Plan = z.infer<typeof graph>;
type Snapshot = z.infer<typeof event>;
type Ctx = {
  space: string;
  actor: string;
  thread: string;
  nonce: string;
  signal: AbortSignal;
  deadline: number;
};
type Op<I, O> = (
  ctx: Ctx,
  input: I,
) => Promise<
  | { ok: true; value: O }
  | {
      ok: false;
      error:
        | "denied"
        | "conflict"
        | "cancelled"
        | "timeout"
        | "unknownEffect"
        | "invalid"
        | "unavailable";
    }
>;
type Call = { run: string; tool: string; args: unknown; effect: string };
export interface Ports {
  task: Op<z.infer<typeof command>, Snapshot>;
  planner: Op<{ goal: string; sources: string[] }, Plan>;
  delegate: Op<{ task: string; version: number; step: string }, { childRun: string }>;
  executor: Op<{ run: string; fence: number }, { artifacts: string[] }>;
  runtime: Op<{ run: string; checkpoint?: string }, AsyncIterable<Snapshot>>;
  events: Op<{ after: number }, { rows: Snapshot[]; through: number }>;
  project: Op<Snapshot, import("@ag-ui/core").BaseEvent[]>;
  computer: Op<
    { run: string; lease: string; action: "create" | "connect" | "pause" | "kill" },
    { handle: string }
  >;
  connector: Op<Call & { connection: string }, { receipt: string }>;
  registry: Op<{ run: string }, { name: string; input: unknown }[]>;
  approval: Op<{ effect: string; digest: string; version: number; allow: boolean }, Snapshot>;
  workspace: Op<{ workspace: string; relative: string }, { fileRef: string }>;
  artifact: Op<{ fileRef: string; digest: string }, { artifact: string }>;
  memory: Op<{ scope: string; limit: number }, { text: string; source: string }[]>;
}
