# AG-UI 只传输本次可见的运行事件

**第一阶段增补**　卡片路径遵循 [ADR-022](../08-decisions/ADR-022.md) 与 [PoC-09](../07-experiments/a2ui/README.md)。普通文字和工具流保留原有守卫。受控活动先按消息身份匹配，禁止直接依赖相邻顺序。

主助手的读者可能在另一端打开同一件事。服务端先按成员和目标生成可见状态，再选择是否发送流式片段。设备错过片段时，重新读取已提交的授权快照。批准、停止和恢复一律使用 Rakazo 命令。

## 核验范围

2026 年 12 月 24 日在 `16b0fdafb452cc99d1d1a88a6212f21c837873c0` 核验 [`@ag-ui/core`](https://registry.npmjs.org/@ag-ui/core/1.0.7)、[`@ag-ui/encoder`](https://registry.npmjs.org/@ag-ui/encoder/1.0.7)、[`@ag-ui/client`](https://registry.npmjs.org/@ag-ui/client/1.0.7)，均为 1.0.7，MIT。三者的 Zod 同级依赖均接受 `^3.25.18 || ^4.0.0`。详见[发布记录](../07-experiments/bridge/registry-checked.json)、[协议事件](https://docs.ag-ui.com/concepts/events)、[编码器](https://docs.ag-ui.com/sdk/js/encoder)和[源码](https://github.com/ag-ui-protocol/ag-ui)。

[实测](../07-experiments/EXP-03.md)接入 `EventSchema`、`EventEncoder.encode` 和 `HttpAgent.runAgent`。采用 `text/event-stream`，注入的 fetch 返回分片响应。SDK 读出的 `messages` 与 `onEvent` 交给[呈现层](assistant-ui.md)。没有引入生产 REST 路由或配置额外代理。

## 事件表

左侧为 [Rakazo 运行时事件](../../../packages/adapter-kit/src/agent-runtime.ts#L429)与服务端事实。右侧是映射建议，最后一列标出已运行的部分。`RUN_FINISHED` 结束一段协议流，长期 Goal 仍可继续。

| 来源                                                      | AG-UI 1.0.7 字段                                                                                                     | 消费条件                                                      | 证据                             |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------- |
| 已授权的运行                                              | `RUN_STARTED {threadId, runId}`                                                                                      | 绑定单次交互。旧连接迟到时核对当前订阅代数                    | 已编码解码                       |
| `turn`、`text`                                            | `TEXT_MESSAGE_START {messageId, role}`、`TEXT_MESSAGE_CONTENT {messageId, delta}`、`TEXT_MESSAGE_END`                | 每次新消息更换稳定标识。只拼接该消息已验证次序的增量          | 已复现重复和反序                 |
| `tool` 候选                                               | `TOOL_CALL_START {toolCallId, toolCallName, parentMessageId}`、`TOOL_CALL_ARGS {toolCallId, delta}`、`TOOL_CALL_END` | 仅发送可公开的显示参数。参数结束不能充当执行成功              | 已验证仅发送标题                 |
| 已核对的结果                                              | `TOOL_CALL_RESULT {toolCallId, messageId, role, content}`                                                            | 按调用号关联。内容只带可见摘要与允许查看的回执引用            | 已验证缺回执拒绝呈现成功         |
| `subagent`                                                | `SUBAGENT_STARTED`、带 `subagentRunId` 的子事件、`SUBAGENT_FINISHED` 或 `SUBAGENT_ERROR`                             | 在主会话内为每次委派分配独立命名空间，按分支收束              | 成功与反序已测，错误待测         |
| 待答审批                                                  | `RUN_FINISHED.outcome = {type:"interrupt", interrupts:[…]}`                                                          | 只标识等待及可见预览。允许操作取决于服务端待答版本            | 已显示并点击                     |
| 已取消且无未决效果                                        | `RUN_FINISHED.outcome.type = "cancelled"`                                                                            | Mastra 的 `canceled` 要转换拼写。仍有未知效果时保留待核对状态 | 已测两种取消时点                 |
| `done` 与失败                                             | `RUN_FINISHED` 的 `success` 或 `RUN_ERROR`                                                                           | 运行完成、接收方受理、交付和已读分别取证。失败只携带安全错误  | 正常结束已测，真实失败和重试未测 |
| `thinking_delta`、`checkpoint`、`yielded`、凭据和原始结果 | 不投递                                                                                                               | 保留在服务端。禁止将原始模型事件放进 `rawEvent` 绕过过滤      | 设计限制                         |
| 已提交的目标变化                                          | 走 `notifications.subscribe` 的无内容信号                                                                            | 触发有范围的授权读取。记录和命令不经信号发送                  | 内存信号已测，真实订阅待测       |

## 接入顺序与恢复

1. **限定可见范围。** 从登录上下文确定服务器、会话、空间、成员和目标。按[可见投影](../always-on/08-tasks/backend/TASK-0025.md)白名单筛选正文、附件和工具描述。服务端在可见流内分配连续序号，避免把权限过滤后的跳号误判为丢包。
2. **区分标识。** [业务事件](../06-contracts/events.md)保留稳定事件号、范围、序号和时间。原型把 `scope/runId/eventId/seq` 放进 `metadata`，用十进制字符串表示序号。它们是应用约定。协议消息号、调用号、业务动作号和快照修订各有用途。生产重试时消息号要从持久记录派生。原型只验证单次运行，使用合成调用号生成消息号。
3. **只接收连续且匹配的帧。** [检查器](../07-experiments/bridge/ag-ui.mjs#L105)丢弃同号同载，拒绝同号异载、缺号、范围错配、截断和终态后增量。原型收齐后再查。生产实现应在更新 UI 前核对，按可重放窗口限制去重表。无法确认时放弃临时状态并读授权快照，避免让 SDK 已拼坏的文本进入已提交状态。
4. **提交后通知。** [现有通知入口](../../../apps/api/src/routes/account.ts#L534)和[聊天订阅](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts#L559)是不同路径。新增目标使用窄主题，服务端提交后发无正文的变更信号。复用[刷新处理](../../../packages/core/src/primitives/query-refresh.ts#L2)与 [Always-on 合并读取计划](../always-on/08-tasks/sync/TASK-0038.md)，重连、聚焦和回前台补读，不轮询。
5. **停止与换号。** 用户停止通过命令提交，关闭 SSE 仅代表不再观看。撤权时清空该范围的缓存和视图，废弃在途读取。若 AG-UI 不可用，保留授权快照、待办操作和交付详情。

## 观测与缺口

[脱敏记录](../07-experiments/bridge/exp-03-07.json)中重复增量得到“周报周报已存档”，交换次序得到“已存档周报”。检查后重复流恢复为“周报已存档”。两条同时进入工具的分支复用同一模型调用号，仍各有正确回执。SDK 的结构校验不足以代替上述次序检查。

脚本模型、内存结果和注入传输用于隔离行为。并行步骤在服务端真实重叠，协议流按已收集的完成次序生成。代理缓冲、实时背压、分布式游标分配、真实断点续传、持续授权检查和 Expo 网络栈仍待实测。
