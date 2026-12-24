# 重现实验

原型运行在隔离数据库和本机回环接口上。不会启动产品服务、修改应用迁移目录、派发真实任务或联系真实收件人。需要先安装项目锁定的依赖。下列命令从仓库根开始。数据库实验使用 Docker。查看已保存的质量结果不需要 GPU、Python、数据库或模型密钥。

## 快速复核

```sh
node --version
cd docs/super-agent/always-on
node lab/verify.mjs
node lab/quality.mjs
node lab/score.mjs
TZ=UTC node --import tsx lab/timers.mts
```

[verify.mjs](verify.mjs) 先核对每个样本、轮数、配对顺序和原始标签，重做确定性质量评分，在 UTC 与 Asia/Tokyo 对照 14 个时钟案例，并检查机制和引用。它不能凭历史文件证明服务在线。要重新执行数据库实验，按下一节操作。

## 在新库运行

回到仓库根，使用满足仓库 engines 的 Node 与已安装的 Prisma。在这次基线上使用了 Node 26.15.1。切换分支后先从当前 schema 生成忽略跟踪的客户端，避免旧客户端跳过需要的数据。

```sh
(cd packages/db && node node_modules/prisma/build/index.js generate)
node --import tsx docs/super-agent/always-on/lab/run.mjs --regression
```

[入口](run.mjs) 每次在仓库 `.tmp` 下新建目录，日志最后的 `Passed` 后面是该次输出路径。把该目录作为参数传给 `node docs/super-agent/always-on/lab/verify.mjs`，逐项比较 12 套试验与 1 份仓库回归记录。环境信息单独保存，镜像版本不同要先核对。省略 `--regression` 时仅跳过 13 个已有的 Postgres 测试文件，不能执行包含回归记录的完整对照。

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

## 重跑离线模型

复现实测使用支持 MLX 的 Apple Silicon 环境，Python 3.14.10、mlx 0.32.5、mlx-lm 0.32.2、transformers 5.27.1。公开模型在 [Qwen2.5 0.5B 4bit](https://huggingface.co/mlx-community/Qwen2.5-0.5B-Instruct-4bit) 和 [Qwen3 0.6B 4bit](https://huggingface.co/mlx-community/Qwen3-0.6B-4bit)。本次使用下列固定修订。可用已缓存目录，下载命令仅用于首次准备。权重不进入仓库。

```sh
cd docs/super-agent/always-on
work=$(mktemp -d)
a="$work/Qwen2.5-0.5B-Instruct-4bit"
b="$work/Qwen3-0.6B-4bit"
hf download mlx-community/Qwen2.5-0.5B-Instruct-4bit --revision a5339a4131f135d0fdc6a5c8b5bbed2753bbe0f3 --local-dir "$a"
hf download mlx-community/Qwen3-0.6B-4bit --revision 73e3e38d981303bc594367cd910ea6eb48349da8 --local-dir "$b"
python lab/models.py "$a" "$b" > "$work/models.jsonl"
python lab/models.py --holdout "$a" "$b" > "$work/holdout.jsonl"
node lab/score.mjs "$work"
```

[模型驱动](models.py) 强制离线加载，温度为零，应用各自模板并关闭扩展思考，最多输出 10 个 token。主集每轮每模型 108 次，追加集 48 次。正反顺序交替五轮，两个模型共 `(108 + 48) × 5 × 2 = 1560` 次。每个 JSONL 每模型另有一行权重摘要和环境载头。各行包含原始回答、标准答案、输入输出 token 与停止原因。除去两端空白不改写模型回答。用 `node lab/quality.mjs --prompts` 或 `--holdout` 查看投影，`label` 只在本地计分。其他型号与分词器应保留独立的成绩，避免混入本次基线。
