import { describe, expect, it } from "vitest";
import { approvedGroupGrantFromEnv } from "./approved-group-grant.js";

const grant = {
  spaceId: "s",
  ownerId: "u",
  membershipId: "member",
  goalId: "goal",
  groupId: "g",
  botId: "b",
  grantEpoch: "7",
};
const reports = [{ supported: [1] }];
const deployment = {
  grant,
  required: 1,
  producers: reports,
  consumers: { api: reports, worker: reports },
};
function read(config: unknown) {
  return approvedGroupGrantFromEnv({ RAKAZO_GOAL_APPROVED_GROUP_TRIAL: JSON.stringify(config) });
}

describe("deployment of approved group posts", () => {
  it("withholds a grant when the worker is missing, incompatible or still rolling out", () => {
    expect(approvedGroupGrantFromEnv({})).toBeUndefined();
    expect(
      approvedGroupGrantFromEnv({ RAKAZO_GOAL_APPROVED_GROUP_TRIAL: "invalid" }),
    ).toBeUndefined();
    for (const worker of [[], [{ supported: [2] }], [...reports, { supported: [2] }]]) {
      expect(read({ ...deployment, consumers: { api: reports, worker } })).toBeUndefined();
    }
    expect(read(deployment)).toEqual(grant);
  });
  it("cannot substitute a client switch or an unscoped or invalid grant for server authority", () => {
    expect(read({ clientFlag: true, grant })).toBeUndefined();
    for (const change of [
      { membershipId: "" },
      { grantEpoch: "0" },
      { grantEpoch: "v7" },
      { grantEpoch: "1.5" },
      { grantEpoch: "n/a" },
      { goalId: undefined },
      { grantEpoch: "9223372036854775808" },
    ]) {
      expect(read({ ...deployment, grant: { ...grant, ...change } })).toBeUndefined();
    }
  });
});
