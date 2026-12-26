# 一份委托，一套执行权

[第一阶段 A2UI 设计](generative-ui.md)将报告进度、获准来源与普通格式选择投影到唯一的原助手消息。服务器保有授权、任务、问题及答复。卡片无独立业务状态，AG-UI 不执行操作。

**建议让 Rakazo 拥有一切能改变任务结果的决定。** 用户只与已有主助手沟通。长期状态由在研 Always-on 控制，短期执行由现有 Task、Run、Attempt 承担。只有实际存在多步依赖、独立预算或跨轮核验时，才在批次下建立计划。一个目标可以没有活动 Run，一个会话也可只有普通问答。

[17 张图](diagrams.md) · [数据责任](domain-model.md) · [行为算法](../02-product/assistant-behavior.md) · [接口](../06-contracts/api.md) · [迁移](../06-contracts/database.md) · [风险与选择](../08-decisions/index.md)

## 逻辑职责与部署选择

编号供计划覆盖核对。目标后端集成到 API 与现有 Worker 共享的装配中。两个进程使用同一个可测试的领域模块。除外部提供方和隔离电脑，首版无需另起服务。

| 编号与模块               | 输入 → 输出                         | 拥有者及独立实现判断                                              |
| ------------------------ | ----------------------------------- | ----------------------------------------------------------------- |
| K01 Main Assistant       | 当前私聊与用户指令 → 一个答复或委托 | 复用 Bot、Thread 和消息路由，增加主助手视图。用户无需配置内部角色 |
| K02 Intent Understanding | 文本和允许的来源 → 意图及缺失字段   | 模型提案加代码核对。单独的分类服务在 EXP-04 无收益证据            |
| K03 Goal Management      | 指令与授权 → 目标、期限、最新结果   | AO 既有在研服务，新增计划引用，禁止第二个 Goal Store              |
| K04 Planning             | 完成条件 → 有界候选图               | Pi 提出候选，Rakazo 验证范围与图并提交                            |
| K05 Task Decomposition   | 计划 → 步骤、依赖与执行模式         | 合入规划模块。步骤仅在需要独立执行时关联子 Task                   |
| K06 Orchestration        | 入站事件、就绪集合 → 批次推进       | AO 唤醒驱动，新增 DAG 归并器。单一根批次、并行受控分支            |
| K07 Delegation           | 工作说明与权限交集 → 子结果         | 扩展既有助手转交能力。独立上下文、有限深度和回传信箱              |
| K08 Agent Runtime        | AgentRunRequest → 模型及工具事件    | 复用 Pi 及既有 RunExecutor。企业专业助手独立接入                  |
| K09 Context Management   | 可见材料 → 单步模型上下文           | 扩展 RuntimeContextPolicy，按来源裁剪，避免父会话全量复制         |
| K10 Memory               | 已批准持久知识 → 受限召回           | 沿用既有记忆与 AO 版本过滤，证据和记忆分开                        |
| K11 Tool Registry        | 已连接能力 → 一组可用工具           | 扩展 provider descriptor、技能及 gate。不可绕过权限注册           |
| K12 Connector Runtime    | AuthorizedCall → 读取或回执         | 按需新增 integration provider，独立于业务代码                     |
| K13 Computer Runtime     | 电脑票据 → 输入、视图、文件         | 现有租约加可选提供方。独立执行环境与控制权                        |
| K14 Approval             | 冻结预览 → 可重放决定               | AO 与现有 ask 复用一个决策点，派发前再次核权                      |
| K15 Verification         | 条件、来源、结果 → 逐项判定         | 新增确定性核验，定性分歧可要求第二意见，缺证时不授予成功          |
| K16 Recovery             | 租约、检查点、回执 → 续做或核对     | 原 Run 恢复加 AO 决策，禁止自动重发未知效果                       |
| K17 Artifact Management  | 受检文件 → 可读的版本与摘要         | ArtifactStore 保管字节，新增 Evidence 保存来源关系                |
| K18 Background Execution | 合法唤醒 → 一次即时尝试             | AO 调用原执行器，Graphile 后备，Routine 唯一定时源                |
| K19 Notification         | 当前结果与偏好 → 站内或设备提醒     | 单一 Outbox 加原通知和订阅，送达状态与已读分开                    |
| K20 Observability        | 日志和费用事实 → 追踪、审计与指标   | 沿用 Logging、OTel、AuditEvent、UsageRecord，增加计划关联         |

