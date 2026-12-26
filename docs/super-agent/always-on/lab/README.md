# 重现实验

原型运行在隔离数据库和本机回环接口上。不会启动产品服务、修改应用迁移目录、派发真实任务或联系真实收件人。需要先安装项目锁定的依赖。下列命令从仓库根开始。数据库实验使用 Docker。查看已保存的质量结果不需要 GPU、Python、数据库或模型密钥。

实验以 testkit 的依赖解析工作区包。检索与真实认领探针另需 Node 条件 `rakazo-lab`，只向显式开启该条件的实验暴露两个内部函数。正常服务不设置该条件。

## 快速复核

```sh
node --version
cd docs/super-agent/always-on
node lab/verify.mjs
node lab/verify-controls.mjs
node lab/evaluation/quality.mjs
node lab/evaluation/score.mjs
env -i PATH="$PATH" TZ=UTC node --conditions=rakazo-lab --import tsx lab/retrieval.mjs
TZ=UTC node --import tsx lab/timers.mts
```

[verify.mjs](verify.mjs) 先核对每个样本、轮数、配对顺序和原始标签，重做确定性质量评分，在 UTC 与 Asia/Tokyo 对照 14 个时钟案例，并检查机制和引用。[verify-controls.mjs](verify-controls.mjs) 在临时副本逐个篡改九个结果，要求检查器因断言失败而退出，然后恢复并重查。它们不能凭历史文件证明服务在线。要重新执行数据库实验，按下一节操作。

## 在新库运行

回到仓库根，使用满足仓库 engines 的 Node 与已安装的 Prisma。在这次基线上使用了 Node 26.15.1。切换分支后先从当前 schema 生成忽略跟踪的客户端，避免旧客户端跳过需要的数据。

```sh
(cd packages/db && node node_modules/prisma/build/index.js generate)
node --conditions=rakazo-lab --import tsx docs/super-agent/always-on/lab/run.mjs --regression
```

[入口](run.mjs) 每次在仓库 `.tmp` 下新建目录，日志最后的 `Passed` 后面是该次输出路径。把该目录作为参数传给 `node docs/super-agent/always-on/lab/verify.mjs`，逐项比较 12 组试验、1 份仓库回归记录及环境指纹。镜像、平台或 Node 不同会使环境比较失败，沿用实际环境并单列差异，不能清掉断言后声称完全复现。省略 `--regression` 时仅跳过 13 个已有的 Postgres 测试文件，不能执行包含回归记录的完整对照。

[临时实例](postgres.mjs) 绑定回环随机端口，使用随机测试口令，同时设置应用、实时与迁移数据库连接，执行仓库迁移与 Graphile 迁移。[安装](role.mjs) 创建受限角色，应用 [schema.sql](schema.sql)。脚本在进程退出的 finally 中停止自己的临时容器。实验会对自己的工作子进程和该容器执行故障注入，不能将 URL、容器标识或运行角色替换成共享资源。准备 `postgres:18` 镜像可能需要第一次联网。运行期间的外部副作用全部使用合成资料。不会清理其他 Docker 容器。

| 入口                                                                                         | 可追踪到的证据                                           |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [events](events.mjs) 与 [inbox](inbox.mjs)                                                   | 每次到达后的游标、缺口、顺序、冲突和来源轮换             |
| [engine](engine.mjs)、[recovery](recovery.mjs)、[crash](crash.mjs) 和 [restart](restart.mjs) | 事务退出位置、Graphile runOnce 接管、整库重启、同键替换  |
| [races](races.mjs)、[peer](peer.mjs) 和 [timers](timers.mts)                                 | 多进程屏障、旧租约、收尾空隙、时区和一次性跟进           |
| [commands](commands.mjs)、[handoff](handoff.mjs)、[scope](scope.mjs)                         | 创建键、离线意图、发件资格、真实受限角色、提交信号和重连 |
| [continuity](continuity.mjs)、[product](product.mjs)                                         | 跨批次身份、成员记忆重读、现有租约与收尾函数、迟到用量   |
| [approval](approval.mjs) 和 [clock-control](clock-control.mjs)                               | 原 Run、双端回答、等待期间授权变化、锁后取时             |
| [delivery](delivery.mjs) 与 [receiver](receiver.mjs)                                         | 回环 HTTP 接收端、断连前后、实际生效次数与凭据           |
| [budget](budget.mjs)                                                                         | 本机模拟模型收到的请求、未知费用、重复结算和过量收费     |
| [regression](regression.mjs)                                                                 | 13 个数据库测试文件的相对路径及通过、失败、跳过数        |

单独的时钟负对照把审批代码读入内存，只把裁决中的实时钟替换为事务起始时刻。必须观察到预期断言失败才返回成功，源文件不变。输出对应 [clock-negative.json](../results/clock-negative.json)。

```sh
node --import tsx docs/super-agent/always-on/lab/clock-control.mjs
```

## 重跑接管、四表对照与现有单测

以下命令均从仓库根目录执行。每项都可以单独复现。前四条会各自创建临时 PostgreSQL，第五步的 Vitest 只跑归档中的离线单测。

