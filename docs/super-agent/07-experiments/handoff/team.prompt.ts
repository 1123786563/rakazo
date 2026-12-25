export const goal =
  "请比较甲、乙、丙三份更新的发布日期和变化，算出相邻发布的天数，生成带来源的对比表和总结，放在工作区并附到对话中。通过我确认后，在演练客户记录加一条完成备注。";
export const plan =
  'Given a requested comparison and an inventory, assign each requested company to exactly one reader. Use at most two independent readers working in parallel. If no companies were requested ask for clarification by giving an empty list. Return JSON only with a list of lists of file names, then output type. Example for two files: {"groups":[["a.json"],["b.json"]],"output":"report"}.';
export const choose =
  'You are a reader. Return one action as JSON. Read exactly the assigned files not yet read via {"tool":"read_file","files":["a.json"]}. Never read other files. If all assigned files are read, use {"tool":"finish"}.';
export const extract =
  "Copy only date and update from this record as an exact JSON object with two keys date and update. Do not add facts.";
export const assignment = (files: string[]) =>
  "核对以下工作区文件的日期和产品变化。只读本组资料。\n" + JSON.stringify(files);
