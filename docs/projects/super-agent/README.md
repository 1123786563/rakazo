# Super Agent 委托助手

基于 Rakazo 的 Mira 式跨平台委托助手。用户在同一段私聊里交代一件事，主助手负责理解、澄清、委派和核验，换设备后看到同一个目标、同一份审批和同一版成果。本页是项目的知识入口，只索引材料并标明可用性。

原始材料在 [docs/super-agent](../../super-agent/README.md)。总入口与编号约定见[项目知识入口](../README.md)，旧材料与新入口的迁移对照见[迁移说明](handoff.md)。

这个目录经过三轮迭代，同一编号的目录有新旧两份，文件之间互相链接。新人最容易在这里把首轮方案当成现行方案。本页按可用性分档，先看这张对照。

| 类别     | 内容                                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 现行权威 | `08-decisions` 的 ADR、`11-product-decisions.md`、`03-architecture/system-overview.md`、`05-contracts`、`07-migration`、`10-acceptance`、`08-planning` 的计划输入与 `unified` |
| 条件参考 | `01-research`、`02-product`、`02-technical-validation`、`03-architecture` 其余专题、`04-platforms` 与 `05-platforms`、`04-integrations`、`07-experiments`                     |
| 派工输入 | `08-planning/backlog.json`、`09-tasks/D01` 到 `D10`、`08-planning/unified/mapping.tsv`                                                                                        |
| 历史快照 | `baseline.md`、`architecture`、`06-contracts`、`11-acceptance`、`09-tasks` 根部的首轮数据与脚本、`08-planning/agents/README.md`                                               |

## 统一编排入口

用 `pnpm orchestrate status --live` 核对本机交付进度，用 `pnpm orchestrate board` 查阅公开任务定义。[项目声明](project.json)记录分支和来源。[主控手册](../../engineering/workflow.md)说明复核、交接与故障恢复。

## 产品目标与关键功能

- **单一入口。** 用户只和已有主助手沟通。简短问答沿用现有会话和运行。涉及持续目标时绑定有权限的 Goal 成员。一次收件形成一个批次，一次计划决定一组步骤，只有确实需要独立上下文、权限或预算的步骤才获得自己的任务与运行。
- **执行栈。** Pi 负责模型提案和工具回合，Rakazo 负责任务拆解、并行、授权、恢复和交付。首版不安装 Mastra，企业 Agent 与工作流通过两个中性接口预留，按组织另行启用。见 [ADR-021](../../super-agent/08-decisions/ADR-021.md)。
- **生成式界面。** 第一阶段加入受限 A2UI。报告进度、已核对来源和格式选择投影到唯一的原助手消息，服务端决定事实与权限，移动端渲染原生组件。敏感操作留在受信任的审批和接管界面。见 [ADR-022](../../super-agent/08-decisions/ADR-022.md) 和[生成式界面设计](../../super-agent/03-architecture/generative-ui.md)。
- **三端共用一份结果。** AG-UI 只承载已授权的运行投影。Web 与 Electron 用 assistant-ui 消费外部状态，Expo 用原生控件。新目标变更信号不带正文，收信、重连、聚焦后重新授权读取。
- **事实与送达分开验收。** 结果可打开、引用完整、事实正确分别验证。批准状态与实际效果分开，跨运行保留稳定的业务动作号。无法确认外部结果时禁止自动重做。
- **外部能力逐项开放。** 电脑沙箱、连接器、可选模型和设计系统经适配层接入。未配置时基础产品照常运行。真实节点、授权、许可未通过时对应能力保持关闭。

## 架构与契约

