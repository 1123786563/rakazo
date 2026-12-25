# 基于 Rakazo 的 Mira 式跨平台 Super Agent

**10 个 Code Agent 已完成首轮隔离演练。** 每个主责自行发起空白上下文异步审核。D01–D05 共用 PG1，D06–D10 共用 PG2，每次使用独立库。共 11 次审核，首审退回的一项已修正并由新审核员复验。[派发规则与命令](08-planning/agents/README.md) · [两轮并发与清理实测](07-experiments/agents/README.md)

**正式产品先验证一条真实委托。** 已在隔离环境用真实 Rakazo 服务、PostgreSQL、两个 Pi 子运行与本机模型生成同一份报告，桌面退出后由其他登录会话审批和取件。两个实体设备尚未签收，开放式规划仍有失败。当前可进入受控试点，不能签署完整产品验收。

[负责人摘要](00-executive-summary.md) · [可下载的项目计划](08-planning/project-plan.xlsx) · [逐项验收](10-acceptance/design-review.md) · [需要产品负责人决定的 18 项](11-product-decisions.md)

## 第一次评审直接打开什么

| 用途           | 从这里开始                                                                                                                                                                                                                                       | 需要据此作出的判断                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 看真实用户流程 | [主链试验](02-technical-validation/super-agent.md) · [报告原件](07-experiments/handoff/evidence/report.md.txt) · [审批](07-experiments/handoff/evidence/approval.png) · [取件](07-experiments/handoff/evidence/report.png)                       | 是否满足双设备试点前置。分清真实 RPC、模型、协议替身和模拟器                                                                        |
| 查源码和产品   | [执行路径](01-research/rakazo-architecture.md) · [功能清单](01-research/rakazo-feature-inventory.md) · [资产复用](01-research/rakazo-reuse-matrix.md) · [工时补充](01-research/effort-delta.md) · [Mira 三端](01-research/feature-comparison.md) | 无需重做的现有能力与尚未交付的在研能力分别有哪些                                                                                    |
| 核技术结论     | [八个 PoC 和十二组 EXP](02-technical-validation/experiment-results.md) · [依赖、许可与补丁](02-technical-validation/dependency-versions.md) · [二十份 ADR](08-decisions/index.md)                                                                | 默认沿用 Pi，Mastra 负责受限提案。哪些外部能力需要关闭                                                                              |
| 确定工程边界   | [系统图与职责](03-architecture/system-overview.md) · [正式图集](03-architecture/diagrams.md) · [状态所有权](03-architecture/state-ownership.md) · [三端](04-platforms/README.md)                                                                 | 哪个事务拥有计划、运行、审批、效果和交付                                                                                            |
| 开始试做       | [端口与 Fake](05-contracts/interfaces.md) · [API](05-contracts/api.md) · [事件](05-contracts/events.md) · [Prisma 与 SQL](05-contracts/database.md) · [目标文件](07-migration/target-structure.md)                                               | 接口可以独立测试。数据库演练存在上游替代表，按 [迁移](07-migration/migration-plan.md) 与 [回退](07-migration/rollback-plan.md) 实施 |
| 分配工作       | [十人任务](08-planning/tasks.md) · [文件所有权](08-planning/file-ownership.md) · [分工](08-planning/team-ownership.md) · [依赖](08-planning/dependency-graph.md) · [里程碑](08-planning/milestones.md)                                           | M0 只安排 D02 至 D05 及技术负责人。TASK-3016 通过前不发后续正式卡                                                                   |
| 判断能否交付   | [十五项场景](10-acceptance/scenarios.md) · [原始结果](10-acceptance/results.json) · [模型指标](10-acceptance/agent-evaluation.md) · [发布清单](10-acceptance/release-checklist.md) · [检查方法](10-acceptance/verification.md)                   | 原型利于技术选型，发布需要候选版本证据、授权和真实接收记录                                                                          |

## 采用哪份计划

只有 [backlog.json](08-planning/backlog.json) 是本轮任务和日历的数据源。按 D01 至 D10 读取任务卡，使用 [任务 CSV](08-planning/backlog.csv)、[时段 CSV](08-planning/calendar.csv)、[依赖 CSV](08-planning/edges.csv) 或 [Excel](08-planning/project-plan.xlsx) 查同一条记录。增量与全量是互斥情形。现有 Always-on 团队仍在执行时不能重复派工。

| 常规情形                         | 卡数 | 主责和独立审核 | 试点签收   | MVP        | 完整验收   | 单列技术负责人 |
| -------------------------------- | ---- | -------------- | ---------- | ---------- | ---------- | -------------- |
| 上游已就绪                       | 422  | 401 小时 50 分 | 2027-01-06 | 2027-01-26 | 2027-02-02 | 85 小时        |
| 原团队明确转交全部未完成基础工作 | 975  | 907 小时 45 分 | 2027-01-06 | 2027-02-23 | 2027-03-02 | 114 小时       |

上海时间 2026-12-28 假定开工，每周五天。日期依赖技术负责人、上下游交接、设备与测试资源按时就绪。表中审核用量单列给独立审核 Agent，不占其他开发者。另计集成、缺陷、等待和观察期。详见 [乐观、常规、保守六套逐日表](08-planning/daily-schedule.md)、[负载](08-planning/workload.md)、[关键路径](08-planning/critical-path.md)、[计时与估计差异](08-planning/calibration.md) 和 [风险](08-planning/risks.md)。

## 从仓库根复核

```sh
export PATH=/opt/homebrew/bin:$PATH
python3 -B docs/super-agent/10-acceptance/verify.py --fixtures
```

[检查归档](10-acceptance/verified.json) 记录本次可复核证据与已知缺口。命令不调用外部生产服务，不在真实账号执行操作。实际模型、PostgreSQL、桌面浏览器与隔离界面重跑另见 [试验入口](02-technical-validation/experiment-results.md) 和 [分层检查](10-acceptance/integration-tests.md)。

## 版本和范围

2026 年 12 月 25 日，上海。首轮工程基线 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`，复核基线 `884741e882d84edc8deecb49c66a3de045816034`。本轮只提供研究、设计、隔离验证和开发计划，未迁移产品依赖，未在正式环境启用新功能。

保留 [首轮快照](baseline.md)、[原始计划](09-tasks/tasks.json) 和旧 10-plan、11-acceptance 作为追溯材料。首轮编号 A 至 J、旧里程碑与排期已由本轮取代。旧文档中的技术证据按原试验日期解读。与本轮存在差异时，使用本页指向的新契约、新日历和新增 ADR。
