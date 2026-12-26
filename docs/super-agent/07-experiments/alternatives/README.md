# PoC-02　同一份报告，三种运行时分工

**历史对照**　A、B、C 都使用 Mastra 提案。补测 [D](../personal-agent/README.md) 后首版按 [ADR-021](../../08-decisions/ADR-021.md)采用 Pi 与 Rakazo 编排。保留[原始计时](../../02-technical-validation/mastra-runtime.md)和[六种控制路径](../../02-technical-validation/orchestration.md)。

本实验是一次性隔离原型。源码基准为 `884741e882d84edc8deecb49c66a3de045816034`，另使用 2026 年 12 月 25 日上海时间磁盘上的首轮设计，包括未提交的 [product](../product/discovery.md)。每次计时文件首行的 `inputs` 记录实际输入摘要。[旧 EXP-02](../EXP-02.md)里的字母代表另一组实验。这里的 A、B、C 只按下表定义。

| 路径      | 谁提案                       | 谁调度分支、重试、汇合           | 谁执行读取和下一轮模型调用                      |
| --------- | ---------------------------- | -------------------------------- | ----------------------------------------------- |
| A 替代 Pi | [Mastra Agent](proposal.mjs) | [Mastra Workflow](workflow.mjs)  | [Mastra Agent 和 createTool](mastra-reader.mjs) |
| B 混合    | 同上                         | 同上                             | [Rakazo PiAgentRuntime](pi-reader.mjs)          |
| C 仅提案  | 同上，无工具                 | [Rakazo 侧的依赖图原型](dag.mjs) | 同一 Pi 执行器                                  |

三路都把通过核验的事实交还[本地任务表和收件表](ledger.mjs)。它们用两个 SQLite 文件模拟两个提交边界。交付由单一写入方完成。没有在产品中启用第二套任务系统。

## 从仓库根目录复查

1. 只复核存档需要 Node 26.15.1，无需安装实验依赖。以下命令核对来源、轮次、工具、原始计数、分支覆盖、状态和收件。统计数组按中位数、最小值、最大值排列。

```sh
p=docs/super-agent/07-experiments/alternatives
node "$p/check.mjs"
```

2. 要重做实验，先准备仓库已有依赖、[bridge 锁定的依赖](../bridge/package-lock.json)和 Bash。默认使用 `.tmp/sa-audit/bridge/node_modules`，也可把 `BRIDGE` 指向已有的独立安装目录。目录中的锁文件必须相同。只用本机 npm 缓存准备新目录可执行下段。已有依赖可直接跳过。

```sh
set -eu
p=docs/super-agent/07-experiments/alternatives
root=.tmp/sa-audit/phase2/alternatives
mkdir -p "$root"
export BRIDGE=$(mktemp -d "$PWD/$root/deps.XXXXXXXX")
cp "$p/../bridge/package.json" "$p/../bridge/package-lock.json" "$BRIDGE/"
npm ci --offline --ignore-scripts --no-audit --no-fund --prefix "$BRIDGE" --logs-dir "$BRIDGE"
```

3. 在同一个 shell 选一条命令。`live` 同时执行重放和故障测试。`replay` 不启动 Python。`faults` 只跑两批行为对照。每次在 `.tmp/sa-audit/phase2/alternatives/run.*` 新建工作目录，首行输出路径。旧结果保留。脚本只强制终止自己启动的故障子进程。

```sh
p=docs/super-agent/07-experiments/alternatives
bash "$p/run.sh" replay
bash "$p/run.sh" faults
bash "$p/run.sh" live
```

`live` 需 Apple Silicon，`python3` 要能导入 MLX。默认权重目录为 `.tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit`，可用 `WEIGHTS` 指向本地副本。[推理进程](infer.py)启动时核对[原始 11 个文件摘要](../product/weights.json)，不下载模型。Node 权限模式不开网络，允许当前试验所需的子进程、工作线程和原生依赖。Python 开启离线模式并拦截套接字连接。警告说明子进程和原生模块不受完整沙箱约束。这里不运行不可信代码。

