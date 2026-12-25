# 怎么取卡、排期和复核

[从 Always-on 交接](handoff.md) · [首次试点](tasks.md) · [每日计划](daily-schedule.md) · [Excel](project-plan.xlsx) · [全部卡片 CSV](backlog.csv) · [时段 CSV](calendar.csv) · [完整依赖](dependency-graph.md) · [校验归档](verified.json)

任务和排期的唯一来源为 [backlog.json](backlog.json)。每个任务对象同时拥有责任人、读写范围、样本、命令、交付物、独立审核和验收条件。工作簿、CSV、按人分组的 Markdown、三套增量安排和场景均为派生视图。在 Excel 改格子不会回写排期。

[两组数据库与异步审核](agents/README.md) · [实际审核与并发结果](../07-experiments/agents/README.md) · [派发模拟](agents/dispatch.json)。第 5 版延续原规则，负责开发者 `owner` 与复核开发者 `reviewer` 必须相同。原有审核编号移至 `review_slot`。它用于关联审核记录，不能充当实际审核者。每个版本由主责新开一名空白上下文子 Agent。主责工时与所发起的独立审核分别计量。

## 第一批先做什么

1. 上游全部正式验收并纳入固定基线后，技术负责人锁定版本、隔离工作区、两台真实设备、模型和测试账号。复查 [所有权](team-ownership.md) 和 [风险](risks.md)。先开放 M0 的 25 张先行卡。
2. 先行人员只领已满足前置、没有其他写者的一张。先运行卡片里的 `--fixture`，核对输入、反例和输出。实际交付时跑下面一组检查。只有读样本、历史证据或旧实现测试通过时无法签收新产品。
3. [十个 Code Agent](agents/README.md) 各自启动一名空白上下文审核员，修正后的版本再次新开，不能复用上次审核会话。主责和其他九线继续独立工作。标为 TL 的卡另由负责人在日历所列时段签收。M0 同一构建的允许、拒绝、重启、隔离和第二台设备取件须同时成立。缺一项则冻结大规模开发。
4. 现行排期只包括 422 张增量卡。553 张上游映射仅供追溯。交接前运行 [只读检查](handoff.md)，等待 CI 和已领取均不能算作交付。

## 在仓库根校验

使用已安装的工作区依赖，Python 3.11 以上。校验 XLSX 只读标准库，不需要 Excel、模型、数据库或网络。默认不改变任何交付件。

```sh
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/08-planning
node "$p/agents/handoff.mjs"
python3 -B "$p/forecast.py" --self-test
python3 -B "$p/agents/dispatch.py"
python3 -B "$p/verify.py" --mutations --fixtures
node "$p/card.mjs" TASK-3005 --fixture
node "$p/trials/try.mjs"
node docs/super-agent/05-contracts/check.mjs
node docs/super-agent/10-acceptance/run.mjs all
```

[校验器](verify.py) 独立构造传递依赖，逐张核对文件访问和交付测试。检查 179 个上游规格的路径并集和前置编号。按主责、独立审核、TL 放行、日检、返工逐段检查实际时间，按分钟累加，最大 480。每条实施记录须能到达集成验收，所有需求至少有一条可达的行为验收。检查三套增量日历、逐张 Markdown、全部 CSV 字段和 [工作簿](workbook_check.py)。`--mutations` 在内存故意放入循环、冲突、漏卡、计时错误和缺失证据。`--fixtures` 逐张运行样本命令。两者都不签发生产凭据。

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
python3 -B "$p/agents/dispatch.py" > "$p/agents/dispatch.json"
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

[样例类型检查](typed_examples.py)抽取新增 56 张增量卡，在独立临时目录以 TypeScript 严格编译参数和预期返回值。15 张场景卡使用实际的 TrialObservation 类型并独立检查完整测量值。12 张断言类卡以 JSON null 表达正常结束，调用方不消费返回值。数据库和测试装配的句柄由工厂注入。样例检查不证明产品实现已经存在。

60 项变异检查包含跨线代审、冒用开发者身份签收、错误池分组、同步等待、复用历史、字符串伪装布尔值、void 返回数据、观测字段超出允许范围、并发修改同一文件和缺失里程碑等情况。运行 `python3 -B docs/super-agent/08-planning/verify.py --fixtures --mutations` 同时检查 TypeScript、975 条样本读取、Markdown、CSV、Excel、依赖和日历。旧 916 卡按 `884741e882` 的上游规格回放。当前计划另行检查在研规格，包含 E09 的包出口、B10 的前置、B35 的 core 路径、全部增补卡及配套回归。
