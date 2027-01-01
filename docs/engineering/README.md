# Rakazo 工程编排

[项目目录](../projects/README.md) · [主控操作手册](workflow.md) · [任务与验收模板](templates/README.md) · [联合验收](testing.md) · [迁移与恢复](migration.md) · [实验与选型](experiments.md) · [仓库技能](../../.agents/skills/orchestrate/SKILL.md)

**先查任务，再给写权。** Codex 负责拆解、协调、复核安排和归集。[团队配置](team.json)给 Claude 最多 20 个并发席位。调查、开发、返工、独立审核和测试共用这个上限。席位是并发容量，项目、模块和原生责任组另行记录。

## 从这里开始

在仓库根目录使用项目指定的 Node 和 pnpm、Python 3.11 以上、支持 `merge-tree --write-tree` 的 Git。编排工具只用 Python 与 Node 标准库。普通检出可以离线试用。

```sh
pnpm orchestrate validate
pnpm orchestrate board
pnpm orchestrate show super-agent/TASK-1804.1 --markdown
pnpm orchestrate demo
pnpm orchestrate rehearse
```

打开 `board` 返回的 `index.html`。从项目进入任务库，搜索需求、编号、路径或功能，点开详情可以查看决策、依赖、复核、测试与证据。需要在本机持续查看时使用 `pnpm orchestrate board --serve`。浏览器仅接收变更通知再重读，停止进程即可结束。

要回答“现在交付到哪一步”需要本机实证。原生台账位于 Git 公共目录，计费记录默认在当前用户的本地状态目录 `rakazo-pay`，另可用 `RAKAZO_PAY_STATE` 指定。需要本地 `main`、`pay/integration` 和 `always-on/integration` 引用。

```sh
pnpm orchestrate status --live
pnpm orchestrate handoff
pnpm orchestrate report --live --samples 100
pnpm orchestrate board --serve --live
```

未提供 `--live` 时，内置卡只展示公开定义、登记和依赖。进度未知的卡不得重新派发。新项目仍读取当前 Git 公共目录的编排记录。实时核验发现分支、规格、已验收证据或台账不一致时停止，保留旧结果并定位差异。

## 一份数据，各自负责

| 要查什么                         | 依据与写入者                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目目标、需求、决策、架构和验收 | [项目目录](../projects/README.md)按主题指向原文。业务负责人维护，决策带项目名引用                                                            |
| 新项目和任务                     | `docs/projects/<项目>/project.json` 与 `tasks/<编号>.json`，用 `init`、`add` 创建。需求、测试类别和验收用例随任务版本固定                    |
| 人民币计费                       | [项目交接](../projects/billing-cny/handoff.md)解释修订派工表、补卡、迁移顺序和计费主控签收                                                   |
| 持续委托及已登记增量             | [原生交接](../projects/always-on/handoff.md)负责在途任务和正式验收，[登记对照](../projects/super-agent/registrations.json)解释候选号与正式号 |
| 未来开发和本轮只读核对           | Codex 通过同一命令写入 Git 公共目录的 `orchestration.sqlite`。事件中保留版本、领取、子项、提交、审核与归集回执                               |
| 进度、预测、索引与看板           | [工具](../../tools/orchestration/)从上述事实生成，禁止把导出文件当成写入入口                                                                 |

三种已存在的任务源各有唯一签收人。迁移期间，新引擎只读旧项目，准备包完成不改变原卡。新项目统一使用事件台账，不再另建按项目划分的执行程序。关联工作树共享同一台账，独立克隆间不共享租约。

## 常用命令

| 从 `pnpm orchestrate` 开始                         | 结果                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| `validate`、`status`                               | 前者核对任务详情和依赖，后者快速看状态、占用和过期席位                  |
| `show billing-cny/TASK-0062 --live`                | 查一张卡的原文、范围、前置、后继和已有证据                              |
| `import --books`                                   | 只读导出结构化任务库、双向映射和分项目任务书                            |
| `plan --seats 12`、`simulate --live --samples 100` | 计算关键路径、并行度、资源等待、首轮准备顺序与 48 小时检查点            |
| `board --live`、`report --live --samples 100`      | 离线页面，后者同时生成报告、任务书、验收矩阵和原始排程                  |
| `handoff`                                          | 检查两线未交付范围、目标分支和缺失的祖先，不创建分支                    |
| `inventory`、`migrate <旧计划文件>`                | 核对文档归属与断链，或同版旧快照逐项对账                                |
| `start --prepare`、`start --project <项目>`        | 预览登记范围。显式加 `--apply` 才写入编排台账                           |
| `dispatch --dry-run`、`history`                    | 查看下一轮分配或核对现场。真正派工、收件和恢复见[主控手册](workflow.md) |

导出命令每次新建 `.tmp/orchestration/run-*`，可用 `--out` 指定父目录。用 `node tools/orchestration/board/smoke.mjs <看板文件>` 可在已安装 Chromium 或 Chrome 的环境中检查交互。完整报告含 `audit.tsv`、`index.html`、`REPORT.md`、`plan.json`、`mapping.tsv`、`aliases.tsv`、`TASKS.md`、`tasks/` 和 `ACCEPTANCE.md`。本机结果用于交接，含有在途状态，勿上传到公开仓库。所有命令支持 `--help`。

## 开发顺序

1. 收尾现有两线。计费保留资金、回调、退款、权限和迁移边界。持续委托及跨端助手保留试点、CI、真实设备和外部凭据要求。已验证成果复用提交与回执。
2. 两线未通过前允许做隔离合并预演、离线反例和只读证据核查。预演的结果树相同只能证明文件层面一致。
3. 验收后以 `always-on/integration` 为起点，纳入 `pay/integration` 与 `main`，在 `integration/unified` 固定同版提交做联合验收。正式分支切换和发布按授权执行。
4. 后续开发从通过验收的统一分支领取。首次登记需要联合验收回执。其他独立项目可在自己的 `integration/*` 分支采用同一流程。

## 并行实库验证

20 个开发席位共用本机 PostgreSQL。每条线复用经过核准的历史迁移，每次验证仍建独立库。第一次建立模板、过期刷新和空库验证见[共享 PostgreSQL 操作说明](../super-agent/always-on/plan/agents/README.md#历史迁移模板)。

计费控制器从当前任务的工作树调用 `python3 -B tools/orchestration/pg_admission.py pnpm test:integration --spec=文件路径`。入口依赖计费状态目录中的 `verify`、`bin`、`pg-only` 和 `receipts`。计费任务使用 3 个普通位置，另留 1 个给集成、迁移和订单验证。优先任务可以借用空闲的普通位置。主机一分钟负载达到逻辑核数的 6 倍时，新任务只用一个普通位置和预留位置。两线继续共用外层并发限制。

每个文件单独给一个 `--spec=`。缺少筛选条件会在排队前退出，只有显式设置 `RAKAZO_PAY_FULL_SUITE=1` 才能省略筛选条件。空筛选始终拒绝。排队耗时看计费状态目录中的 `receipts/pg-priority.jsonl`，建库、测试、清理和模板命中原因看运行包装器所在工作树的 `.tmp/always-on-pg-timing.jsonl`。

## 修改编排工具后

运行 `pnpm test:orchestration`、`pnpm orchestrate validate` 与 `pnpm checks`。改了规划转换时，另跑 `python3 -B docs/super-agent/10-acceptance/verify.py --planning-only --fixtures`。本地演练不会签收业务、获取真实商户权限或代替 CI。
