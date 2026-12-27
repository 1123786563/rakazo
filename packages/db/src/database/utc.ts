import { bestEffort } from "@rakazo/logging";
import type { Prisma } from "./client.js";

/** Prisma binds a Date without its zone, even for a timestamptz column. Some callers
 * temporarily change the transaction zone. Preserve their setting across these writes. */
export async function withUtcDatesIn<T>(
  tx: Prisma.TransactionClient,
  write: () => Promise<T>,
): Promise<T> {
  const [{ zone }] = await tx.$queryRaw<
    [{ zone: string }]
  >`SELECT current_setting('TimeZone') AS zone`;
  if (zone === "UTC") return write();
  const set = (value: string) => tx.$queryRaw`SELECT set_config('TimeZone',${value},true)`;
  await set("UTC");
  let result: T;
  try {
    result = await write();
  } catch (error) {
    // A failed statement already aborted the transaction.
    await bestEffort("restore transaction time zone", set(zone));
    throw error;
  }
  await set(zone);
  return result;
}
