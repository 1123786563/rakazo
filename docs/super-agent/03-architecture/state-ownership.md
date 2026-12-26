# 同一任务由谁决定状态

[第一阶段 A2UI 设计](generative-ui.md)将报告进度、获准来源与普通格式选择投影到唯一的原助手消息。服务器保有授权、任务、问题及答复。卡片无独立业务状态，AG-UI 不执行操作。

前端意图、模型提议和外部回执走三条不同入口。每种业务事实只允许一个领域写入口。PostgreSQL 保存事务状态，对象存储保存字节，真实外部效果以接收方证据为准。未合并的 Always-on 能力下文标为 AO。数据库字段和权限细节按 [实体表](../06-contracts/database.md)、[增量 SQL](../06-contracts/plan.sql) 和 [迁移试验](../05-contracts/database.md) 核对。

| 状态                     | 权威来源                                 | 可写主体                           | 读取者                                   | 持久化位置                                                        | 恢复策略                                                                  |
| ------------------------ | ---------------------------------------- | ---------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Conversation             | Thread、历史代数和参与者                 | 既有聊天服务                       | 被授权的终端与运行                       | Thread、Message                                                   | 按 threadId、代数和 seq 回读，代数变化整体换快照                          |
| Goal 与当前批次          | 委托生命周期及输入收据                   | AO 命令、收件、结算事务            | 目标成员和当前协调者                     | 目标、journal、批次、收件与来源                                   | 由最新 revision、未消费输入和 open 批次重建                               |
| Task                     | 一次委派的执行容器                       | 现有 Task 与 Run 生命周期          | 任务服务、线程和工具                     | Task、TaskCallback                                                | 结合所含 Run 重算显示，回调按目标与已投递结果去重                         |
| TaskPlan、TaskStep、依赖 | 有界且验证过的图                         | 计划提交、领取、回传和验收事务     | 调用者及有权终端                         | agent_plans、agent_steps、agent_step_dependencies、agent_evidence | 取 active 版，对每条边复核前置与来源，不从 UI 历史重放                    |
| Run 与 RunAttempt        | 租约、尝试和终态                         | RunExecutor 和既有结算逻辑         | 当前执行者、恢复器、用户视图             | Run、Attempt 和回合检查点                                         | 先查是否仍持 fence，再续原 Run 或交给接管方                               |
| Agent State              | Bot 配置、版本化授权、冻结输入和可见历史 | Bot 服务、上下文组装器、检查点写者 | 当前尝试读范围内切片                     | Bot、检查点、受限引用                                             | 进程和模型缓存丢失后重新组装。外部工作流的快照不能授予执行权                   |
| Delegation               | 受限步骤和子 Run 绑定                    | 具备本图领取权的协调器             | 子执行者只读自身委派，父级只收结构化证据 | Step.child_run_id 与原子回传记录                                  | 拒绝重复或跨版结果，孤儿不得推动交付                                      |
| Tool State               | 请求与回执分开                           | 工具网关、原动作核对器             | 执行者和脱敏审计者                       | Event、ExternalEffect、AO actions、证据引用                       | 纯读可重试，写入结果未知只查单                                            |
| Approval                 | 已冻结动作和唯一决定                     | 获权用户调用后端批准入口           | 同一授权域的设备、执行者                 | 待答消息、原始 Run、动作版本与收据                                | 先验身份和动作号。并发只能一个成功，旧答复回读新状态                      |
| Connector、凭证          | 原连接绑定、秘密引用与授权代次           | 接入管理、轮换器                   | 使用令牌的受信适配器                     | Connection、既有加密秘密及提供方绑定                              | 锁内重读后刷新，原授权撤销则等待重新绑定                                  |
| Computer、Sandbox        | 资源归属和当前控制权                     | 现有电脑服务与受限适配器           | 获权查看者和唯一输入持有者               | Computer、执行租约、受控供应商实例与临时票                        | 核对原实例和代次，重新观察后才发新输入                                    |
| UI State                 | 窗口、折叠项、当前选中、未发草稿         | 各端本地                           | 该登录和设备                             | 进程内或系统保护的本地存储                                        | 按服务器、账号、空间、目标隔离。退出即断订阅清敏感缓存                    |
| Memory                   | 显式允许的持久事实及修订                 | 记忆服务                           | 同范围运行、原所有者                     | MemoryDocument、MemoryRevision 和现有成员记忆                     | 先按所有者过滤，再检索。撤回后重建索引，旧摘要不能恢复权限                |
| Artifact                 | 可读的不可变版本                         | 工作区文件适配器与附件服务         | 当前授权用户、引用它的运行               | Artifact、对象存储、证据摘要                                      | 每次先鉴权，再判断 ETag。缺对象视为交付失败                               |
| Notification             | 是否已提交、是否确认和是否已读各自独立   | 发件服务、渠道收据和用户读取意图   | 收件用户、审计者                         | 原提醒、AO 发件与渠道回执                                         | 同一收件意图只核对一次实际效果，提醒只定位线程                            |
| Event 与展示             | Thread 内的事件序列、目标的独立可见修订  | 状态写入事务                       | 授权查询、投影器、重连客户端             | Event、AO journal 和目标修订                                      | 提交后发布窄主题空信号。AG-UI 从授权视图产生，assistant-ui 只订阅本地投影 |