```sh
lab=docs/super-agent/always-on/lab
out=$(mktemp -d)
node --import tsx "$lab/wall-clock.mjs"
node --import tsx "$lab/bridge.mjs" > "$out/bridge.json"
node --import tsx "$lab/compare.mjs"
node --import tsx "$lab/journey.mjs"
node "$lab/unit.mjs" > "$out/unit.json"
```

- [按时钟接管](wall-clock.mjs)启动真实 Worker，等待原定备份，约需六分钟。它在最后打印输出目录。检查 [wall-clock.json](../results/wall-clock.json) 中每份的 `startMs`、`backup.due`、`invocations` 和 `after`。时间戳允许变化，不能按字节比较。启动后 420 秒内仍有应接管项缺失则失败。没有备份的对照不参与完成等待。
- [四表和成员权限](bridge.mjs)先在隔离库执行[对照 SQL](plan-control.sql)，随后分阶段应用[策略片段](bridge.sql)。再运行[共享游标中断](fanout.mjs)。读取[原始记录](../results/bridge.json)里的插入序列、旧代写入行数、角色可见性与保护数。这里的四张表只属于受控对照。
- [回归矩阵](compare.mjs)使用 Git 中的 `5e4fa8b4d3233b2572e2043949ed5d98c73fbfea`，需要该提交对象、tar、当前项目安装的依赖和本机文件链接。脚本在 `.tmp` 下解包必要源文件，分别以原始版、仅四表迁移、再加 [Prisma 模型](plan-control.prisma)、再登记四项保护的条件重建四个库。清理临时源码后保留每组观测，最后输出目录。中间两组应当只有受保护表清单一项失败。没有修改工作树、测试或生产迁移。精确结果在 [compare.json](../results/compare.json)。
- [批准后接管](journey.mjs)将 `thread-ask.ts` 复制到临时目录，在文件末尾追加内部函数导出。它连接同一临时库，先暂停再[让答复进程在提交后退出](answer-crash.mjs)。保留的 Graphile 任务只改变运行时间。外发只接本机查单服务。最终日志行给出 [journey.json](../results/journey.json) 所在目录。需要本机支持符号链接。副本结束时清理。
- [单测入口](unit.mjs)以[文件清单](../results/unit.json)逐文件核对 53 个实际套件的通过数，拒绝遗漏、跳过和失败。测试进程使用新建的 HOME 和临时目录。不运行 Web 或 Electron 端到端测试。

完整验证时可将各次新输出放在各自目录后执行下列命令。第二至五个参数均为结果路径，按顺序选填。外部时间观测按业务不变量复核。

```sh
node "$lab/verify.mjs" "$pg_dir" "$wall_dir" "$out/bridge.json" "$comparison_dir" "$journey_dir"
```

`pg_dir` 取自带 `--regression` 的主实验，`wall_dir` 与 `comparison_dir` 分别取自时钟与回归矩阵命令末行。`journey_dir` 取自批准后接管命令末行。核对旧记录只执行 `node "$lab/verify.mjs"`。以上脚本只报告实验事实。不要把 `lab` 下的 SQL 应用到业务库。

[自然语言检索](retrieval.mjs)直接调用已有检索器，时间、修订与期望答案都写在脚本中。只允许词法检索，任何向量请求都会使测试失败。与[原始结果](../results/retrieval.json)对照时，首位和前五均按稳定文档版本键计分，无答案要求返回空集合。

## 重跑离线模型

复现实测使用支持 MLX 的 Apple Silicon 环境，Python 3.14.10、mlx 0.32.5、mlx-lm 0.32.2、transformers 5.27.1。公开模型在 [Qwen2.5 0.5B 4bit](https://huggingface.co/mlx-community/Qwen2.5-0.5B-Instruct-4bit) 和 [Qwen3 0.6B 4bit](https://huggingface.co/mlx-community/Qwen3-0.6B-4bit)。本次使用下列固定修订。可用已缓存目录，下载命令仅用于首次准备。权重不进入仓库。

```sh
cd docs/super-agent/always-on
work=$(mktemp -d)
a="$work/Qwen2.5-0.5B-Instruct-4bit"
b="$work/Qwen3-0.6B-4bit"
hf download mlx-community/Qwen2.5-0.5B-Instruct-4bit --revision a5339a4131f135d0fdc6a5c8b5bbed2753bbe0f3 --local-dir "$a"
hf download mlx-community/Qwen3-0.6B-4bit --revision 73e3e38d981303bc594367cd910ea6eb48349da8 --local-dir "$b"
python lab/evaluation/models.py "$a" "$b" > "$work/models.jsonl"
python lab/evaluation/models.py --holdout "$a" "$b" > "$work/holdout.jsonl"
node lab/evaluation/score.mjs "$work"
```

[模型驱动](evaluation/models.py) 强制离线加载，温度为零，应用各自模板并关闭扩展思考，最多输出 10 个 token。主集每轮每模型 108 次，追加集 48 次。正反顺序交替五轮，两个模型共 `(108 + 48) × 5 × 2 = 1560` 次。每个 JSONL 每模型另有一行权重摘要和环境载头。各行包含原始回答、标准答案、输入输出 token 与停止原因。除去两端空白不改写模型回答。用 `node lab/evaluation/quality.mjs --prompts` 或 `--holdout` 查看投影，`label` 只在本地计分。其他型号与分词器应保留独立的成绩，避免混入本次基线。