| 文档                                                                                                                                                                                                                 | 可用性   | 读它解决什么                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [system-overview.md](../../super-agent/03-architecture/system-overview.md)                                                                                                                                           | 现行权威 | 一条委托怎样跨三端执行，已选架构，图与实现的对照                                                                                         |
| [state-ownership.md](../../super-agent/03-architecture/state-ownership.md)                                                                                                                                           | 现行权威 | 哪个事务拥有计划、运行、审批、效果和交付                                                                                                 |
| [diagrams.md](../../super-agent/03-architecture/diagrams.md)                                                                                                                                                         | 现行权威 | 正式图集，上下文、容器、组件、实体关系与各生命周期                                                                                       |
| [domain-model.md](../../super-agent/03-architecture/domain-model.md)、[task-state-machine.md](../../super-agent/03-architecture/task-state-machine.md)、[recovery.md](../../super-agent/03-architecture/recovery.md) | 条件参考 | 领域关系、任务状态机与故障恢复。部分链接指向首轮契约，冲突时以 `05-contracts` 为准                                                       |
| [agent-runtime.md](../../super-agent/03-architecture/agent-runtime.md)、[planning.md](../../super-agent/03-architecture/planning.md)、[delegation.md](../../super-agent/03-architecture/delegation.md)               | 条件参考 | Pi 提案、有界分组与子运行分工。涉及企业 SDK 的表述按 ADR-021 更新                                                                        |
| [05-contracts](../../super-agent/05-contracts/interfaces.md)                                                                                                                                                         | 现行权威 | 接口、API、事件、数据库与企业接口。目录内含类型、[Prisma 片段](../../super-agent/05-contracts/plan.prisma)、替身与校验脚本，可以独立测试 |
| [04-platforms/README.md](../../super-agent/04-platforms/README.md)                                                                                                                                                   | 现行权威 | 三端实现分工、页面路由、共享组件与设计令牌                                                                                               |
| [05-platforms/shared-ui.md](../../super-agent/05-platforms/shared-ui.md)                                                                                                                                             | 条件参考 | 三端能力矩阵与降级方式。选型说明以 ADR 为准                                                                                              |
| [07-migration/migration-plan.md](../../super-agent/07-migration/migration-plan.md) 与 [rollback-plan.md](../../super-agent/07-migration/rollback-plan.md)                                                            | 现行权威 | 分阶段切换的入口条件与退出证据，发生事故时的回退顺序                                                                                     |
| [07-migration/target-structure.md](../../super-agent/07-migration/target-structure.md)                                                                                                                               | 条件参考 | 增量文件与依赖方向的目标目录                                                                                                             |
| [02-product](../../super-agent/02-product/product-definition.md)                                                                                                                                                     | 条件参考 | 产品定义、助手行为规则、用户故事与验收场景                                                                                               |
| [01-research](../../super-agent/01-research/rakazo-architecture.md)                                                                                                                                                  | 条件参考 | 现有系统调用链、功能清单、资产复用矩阵与 Mira 三端对照                                                                                   |
| [02-technical-validation](../../super-agent/02-technical-validation/experiment-results.md)                                                                                                                           | 条件参考 | 各项技术验证结论、依赖版本与许可补丁                                                                                                     |
| [04-integrations](../../super-agent/04-integrations/versions.md)                                                                                                                                                     | 条件参考 | 首轮对各候选依赖的身份、许可、运行位置与维护信号的核验快照。发布前必须重新验证。关于企业运行时的结论已被 ADR-021 更新                    |

长期委托的执行语义不在本目录。它以 [Always-on 生产设计](../../super-agent/always-on/README.md)为准，包括状态机、数据库边界和实测结果。

## 决策

- **技术决策** 在 [ADR 索引](../../super-agent/08-decisions/index.md)。ADR-001 至 ADR-022 记录长期状态归属、计划放批次内、窄主题通知、动作身份与授权分开、后备作业只负责接管等已采用边界。读旧 ADR 时注意两处更新。ADR-003 关于限制 Mastra 执行权的首版选型已由 ADR-021 更新。ADR-019 中的规划引擎默认值同样由 ADR-021 更新。
- **产品决策** 在 [11-product-decisions.md](../../super-agent/11-product-decisions.md)。P01 至 P18 按里程碑标出最迟需要答案的位置。P15 已确认为 Pi 与 Rakazo 原生编排。其余各项仍是试点建议，未决事项只阻塞对应能力的真实开放。
- **选项明细** 在 [12-open-decisions/product-decisions.md](../../super-agent/12-open-decisions/product-decisions.md)。它保留首轮的完整选项、体验、工程成本与阻塞范围。文中的里程碑编号属于首轮设计，派发映射以 `11-product-decisions.md` 为准。
- 技术底线不随产品偏好变化。签名、隔离、撤权、单写、未知效果核对和证据校验由代码保证。Always-on 另有一套形似的待决项，见 [Always-on 决策](../../super-agent/always-on/decisions.md)。

