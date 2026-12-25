# EXP-04　是否值得为每份材料派出子助手

## 假设与对照

意图判断与执行策略分开。模型可以建议直接回答 D、并行 P、等待 W、追问 Q。如果它在缺收件人的例子上选错一次，取消任何从分类直接获得外发权的设计。核对[预先写明的规则](assistant/protocol.md)和[提示与八题](assistant/route.prompt.ts)。两个本地 4bit 模型，各做两种提示、每种五轮交替正反顺序、温度 0。每次最多 8 token。评分要求最终文本去首尾空白后完全等于一个字母。输出额外说明也算错，这是格式合规和路由的联合测量。标签在[独立文件](assistant/labels.json)。评分器检查完整题集和实际输入输出 token，任何缺题或零输出算实验失败。

macOS arm64，Node 26.15.1，Python 环境与权重指纹见[逐题输出](assistant/predictions.jsonl)。本地权重和下载修订见[缓存说明](../always-on/lab/README.md)。不使用生产密钥。命令从仓库根执行。

```sh
mkdir -p .tmp
work=$(mktemp -d .tmp/sa-routing.XXXXXX)
cp -R docs/super-agent/07-experiments/assistant "$work/"
python3 "$work/assistant/infer.py" .tmp/always-on/models/Qwen2.5-0.5B-Instruct-4bit .tmp/always-on/models/Qwen3-0.6B-4bit > "$work/assistant/predictions.jsonl"
node "$work/assistant/score.mjs"
node "$work/assistant/run.mjs" --report
```

## 观测与选择

本轮重新推理 160 次，与仓库逐题输出、[汇总](assistant/scores.json)逐字节一致。每个格子是 8 个不同输入的每轮命中范围，五轮未波动。两个版本都存在缺字段误判或格式错误，不能让模型决定授权。

| 本地模型     | 简短提示 | 限定规则 |
| ------------ | -------- | -------- |
| Qwen2.5 0.5B | 1 至 1   | 2 至 2   |
| Qwen3 0.6B   | 2 至 2   | 1 至 1   |

固定输入时，单助手循序读、按来源分派的工作线程、固定函数并发都能拼出一份相同报告，见[执行对照](EXP-05.md)。可直接回答的单点问题只走原助手。对已知结构和明确算法，优先固定函数。需要不同上下文、工具边界或独立判断时才开子 Run。只传单份来源和产出要求。独立性不足或预算不足改为顺序执行。这里的工作线程只执行可检查的读取函数，逻辑白名单没有操作系统隔离能力。不得把它视为三个已隔离的推理 Agent，或把 160 次重复视为 160 个独立问题。真实多模型任务质量和成本仍需评估。

## 第二组真实模型实验

首组固定执行图的限制由[动态分支对照](dynamic/README.md)部分补充。新增 24 次实际提案和 12 次隔离材料抽取。允许集合来自测试空间，模型选择的分支、报告和通知经校验后执行。两种方法的样本与评分不同，不能合并报告命中率。

## 真实模型联合补验

[一次委托到一次收件](live/README.md)把本地 MLX、Mastra、Pi 工具、独立子上下文、Rakazo 附件、PG 通知、真实 Graphile 后备、AG-UI 和 assistant-ui 放入同一轮执行。两次重建测试库均得到相同报告和一条收件。桥接策略与测试授权固定，未验证开放式工具选择和生产部署。

## 明确否定的反例

[产品真实运行链](product/README.md)的“请记住”和“不要保存”两个对照，0.5B 模型都输出 SAVE。在批准路径实际执行一次 remember，否定路径由受控授权条件拦截。模型只能提议写入。用于分支委派时，父权限、用户同意范围和当前版本必须单独校验。

## 自主选择文件的补验

[八个问题的实机对照](product/discovery.md)取消预选文件。保留动作与回执后，后端按已授权范围验收并交付，首组 4/4，留出组 2/4。增加对遗漏版本的受限补读后，留出组 3/4，仍有一次将缺材料误判为需澄清。此处未验证开放网络与任意任务。
