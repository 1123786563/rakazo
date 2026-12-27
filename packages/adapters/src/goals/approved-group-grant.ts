import { canStartGoal } from "@rakazo/core";
import { z } from "zod";

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^\S+$/u)
  .refine((value) => !value.includes("\0"));
const reports = z.array(z.strictObject({ supported: z.array(z.number().int().positive()) })).min(1);
const scope = z.strictObject({
  spaceId: id,
  goalId: id,
  ownerId: id,
  membershipId: id,
  botId: id,
  groupId: id,
  grantEpoch: z
    .string()
    .refine((v) => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n),
});
export type ApprovedGroupGrant = Readonly<z.infer<typeof scope>>;
const configuration = z.strictObject({
  grant: scope,
  required: z.literal(1),
  producers: reports,
  consumers: z.strictObject({ api: reports, worker: reports }),
});

/** The deployment may authorize one existing approval, never a new proposal or a paid tool. */
export function approvedGroupGrantFromEnv(
  source: NodeJS.ProcessEnv,
): ApprovedGroupGrant | undefined {
  const raw = source.RAKAZO_GOAL_APPROVED_GROUP_TRIAL;
  if (!raw?.trim()) return;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  const parsed = configuration.safeParse(data);
  if (!parsed.success) return;
  const { grant, required, producers, consumers } = parsed.data;
  if (
    canStartGoal({ trial: true, required }, producers, [...consumers.api, ...consumers.worker])
      .allowed
  )
    return Object.freeze(grant);
}
