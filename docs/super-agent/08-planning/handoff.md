# 从 Always-on 接续到 Super Agent

**先完成原项目，再由原来的十个 Code Agent 开始增量工作。** [Always-on 任务台账](../always-on/plan/README.md)继续管理原卡。这里的日历不会唤醒会话、抢占文件、创建工作树或启动数据库。协调人使用同一份已签收的交接基线和一份独立的下游进度快照。

[每日排期](daily-schedule.md) · [十人映射](tasks.md) · [上游原始计划](../always-on/plan/ten.md) · [派审与数据库](agents/README.md)

## 1. 交接前只查看状态

在仓库根执行。只读检查不要求 Docker 或网络。

```sh
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/08-planning
node "$p/agents/handoff.mjs"
node "$p/agents/board.mjs" team
```

[交接检查](agents/handoff.mjs)调用原计划的规格编译、回归和 CI 凭据校验，直接以只读方式打开 Git 公共目录下的 SQLite。它在一个短事务内取最新版本，关闭连接后再查提交。不会调用会初始化数据库的上游写入入口。每次查询重新读取，原团队继续按自己的 [开发与审核规则](../always-on/plan/agents/README.md) 工作。

| 结果                           | 含义                                             | 后续处理                                                |
| ------------------------------ | ------------------------------------------------ | ------------------------------------------------------- |
| WAITING                        | 仍有原卡未正式签收。pendingCI 仅表示本地复核通过 | 下游可领取数为零。开发、退回和补 CI 均由原团队处理      |
| NO_LEDGER                      | 当前仓库没有上游台账                             | 在持有原台账的仓库核对。不要创建空表补数                |
| SPEC_CHANGED / LEDGER_MISMATCH | 卡号、规格摘要、增补记录或映射不符               | 先查 changed 和原卡，按下文更新下游，禁止用旧版签收     |
| INVALID_EVIDENCE               | 提交、测试、配套回归、CI 或前置版本校验失败      | 按 invalid 列表由原团队复核                             |
| NEEDS_BASE                     | 规格与正式回执齐全，尚未指定交接提交             | TL 锁定包含所有验收提交的集成版本                       |
| NOT_MERGED                     | 有验收提交不在指定版本的提交历史中               | 核对 unmerged，缺失或被改写的提交须依原计划重新验收     |
| READY                          | 全部上游条件满足                                 | 按交接日期排期，先准备 M0。仍需核对设备、账号和候选构建 |

## 2. 锁定基线，展开公历

