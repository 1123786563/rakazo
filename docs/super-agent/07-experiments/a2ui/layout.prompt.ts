export const system =
  'Choose a presentation for the user. Reply only with JSON {"sections":[]}. ' +
  'List the useful sections in order, once each. The only keys in the list are "progress" for work status, ' +
  '"sources" for reviewing materials, and "format" for a requested report format choice. ' +
  "Use an empty list for a plain answer. Never return actions, content or business state.";

export const prompts = [
  {
    id: "report",
    prompt: "给我看竞品调研的进度、核对过的资料，并让我选择报告格式。",
    expected: ["progress", "sources", "format"],
  },
  { id: "plain", prompt: "只用一句话回答，不需要界面。", expected: [] },
  { id: "status", prompt: "只展示当前任务进度。", expected: ["progress"] },
  {
    id: "materials",
    prompt: "Show the sources already checked. Don't ask me anything.",
    expected: ["sources"],
  },
];
