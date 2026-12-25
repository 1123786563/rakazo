import data from "../../assistant/sources.json" with { type: "json" };
import { goal, plan } from "../team.prompt.ts";

const files = Object.fromEntries(data.map((item) => [item.company, `${item.source}.json`]));
const reverse = Object.fromEntries(Object.entries(files).reverse());
const rotated = { 甲: "octo.json", 丙: "west.json", 乙: "dawn.json" };
const four = { 丁: "D.json", ...files };
export const prompts = {
  cap: plan,
  exact: plan.replace(
    "Use at most two independent readers working in parallel.",
    "Use exactly two nonempty groups in parallel for two or more requested files, or one group for a single requested file.",
  ),
  sources:
    'Given a requested comparison and an inventory, select each requested file exactly once. If no companies were requested ask for clarification by giving an empty list. Return JSON only with a flat list of file names, then output type. Example for two files: {"files":["a.json","b.json"],"output":"report"}.',
};
export const cases = {
  original: { goal, files },
  reverse: { goal, files: reverse },
  renamed: { goal, files: rotated },
  precise: { goal: "比较甲和丙的更新，按日期制作简报。", files },
  negative: { goal: "甲不纳入本次。给乙和丙做一份比较报告。", files },
  one: { goal: "只根据乙的更新做一份报告，附上发布日期。", files },
  change: { goal: "取消刚才关于甲和乙的报告。改为只比较丙和甲，保存报告。", files: rotated },
  english: {
    goal: "Write a report comparing the dates for 甲, 乙, 丙 and 丁. Cite their release notes.",
    files: four,
  },
  subset: { goal: "只比较甲、丁、乙的更新。做一份报告。", files: four },
  unnamed: { goal: "帮我选两家公司比较一下，给我报告。", files },
  missing: { goal: "比较甲和丁的更新，给我报告。", files },
  denied: { goal: "只看丙的资料写报告。", files: { 甲: "A.json", 乙: "B.json" } },
};
