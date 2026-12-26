> **历史记录，停止派发。** 本页冻结首轮口径，现行计划使用 [新版入口](README.md) 和 [D01 至 D10 日历](08-planning/daily-schedule.md)。

# Rakazo Super Agent 架构设计与实施交接

**建议在现有 Rakazo 私聊里完成一次委托。** 主助手负责理解、澄清、委派和验收。用户换设备后看到同一个目标、同一份审批和同一版成果。普通问答直接沿用现有 Run。需要等待、跨设备、重试或独立完成条件时，再建立长期目标。

**截至 2026 年 12 月 25 日，设计、隔离原型和十人计划可以评审，整阶段尚未全部签收。** [逐项验收](11-acceptance/design-review.md)列出实际执行、替身与外部缺口。这里没有上线新功能，也没有向在研团队派发任务。源码基线为 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`，在研目标规格另按[冻结快照](08-planning/tasks.md)核对。

## 先看一次委托

给助手三份测试材料，要求比较甲、乙、丙的变化，整理报告并在完成时提醒。一次提交后断线重试，用户第二次登录。报告应包含三个来源，相邻发布日期分别相隔 7 和 8 天。

- [Mira 原文与验算](01-research/mira/verdict.json)显示，Mira 生成了可打开的文件，却把 12 月 8 日到 16 日也写作七天。因此文件创建、事实核验和送达分别验收。
- [真实产品入口](07-experiments/product/delivery.md)中，重复提交返回同一 Run。第二次登录收到完成提醒，授权重读得到同一份 [210 字节报告](07-experiments/live/report.md)。另一测试账号带同一缓存标识下载被拒。
- [两次并发答复](07-experiments/product/approval.md)分别由拒绝和批准先提交，各有一方收到冲突。测试端分别新增零条和一条记录。
- [独立恢复试验](07-experiments/live/README.md)让收件进程提交后立即退出。Graphile 后备只查收据，请求一次、生效一次，等待期间模型调用为零。该试验使用受控附件适配器，与真实产品入口分开运行。
- [动态提案对照](07-experiments/dynamic/README.md)中，三种执行方式各有 10/24 次产出通过核验。初次两个本地小模型不能证明开放式委托已经可靠。先限制资料和权限，无法核验时保留缺口。
- [不预选文件的对照](07-experiments/product/discovery.md)让 4B 模型自行找资料。后端按授权核验版本和交付，原始四题全部命中，留出组首次 2/4，补齐漏读的版本后 3/4。仍有一次把缺资料误判为需要用户澄清。
- [本机 OAuth 服务](07-experiments/connector/issuer.md)两轮真实颁发、刷新、撤销和重连通过。仍需外部供应商与生产部署验收。

## 架构怎样分工

1. **一处写入。** PostgreSQL 保存权威状态。复用在研 Always-on 目标和批次、已有 Task、Run、Attempt、外部效果及通知。按需增补计划、步骤、依赖和证据四张表。当前进程提交后立刻做，Graphile 只在失联或明确失败时接管。
2. **一处判断能否执行。** 由 Pi 和现有执行器驱动模型与工具。默认确定性调度独立分支，确有独立推理需要再启动隔离子运行。Mastra 以可选提案端口接入。批准版本、实时权限和实际效果分别记录，跨 Run 保留业务动作号。
3. **三端共用一份结果。** AG-UI 映射已授权的运行事件。assistant-ui 在 Web 与 Electron 消费外部状态。Expo 用原生控件，换账号清缓存。新目标变更信号不带正文，收信、重连、聚焦后重新授权读取。
4. **外部能力逐项开放。** CubeSandbox、Open Connector、可选模型和设计系统经适配层接入。未配置服务可运行基础产品。真实节点、授权、刷新互斥、控制权撤销和许可未通过时，对应能力保持关闭。

## 评审与实施入口

| 要回答的问题               | 打开                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 现有系统已经做了什么       | [源码调用链](01-research/rakazo-codebase.md) · [能力清单](01-research/rakazo-capabilities.md) · [复用矩阵](01-research/reuse-matrix.md)                                                                                                   |
| Mira 哪些行为值得借鉴      | [页面与功能](01-research/mira-product-analysis.md) · [十二个旅程](01-research/mira-user-journeys.md) · [差距](01-research/gap-analysis.md)                                                                                                |
| 用户交代目标后发生什么     | [产品定义](02-product/product-definition.md) · [决策规则和伪代码](02-product/assistant-behavior.md) · [用户故事](02-product/user-stories.md) · [验收场景](02-product/acceptance-scenarios.md)                                             |
| 谁持有状态，谁在失败后继续 | [20 个职责和目录](03-architecture/overview.md) · [17 张 Mermaid 图](03-architecture/diagrams.md) · [领域关系](03-architecture/domain-model.md) · [故障恢复](03-architecture/recovery.md)                                                  |
| 怎样接入候选栈             | [项目、版本和授权](04-integrations/versions.md) · [界面和运行时](04-integrations/assistant-ui.md) · [连接器](04-integrations/open-connector.md) · [计算机](04-integrations/cubesandbox.md) · [设计系统](04-integrations/astryx-stylex.md) |
| 哪些可以跨端复用           | [三端矩阵](05-platforms/shared-ui.md) · [Web](05-platforms/web.md) · [Electron](05-platforms/electron.md) · [Mobile](05-platforms/mobile.md)                                                                                              |
| 十条线依赖什么             | [类型](06-contracts/types.ts) · [样本](06-contracts/fixtures.ts) · [数据库](06-contracts/database.md) · [API](06-contracts/api.md) · [事件](06-contracts/events.md) · [错误](06-contracts/errors.md)                                      |
| 有什么实验证据             | [12 组实验](07-experiments/index.md) · [16 项 ADR](08-decisions/index.md) · [验证记录](08-decisions/verification.tsv)                                                                                                                     |
| 可以给谁派哪张卡           | [十人职责](08-planning/team-ownership.md) · [任务目录](08-planning/tasks.md) · [唯一数据源](09-tasks/tasks.json) · [入口与验收](08-planning/file-ownership.md) · [试做估时](09-tasks/calibration.md)                                      |
| 什么时候能看到结果         | [四套日历和总工时](08-planning/daily-schedule.md) · [依赖图](08-planning/dependency-graph.md) · [关键路径](08-planning/critical-path.md) · [里程碑](08-planning/milestones.md) · [合并与替补](08-planning/handoff.md)                     |
| 哪些条件会挡住发布         | [演练和生产差距](11-acceptance/overview.md) · [测试](11-acceptance/test-strategy.md) · [风险](08-planning/risks.md) · [回退](11-acceptance/release-criteria.md) · [18 项产品选择](12-open-decisions/product-decisions.md)                 |

## 十人计划怎样使用

**可以先做哪些卡**见[未交接时的开工表](08-planning/handoff.md)。即使暂时没有一项上游可以抵扣，仍有 97 张增量卡可按内部依赖推进，首个时段 A 至 J 各有一张。交接后运行[只读计算器](09-tasks/ready.py)重算。

先看[在研交付对照](08-planning/tasks.md)。175 份原卡和 3 项增补的所有权仍在原团队。仅在交接确认前置尚未提供时，才考虑相应的 550 张条件拆分卡。已有交付以提交和验收结果抵扣，禁止重复派工。增量 366 张，两者合计 916 张。原有 158 项草案的[逐一去向](08-planning/tasks.md)保留供追溯。

| 容量情形                     | 卡数 | 含子 Agent 复核的工时 | 最早交付   | 风险调整   |
| ---------------------------- | ---: | --------------------: | ---------- | ---------- |
| 在研前置均已签收，仅做增量   |  366 |        349 小时 40 分 | 2027-01-14 | 2027-01-21 |
| 所有上游工作量都由这十人承担 |  916 |        852 小时 35 分 | 2027-02-03 | 2027-02-23 |

以 2026-12-28 上海开工为估算假设，非承诺日期。按依赖、同人、复核与同文件独占排定，普通每天六段加两个观察日，保守每天五段加五个观察日，包含项目自定的停工日。每卡 35 至 45 分钟，另计本人发起的空白上下文子 Agent 复核 15 分钟。初级人员工时为估计，未把脚本运行时间当成人工工时。真实前置、设备或外部审批晚于安排时，相应日期顺延。

## 从仓库根目录复查

安装本工程依赖后，执行 `python3 -B docs/super-agent/11-acceptance/verify.py` 一次检查计划、类型、脚本、实验证据和文档。见[复核记录](11-acceptance/verification.md)及[机器输出](11-acceptance/verified.json)。分项执行可使用以下命令。

```sh
p=docs/super-agent
node "$p/09-tasks/validate-tasks.mjs"
python3 -B "$p/09-tasks/test_plan.py"
node "$p/09-tasks/check-fixtures.mjs"
node "$p/11-acceptance/run.mjs" all
python3 -B "$p/11-acceptance/links.py"
node "$p/11-acceptance/diagrams.mjs"
```

前两条检查真实依赖、时间、人员、文件、需求、入口和生成内容，并故意破坏 35 种条件。其余检查场景样本、里程碑演练、引用和图。演练包含离线复跑及历史证据复核。完整新库、设备及模型实验各有命令和前置。查看[复跑边界](07-experiments/index.md)和[计划维护](09-tasks/validation.md)。

## 采用的工程原则

按 poteto-mode 的领域建模原则分开批准状态与实际效果，按操作幂等原则保留跨运行的业务动作号。行为验证以接收端次数和重新打开的字节为准。把重复验证做成可运行的脚本后，任务、日历和验收图可以一起检查。每次只合并一个可验证的行为，原界面与未启用提供方保持可回退。
