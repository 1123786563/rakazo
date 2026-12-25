import assert from "node:assert/strict";

export function partition(proposal, names, width = 2) {
  assert.equal(proposal.output, "report");
  assert(
    Array.isArray(proposal.groups) && proposal.groups.every((g) => Array.isArray(g) && g.length),
  );
  const flat = proposal.groups.flat();
  assert.deepEqual([...flat].sort(), [...names].sort(), "scope or coverage");
  assert(flat.length > 0 && Number.isInteger(width) && width > 0);
  const slots = Math.min(width, flat.length);
  if (
    proposal.groups.length === slots &&
    proposal.groups.every((g) => g.length <= Math.ceil(flat.length / slots))
  )
    return proposal.groups;
  return Array.from({ length: slots }, (_, i) => flat.filter((_, index) => index % slots === i));
}

export function fromSources(proposal, authorized, required, width = 2) {
  assert(Array.isArray(authorized) && authorized.length > 0);
  assert(
    Array.isArray(required) &&
      required.length > 0 &&
      required.every((name) => typeof name === "string" && authorized.includes(name)),
  );
  assert.equal(new Set(required).size, required.length);
  assert.deepEqual(Object.keys(proposal).sort(), ["files", "output"]);
  assert(Array.isArray(proposal.files) && proposal.files.every((name) => typeof name === "string"));
  return partition({ output: proposal.output, groups: [proposal.files] }, required, width);
}
