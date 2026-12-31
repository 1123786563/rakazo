# 怎么取卡、排期和复核

[第一阶段 A2UI 专表](a2ui.md)由同一份 backlog 生成。R44–R46、E16 与 TASK-3301 至 TASK-3340 覆盖协议、弱网、普通答复及三端。上游 AO/E16 是独立的移动前台回读工作。

**首版执行 [ADR-021](../08-decisions/ADR-021.md)。** 运行时和依赖边界记录在 backlog.json 的 source_rules.runtime。企业兼容实验只向后续实施提供接口依据，不进入当前 462 张卡的交付前置。

[从 Always-on 交接](handoff.md) · [首次试点](tasks.md) · [每日计划](daily-schedule.md) · [Excel](project-plan.xlsx) · [全部卡片 CSV](backlog.csv) · [时段 CSV](calendar.csv) · [完整依赖](dependency-graph.md) · [校验归档](verified.json)

跨项目执行请从[统一工程入口](../../engineering/README.md)开始。本目录的增量预算来源为 [backlog.json](backlog.json)。每个任务对象同时拥有责任人、读写范围、样本、命令、交付物、独立审核和验收条件。工作簿、CSV、按人分组的 Markdown、三套增量安排和场景均为派生视图。在 Excel 改格子不会回写排期。

[同一任务池和独立审核](agents/README.md) · [历史并发试验](../07-experiments/agents/README.md) · [统一编排、候选卡、依赖和隔离验证](unified/README.md)。

## 怎么使用这份计划

- 开工先看 [Always-on 台账](../always-on/plan/README.md)。本目录只有增量输入、预算视图和离线验证。候选没有领取权。接入后原生卡和事件决定实际进度、写入范围及审核版本。
- 旧预算中的 557 份只读分片映射到 181 张原卡。X0182–X0234 共 53 张直接引用上游。已去掉这些重复的任务书。新增上游工作也直接引用原卡。
- 462 份有效输入按原生写入限制形成 464 张候选。优先核对[第一批](unified/README.md)及试点凭据。所有非试点功能的产品接线都等 TASK-3016 和正式交接。D01–D10 表示预算归属。原生匹配器可以跨组分配。
- 表格按整批交接后再开始估算。重叠执行和拆卡增加的工时在隔离回放中单列。历史 A–J 排期仅可从 Git 复原。

## 本次依赖校准

- [任务书](tasks.md)保留 462 个需求编号。TASK-1804、TASK-1908 各有两个独立送验范围。每段都须先复核、归集，再交给后继。TASK-1033 至 TASK-1036 分别指定独立映射测试，先校验 Prisma 并生成客户端。
- [全量追溯图](dependency-graph.md)含 557 个历史只读分片、53 个没有分片的原卡和 462 个增量来源。[统一编排](unified/README.md)按真实原卡合并分片、按写入范围拆分两项增量，共 234 + 464 个节点。两图用途不同，不能相加。只有正式领取回执授予写权。
- 以实际运行时依赖核对交接。保留所有上游回归入口，配套测试不会自动成为增量写权。按业务边独立检查试点、挂载和场景覆盖，再检查共享文件交接。TASK-1121、TASK-1404 显式等待 TASK-3016。
- TASK-1014、1015、1017、1016、1018 按新迁移版本顺序交付。证据表和依赖边都引用步骤表。沿用现有日历先做证据表，再做依赖边，最后复核四表策略。交接前再比对最新迁移，发现新占用时重新排号。
- [接入条件](handoff.md)列出仍需原生规则支持的三条路径。已登记的增量见[登记对照](../../projects/super-agent/registrations.json)，其余只作候选。
- 私有模块按登记对照保留候选编号。校验器核对原生编号、规格与任务书哈希、再生规格和写入归属。未登记的路径出现文件，或已登记模块只出现部分文件时，校验失败。
- `catalog.mjs --check` 的 `landed` 列出文件齐全的已登记候选，`pendingLanding` 列出文件全缺的已登记候选。全缺可能源自先登记后开发，也可能源自文件被删除。目录检查只核实文件是否存在。实现内容、交付和验收以原生提交、测试及复核回执为准。

## 在仓库根校验

使用已安装的工作区依赖，Python 3.11 以上。校验 XLSX 只读标准库，不需要 Excel、模型、数据库或网络。默认不改变任何交付件。

```sh
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/08-planning
pnpm orchestrate status --live
python3 -B "$p/forecast.py" --self-test
node "$p/unified/catalog.mjs" --check
node --test "$p/unified/convert.test.mjs"
python3 -B "$p/verify.py" --mutations --fixtures
python3 -B docs/super-agent/10-acceptance/verify.py --planning-only --fixtures
node "$p/card.mjs" TASK-3005 --fixture
node "$p/trials/try.mjs"
node docs/super-agent/05-contracts/check.mjs
node docs/super-agent/10-acceptance/run.mjs all
```

[校验器](verify.py) 独立构造传递依赖，逐张核对文件访问和交付测试。检查 234 个上游生效规格、原卡写入范围与前置编号。按主责、独立审核、TL 放行、日检、返工逐段检查实际时间，按分钟累加，最大 480。每条实施记录须能到达集成验收，所有需求至少有一条可达的行为验收。检查三套增量日历、逐张 Markdown、全部 CSV 字段和 [工作簿](workbook_check.py)。`--mutations` 在内存故意放入循环、冲突、漏卡、计时错误和缺失证据。`--fixtures` 逐张运行样本命令。两者都不签发生产凭据。

