# 复用矩阵

证据以[调用链](rakazo-codebase.md)和[补充路径](rakazo-capabilities.md)为准。`AO` 指[在研控制面](../always-on/08-tasks/index.md)，接口存在于设计或分支，不等于主分支已交付。

| 能力         | 现有实现                | 源码证据                                                                                     | 目标需求                 | 差距                   | 处理方式 | 理由                           |
| ------------ | ----------------------- | -------------------------------------------------------------------------------------------- | ------------------------ | ---------------------- | -------- | ------------------------------ |
| 身份与租户   | User、SpaceMember、私聊 | [RLS](../../../packages/db/src/database/row-security.ts#L114)                                | 仅本人和有效成员可操作   | 新表需注册             | 扩展     | 沿用成员实例                   |
| 会话身份     | Thread、Message         | [发送收据](../../../apps/api/src/threads/send-receipt.ts#L33)                                | 统一主助手               | 需要目标锚点           | 扩展     | 不引入第二套历史               |
| 模型连接     | Connection 与模型选择   | [runModelChoice](../../../packages/adapters/src/models/model-selection.ts#L1234)             | 自托管和可换模型         | 模型能力表已可用       | 直接复用 | 禁用旁路密钥                   |
| 执行循环     | Pi、Run、Attempt        | [execute](../../../packages/adapters/src/runs/executor/executor.ts#L101)                     | 工具回合、租约           | 仅需传计划范围         | 直接复用 | 已有取消与恢复                 |
| 候选规划     | 现有模型请求            | [模型回合](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L179)                  | Pi 原生提议              | 受限结构化输出         | 适配     | 避免双运行时                   |
| Goal 与批次  | AO goals、batches       | [DDL](../always-on/lab/schema.sql)                                                           | 生命周期长于会话         | 等在研接口接入         | 适配     | 不新建 Goal                    |
| 计划和依赖   | 曾有四表实验            | [计划控制](../always-on/lab/plan-control.sql)                                                | 多版 DAG、可追溯结果     | 历史、依赖约束缺失     | 新增     | 只引入计划、步骤、边、证据四表 |
| 子助手       | Bot 消息与回复          | [回传](../../../packages/adapters/src/messaging/bot-messages.ts#L752)                        | 最小上下文和结果隔离     | 无计划代和证据合同     | 扩展     | 单一用户出口                   |
| 上下文       | RuntimeContext          | [策略](../../../packages/adapters/src/runtime/context/runtime-context.ts#L192)               | 按步骤装配               | 来源范围和代数         | 扩展     | 减少跨任务泄露                 |
| 记忆         | 私聊和空间文档          | [搜索](../../../packages/adapters/src/memory/memory-query.ts#L63)                            | 精确可见范围             | 结果不应默认写共享记忆 | 扩展     | 避免私有证据变公共             |
| 技能         | 安装与指纹              | [安装](../../../packages/adapters/src/runs/tools/skill-install.ts#L38)                       | 技能发现和选择           | 仍需工具授权           | 直接复用 | 无第二注册表                   |
| 工具         | applyTool 和 gate       | [gate](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L149)                      | 统一批准前置             | 需校验 Goal 授权       | 扩展     | 防止候选绕过                   |
| 审批         | MessageBlock.ask        | [答复](../../../packages/db/src/threads/thread-ask.ts#L622)                                  | 跨设备、不可重放         | AO 增加预览版本        | 适配     | 原 Run 恢复                    |
| 外部效果     | ExternalEffect          | [领取](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L378)                    | 跨 Run 去重              | 现有键含 Run           | 扩展     | 跨轮用 AO actionId             |
| 文件与附件   | ArtifactStore           | [线程附件](../../../packages/adapters/src/storage/thread-artifacts.ts)                       | 可重开并校验             | 缺来源及结论证据       | 扩展     | 不复制对象存储                 |
| 电脑与浏览器 | ComputerRun、Lease      | [电脑提供方](../../../packages/adapters/src/providers/computer)                              | CubeSandbox 可选         | 控制权与文件回收       | 适配     | 复用已有电脑接口               |
| 连接器       | 账号限定与授权          | [scopeConnectorTools](../../../packages/adapters/src/integrations/connector-accounts.ts#L40) | Open Connector           | SDK 重试与租户绑定     | 适配     | 一个执行入口                   |
| 定时任务     | Routine                 | [例程](../../../apps/api/src/routines/routines.ts#L355)                                      | 到时唤醒                 | AO 消费已绑定事件      | 直接复用 | 一个日历来源                   |
| 后台接管     | Graphile、RunStarter    | [作业](../../../packages/adapters/src/runs/wakeups/wakeup.ts#L136)                           | 客户端关闭继续           | AO 备份按键            | 适配     | 不引入持久 workflow            |
| 通知         | 订阅、推送              | [路由](../../../apps/api/src/routes/account.ts#L534)                                         | 消息和目标同步           | 目标窄主题由 AO 提供   | 适配     | 无正文广播                     |
| 事件         | Event、ThreadSnapshot   | [增量读取](../../../packages/db/src/threads/event-stream.ts#L60)                             | AG-UI 编解码             | Message 与工具映射     | 适配     | 协议无写权                     |
| 展现         | MessageView、chat-ui    | [消息](../../../apps/web/src/pages/shell/chat/message-view.tsx#L108)                         | assistant-ui             | 原卡片和历史保留       | 适配     | 外部只读快照                   |
| 跨端         | Web、Electron、Expo     | [手机](../../../apps/mobile/lib/thread/thread-sync.ts#L40)                                   | 原生审批与弱网           | 投影组件和平台桥       | 扩展     | 原生与 Web 分开挂载            |
| 观测和费用   | OTel、UsageRecord       | [遥测](../../../packages/adapters/src/runtime/pi/usage/pi-telemetry-otel.ts#L161)            | 分支成本和效果对账       | 缺计划维度             | 扩展     | 不另收费用                     |
| 完成判定     | 运行结束                | [completeRun](../../../packages/adapters/src/runs/lifecycle/run-complete.ts#L128)            | 证据、成果、投递独立判定 | 文件存在也可能算错     | 新增     | [日期反例](mira/verdict.json)  |

当前没有理由整体替换任一运行时、调度器或聊天记录库。若真实设备或外部环境不满足条件，禁用对应能力，保留由现有实现提供的路径。