## 主要风险与红线

完整风险表在 [08-planning/risks.md](../../super-agent/08-planning/risks.md)，每项都有责任人、独立可做的事和恢复条件。

- **首条交付链缺真实设备证据。** 只有同主机的独立会话、组件或模拟器时，不能证明另一台实体设备能登录、审批并取件。此时只做先行验证，不扩大实施。
- **在研交接漂移。** 上游改了接口、同包测试位置或唯一键时，按卡核实合并与签收，缺约束时拒绝落库。
- **模型提案质量。** 开放式规划在本地小模型上不可靠。分派、依赖、去重、事实计算和预算交给代码控制，复杂计划先做影子记录。
- **数据升级。** 迁移生成器丢约束或旧清理入口触发外键失败会阻断发布。父记录清理必须先兼容新外键，见 [ADR-018](../../super-agent/08-decisions/ADR-018.md)。
- **沙箱与连接器。** KVM、网关、镜像、网络证据缺失，或真实账号与令牌范围不明确时，对应能力不暴露。
- **界面与宿主。** 插件漏装、宿主字号被改、原生端导入 DOM 都会破坏旧对话入口。实测发现官方桥在交错消息中挂错位置，必须用精确归属验证。
- **A2UI 回退。** 错版本、未协商、丢帧或能力关闭时必须保留原消息和原问题。伪审批和接管事件不得产生业务写入。

放行纪律是未签收的电脑与外部服务保持关闭，界面只在允许时呈现，未决事项不显示为完成。

## 实验与验证证据

[07-experiments](../../super-agent/07-experiments/index.md) 是**实验证据**。索引页记录首轮十二组原型与反例，之后新增的实验各有独立目录。所有实验只用合成数据、公开包和本地资源。PASS 表示列出的正例和反例得到预期结果，任何一项都不能单独批准上线。

| 实验                                                                                                                                                                                                                   | 对方案的影响                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [pi-first](../../super-agent/07-experiments/pi-first/README.md)                                                                                                                                                        | 禁载企业 SDK 并补读，支撑 ADR-021                               |
| [personal-agent](../../super-agent/07-experiments/personal-agent/README.md)                                                                                                                                            | 同模型下两种运行时的提案逐字相同，据此选择不依赖企业 SDK 的方案 |
| [handoff](../../super-agent/07-experiments/handoff/README.md) 及其 [partition](../../super-agent/07-experiments/handoff/partition/README.md) 与 [api-restart](../../super-agent/07-experiments/handoff/api-restart.md) | 真实模型主链、语义选择与分组拆开、汇合进程退出后只提交一份结果  |
| [live](../../super-agent/07-experiments/live/README.md)                                                                                                                                                                | 后备恢复只查原收据，等待期间模型调用为零                        |
| [product](../../super-agent/07-experiments/product/delivery.md)                                                                                                                                                        | 真实产品入口的重复提交幂等与并发答复冲突                        |
| [dynamic](../../super-agent/07-experiments/dynamic/README.md)                                                                                                                                                          | 三种执行方式的动态提案对照                                      |
| [patch](../../super-agent/07-experiments/patch/README.md)                                                                                                                                                              | 样式在双主题下的偏差与原生环境挂载边界                          |
| [a2ui](../../super-agent/07-experiments/a2ui/README.md)                                                                                                                                                                | 受限 A2UI 原型与反例                                            |
| [agents](../../super-agent/07-experiments/agents/README.md)                                                                                                                                                            | 历史上的双容器并发试验                                          |
| [surfaces](../../super-agent/07-experiments/surfaces/commission.html)                                                                                                                                                  | 可本地打开的离线三端草图，只用合成资料                          |

各轮实验所用模型、合成材料、协议替身和平台各不相同。不能把分开的实验拼成一项未执行的产品验收。

## 验收与放行