如需独立核对进程结束后的数据库，把首行打印的目录赋给 `out`，再运行 `python3 -B "$p/verify_databases.py" "$out"`。[只读核验](verify_databases.py)逐一检查两库完整性、事实、文件和实际效果。完整运行应打印 218 对数据库。

## 对照和判断

[原题](../dynamic/goal.prompt.ts)要求比较甲、乙、丙的产品变化，整理报告并站内通知。模型先给出来源与两个交付选项。独立的授权选择要求范围完全一致。每个分支有一道[工具请求](task.prompt.ts)和一道[事实抽取](../dynamic/branch.prompt.ts)。前者只提供一个工具，后者只能看到该工具实际返回的日期和更新。模型没有看到核验答案。两个协议都转成相同的 system 和 user 输入，故不比较原生供应商协议的提示长度。

- 合格输出需要[三份合成材料](../assistant/sources.json)各读取一次、原文逐项相符、间隔 7 天和 8 天、重开文件与[原报告](../live/report.md)的 210 字节一致。只有独立收件库留下一份匹配摘要的回执，才能宣布完成。
- 失败、缺项、重复、撤权和进程中断的边界见[故障驱动](faults.mjs)。核验依靠重开后的文件和数据库。缺一项、错一项、额外生效、误报完成或重放时换了提示，均使相应检查失败。无查单能力时保留未知结果。
- 先验假设是推理占用大部分时间。只在等价交付和恢复下，且两批方向一致、中位差均超过两边各自极差、总时延优势至少 15% 时，才依速度优先选型。这是本次试验的判断规则。工具复用、恢复边界和实现成本另计。
- [驱动](benchmark.mjs)按相反顺序跑两批，每批先各热身一次，再遍历六种排列。一个常驻模型逐条处理，不复用推理缓存。每次另建任务、资料副本、快照和收件库。`round=0` 只留作热身记录。请求耗时不含进程启动、权重载入、数据库建表或夹具生成。

## 证据索引

| 文件                                                                   | 怎样读                                                                                                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [真机第一批](evidence/live1.jsonl)、[第二批](evidence/live2.jsonl)     | 逐行 JSON。首行环境与输入，随后 21 次含热身，末行补充决策请求和录制摘要。每次含时钟、工具、分支、可见事件、数据库结果和审计序列。                                                          |
| [模型录制](evidence/recording.json)、[传输代码](model.mjs)             | `key` 为两条输入消息的 SHA-256。每个键保存原文、结束原因和 MLX 输入输出 token。每次真机调用都重新生成并核对，无命中缓存后跳过生成。                                                        |
| [重放第一批](evidence/replay1.jsonl)、[第二批](evidence/replay2.jsonl) | 只替换推理。实际 SDK、文件读取、SSE、快照和收件仍运行。此处 token 表示录制负载，新增推理为零。                                                                                             |
| [行为第一批](evidence/faults1.jsonl)、[第二批](evidence/faults2.jsonl) | 按 `route` 和 `fault` 查。`audit` 区分真正读取、重复被拒、重试、调度、查单和派发。`before`、`unknown`、`after` 区分被杀后、无查单和恢复后。                                                |
| [核验与汇总](check.mjs)                                                | 对上述文件重新算中位数、范围、调用和实现行数。脚本把统计写入运行目录的 `summary.json`。也可运行 `node "$p/check.mjs" "$out" "$mode"`，其中 `out` 是首行打印的路径，`mode` 与运行参数一致。 |

## Tested

真实 MLX 与录制重放各完成 36 次计时请求，另有两批共 138 条行为记录，含 20 次强制结束子进程。复核 218 对 SQLite 文件的完整性、末态、收件次数和报告字节。新提示只用于隔离实验，见[工具与选路提示](task.prompt.ts)。

Evals not run。产品提示未变，未运行产品级 `pnpm test:evals:compare`。实验全程离线，没有调用外部模型、产品 PostgreSQL、真实账号、外部收件或产品端到端套件。