## 计划变更时

先复制方案做差异评审，保留原版本。任务变化应先更新前置和反向边、归属、需求、挂载入口与场景映射，再重新求解。旧任务仅用作一次性导入及部分既有测试的执行器。B35 已按在研修订使用 core 内部测试。所有日常工作从新版入口取卡。

```sh
p=docs/super-agent/08-planning
out=$(mktemp -d)
python3 -m venv "$out/solver"
"$out/solver/bin/python" -m pip install 'ortools==9.15.6755'
"$out/solver/bin/python" -B "$p/solve.py" --input "$p/backlog.json" --output "$out/candidate.json" --seconds 65
```

比较求解窗口、先行顺序、挂载文件和 MVP 变化，评审通过后将候选替换为主数据。正式交接日期通过 [forecast.py](forecast.py) 展开，仓库内始终保留相对工作日。以下各步应在同一评审中交付，先暂存新工作簿，校验通过才更新交付副本。

```sh
p=docs/super-agent/08-planning
python3 -B "$p/planning.py" --write
python3 -B "$p/emit.py" --write
node "$p/unified/catalog.mjs" --map > "$p/unified/mapping.tsv"
node "$p/unified/catalog.mjs" --edges > "$p/unified/dependencies.tsv"
node "$p/unified/catalog.mjs" --check
python3 -B "$p/verify.py" --mutations --data-only
out=$(mktemp -d)
runtime="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node"
ln -s "$runtime/node_modules" "$out/node_modules"
cp "$p/book.mjs" "$out/book.mjs"
python3 -B "$p/book_source.py" > "$out/source.json"
"$runtime/bin/node" --max-old-space-size=6500 "$out/book.mjs" "$out/source.json" "$out/outputs/cross-device"
python3 -B "$p/workbook_check.py" "$out/outputs/cross-device/project-plan.xlsx"
cp "$out/outputs/cross-device/project-plan.xlsx" "$p/project-plan.xlsx"
python3 -B "$p/verify.py" --fixtures --mutations
```

构建工作簿使用带 `@oai/artifact-tool` 的独立工具运行环境。路径由运行环境决定，项目 pnpm 依赖完全独立。工作簿已执行重算、导出、重新导入、九表首屏检查、筛选与窗格 XML 检查、公式和全部记录比对。本机没有 Microsoft Excel，可在交接环境补测 Excel 原生打开。`--data-only` 只用于更新中间检查，最后一次必须去掉。

## 增量样例的类型与行为

[样例类型检查](typed_examples.py)覆盖新增 96 张和改写 6 张增量卡，共 102 张，在独立临时目录以 TypeScript 严格编译参数和预期返回值。16 张场景卡使用实际的 TrialObservation 类型并独立检查完整测量值。12 张断言类卡以 JSON null 表达正常结束，调用方不消费返回值。数据库和测试装配的句柄由工厂注入。样例检查不证明产品实现已经存在。

79 项变异检查包含试点业务依赖缺失、旧迁移版本、拆分越权、源码锚点漂移、外部 SDK 回流、错误测试入口、跨线代审、冒用开发者身份签收、错误数据库配置、同步等待、复用历史、字符串伪装布尔值、void 返回数据、观测字段超出允许范围、并发修改同一文件和缺失里程碑等情况。运行 `python3 -B docs/super-agent/08-planning/verify.py --fixtures --mutations` 同时检查 TypeScript、1,019 条样本读取、Markdown、CSV、Excel、依赖和日历。旧 916 卡按 `884741e882` 的上游规格回放。当前计划另行检查在研规格，包含 E09 的包出口、B10 的前置、B35 的 core 路径、全部增补卡及配套回归。

## Pi 路线的预算变化

常规方案仍从正式交接后的首个上海工作日算起。原 3 张 SDK 适配卡改做服务端版本与候选边界，相关超时、对照和连接器卡一并更新。六张卡使用[专用样例](../05-contracts/proposal.ts)和当前测试路径，不复用已失效的旧卡执行器。[试点装配](../09-tasks/D03/TASK-3024.md)要求零外部规划 SDK 加载。

| 常规日程 | 主责 | 交付与验证                                                                                           |
| -------- | ---- | ---------------------------------------------------------------------------------------------------- |
| Day 13   | D03  | [1223](../09-tasks/D03/TASK-1223.md) 冻结任务版本，[1224](../09-tasks/D03/TASK-1224.md) 丢弃失效候选 |
| Day 15   | D03  | [1225](../09-tasks/D03/TASK-1225.md) 只发能力和引用，[1226](../09-tasks/D03/TASK-1226.md) 超时与查单 |
| Day 16   | D03  | [1235](../09-tasks/D03/TASK-1235.md) 同条件比较两版 Pi                                               |
| Day 17   | D07  | [1715](../09-tasks/D07/TASK-1715.md) 连接器只读候选，父运行唯一执行                                  |

去掉 TASK-1603 到 TASK-1223 因包清单和锁文件产生的顺序要求。纳入 A2UI 后 OR-Tools 在现有约束下得到 81 段的可行解和相同的下界。完整日历还计入设备、集成、返工和观察。预算内增量依赖 1,222 条，含只读分片、直接引用和交接共 2,850 条。原有预算按历史工时对照，实际审核和用库遵循 Always-on。本次沿用已验证的时段分配，增加的前置不改变开工顺序。按原来的下界和现有可行解，仍需 81 段。