| 文档                                                                         | 用途                                                                               |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [release-checklist.md](../../super-agent/10-acceptance/release-checklist.md) | 现行放行判断。进入试点前、四人试点转多线开发前、MVP 候选、完整版本和 A2UI 各有清单 |
| [pilot.md](../../super-agent/10-acceptance/pilot.md)                         | 双设备试点回执怎样交给技术负责人。配套的校验器是辅助工具，不能代替对设备实物的见证 |
| [scenarios.md](../../super-agent/10-acceptance/scenarios.md)                 | 正式候选的验收场景                                                                 |
| [design-review.md](../../super-agent/10-acceptance/design-review.md)         | 架构阶段逐项验收状态，区分已交付、部分与未观察                                     |
| [integration-tests.md](../../super-agent/10-acceptance/integration-tests.md) | 分层联调操作，哪些需要真实模型、数据库与设备                                       |
| [agent-evaluation.md](../../super-agent/10-acceptance/agent-evaluation.md)   | 模型指标与评估方法                                                                 |
| [verification.md](../../super-agent/10-acceptance/verification.md)           | 常规规划校验与历史研究基线全套验收的区别                                           |

试点的放行顺序是固定的。先核真实重启记录 [TASK-3025](../../super-agent/09-tasks/D02/TASK-3025.md)，再分别核双设备批准与拒绝的回执 [TASK-3014](../../super-agent/09-tasks/D04/TASK-3014.md) 和 [TASK-3015](../../super-agent/09-tasks/D05/TASK-3015.md)，最后由 [TASK-3016](../../super-agent/09-tasks/D03/TASK-3016.md) 确认两条记录属于同一候选构建。无凭据时不能用本地审核解锁后继。

## 任务书与计划输入

这一部分全部是**派工输入**，描述未来开发工作。

| 材料                                                                                                                                 | 内容与可用性                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [08-planning/backlog.json](../../super-agent/08-planning/backlog.json)                                                               | 任务与排期的唯一来源。每个任务带责任人、读写范围、样本、命令、交付物、独立审核和验收条件。其余表格和工作簿都是派生视图                                                                     |
| [09-tasks/README.md](../../super-agent/09-tasks/README.md) 与 `D01` 到 `D10` 目录                                                    | 按 `TASK-xxxx` 查任务书。分组是预算归属，不代表执行顺序。[TASK-1804](../../super-agent/09-tasks/D09/TASK-1804.md) 和 [TASK-1908](../../super-agent/09-tasks/D10/TASK-1908.md) 各分两段送验 |
| [08-planning/tasks.md](../../super-agent/08-planning/tasks.md)                                                                       | 任务清单与在研交付对照                                                                                                                                                                     |
| [08-planning/a2ui.md](../../super-agent/08-planning/a2ui.md)                                                                         | 第一阶段 A2UI 专表，与主计划由同一份数据生成                                                                                                                                               |
| [08-planning/unified/README.md](../../super-agent/08-planning/unified/README.md)                                                     | 增量怎样接入现有任务池，批次进入条件，隔离回放怎样解释                                                                                                                                     |
| [mapping.tsv](../../super-agent/08-planning/unified/mapping.tsv)                                                                     | 全量映射与合并图。`MERGE` 行把多份上游分片并回一张原卡，`MIGRATE` 行把增量来源转成候选                                                                                                     |
| [dependencies.tsv](../../super-agent/08-planning/unified/dependencies.tsv)                                                           | 逐边依据与约简后的替代路径                                                                                                                                                                 |
| [evidence.json](../../super-agent/08-planning/unified/evidence.json)                                                                 | 隔离回放归档，时间只对应所列快照                                                                                                                                                           |
| [08-planning/handoff.md](../../super-agent/08-planning/handoff.md)                                                                   | 接入先决条件、启动前核对清单、逐卡集成条件、分批发布顺序与失败回滚                                                                                                                         |
| [08-planning/coverage.md](../../super-agent/08-planning/coverage.md) 与 [milestones.md](../../super-agent/08-planning/milestones.md) | 需求到行为验收的覆盖关系与里程碑定义                                                                                                                                                       |
| [08-planning/agents/handoff.mjs](../../super-agent/08-planning/agents/handoff.mjs)                                                   | 只读交接检查脚本，输出等待、就绪或证据不匹配等结论。只说明交接证据是否匹配，不授予领取权                                                                                                   |

读这些材料时注意下面几点。

