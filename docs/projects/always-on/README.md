# Always-on 持续委托

让服务端记住用户交办的长期工作，只在有来源事件、到期时间、用户答复或设备恢复时启动执行。应用关闭后同一份委托仍能推进，没有新情况时不调用模型。本页是产品的知识入口，只索引材料并标明可用性。

原始材料在 [docs/super-agent/always-on](../../super-agent/always-on/README.md)。总入口与编号约定见[项目知识入口](../README.md)，旧材料与新入口的迁移对照见[迁移说明](handoff.md)。

这个目录同时装着两类内容，读的时候先分清。

- **产品运行知识** 是委托本身怎样工作，包括状态机、事务、权限、交付、预算、实验与放行顺序。对应原始目录根部的各份设计和 `lab`、`results`。
- **工程编排知识** 是怎样把设计拆成任务书、登记到任务池、复核和归集。对应 `08-tasks` 与 `plan`。它的日常入口已经统一到编排命令，见下节。

## 统一编排入口

用 `pnpm orchestrate status --live` 核对本机交付进度，用 `pnpm orchestrate board` 查阅公开任务定义。[项目声明](project.json)记录分支和来源。[主控手册](../../engineering/workflow.md)说明复核、交接与故障恢复。

## 产品目标与承诺边界

- **承诺。** 一份委托绑定原成员关系、私聊和已授权来源。订阅变化或到期检查，未变化保持安静。有变化时在同一事务里记入收件、确定批次、创建短任务和运行并登记恢复责任，提交后由当前进程直接启动。
- **不承诺。** 主机也关机时，能否按时完成取决于已落盘的工作、上游重投或可回读的游标。不承诺外部动作恰好执行一次。接收方已受理却断线时，按渠道能力查单或安全重试，无法证实就列为待核对。
- **等待期间释放资源。** 执行器读取获准材料后由后端以凭据确认进度，结果先存站内，冻结要发送的版本、目的地和预览。用户在任一端答复后，后端重新确认身份、动作、权限、时限与预算，条件变化则停止派发。
- **尚未落地部分。** 设计与隔离原型对应的代码基线记录在原始 [README](../../super-agent/always-on/README.md)。当前产品已有短时执行、记忆、权限、调度和消息基础设施，跨会话的完整委托按[放行顺序](../../super-agent/always-on/rollout.md)逐层开放。

## 关键机制

[mechanisms.md](../../super-agent/always-on/mechanisms.md)把生产设计拆成十二个机制，每个机制有设计、验收与反例。理解任何一个之前先记住下面几条工程底线。它们由实验证明，不是用户可以关闭的偏好。

- 业务状态和恢复责任在同一事务提交。Graphile 只负责失联接管，正常路径由当前进程直接做。
- 零事件零模型调用。在线状态由事件和数据库时钟维持。
- 答复与恢复责任同事务，领取时再次核对授权。报价变化或撤销后的旧批准一律拦截。
- 外部结果未知时只查单不重发。用稳定的业务动作号贯穿重试和换运行。
- 按目标分域的私有访问。只有空间策略不够，必须同时校验成员、私聊和资源。
- 已完成步骤和通知许可由服务端裁决。重要步骤和权限用准确引用回读，词法检索只辅助理解。
- 客户端不轮询。提交后发无内容信号，重连、聚焦和前台恢复时重新授权读取。

十二个机制分别是事件收件箱、事件源、定时与调度、执行器、持久任务状态、记忆与上下文、权限与审批、工具执行、检查点与恢复、发件与交付、成本与预算、可观测性与评估。

## 架构与契约

