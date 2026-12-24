# Rakazo 源码调查

## 先确定要复用的事实

基线为 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。本轮工作区继续推进到 `b3ae000e75` 时，两提交之间 `apps` 与 `packages` 无差异。以下链接相对仓库根，定位行以基线为准。先用 SpannerCG 追踪 `sendAsUser sendThreadMessage claimRunAttempt runModelTurn`、`gateToolCall`、`observeThreadChanges useThreadSync`、停止、恢复、委派、电脑和手机分支，再用直读核对未索引的配置、Prisma 模型、分支和文档。调用边通过实际参数、事务边界和[离线基线](../07-experiments/EXP-01.md)交叉核对。未在生产环境录制一次完整请求。

| 现有范围 | 源码与产物 | 设计约束 |
|---|---|---|
| 工作区 | [pnpm 工作区](../../../pnpm-workspace.yaml)、[锁文件](../../../pnpm-lock.yaml)、[根清单](../../../package.json)、[Turbo](../../../turbo.json) | pnpm 12.18.0，Node ^24.24.0 或 >=26.15.1，engineStrict、精确依赖。实际运行使用 26.15.1。保护浏览器、supervisor 和 updater 也是工作区 |
| 服务 | [API](../../../apps/api/src)、[Worker](../../../apps/worker/src/index.ts)、[DB](../../../packages/db/src)、[契约](../../../packages/contracts/src)、[Core](../../../packages/core/src) | API 和 Worker 都能装配服务。Core 负责通用策略，contracts 定义协议，DB 负责事务。不可让页面直接写入任务表 |
| 运行 | [适配接口](../../../packages/adapter-kit/src)、[实现](../../../packages/adapters/src)、[模型上下文](../../../packages/adapters/src/runtime/context/runtime-context.ts#L192)、[记忆](../../../packages/memory/src/index.ts#L35) | 模型、沙箱、凭证、支付和集成分族。已有可替换边界。新 SDK 用动态导入，未配置时不加载 |
| 用户端 | [Web](../../../apps/web/src/pages/Shell.tsx#L508)、[Desktop](../../../apps/desktop/src/main)、[Mobile](../../../apps/mobile/app)、[聊天包](../../../packages/chat-ui/src)、[令牌](../../../packages/ui-tokens)、[Web UI](../../../packages/ui-web)、[国际化](../../../packages/i18n) | 复用行为和显示语义。Electron 复用 Web，Expo 保留原生导航与授权。`apps/chrome`、`cli`、`www` 和 alpha `exact` 不承担目标的状态管理 |
| 支撑包 | [Auth](../../../packages/auth)、[Logging](../../../packages/logging)、[Testkit](../../../packages/testkit)、[Page-kit](../../../packages/page-kit) | 登录主体、日志字段、测试夹具和应用页已有落点。管理端不能跨私聊读取任务材料 |
| 测试 | [Vitest](../../../vitest.config.ts)、[进程清单](../../../vitest.processes.json)、[静态检查](../../../scripts/checks)、[CI](../../../.github/workflows) | 离线逻辑测试、真实 PostgreSQL、进程用例、UI、评测分层。Web 与 Desktop 产品 E2E 留 CI，隔离原型的渲染测试另计 |
| 自托管 | [单机](../../self-host.md)、[Compose](../../../infra/compose/docker-compose.yml)、[生产拓扑](../../../infra/compose/docker-compose.prod.yml)、[拆分部署](../../self-host-split.md)、[Kubernetes](../../self-host-kubernetes.md)、[本地模型](../../self-host-models.md) | API、执行、PostgreSQL 和文件存储可自托管。Graphile 使用 PostgreSQL。电脑和外部连接按需配置。未部署全套集群，不能据此承诺生产容量 |

## 一条真实消息经过什么路径

追踪分支为已登录成员对单个 Bot 的文本消息，携带新 clientNonce，Bot 确实需要回复、没有正在等待的提问、没有可接收插话的活跃 Run。常见反例是只发给其他成员、重复提交或带着审批卡回复。它们不会都走新建 Run 的路径。

| 顺序 | 调用关系 | 类型、读写与返回 |
|---|---|---|
| 1 | [useComposerActions](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L782) → [threads.send 契约](../../../packages/contracts/src/threads/threads-rpc.ts) → [路由](../../../apps/api/src/routes/threads.ts#L405) | 前端表达目标、消息、附件引用和 nonce。服务端从 authed 上下文取得 actor，解析 ThreadTarget，校验成员与访问范围 |
| 2 | [sendAsUser](../../../apps/api/src/threads/thread-send.ts#L33) → [sendThreadMessage](../../../apps/api/src/threads/thread-dispatch.ts#L204)，并有 [replayExistingSend](../../../apps/api/src/threads/send-receipt.ts#L33) | 重试用 Thread 与 clientNonce 找 Message 收据和 sourceRuns。新消息确定接收者和文件访问。Group 分支另锁成员 |
| 3 | [createThreadMessageInTransaction](../../../packages/db/src/threads/messages.ts#L399) → [Task](../../../apps/api/src/threads/thread-dispatch.ts#L603) → [Run](../../../apps/api/src/threads/thread-dispatch.ts#L619) → [appendEventInTransaction](../../../packages/db/src/threads/events.ts#L1001) | 在事务中关联 sourceMessage、Task、Run、Event.seq，nonce 由 [sendRunClientNonce](../../../apps/api/src/threads/send-receipt.ts#L8) 派生。已有活动执行时可走[追加路径](../../../apps/api/src/threads/thread-dispatch.ts#L575) |
| 4 | 提交后 [notify 与 wake](../../../apps/api/src/threads/thread-dispatch.ts#L971) → [enqueueRunsNeedingContinue](../../../apps/api/src/threads/send-receipt.ts#L17) → [wakeRun](../../../packages/adapters/src/runs/wakeups/wake-run.ts#L11) | 返回消息序号与运行标识。检查需要继续的状态。正常推进和事务备份有不同入口，不能直接把 run.continue 塞进同一事务 |
| 5 | [createRunExecutor.execute](../../../packages/adapters/src/runs/executor/executor.ts#L101) → [claimRunAttempt](../../../packages/adapters/src/runs/lifecycle/run-attempt.ts#L138) → assembleRunTurn → [runModelTurn](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L59) | 读取 Run 和 Attempt，认领、租约及保活，组装 Bot、消息、模型与可用工具。finally 释放 hold，认领失败不能执行 |
| 6 | [modelTurnRequest](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L179) → [deps.runtime.run](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L134) → [PiAgentRuntime.run](../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L138) → [preparePiTurn](../../../packages/adapters/src/runtime/pi/pi-runtime-turn.ts#L47) | AgentRunRequest 经运行时接口选择实际会话与模型，Pi 是可用实现之一。模型选择沿用 [runModelChoice](../../../packages/adapters/src/models/model-selection.ts#L1234)。[Pi 原型](../07-experiments/bridge/rakazo.mjs)在模型与工具传输处注入夹具 |
| 7 | [工具回调](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L452) → [applyTool](../../../packages/adapters/src/runs/tools/run-tools.ts#L157) → [gateToolCall](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L149) → handler | ToolCall 由服务端查权限、冻结参数、匹配工具和审批。写操作复用 [claimEffect / completeEffect](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L378)。结果进入模型回合，审批可打断该路径 |
| 8 | [onToolCompleted](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L465) 与 [consumeRunEvents](../../../packages/adapters/src/runs/turn/run-turn.ts#L54) → [completeRun](../../../packages/adapters/src/runs/lifecycle/run-complete.ts#L128) → [finishRunAttempt](../../../packages/adapters/src/runs/lifecycle/run-lifecycle.ts#L751) | 工具结果、进度、输出事件和消息按具体分支持久化，Run 和 Attempt 转入本轮终态。[notifyRun](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L134)按受众与偏好处理通知，不能表示收件人已读 |
| 9 | [eventsAfter](../../../packages/db/src/threads/event-stream.ts#L60) 与 [observeThreadChanges](../../../packages/db/src/threads/event-stream.ts#L115) → [useThreadSync](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts#L73) → [MessageView](../../../apps/web/src/pages/shell/chat/message-view.tsx#L108) | 线程用有序 ProductEvent 与 ThreadSnapshot。另有[空间变化](../../../packages/db/src/spaces/space-changes.ts#L24)和 [notifications.subscribe](../../../apps/api/src/routes/account.ts#L534)。新增目标沿用窄信号触发重读，不能把 AG-UI 正文放进广播 |

## 在研工作边界

主基线 [Prisma](../../../packages/db/prisma/schema.prisma#L1744) 有 Task、Run、Attempt、ExternalEffect，尚不能以实验表代表已部署的目标协议。历史[四表验证](../always-on/lab/plan-control.sql)的收发件适合单任务。后续[十一种逻辑记录](../always-on/database.md)和[九个 RPC](../always-on/interfaces.md)已覆盖长期收件、批次、经费、审批和回执。两者的[衔接依据](../always-on/integration.md)要求保留唯一收发件。

[175 张在研卡](../always-on/08-tasks/index.md)按外部交付接口消费。B19 和 E01 在研函数已冻结到[对照目录](../07-experiments/authority/README.md)。引用某个在研实现不表示已发布。禁止在新计划中再实现其公共命令、账本、期限、收发件、租约、推送与通用客户端投影。新增范围为计划及依赖、证据、受限委派、候选适配器、主助手视图与联合验收。[补充调用链](rakazo-capabilities.md)和[逐项复用](reuse-matrix.md)说明做法。
