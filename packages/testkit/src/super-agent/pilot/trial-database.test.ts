import { afterEach, describe, expect, it, vi } from "vitest";
import { pilotTestDatabase, trialDatabase } from "./trial-database.js";

const wrapper = "postgres://127.0.0.1:5541/rakazo_a_" + "a".repeat(32);
const copy = wrapper + "_" + "b".repeat(32);
const other = wrapper + "_" + "c".repeat(32);

function configure(runtime: string, owner: string, base: string | undefined) {
  vi.stubEnv("RAKAZO_BOARD_POSTGRES_URL", base);
  vi.stubEnv("DATABASE_URL", runtime);
  vi.stubEnv("DATABASE_MIGRATION_URL", owner);
  vi.stubEnv("COPY_TEST_DATABASE", "1");
}

describe("pilot test database ownership", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps the trial database usable but rejects resetting the shared template", () => {
    configure(wrapper, wrapper, wrapper);
    expect(trialDatabase(wrapper).copy).toBe(false);
    expect(pilotTestDatabase).toThrow(/temporary_database_required/);
  });

  it.each([
    [copy, copy, undefined],
    [copy, other, wrapper],
    [other, copy, wrapper],
    [copy, copy, copy],
    [copy, copy, wrapper.replace("rakazo_a", "rakazo_b")],
    [copy, copy.replace("5541", "5540"), wrapper],
  ])("rejects missing or mismatched wrapper and owner connections", (runtime, owner, base) => {
    configure(runtime, owner, base);
    expect(pilotTestDatabase).toThrow(/temporary_database_required/);
  });

  it("requires the harness copy even when the database name matches", () => {
    configure(copy, copy, wrapper);
    expect(pilotTestDatabase().name).toBe(new URL(copy).pathname.slice(1, 64));
    vi.stubEnv("COPY_TEST_DATABASE", undefined);
    expect(pilotTestDatabase).toThrow(/temporary_database_required/);
  });
});
