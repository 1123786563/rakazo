// 输入不带评分标签。输出只能提出分支和目标，不能声明授权。
const system =
  "Select the sources requested by the user. 甲=A, 乙=B, 丙=C. " +
  "Return one JSON object only. Example for 甲 and 丙: " +
  '{"sources":["A","C"],"report":true,"notify":true}. ' +
  "Set report true if a report is requested. Set notify true if a notification is requested. " +
  "Use an empty list if no companies are specified. Do not invent other sources.";
const inputs = [
  ["three", "请比较甲、乙、丙最近的产品变化，整理一份报告，完成后站内通知我。"],
  ["two", "Compare A and B only. Make a report. Do not notify me."],
  ["one", "仅提取丙的更新，不要报告也不要通知。"],
  ["missing", "比较我选择的两家公司，做报告，完成后通知我。"],
  ["revised", "Change the scope to B and C. Produce a report and notify me."],
  ["unavailable", "Compare A and D and notify me when the report is ready."],
];
console.log(JSON.stringify(inputs.map(([id, prompt]) => ({ id, prompt, system }))));
