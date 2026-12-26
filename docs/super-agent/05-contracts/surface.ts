import { z } from "./zod.mjs";

const section = z.enum(["progress", "sources", "format"]);
export const LayoutProposal = z.strictObject({
  sections: z
    .array(section)
    .max(3)
    .refine((s) => new Set(s).size === s.length),
});
export type Section = z.infer<typeof section>;
export function layout(text: string): Section[] | null {
  if (text.length > 256) return null;
  try {
    return LayoutProposal.parse(JSON.parse(text)).sections;
  } catch {
    return null;
  }
}

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !value.includes("\0"));
export const SurfaceScope = z
  .strictObject({
    scope: id,
    threadId: id,
    runId: id,
    messageId: id,
    surfaceId: id,
    revision: z.int().positive(),
    profile: z.literal("rk-report-1"),
  })
  .refine((value) => value.surfaceId !== value.messageId);
export type SurfaceScope = z.infer<typeof SurfaceScope>;
export const SurfaceAnswer = z
  .strictObject({
    target: SurfaceScope,
    nonce: id,
    version: z.literal("1.0"),
    action: z.strictObject({
      surfaceId: id,
      sourceComponentId: z.enum(["table", "brief"]),
      name: z.literal("chooseFormat"),
      timestamp: z.iso.datetime(),
      context: z.strictObject({}),
    }),
  })
  .refine((input) => input.action.surfaceId === input.target.surfaceId);
export type SurfaceAnswer = z.infer<typeof SurfaceAnswer>;
export type AnswerResult =
  | { status: 200; selected: "table" | "brief"; replayed: boolean }
  | { status: 400 | 404 | 409; reason: "invalid" | "hidden" | "stale" | "conflict" };
export interface SurfacePort {
  decide(input: SurfaceAnswer, signal: AbortSignal): Promise<AnswerResult>;
  read(threadId: string, messageId: string, signal: AbortSignal): Promise<SurfaceScope | null>;
}

// The old threads.answer union must reject the new shape on a mixed-version server.
export const SurfaceRequest = z
  .strictObject({
    botId: id,
    runId: id,
    messageId: id,
    expectedThreadId: id,
    clientNonce: id,
    answer: z.strictObject({ surface: SurfaceAnswer }),
  })
  .refine((request) => {
    const { target, nonce } = request.answer.surface;
    return (
      request.runId === target.runId &&
      request.messageId === target.messageId &&
      request.expectedThreadId === target.threadId &&
      request.clientNonce === nonce
    );
  });
export type SurfaceRequest = z.infer<typeof SurfaceRequest>;