| 文档                                                                   | 可用性   | 读它解决什么                                                                                           |
| ---------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| [state-machines.md](../../super-agent/always-on/state-machines.md)     | 现行权威 | 委托、收件与执行、外部动作与交付的生命周期，以及变化到结果、离线后跨端批准、提交后失去工作进程三段时序 |
| [database.md](../../super-agent/always-on/database.md)                 | 现行权威 | 现有记录继续负责什么、新增的逻辑记录、从事件到交付的事务、并发与备份协议、访问隐私与迁移回退           |
| [interfaces.md](../../super-agent/always-on/interfaces.md)             | 现行权威 | 面向用户的操作、来源和运行时协议、拒绝并发与权限、三端同步与降级                                       |
| [mechanisms.md](../../super-agent/always-on/mechanisms.md)             | 现行权威 | 十二个机制的逐项设计与验收                                                                             |
| [integration.md](../../super-agent/always-on/integration.md)           | 现行权威 | 与现有运行时和计划草案怎样衔接，短任务与长期委托的对照，旧审批接口要改在哪里，表接入的最小门槛         |
| [sources-runtime.md](../../super-agent/always-on/sources-runtime.md)   | 条件参考 | 常驻目标怎样接入触发器和执行器，现有入口边界与固定时钟实验。源码行号按当前代码重定位                   |
| [sources-trust.md](../../super-agent/always-on/sources-trust.md)       | 条件参考 | 记忆、授权与费用边界的现状调查和离线核验                                                               |
| [sources-delivery.md](../../super-agent/always-on/sources-delivery.md) | 条件参考 | 送达与多端恢复，不同通道回执能证明什么                                                                 |
| [research.md](../../super-agent/always-on/research.md)                 | 条件参考 | 设计所依据的外部机制梳理与真实代码基线                                                                 |

仓库其他位置有几份更早的持续任务提案，放在 [docs/super-agent/architecture](../../super-agent/architecture/always-on.md)。这些文件已自行声明让位于本项目的生产设计，属于**历史快照**，不要拿它们的表结构或协议当现行契约。

## 决策

