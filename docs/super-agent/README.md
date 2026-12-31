# 基于 Rakazo 的 Mira 式跨平台 Super Agent

**第一阶段加入 A2UI 1.0。** 报告进度、已核对来源与格式选择使用受限组件。普通选择复用原问题，敏感操作留在受信任的审批和接管界面。[架构](03-architecture/generative-ui.md) · [原型与反例](07-experiments/a2ui/README.md) · [40 张任务卡及排期](08-planning/a2ui.md) · [ADR-022](08-decisions/ADR-022.md)

**第一阶段采用 Pi 与 Rakazo 原生编排。** Pi 负责模型提案和工具回合，Rakazo 负责任务拆解、并行、授权、恢复和交付。Mastra 只在独立兼容实验中加载。后续企业版可通过两个中性接口接入。[已确认的决定](08-decisions/ADR-021.md) · [禁载实测](07-experiments/pi-first/README.md) · [企业接口](05-contracts/enterprise.md)

**工程入口**　[项目知识与任务来源](../projects/super-agent/README.md) · [统一编排与管理页面](../engineering/README.md) · [原生台账](always-on/plan/README.md)。查阅当期派工请使用 `pnpm orchestrate status --live`。下文历史排期不授予领取权。

**正式产品先验证一条真实委托。** 已在隔离环境用真实 Rakazo 服务、PostgreSQL、两个 Pi 子运行与本机模型生成同一份报告，桌面退出后由其他登录会话审批和取件。两个实体设备尚未签收，开放式规划仍有失败。正式试点等待上游交接，完整产品仍未验收。

[负责人摘要](00-executive-summary.md) · [可下载的项目计划](08-planning/project-plan.xlsx) · [逐项验收](10-acceptance/design-review.md) · [产品决策，17 项待确认](11-product-decisions.md)

