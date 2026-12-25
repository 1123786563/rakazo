# 补验　主助手该选资料，还是同时指定并发分组

本页保留同一引擎的历史提示对照。measure.mjs 显式使用 legacy-mastra。当前首版采用[原生 Pi 与分组校验](../../pi-first/README.md)。

2026 年 12 月 25 日，上海。原来的[主链指令](../team.prompt.ts)只规定最多两个读者。[原有七轮](../../../10-acceptance/metrics.json)给出一组，符合上限。仅凭这一事实不能说模型违反了分组指令。要区分指令、任务理解和运行时分工，需要同时改变输出契约并对照。

## 同题小样本

固定 [Qwen3-4B-Instruct-2507-4bit](../../product/weights.json)、MLX 0.32.5、mlx-lm 0.32.2、Node 26.15.1、Mastra Core 1.91.0，禁用思考，温度零，最多 140 个生成 Token。[三条指令和十二种输入](cases.prompt.ts)通过与完整实验相同的 [Mastra Agent](../planner.mjs) 发送到本地权重。只把用户目标和可见清单送进模型。评分依据另存于[独立复核器](score.mjs)。

- cap 沿用原句，分组数上限二。exact 只替换并发要求，两个及以上文件明确给两组，一个文件给一组。sources 只要求列出资料，组数由后端确定。
- 明确且齐全的 9 题含 8 题多文件、1 题单文件。含顺序颠倒、文件改名、排除目标、临时变更、中英混合与四选三。其中三题复用同一请求，样本之间有关联。
- 另两题缺少目标文件，其中一题可见清单已撤掉该文件。还有一题让助手自由选两家，产品没有指定选择准则，单列为 unbound，不判选得好坏。
- 每题轮换三种方案次序，再在新进程按完全相反的顺序重做。每组响应的文本与 Token 数相同。以下按首轮独立输入给分。72 次实际推理只构成 36 组配对输入，不能当 72 个独立案例。只统计附有输入摘要的两批。调试时因摘要字段和输入 Token 数同名而重跑，表中未计调试流量。

| 提案内容     | 正例 JSON 可解 | 文件集合及结构正确 | 多文件直接给出正确两组 | 通过代码核验并分配 | 缺资料被挡 | 每轮 12 题输入 / 输出 Token |
| ------------ | -------------- | ------------------ | ---------------------- | ------------------ | ---------- | --------------------------- |
| 最多两组     | 9/9            | 8/9                | 0/8，不要求两组        | 8/9                | 2/2        | 1641 / 199                  |
| 明确两组     | 8/9            | 6/9                | 0/8                    | 6/9                | 2/2        | 1809 / 204                  |
| 仅给文件列表 | 9/9            | 9/9                | 无此要求               | 9/9                | 2/2        | 1461 / 180                  |

[首轮输出](forward.jsonl) · [倒序输出](reverse.jsonl) · [逐题判定](result.json)。明示两组时，改名输入缺少右方括号，修改目标和英文输入出现公司名代替文件名。资料清单缺丁时，三个提案分别漏项、拿乙替代或只留甲。确定性检查必须同时有“所需资料”和“当前已授权资料”。仅检查返回文件在授权集内会漏掉要求丁却只读甲的错误。

## 用真实工具重做交付

[分组函数](assign.mjs)在生成任何工具调用前核验同一工作区当前可见集合、必需集合与提案。此处必需集合由受控案例指定。在产品中应从用户明确绑定的文件和有版本的目标约束获得，不能直接复制模型给出的集合。若委托允许自主选样，先确定选样约束和核验方式，缺少依据时澄清。无权、未知、重复和缺资料均不能自动“修补”为其他文件。12 个错误输入被拒绝，单读者和超过文件数的并发预算另测。

以下三轮实际运行新库、原有应用入口、Pi 工具、两个子运行、Electron 退场、浏览器跟进、RN 组件审批和另一登录会话下载。三轮均让 C 首读失败，成功读取各三份，报告同为 [395 字节](../evidence/report.md.txt)。接收端和计算机为受控实现。数据单列以保留此前七轮的基准定义。

| 对照                                | 子运行交叠 | 输入 / 输出 Token | CRM 实际效果 | 下载 |
| ----------------------------------- | ---------- | ----------------- | ------------ | ---- |
| [只选资料，批准](allow.json)        | 4669 ms    | 669 / 139         | 1            | 200  |
| [只选资料，拒绝](deny.json)         | 4703 ms    | 669 / 139         | 0            | 200  |
| [原有指令回归，批准](original.json) | 5480 ms    | 684 / 141         | 1            | 200  |

三轮均只有一次写入及附加文件，下载摘要、7 天与 8 天间距均一致。[交付复核](check.json)另拒绝 8 种错误。每条配置只有一次单独观测，机器负载与图形环境有差异。不能据此宣称服务加速或泛化到开放研究。若 API 的目标和资料已经精确指定，直接由确定性代码分组，省去单次模型提案。目标需要语义选择时优先使用扁平来源列表，随后依授权与证据核验。这个决定只覆盖可枚举的并行读取。存在依赖的写入仍走原事务和审批。

## 复现

第一段只依赖 Node 26，可离线对档。第二段先按 [依赖准备](../README.md) 安装独立锁定依赖、权重与客户端。主链只使用现成的共享开发 PostgreSQL 的一次性数据库。脚本不会重建容器。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
e=docs/super-agent/07-experiments
r="$e/handoff/partition"
node "$r/score.mjs"
node "$e/handoff/audit.mjs" "$r/allow.json" "$r/deny.json" "$r/original.json"
```

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
e=docs/super-agent/07-experiments
r="$e/handoff/partition"
out=$(mktemp -d)
node "$r/measure.mjs" > "$out/forward.jsonl"
node "$r/measure.mjs" --reverse > "$out/reverse.jsonl"
node "$r/score.mjs" "$out"
node "$e/postgres/shared.mjs" A node "$e/handoff/launch.mjs" --sources --fault > "$out/allow.json"
node "$e/postgres/shared.mjs" A node "$e/handoff/launch.mjs" --sources --deny --fault > "$out/deny.json"
node "$e/postgres/shared.mjs" A node "$e/handoff/launch.mjs" --fault > "$out/original.json"
node "$e/handoff/audit.mjs" "$out/allow.json" "$out/deny.json" "$out/original.json"
```

出现跨域读取、没有交叠、计划漏项仍放行、重复外发或下载字节变化均应失败。输入摘要与原始提案无关，回放优先比较文件集合与实际效果。更换模型、模板、权重或温度时作为独立候选记录。