- **候选编号不能直接用。** 映射表里的 `X` 号是演练编号。部分已正式登记，登记号可能与演练号不同。通过[登记映射](registrations.json)核对来源和测试路径。其余候选没有预占编号，正式接入时由任务池重新分配并重写后继。
- **映射文件是快照。** `unified/README.md` 和 `handoff.md` 里关于签收数量、是否已派工的描述对应各自的复核日期，不要当作当前状态。当前状态查编排命令。
- **三条写入路径曾受限。** `pnpm-lock.yaml`、`infra/sandboxes/cubesandbox/template.Dockerfile` 和 `apps/mobile/app/(settings)/integrations.tsx` 在当时不被原生规则支持，相关候选暂缓导入。是否已放开以当前原生编译器校验为准。
- **预算不是排期承诺。** 日历、工时与相对工作日都是估算假设，不含真实设备、外部审批和返工等待。
- **文件存在不等于行为已交付。** 增量会触及已有路径，发布前逐卡比对当前入口、已验收行为和缺失反例。

排期视图属于**条件参考**，包括 [daily-schedule.md](../../super-agent/08-planning/daily-schedule.md)、[workload.md](../../super-agent/08-planning/workload.md)、[critical-path.md](../../super-agent/08-planning/critical-path.md)、[calibration.md](../../super-agent/08-planning/calibration.md) 与 [dependency-graph.md](../../super-agent/08-planning/dependency-graph.md)。`daily` 下的 `full-` 三个文件已停用，只剩指向增量日历的说明。

## 历史材料

以下是**历史快照**，只用于追溯。

| 材料                                                                           | 说明                                                                   |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [baseline.md](../../super-agent/baseline.md)                                   | 首轮交接快照，文首自述停止派发                                         |
| [architecture](../../super-agent/architecture/always-on.md)                    | 更早的持续任务提案，已声明以 Always-on 生产设计为准                    |
| [06-contracts](../../super-agent/06-contracts/api.md)                          | 首轮十条线契约。仍被部分专题页交叉引用，契约以 `05-contracts` 覆盖为准 |
| [11-acceptance](../../super-agent/11-acceptance/overview.md)                   | 首轮验收方案与当时的检查记录                                           |
| [03-architecture/overview.md](../../super-agent/03-architecture/overview.md)   | 首轮职责总览，链接指向首轮契约。现行总览用 `system-overview.md`        |
| [09-tasks/tasks.json](../../super-agent/09-tasks/tasks.json) 及根部脚本        | 首轮 A 到 J 计划的原始数据、校验与重放工具                             |
| [08-planning/agents/README.md](../../super-agent/08-planning/agents/README.md) | 旧的角色分工与审核发起说明，含特定工具与人员安排。流程已由统一编排接管 |

## 交接依赖

- **上游是 Always-on。** 长期目标、批次、通知和状态所有权在 [Always-on](../always-on/README.md)。本项目增量接在其任务池之上，共用规格编译、台账、证据校验和集成分支。上游原卡的正式交接与签收是扩展批次的前提。
- **批次顺序。** 首批是试点根任务 [TASK-3001](../../super-agent/09-tasks/D04/TASK-3001.md)、[TASK-3003](../../super-agent/09-tasks/D05/TASK-3003.md)、[TASK-3004](../../super-agent/09-tasks/D02/TASK-3004.md) 加上只写新文件的私有准备模块。随后是试点后继和试点凭据，都不能接线正式产品。其余增量等上游正式交接和试点签收。
- **与计费的关系。** 本项目不直接依赖人民币计费。费用上限、付款方和到限行为由超代理 P09 决定，并通过 Always-on 的预算机制执行。本项目与 Always-on 共用集成分支，计费使用独立分支，三者共用数据库迁移序列。
- **共享热点文件。** [schema.prisma](../../../packages/db/prisma/schema.prisma)、`apps/api` 装配、`packages/adapters` 与 `packages/contracts` 的公共出口、锁文件和移动端设置页是多项目共写文件。切换基线时按目标提交已有的依赖重新生成锁文件，不能用旧版直接覆盖。写权以编排系统为准。
- **产品运行侧。** 现有三端行为的验收见[跨端验收计划](../../testing/cross-platform/TEST-PLAN.md)。它描述当前产品，不代表本项目设计已落地。

## 迁移提示

原生身份、历史文件和当前命令的对应关系见[迁移说明](handoff.md)。

[工程流程](../../engineering/README.md) · [任务模板](../../engineering/templates/task.json)