## 增量文件责任

下列是拟新增或扩展的位置。[任务源](../08-planning/backlog.json)逐个限定可写文件。尚未落地的文件不会作为已实现的依据。

| 目录                                                                                                                   | 责任与入口                                           | 不允许承担                         |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- |
| `packages/contracts/src/super-agent/`                                                                                  | 计划、步骤、证据和可见事件。导入 AO 共享定义         | 重复 Goal 或维护 SDK 类型          |
| `packages/core/src/super-agent/`                                                                                       | 拓扑排序、可见视图、核验、重排和错误分类             | 访问数据库、浏览器或凭据           |
| `packages/db/src/super-agent/` 及 `packages/db/prisma/`                                                                | 增量模型、RLS、计划事务、回传核对                    | 在事务内调用模型或网络             |
| `packages/adapter-kit/src/` 和 `packages/adapters/src/super-agent/`                                                    | 资源票据、运行输入、上下文装配、受控派发、恢复和埋点 | 客户端私有状态                     |
| `packages/adapters/src/providers/computer/cubesandbox/`、`packages/adapters/src/providers/integration/open-connector/` | SDK 和能力翻译                                       | 自行审批、保存第二套任务或重试外发 |
| `apps/api/src/`、`apps/worker/src/`                                                                                    | 组装现有边界、提交后启动和备份注册                   | 各自实现一套协调逻辑               |
| `packages/chat-ui/src/`、`packages/ui-web/src/`、`packages/ui-tokens/`                                                 | 纯投影、共享 Web 卡片与令牌                          | 登录凭据、权限裁决、原生路由       |
| `apps/web/src/`、`apps/desktop/src/`、`apps/mobile/`                                                                   | 页面挂载、平台桥和原生导航                           | 直接访问数据库或云端供应商         |

## 不能由工具替代的决定

同一模型、相同材料和两种执行路径都可能得到正确叙述和错误计算。[Mira 反例](../01-research/mira/verdict.json)说明文件生成后还要重算。工作流可保存已批准的步骤，但[五路对照](../07-experiments/authority/result.json)显示旧批准可能被重放。服务端必须同时掌握独立事实和当前权限。新增消费端只能引用授权快照，不把组件状态、模型工具结果、SSE 或推送当作成功依据。

## 本轮证据怎样改变取舍

[状态所有权](state-ownership.md) 区分聊天、目标、执行、授权、效果与交付六类事实。[步骤迁移](task-state-machine.md) 给出业务阶段到真实枚举的关系。49,152 组组合对照实际迁移函数和图的 13 条非初始化、非终止边。首次试验手工预估 14 条边而失败，已改成直接解析图与实现比对，避免只检查数量。

[早期三路对照](../02-technical-validation/mastra-runtime.md)共用同一提案引擎。[补测 D](../07-experiments/personal-agent/README.md)移除该引擎后也能完成。[ADR-021](../08-decisions/ADR-021.md)确定首版由 Pi 提案和执行，Rakazo 校验、编排和结算。后续企业扩展使用[独立端口](../05-contracts/enterprise.md)，同一套审批与收据贯穿所有路径。

[双分支联调报告](../02-technical-validation/super-agent.md) 记录了模型先提单组，程序按数据域和预算重新分组，真实 Pi 运行子助手，通过工作区文件与已授权的终端交付。模型提出的分组、用户看到的任务和实际占用的资源分别验证。[四人先行](../08-planning/tasks.md) 的放行条件包括两个实体设备上的同版演练。
