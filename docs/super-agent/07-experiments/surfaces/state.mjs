import notes from "./sources.json" with { type:"json" };
export const initial = { phase:"waiting", revision:1, notes };
export function next(model, action, version) {
  if (model.phase !== "waiting" || version !== model.revision) return model;
  if (action !== "approve" && action !== "reject") return model;
  return { ...model, phase: action === "approve" ? "approved" : "rejected", revision: version + 1 };
}