## 其他实体怎样落库

生命周期一栏里的动作表达业务行为。现有 String 字段以对应服务类型为准。拟议的限制在合并前须与正式迁移比对。

| 领域与复用模型                   | 标识、关系、字段、索引与生命周期                                                                                                                                                                                                                                        | 幂等、读写权限和保留                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户与组织                       | [User](../../../packages/db/prisma/schema.prisma#L38) 的 id 和邮箱唯一性，组织 [Organization](../../../packages/db/prisma/schema.prisma#L762) 的 id 和 slug 唯一性。[Member](../../../packages/db/prisma/schema.prisma#L1004) 关联 organizationId 与 userId。入组到撤销 | 采用已有认证和组织管理。重复入组按联合唯一约束处理。重入不能继承已撤销授权。沿用现有账号删除策略                                                                       |
| Workspace                        | [Space](../../../packages/db/prisma/schema.prisma#L1021) 与 [SpaceMember](../../../packages/db/prisma/schema.prisma#L1155)。空间和用户定位成员实例，另查组织用户索引。创建、授权、撤销、删除                                                                            | 每次校验原成员 id、组织与角色。文件夹是能力引用，无新增 Workspace 表。退出清缓存，删除按未决动作检查                                                                   |
| Agent                            | [Bot](../../../packages/db/prisma/schema.prisma#L1409) 的 id、spaceId、userId、spawnKey、computerId 和归档时间。空间与 spawnKey 约束重复创建                                                                                                                            | 使用原参与权限。专业角色通常只实例化受限上下文，独立工具或历史边界才启用受管子助手。按原归档清理，不额外复制主助手历史                                                 |
| Delegation                       | [Step](../06-contracts/plan.sql#L16) 的 taskId、revision、stepKey 为主键，childRunId 唯一，对应一个独立 Run。blocked、ready、running、waiting、结算                                                                                                                     | [Delegation 与 ChildResult](../06-contracts/types.ts) 冻结目标、版本、来源和权限代次。对同键异摘要隔离。与计划证据同步保留                                             |
| ToolCall、ToolResult、Approval   | [ExternalEffect](../../../packages/db/prisma/schema.prisma#L2088) 关联 runId、kind、idempotencyKey、status、result。按键与 run/status 检索。纯读不强建效果。动作状态按 AO 合同推进                                                                                      | 需要效果的调用以稳定 actionId 和请求摘要合并，跨 Run 延续。批准只限指定用户和预览，接收方回执独立记录。保留最小核对凭据                                                |
| Computer 与 Sandbox              | [Computer](../../../packages/db/prisma/schema.prisma#L2605) 的 scopeKey、home 及实例状态。[ComputerExecutionLease](../../../packages/db/prisma/schema.prisma#L2753) 按 computerId、botId 以及到期索引。提供方生命周期从创建、可用、暂停、回收至失效                     | 使用者只持短期查看或输入票。跨进程以租约和控制代次保护。同机复用要核对用户、工作区、任务和会话。销毁保留审计及已显式导出的文件。现有 DevSandbox 的开发环境语义保持独立 |
| Connector 与 CredentialReference | [Connection](../../../packages/db/prisma/schema.prisma#L2415) 以 id 关联组织、空间、用户、connectorId、providerRef、secretId 和状态。连接、轮换、失效、撤销。凭证引用为授权值对象                                                                                       | 通过现有连接访问器和加密后端解引用。按连接与绑定版本串行刷新。禁止暴露密钥或将用户密码库对象当通用共享令牌。撤销使引用失效，清远端授权与本地秘密                       |
| Automation                       | [Routine](../../../packages/db/prisma/schema.prisma#L2117) 以 id 关联 spaceId、botId、userId、threadId、crons、timezone、active。[RoutineItem](../../../packages/db/prisma/schema.prisma#L2183) 按例程和决定时间读取。开启、禁用、编辑、到期                            | 表达式和时区仍归例程。持续委托消费已授权的唯一来源和窗口，禁止两个调度器同时创建执行。停用后旧代数窗口失效，收据按已有规则清理                                         |
| Artifact 版本                    | [Artifact](../../../packages/db/prisma/schema.prisma#L2843) 的 id、runId、rootArtifactId、version、hash、storageKey。重复上传按空间、用户和 clientNonce 约束                                                                                                            | 先暂存字节，再绑定版本，重新读回才可交付。只传签名过期或授权下载途径。保留随工作区和撤销策略，孤立对象由存储清理                                                       |

## 冲突示例

若 Web 当前仍显示等待，手机已经拒绝，执行端仍握有审批前的模型工具请求，只有数据库的签收记录有效。服务器拒绝旧批准，终止该外发步骤，保留已验证的内部报告。所有设备收到变更后回读。若外部接收方已经提交，撤权只能阻止后续操作，原动作继续最小化核对，界面明确说明无法撤回的结果。

## 可选企业实例

[企业平台](../05-contracts/enterprise.md)持有外部实例的私有进度。Rakazo 保存实例与动作的绑定和最近一次授权观察，只有本地事务能更新步骤、批准或交付。恢复先查询原实例。停用新绑定时，已有实例按独立权限查单和清理。首版不新增该持久化对象。