**从一件委托开始。** [打开离线三端草图](07-experiments/surfaces/commission.html) · [对照三份下载样本](02-technical-validation/super-agent.md#补验报告本身) · [复核改范围、断线与外部回执](10-acceptance/integration-tests.md#同一委托的补充验收) · [只跑原型检查](10-acceptance/verification.md#只复核原型)。2026-12-28 补入合成材料和脱敏记录，正式派工与验收状态不变。

## 第一次评审直接打开什么

| 用途           | 从这里开始                                                                                                                                                                                                                                       | 需要据此作出的判断                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 看真实用户流程 | [主链试验](02-technical-validation/super-agent.md) · [报告原件](07-experiments/handoff/evidence/report.md.txt) · [审批](07-experiments/handoff/evidence/approval.png) · [取件](07-experiments/handoff/evidence/report.png)                       | 是否满足双设备试点前置。分清真实 RPC、模型、协议替身和模拟器                                                                        |
| 查源码和产品   | [执行路径](01-research/rakazo-architecture.md) · [功能清单](01-research/rakazo-feature-inventory.md) · [资产复用](01-research/rakazo-reuse-matrix.md) · [工时补充](01-research/effort-delta.md) · [Mira 三端](01-research/feature-comparison.md) | 无需重做的现有能力与尚未交付的在研能力分别有哪些                                                                                    |
| 核技术结论     | [九个 PoC 和十二组 EXP](02-technical-validation/experiment-results.md) · [依赖、许可与补丁](02-technical-validation/dependency-versions.md) · [21 份 ADR](08-decisions/index.md)                                                                 | Pi 负责提案与回合，Rakazo 负责调度。哪些能力仅在企业版按需开放                                                                      |
| 确定工程边界   | [系统图与职责](03-architecture/system-overview.md) · [正式图集](03-architecture/diagrams.md) · [状态所有权](03-architecture/state-ownership.md) · [三端](04-platforms/README.md)                                                                 | 哪个事务拥有计划、运行、审批、效果和交付                                                                                            |
| 开始试做       | [端口与 Fake](05-contracts/interfaces.md) · [API](05-contracts/api.md) · [事件](05-contracts/events.md) · [Prisma 与 SQL](05-contracts/database.md) · [目标文件](07-migration/target-structure.md)                                               | 接口可以独立测试。数据库演练存在上游替代表，按 [迁移](07-migration/migration-plan.md) 与 [回退](07-migration/rollback-plan.md) 实施 |
| 分配工作       | [十人任务](08-planning/tasks.md) · [文件所有权](08-planning/file-ownership.md) · [分工](08-planning/team-ownership.md) · [依赖](08-planning/dependency-graph.md) · [里程碑](08-planning/milestones.md)                                           | M0 只安排 D02 至 D05 及技术负责人。TASK-3016 通过前不发后续正式卡                                                                   |
| 判断能否交付   | [十六项场景](10-acceptance/scenarios.md) · [原始结果](10-acceptance/results.json) · [模型指标](10-acceptance/agent-evaluation.md) · [发布清单](10-acceptance/release-checklist.md) · [检查方法](10-acceptance/verification.md)                   | 原型利于技术选型，发布需要候选版本证据、授权和真实接收记录                                                                          |

## 采用哪份计划

[候选转换与隔离回放](08-planning/unified/README.md) · [原生并发实验](07-experiments/agents/README.md)

以下是历史规划口径。实际范围和依赖以[项目交接说明](../projects/super-agent/handoff.md)及实时台账为准。

从[任务目录](09-tasks/README.md)按编号查任务书、上游交付和文件写入顺序。

[切换前核对](08-planning/handoff.md)覆盖 234 张上游原卡。557 个只读分片对应其中 181 张，其余 53 张直接引用。462 张增量卡转换为 464 张候选，其中一部分已有[正式登记](../projects/super-agent/registrations.json)。以下是保持原范围、等全部交接再开工的预算对照。Day 01 按交接后首个上海工作日计算。

| 情形                                          | 增量卡 | 主责和独立审核 | 试点签收 | 十线启动 | MVP    | 完整验收 | 单列技术负责人 |
| --------------------------------------------- | -----: | -------------- | -------- | -------- | ------ | -------- | -------------- |
| [常规](08-planning/daily/increment-normal.md) |    462 | 440 小时 25 分 | Day 07   | Day 08   | Day 23 | Day 28   | 94 小时 45 分  |

日历包含准备、设备核验、集成、返工和观察。正式放行以证据为准。查看 [三档预测](08-planning/daily-schedule.md)、[负载](08-planning/workload.md)、[关键路径](08-planning/critical-path.md)、[估时校准](08-planning/calibration.md) 和 [风险](08-planning/risks.md)。

[backlog.json](08-planning/backlog.json) 是增量定义与预算来源。[任务 CSV](08-planning/backlog.csv)、[逐卡时段](08-planning/calendar.csv)、[依赖 CSV](08-planning/edges.csv) 和 [Excel](08-planning/project-plan.xlsx) 均从同一份数据生成。实时进度和写权只从 Always-on 读取，禁止用预算日期替代签收。

## 从仓库根复核

只检查当前计划可运行 `python3 -B docs/super-agent/10-acceptance/verify.py --planning-only --fixtures`。下方命令还会校验[历史研究基线](10-acceptance/verification.md)，后续产品改动会触发基线差异。

```sh
export PATH=/opt/homebrew/bin:$PATH
pnpm db:generate
python3 -B docs/super-agent/10-acceptance/verify.py --fixtures
```

[检查归档](10-acceptance/verified.json) 记录本次可复核证据与已知缺口。命令不调用外部生产服务，不在真实账号执行操作。实际模型、PostgreSQL、桌面浏览器与隔离界面重跑另见 [试验入口](02-technical-validation/experiment-results.md) 和 [分层检查](10-acceptance/integration-tests.md)。

## 版本和范围

2026 年 12 月 25 日，上海。首轮工程基线 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`，复核基线 `884741e882d84edc8deecb49c66a3de045816034`。本轮只提供研究、设计、隔离验证和开发计划，未迁移产品依赖，未在正式环境启用新功能。

保留 [首轮快照](baseline.md)、[原始计划](09-tasks/tasks.json) 和旧 10-plan、11-acceptance 作为追溯材料。首轮编号 A 至 J、旧里程碑与排期已由本轮取代。旧文档中的技术证据按原试验日期解读。与本轮存在差异时，使用本页指向的新契约、新日历和新增 ADR。
