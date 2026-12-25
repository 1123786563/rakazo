# 数据库增量与持久化契约

**采用 AO 的十一类长期记录和四张计划增量表。** 现有表见 [schema.prisma](../../../packages/db/prisma/schema.prisma)，AO 见[在研设计](../always-on/database.md)和[实验 DDL](../always-on/lab/schema.sql)。本轮 [plan.sql](plan.sql) 已在两次 PostgreSQL 临时库运行。物理列采用实验的 snake_case。正式 PR 把它们映射到 Prisma 字段，不把 ao 实验命名空间、简化父表或读取角色搬进产品。

## 表与业务实体

R 表示登录成员经服务端逐次核权读取，W 表示唯一写入方。P 指本人、原成员关系、原私聊锚点和当前服务器空间全部匹配，S 指已有空间策略，X 指仅可信后端，客户端只看脱敏投影。保留类别见下节。ID 为既有字符串主键或服务端分配的不透明标识，反例中的短名仅供夹具。

| 实体与归属                    | 标识、关键字段、关联与约束                                                                                                                   | 生命周期、幂等                                                                                                                                   | R / W 与保留                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| User、Workspace / 身份        | User.id → SpaceMember.id → Space.id。Space 归属组织。授权记录绑定 membershipId，不只绑定 userId                                              | 加入、退出、再加入。新成员实例不继承旧私有目标                                                                                                   | S / auth 与成员服务，T0              |
| 工作目录 / 电脑               | Computer.id、受控目录句柄、home 版本、ComputerRun、ComputerExecutionLease。空间与文件目录不是同一实体                                        | 分配、接管、释放。票据限租约与控制代数                                                                                                           | P 或 S / computer，T3                |
| Conversation / 聊天           | Thread.id、spaceId、memberUserId、memberBotId、historyCompactionGeneration，锚定多条 Goal                                                    | 创建、使用、清除。沿用现有私聊解析，清除后旧代历史失效                                                                                           | P 或 S / threads，T1                 |
| Message / 聊天                | Message.id、threadId、seq、clientNonce、blocks、runId。存在 nonce 时同线程唯一                                                               | 发送、追加、编辑或删除，重复提交返回原收据                                                                                                       | P 或 S / threads，T1                 |
| Agent / 助手                  | Bot.id、成员关系、可用工具与模型配置。子助手以描述和实际 childRunId 标识，不强制新增 Bot                                                     | 可用、禁用、归档。按策略和配置版本装配，禁用后不得新派发                                                                                         | S / bot 服务，T0                     |
| Goal / AO                     | goals.id、space、owner、membership、bot、thread、creation_key、creation_hash、revision、generation、grant_epoch、phase                       | (space,owner,creation_key) 唯一。同意图重放，异载冲突。idle 至 stopped。修订用 bigint CAS                                                        | P / AO 命令事务，T2                  |
| Source、Timer / AO            | (goal,source)，epoch、cursor_version、binding_ref。routine_id 唯一。timer 引用同一来源并保存时间与版本                                       | 绑定、换绑、停用。一个周期一个权威时间源，版本改变旧回调失效                                                                                     | P 投影 / AO 触发器，T2               |
| Inbox / AO                    | (goal,source,epoch,eventKey)，目标内 seq、载荷摘要、batch_id、处置和游标                                                                     | 已接收、绑定、消费或隔离。缺口保留，重复键异载不覆盖                                                                                             | X / 来源接入，T2                     |
| Batch / AO                    | (goal,batch_id)，generation、run_id、state。run_id 唯一，部分唯一索引限制每目标一个 open                                                     | open → closed 或 aborted，重领不新开批                                                                                                           | P 摘要 / AO 协调事务，T2             |
| Task / 工作                   | 既有 Task.id、空间、Bot、源消息、状态，与 Run 关联                                                                                           | 依据现有任务创建和结算，根工作按批绑定一次。无独立执行权不另建 Task                                                                              | P 或 S / 现有任务服务，T1            |
| Plan / 规划                   | agent_plans(task_id,revision)，FK 指向同一 goal 与 batch、generation、version、criteria_ref、phase。每目标最多一个 active                    | draft → active → verified、partial、failed、cancelled 或 superseded。锁根记录再递增修订，原图保留                                                | P / plan 事务，T2                    |
| Step / 协调                   | agent_steps(task_id,revision,step_key)，mode、state、objective_ref、source_digest、child_run_id 唯一可空、attempt_no                         | blocked → ready → running → 等待或结算。条件更新匹配原状态与执行权，重试追加尝试                                                                 | P 摘要 / 协调器，T2                  |
| TaskDependency / 协调         | agent_step_dependencies(task_id,revision,step_key,requires_key)。两条复合 FK 指向同版步骤，禁止自环                                          | 与计划同事务创建且不可变。多节点环在写前拒绝，反向索引唤醒下游                                                                                   | P / plan 事务，T2                    |
| Run / 执行                    | 既有 Run.id、taskId、sourceMessage、clientNonce、status、lease。Space 与 nonce 约束见[模型](../../../packages/db/prisma/schema.prisma#L1795) | queued、leased、running、waiting_input、waiting_takeover 和本轮终态。去重沿用现行派发                                                            | P 或 S / RunExecutor，T1             |
| Attempt / 执行                | Attempt.id、runId、worker 与租约相关记录。实际 fence 取运行认领值                                                                            | 每次认领单独登记。旧 fence 禁止改进度与费用                                                                                                      | X / executor，T2                     |
| ToolCall 与 ToolResult / 工具 | 保留既有工具执行号、工具名、输入摘要与结果引用。纯读以 Step 和证据追踪。写入关联 ExternalEffect 与 AO actions                                | requested → gated → resolved、failed 或 uncertain。工具 ID 限 Run，跨 Run 不可仅凭 ToolCallId 去重                                               | P 脱敏 / gate 与执行器，T2           |
| Approval / AO 与 ask          | actions(goal,action_id)，原 Run 和 wait_message_id、冻结 request_hash、连接版本、grant_epoch、有效期与答复版本；批准版本按在研契约定位       | pending → approved、denied、expired 或 invalidated。原答复写 journal，后续效果可进入 sending、uncertain、confirmed 或 failed。撤权后仍保留原事实 | P / 原运行答复事务，T2               |
| Event / 同步                  | Event.id、threadId + seq、type、payload，与 AO journal(goal,command_key) 和 revision 分开                                                    | 线程追加，命令收据不可覆盖。投影视图按事件号、身份和版本消重                                                                                     | P 或 S / 事件服务，T1；journal 走 T2 |
| Checkpoint / 恢复             | 既有 RunTurnCheckpoint 与 AO checkpoints(goal,version)、generation、batch、step_key、schema_version、progress                                | 原回合克服模型中断，目标检查点只存引用。AO 唯一步骤键编码 batch、计划代、逻辑步和进度序号，避免跨批冲突                                          | X / 受 fence 保护的保存事务，T3      |
| Memory / 记忆                 | MemoryDocument、MemberMemoryDocument、版本和有效期。跨任务写需单独授权，记忆 ID 与证据 ID 不通用                                             | 提议、确认、修订、过期和删除。按文档版本和权限过滤                                                                                               | S 或 P / memory，T0                  |
| Evidence / 核验               | agent_evidence(task_id,revision,step_key,evidence_key)、source_ref、result_ref、digest、observed_at、verdict。摘要为 64 位十六进制文本       | candidate → verified 或 rejected。同键同摘要重放，异摘要冲突。更正用新引用                                                                       | P 限定来源 / verifier，T2            |
| Artifact / 交付               | Artifact.id、storageKey、类型、名称和所有权。结果版本引用不可变对象和摘要                                                                    | 暂存、回读、发布、撤销、回收。相同内容重复提交由版本收据去重，不跨租户共享访问地址                                                               | P 或 S / 文件服务，T1                |
| Notification / AO             | outbox(goal,delivery_key,recipient_key,channel)、resultVersion 编入业务键，generation、grant_epoch、payload_hash、receipt_ref、lease_until   | pending、deferred、sending、accepted、confirmed、uncertain、failed、cancelled。发件记录与本人已读水位独立，静默策略不发件                        | P 摘要 / 单一发送者，T2              |
| 预算 / AO                     | budget_windows(goal,starts_at)，reservations.callId、单位、held、spent、unknown。对应 UsageRecord                                            | 预留、实际结算、明确未调时释放。未知占用不跨窗口消失                                                                                             | P 汇总 / 计量服务，T2                |

## 生命周期与删除

- T0 沿用原模块身份、记忆及成员保留策略。权限刚失效就停止访问并清缓存，删除流程按原模块执行。
- T1 沿用空间历史和文件保留策略，不能因目标存在无限延长历史。引用被删除返回不可用，不能悄悄用另一个版本代替。
- T2 建议按空间可配置的最短必要期限。研究默认终结后 30 天删业务正文，标识、摘要和去重墓碑保留到重投、查单及申诉窗口最长者，试点建议 90 天。未决效果先隔离，不能为清表伪造结论。合规与用户删除策略优先，清除关联索引、对象与缓存。
- T3 短期执行材料。临时票据失效即撤销，成功后清理暂存，测试默认 24 小时回收孤儿。仅保留恢复所需的最后可信检查点及未结算引用。这些是建议参数，未修改仓库默认值。

## 事务约束和版本升级

1. 先合入 AO 协议并核对真实列名。执行 [PG 对照](../07-experiments/postgres/README.md)。迁移在 `packages/db/prisma/migrations/` 新建目录，生成模型同步 [RLS 注册](../../../packages/db/src/database/row-security.ts#L114)。先创建计划与步骤，再加边与证据。默认未启用，旧版本看不到也无需写入。
2. 生产写入按成员、目标、批次、计划、步骤、动作的固定顺序锁定。对 Task 所在空间和 batch.run_id 所属 taskId、childRun 所属空间和来源，做同一事务内的关联校验。增量 SQL 只演示最小外键，无法代替这些跨表条件。服务角色写路径也要测试跨租户拒绝。
3. 已有普通聊天不回填长期目标。试点只转换明确选择的未开始工作，保留旧 ID 映射与原 nonce。按空间分批验证主键、可见性、唯一 open、孤立边、跨代结果和收件数。禁止复制触发器或双投递。
4. 灰度先只读，再开放单轮、委派、只读 provider 和写入。每阶段可以关闭新增入口，保留 AO 继续处理授权、未决回执和导出。遇到双发先禁写再核对，不能把旧版本重跑当作回滚。
5. 回退时保留加法表及历史，已有批次用兼容执行器排空。旧二进制必须能与新结构共存。若以后删除对象，单独迁移且首行 `-- deferred`，列先允许空或具默认值。新增兼容代码按仓库 `compat-shim(after vX.Y.Z)` 命名。
