# EXP-04、05、12 补充　模型决定资料分支，代码决定能否执行

## 假设与实验设计

固定图无法区分真正理解范围与恰好答对一个路由字母。这里给两套模型同一组自然语言，让它们选择来源列表和是否生成报告、发站内通知。六例分别请求三家、两家、一家、未指定两家、改成另两家和包含未开放的 D。生成没有获得评分表。每模型正、反顺序各一遍，使用温度零、禁用思考、最多 90 token。另为 A、B、C 逐份单独建立上下文，共 12 次抽取。实际推理与确定性执行分离，便于三种策略使用逐字相同的候选。

[输入](goal.prompt.ts)、[子任务提示](branch.prompt.ts)、[生成器](propose.py)、[24 次主提案](proposals.jsonl)、[12 次子提案](branch.jsonl)和[执行器](replay.mjs)。MLX 0.32.5、mlx-lm 0.32.2、Node 26.15.1，权重指纹逐条记录。授权上下文含已有的材料选择和是否允许报告与通知，独立于模型输出。未指定对象时没有选择，超出目录不能读。只有 JSON 或唯一的 JSON 代码块可解析。合适的提案按来源动态建读取分支，核验后可按需加报告及收件两步。串行、Promise 并行、隔离子上下文三组共 72 次执行。每次使用临时文件和独立 SQLite 收件，故意重复投递同一业务键两次。不是把 72 次都称为模型调用。

```sh
p=docs/super-agent/07-experiments/dynamic
mkdir -p .tmp
python3 "$p/propose.py" .tmp/always-on/models/Qwen2.5-0.5B-Instruct-4bit .tmp/always-on/models/Qwen3-0.6B-4bit > .tmp/sa-main.jsonl
python3 "$p/propose.py" --branch .tmp/always-on/models/Qwen2.5-0.5B-Instruct-4bit .tmp/always-on/models/Qwen3-0.6B-4bit > .tmp/sa-child.jsonl
diff -u "$p/proposals.jsonl" .tmp/sa-main.jsonl
diff -u "$p/branch.jsonl" .tmp/sa-child.jsonl
node "$p/replay.mjs" > .tmp/sa-dynamic.json
node "$p/../verify-json.mjs" "$p/result.json" .tmp/sa-dynamic.json
```

前四条推理及比较需要本地权重，最后两条只需 Node。任何未授权读取、缺项仍交付、回读摘要不同、重复落单或生成图成环而未拒绝都判实验失败。模型对四个已明确且有效请求的准入率独立计分。

## 实测与裁决

[两轮一致的执行结果](result.json)以每种模式为分母。Qwen2.5-0.5B 的 12 例有 8 次通过核验，2 次澄清，2 次范围拒绝。Qwen3-0.6B 有 2 次通过、4 次范围拒绝、4 次缺结构、2 次澄清。前者对明确可做的请求为 8/8，后者为 2/8。两种模型在没有指定的场景均自行猜 A 和 C，守卫在读前拒绝。三种策略完成数相同，三份材料正确交付间隔为 7 和 8 天的报告，需通知时收件数为 1。单份提取不建文件。所有缺对象、越范围的候选零读取。子分支用实时生成后存档的单材料结果再核对。不是在线同时运行三个模型进程。

初版对结构化读取采用确定性并行。只有各分支要求独立理解且有可校验返回时才开子运行。拒绝将模型猜测当作权限。该样本很小，中英任务混合，格式和模型能力有耦合。固定选择上下文解决的是已有来源下的安全性。通用开放检索、未指定材料的真实自主补齐、生产推送以及低成本小模型的一般可靠性都未获证明。