只有 TL 确认当前 HEAD 是本次正式交接的集成版本时才取下列基线。记录第一次通过的完整提交号，之后始终用该号重现日期。**T0 是最后一张正式签收与交接提交两者中较晚的上海日期**。Day 01 为 T0 后第一个工作日，跳过周末和 [团队预设休息日](daily-schedule.md)。若交接会议更晚，使用会议时签定的实际集成版本。预估不代表设备、供应商或发布审批已就绪。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/08-planning
base=$(git rev-parse HEAD)
python3 -B "$p/forecast.py" --base "$base"
out=$(mktemp -d)
python3 -B "$p/forecast.py" --base "$base" --format csv > "$out/calendar.csv"
python3 -B "$p/forecast.py" --base "$base" --format json > "$out/calendar.json"
node -e 'console.log(JSON.stringify({base: process.argv[1], accepted: [], in_flight: {}}))' "$base" > "$out/progress.json"
node "$p/agents/board.mjs" team "$out/progress.json"
node "$p/agents/board.mjs" next B "$out/progress.json"
```

[日期转换器](forecast.py)未通过时退出 2，不能凭空生成公历。JSON 提供每天所有时段、TL 签收和观察日，CSV 每行一个开发与审核预约。用 `--format book` 可给 [工作簿生成器](book.mjs) 提供带日期的输入，输出保存在交接目录，仓库默认保存相对工作日。换班或延迟时保留已完成记录，按实际签收顺序查询下一张，日历只是预算。

## 3. 谁先继续

| 常规进度         | 负责人                    | 工作与放行条件                                                                                                                      |
| ---------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Day 01–02        | TL                        | 固定测试工作区、版本、授权与两台实体设备。各线可以读卡、运行样本，不占正式写权                                                      |
| Day 03 第一时段  | B / D02、D / D04、E / D05 | 分别核对 [回传主键](../09-tasks/D02/TASK-3004.md)、[三份资料](../09-tasks/D04/TASK-3001.md)、[双登录](../09-tasks/D05/TASK-3003.md) |
| 首张资料卡签收后 | C / D03                   | 领取 [两路只读分工](../09-tasks/D03/TASK-3002.md)。四条线按依赖完成 25 张试点卡                                                     |
| Day 07           | TL 与 C                   | 在 [TASK-3016](../09-tasks/D03/TASK-3016.md) 核验双设备、并行子运行、工具、文件、允许与拒绝、重启和收据。失败只修试点               |
| Day 08 起        | A–J                       | 试点已正式签收才开放其余 437 张。按 [每日矩阵](daily/increment-normal.md) 和实时前置继续，不等整批完成                              |
| Day 23 / Day 28  | TL                        | 依次核验 [MVP 和完整交付](milestones.md)。缺证顺延，不能仅按日期通过                                                                |

[只读派卡视图](agents/board.mjs)复用 Always-on 的 `graph` 和 `next`。A–J 一一对应 D01–D10。原项目允许部分工作跨组接续，这里按 [文件和角色](team-ownership.md) 固定主责。进度由下游协调人从受信的签收记录导出，单一协调人串行登记领取、提交和回执。不要让十个工作树各自修改进度副本。工具给出候选，不写领取记录，也不验证下游提交本身。

- `base` 固定为正式交接提交。`accepted` 仅放通过独立审核、必要 TL 签收和 CI 的增量编号。必须包含全部增量前置。
- `in_flight` 按卡号记录 `coding`、`review`、`changes`、`ci`、`signoff` 或 `blocked`。每人最多一张 coding。送审释放本人，写权保留，退回后优先由原作者修正。审核每版使用新的空白上下文子 Agent。
- 协调人更新快照后重读候选。变更与审核中的卡不能解除后继。不得把上游分片写入 accepted 或使用旧的 transferred 字段。第一张交接前置失效时暂停新领取，保留已提交的版本供复核。
- 原团队数据库和现有工作树保留原状。交接后 A–E 用 PG1，F–J 用 PG2。开发和审核分别取隔离库。每组最多一个容器，资源不足只推迟相关验证。

## 4. 规格变动和追溯

[映射表](tasks.md)将 175 张基础卡和 6 张增补卡关联到 557 个只读分片。正式工作量和排期只计 462 张增量卡。历史分片不生成执行时段，不能再指向下游作为前置。原来的 5 条试点反向要求已撤除，7 条跨阶段文件顺序按上游先交付重建。增量图保留 1,219 条内部依赖，84 张直接使用 99 项上游交付，共 132 条跨阶段边。其余原卡仍须通过整体验收。

- E09 包含数据库包出口，衔接 E08。B10 等 E09 完成后再改同一出口。见 [E09](../always-on/08-tasks/sync/TASK-0049.md) 和 [B10](../always-on/08-tasks/database/TASK-0051.md)。
- [X0180](../always-on/08-tasks/extensions/X0180/TASK-0180.md) 将 E14 的 refreshAfterSignal 从核心包入口公开。[2897](../09-tasks/D05/TASK-2897.md) 与 [2898](../09-tasks/D05/TASK-2898.md) 只读核对导出及旧登录信号。下游记录 E15、E16 使用这一交付，以及 TASK-1422 在交接后才可改同一入口。上游依赖仍以原计划为准。
- X0177 阶段按原规格 G2，X0179 指向正式任务书。A03、C01 的附加回归也须纳入验收。
- 每次校验重新读取基础与增补规格。可用 `node docs/super-agent/08-planning/agents/handoff.mjs --manifest` 对照编号、原卡路径、依赖、回归与规格摘要。派卡前还会比对分片编号和文件写入范围。即使摘要没变，丢失 B10 的 E09 前置、A03 的回归或 E09 的出口文件都会停止派卡。正式回执的前置提交必须逐项匹配。
- 新增或变更时，只在下游更新 imports、分片的验收与文件、关联边及受影响的实施卡。核对变更内容后更新摘要，按 [重建流程](README.md) 复算。不要直接改摘要消除告警。
- 如果下游排期有误，停止新领取，从上次评审过的下游数据重建。不要变更上游台账、注销成员或回退其提交。

[离线回放](agents/dispatch.json)覆盖整张增量图。模拟签收不作为真实进度。运行 `python3 -B docs/super-agent/08-planning/forecast.py --self-test` 复核不同交接日下的日历顺延。

[X0181](../always-on/08-tasks/extensions/X0181/TASK-0181.md) 由原团队公开 A01 的 Node 子路径。下游只在 [2899](../09-tasks/D01/TASK-2899.md) 和 [2900](../09-tasks/D01/TASK-2900.md) 记录来源及验证关系，同时更新 AO/E15 的伴随回归与 AO/E16 的 api-live 装配范围。新增的 [A2UI 工作](a2ui.md) 全部从交接后开始。下游 E16 表示界面验收，不创建、改名或领取任何上游卡。