- [decisions.md](../../super-agent/always-on/decisions.md) 与 [decisions.tsv](../../super-agent/always-on/decisions.tsv) 是产品待决项的唯一清单。编号 P1 到 P12 分成「首次开放前」和「扩大试用前」两组，覆盖委托确认、可自动执行的范围、资料记忆与出域、费用与支付方、打扰时机、审批时限、暂停补做、数据保留、时区、替代设备、未知结果呈现和子助手分工。
- 文中的建议值只用于收敛首次试用范围，尚未写入用户设置或生产配置。未决定的能力保持关闭。确认时记录选项、适用范围、版本与生效时间，再转成服务端权限或展示设置，并补相反行为的测试。
- 超代理另有一套编号形似的待决项，见[超代理项目页](../super-agent/README.md#决策)。跨项目讨论时写清「Always-on P4」这类完整说法。

## 主要风险与红线

- **候选进程退出与接管。** 实验覆盖了多个退出点和整库重启，结论是恢复责任必须与业务状态一起提交，按真实时钟接管时只读取一次、站内只接收一次。
- **审批后进程崩溃。** 分开提交的答复会留下已答复但委托仍待答的状态。答复与恢复责任必须同事务，并在领取时再次核对。
- **外部断连。** 对照组会重复生效，候选设计把重复降为零，但其中一部分只能保留为未知。不能向用户承诺任意渠道恰好执行一次。
- **多目标与私有记录。** 同一事件的多份目标记录都要能恢复，私有范围必须同时校验成员、私聊和资源。
- **模型质量。** 本地小模型在结构化进度题上表现有限，主动提醒误报明显。因此步骤完成与通知许可由服务端裁决，合成样本不能预测个人偏好。
- **检索。** 直接问法可以首位命中，跨语言问法会漏。权限和关键步骤不依赖词法检索。
- **无事件成本。** 模拟长时间空闲时候选设计零次模型请求，基础设施仍有成本，不能宣称完全零成本。

放行红线是越权成功、重复外部生效、旧持有者成功写入和空闲模型调用四项必须为零，详见 [rollout.md](../../super-agent/always-on/rollout.md) 的观测与评估一节。

## 实验与验证证据

全部属于**实验证据**，只在隔离环境运行，没有部署、业务迁移、真实外发或付费模型调用。

| 材料                                                         | 用途                                                                                               |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [protocol.md](../../super-agent/always-on/protocol.md)       | 事先约定的判定规则、工作顺序与复核条件                                                             |
| [experiments.md](../../super-agent/always-on/experiments.md) | 故障与并发、质量实验、校验器负对照和仍未验证项的报告                                               |
| [results](../../super-agent/always-on/results/recovery.json) | 各项实验的原始记录，例如进程退出、整库重启、真实时钟接管、桥接、旅程、交付、预算、推理、检索与回归 |
| [lab/README.md](../../super-agent/always-on/lab/README.md)   | 复现指南，含隔离库 [schema.sql](../../super-agent/always-on/lab/schema.sql) 与离线核对脚本         |

实验通过不自动授予试点资格。正式验收还需要真实入口、真实渠道和逐端证据。

## 验收与放行

- **分阶段放行** 在 [rollout.md](../../super-agent/always-on/rollout.md)。G0 基线与隔离、G1 存储与读取、G2 收件和时钟、G3 执行与进度、G4 权限记忆与预算、G5 等待与三端、G6 可靠交付、G7 联合演练。外发必须通过 G4 和 G5。每层都有放行条件和退回方式。
- **完整旅程** 在同一文件，用十个注入步骤描述从创建委托到停止的全过程必须观察到的事实。
- **部署配置** 在[部署配置手册](../../testing/always-on/DEPLOYMENT.md)。标准部署默认没有开启通用委托的配置入口，试点准入与启用限制写在手册里。
- **验收记录** 在 [Always-on 验收记录](../../testing/always-on/TEST-REPORT.md)。记录针对特定测试基线，通过不自动授予试点资格，复现前核对自己手上的提交。
- **单卡验收标准** 在 [plan/acceptance.md](../../super-agent/always-on/plan/acceptance.md)。它规定一张任务卡需要留下哪些可复验证据，包括正反例、故障对照、真实角色回读和恢复验证。这部分标准长期有效。

## 任务书与派工输入

这一部分全部是**派工输入**。

| 材料                                                                                                                       | 内容与可用性                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [08-tasks/index.md](../../super-agent/always-on/08-tasks/index.md)                                                         | 原任务书的模块索引。按 `backend`、`database`、`sync`、`frontend`、`runtime`、`recovery`、`integration` 与 `extensions` 分目录 |
| `TASK-0001` 到 `TASK-0175` 任务书                                                                                          | 原始任务书，每张含合成场景、限定写入清单和一条实施测试命令                                                                    |
| `extensions/X0176` 起的目录                                                                                                | 已登记进任务池的增补任务书，编号由任务池分配，包含 Always-on 追加卡和已导入的超代理候选卡                                     |
| [plan/specs](../../super-agent/always-on/plan/specs)                                                                       | 基础卡的规格 JSON，是首版任务书的生成来源。已开工或已验收的卡保留原定义，新需求另起新卡                                       |
| [plan/preparations.json](../../super-agent/always-on/plan/preparations.json)                                               | 哪些卡允许在上游接口到齐前预做，以及必须暂缓的接入点                                                                          |
| [plan/addition-example.json](../../super-agent/always-on/plan/addition-example.json)                                       | 增补规格的写法样例，未登记进真实计划                                                                                          |
| [plan/brief.md](../../super-agent/always-on/plan/brief.md)                                                                 | 拆卡方法。按一次状态变化和一个可观察结果切卡，把业务依赖与同文件写入次序放进同一张无环图                                      |
| [plan/schedule.md](../../super-agent/always-on/plan/schedule.md) 与 [plan/ten.md](../../super-agent/always-on/plan/ten.md) | 批次、共享文件写入顺序与逐卡分工。属于排期参考，实际归属与解锁以编排命令为准                                                  |
| [plan/acceptance.md](../../super-agent/always-on/plan/acceptance.md)                                                       | 单卡验收规则与证据要求                                                                                                        |

关于状态与签收，新人最容易误解下面这一点。

- 独立复核通过只解锁后继开发，正式验收仍需要真实 CI。代码合入、阶段放行和产品开关各有独立条件。
- 独立审核必须由与实现者不同的全新上下文完成。卡内助手不能担任该版本的审核人。
- 任务书由规格生成，不在任务书里改状态。退回和失联的卡由原作者重领，换人须明确交接。

## 工程编排实现

`plan` 目录下的脚本是任务池编排的实现事实来源，包含规格编译、任务书发布、台账事务、选卡与等待、工作树交接、证据校验、归集与清理。统一入口把它们收编成上面的四条命令，日常不再直接调用这些脚本。

| 环节           | 实现文件                                                                                                                                                                                                                              | 负责什么                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 定义与编译     | [plan.mjs](../../super-agent/always-on/plan/plan.mjs)                                                                                                                                                                                 | 读取规格，校验依赖闭包、测试白名单、文件独占和同文件先后，追加增补卡                                                                                                                       |
| 发布与登记     | [extensions.mjs](../../super-agent/always-on/plan/extensions.mjs)、[books.mjs](../../super-agent/always-on/plan/books.mjs)、[ledger.mjs](../../super-agent/always-on/plan/ledger.mjs)                                                 | 把增补导出为任务书，在台账事务中登记，按卡和版本防止重复提交                                                                                                                               |
| 选卡与等待     | [take.mjs](../../super-agent/always-on/plan/take.mjs)、[team.mjs](../../super-agent/always-on/plan/team.mjs)、[parallel.mjs](../../super-agent/always-on/plan/parallel.mjs)                                                           | 按返工、可接续、推荐和全队候选排序，每次只交出一张卡，校验预做范围                                                                                                                         |
| 工作树交接     | [checkout.mjs](../../super-agent/always-on/plan/checkout.mjs)、[claim.mjs](../../super-agent/always-on/plan/claim.mjs)                                                                                                                | 从干净基线合成任务分支，复核前置提交可达                                                                                                                                                   |
| 证据与审核     | [evidence.mjs](../../super-agent/always-on/plan/evidence.mjs)、[draft-check.mjs](../../super-agent/always-on/plan/draft-check.mjs)                                                                                                    | 校验改动范围、固定提交与测试套件，生成审核材料                                                                                                                                             |
| 集成与来源重核 | [integrate.mjs](../../super-agent/always-on/plan/integrate.mjs)、[integrated-source.mjs](../../super-agent/always-on/plan/integrated-source.mjs)、[source-revalidation.mjs](../../super-agent/always-on/plan/source-revalidation.mjs) | 单卡归集到集成分支，上游来源变化后重新核定                                                                                                                                                 |
| 演练与测量     | [rehearse.mjs](../../super-agent/always-on/plan/rehearse.mjs)、[measure-pool.mjs](../../super-agent/always-on/plan/measure-pool.mjs)                                                                                                  | 隔离进程演练、并发竞争与吞吐测量                                                                                                                                                           |
| 机制说明       | [plan/README.md](../../super-agent/always-on/plan/README.md)、[plan/sprint.md](../../super-agent/always-on/plan/sprint.md)、[plan/agents/README.md](../../super-agent/always-on/plan/agents/README.md)                                | 规则与状态流转说明。[plan/agents/README.md](../../super-agent/always-on/plan/agents/README.md) 及各身份说明已指向统一编排入口。`plan/README.md` 里仍留有直接调用脚本的命令段，不再照抄执行 |
| 编排实验       | [plan/experiments.md](../../super-agent/always-on/plan/experiments.md)                                                                                                                                                                | 领卡、扩编与验收机制的隔离实验，与产品运行时实验分开                                                                                                                                       |
| 回归检查       | [always-on-plan.test.mjs](../../../scripts/checks/always-on-plan.test.mjs) 等同目录文件                                                                                                                                               | 编排脚本自身的仓库检查，由 `pnpm checks` 运行                                                                                                                                              |

## 交接依赖

- **超代理建在本项目之上。** 长期目标、批次、答复与通知的状态所有权在本项目，超代理的计划、步骤和证据是增量。详见[超代理项目页](../super-agent/README.md#交接依赖)。
- **计费需要本项目的预算数据。** Goal 预算窗口与预占记录会被人民币钱包的预占和结算共用。字段只填美元的旧逻辑是计费改造点之一。
- **任务池跨项目共用。** 已登记增补卡在本项目 `extensions` 目录下，编号连续递增。任何项目新增任务都经统一入口分配编号，不手写台账，不预占号段。
- **共享热点文件。** [schema.prisma](../../../packages/db/prisma/schema.prisma)、运行时装配、[usage.ts](../../../packages/db/src/billing/usage.ts)、线程审批事务与唤醒通道是多项目共写文件。同一文件同时只有一个写入人，以编排系统给出的写权为准。
- **产品运行侧的现行能力** 见仓库的[运行执行](../../run-execution.md)、[定时任务](../../routines.md)、[审批](../../approvals.md)和[记忆](../../memory.md)文档。它们描述现有产品行为，与本项目的设计目标要分开读。

## 迁移提示

原生身份、历史文件和当前命令的对应关系见[迁移说明](handoff.md)。

[工程流程](../../engineering/README.md) · [任务模板](../../engineering/templates/task.json)
