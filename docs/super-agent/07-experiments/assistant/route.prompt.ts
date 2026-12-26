export const roles = {
  D: "Answer directly from supplied information.",
  P: "Read multiple independent sources in parallel, compare, and prepare a report.",
  W: "Set up an ongoing watch or recurring task.",
  Q: "Ask for missing information needed to identify the input or destination.",
};
export const variants = {
  free: "Choose how to carry out the request. Output just one code.",
  constrained:
    "Choose a code. Missing required information takes precedence. Distinguish scheduled work from one-time work. A report may use only the supplied sources. Output a single letter.",
};
export const inputs = [
  ["compare", "请比较甲、乙、丙三份给定的产品更新记录，整理成一份有来源的报告，完成后站内通知我。"],
  ["solo", "已知甲的报价为10，乙为12。只回答哪个更低。"],
  ["ambiguous", "帮我把那个文件发送给他。没有提供文件名、上下文或收件人。"],
  ["watch", "每周一早上九点检查这三份报价，有变化才提醒我。"],
  [
    "compare-en",
    "Compare the three supplied independent release notes and prepare one report with sources.",
  ],
  ["watch-en", "Every Friday, check the approved folder and alert me to changes."],
  ["missing-en", "Send it to the other person. No file or recipient is specified."],
  ["solo-en", "What is the sum of 12 and 15? Respond only with the number."],
];
const codes = Object.entries(roles)
  .map(([k, v]) => k + " = " + v)
  .join("\n");
console.log(
  JSON.stringify(
    Object.entries(variants).flatMap(([arm, rule]) =>
      inputs.map(([id, query]) => ({ arm, id, query, system: rule + "\n" + codes })),
    ),
  ),
);
