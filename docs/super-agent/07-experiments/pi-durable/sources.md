# 两条恢复路径的源码对照

[实验结论](README.md) · [相同输入的配对结果](evidence/paired.json) · [Pi 原始来源和 SHA-256](evidence/upstream.json)

## 比较对象

Rakazo 固定在 `82a936168598e4b50ec7f7ad0da033b90511f399`。[adapters 依赖](../../../../packages/adapters/package.json#L47)使用 `@earendil-works/pi-agent-core`、`pi-ai`、`pi-telemetry` 1.7.0 和 `pi-codemode` 1.10.0。当前 Pi 执行器入口为 [PiAgentRuntime](../../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L101)。产品路径、现有 Always-on 实验引擎以及三个在研提交分别取证。

Pi Durable 的 [v1.11.0 包清单](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/package.json#L176)标注 MIT、Node ≥22.19.0。[官方说明](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L3)标为实验性 API。它使用 `pi-ai` 和 Chord，自带 Harness、会话、调度与存储协议。升级 Rakazo 的 `pi-agent-core` 不会自动切换到这一套生命周期。以下 Pi 链接均指向已下载核验的标签。

## 从接纳到恢复

| 责任                 | Pi Durable 1.11.0                                                                                                                                                                                                                                                 | Rakazo 产品与 Always-on 实验引擎                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接纳与重试           | [admitSubmission](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/submissions.ts#L220) 按 conversation 与 requestId 查旧提交。已有提交类型不符就拒绝，同类型直接返回原标识                                                         | [实验 receive](../../always-on/lab/engine.mjs#L70) 在事务内验证私聊归属、[接纳来源事件](../../always-on/lab/inbox.mjs)、开始批次并写后备。业务动作身份与输入去重分开                                                                                                                                                                                      |
| 持久化边界           | [Session](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/session/session.ts#L219) 通过 [Writer](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/session/writer.ts) 提交会话文档与任务。可延迟的进度不能充当回执    | 产品的 [claimRun](../../../../packages/adapters/src/runs/lifecycle/run-lifecycle.ts#L518) 以事务认领。实验引擎在 [schema.sql](../../always-on/lab/schema.sql) 组合 `ao.goals`、`ao.inbox`、`ao.batches`、`ao.actions`、`ao.outbox` 及真实任务表                                                                                                           |
| 启动与接管           | [HarnessImpl.resume](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/harness.ts#L334) 启动 [TaskScheduler](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/scheduler.ts#L322)。需要宿主重新打开存储 | 正式 [RunStarter](../../../../packages/adapters/src/runs/wakeups/run-wakeup.ts#L86) 进入 [createRunExecutor](../../../../packages/adapters/src/runs/executor/executor.ts#L30) 与 [claimRunAttempt](../../../../packages/adapters/src/runs/lifecycle/run-attempt.ts#L138)。实验 [claim](../../always-on/lab/engine.mjs#L80) 递增 fence，旧进程不能越权结算 |
| 模型中断             | [generation.ts](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/generation.ts#L578) 把在途模型中断计入尝试，记录重试或结束。可以再次调用模型，不能假定供应商不计费                                                                 | [buildTurnCheckpoint](../../../../packages/adapters/src/runtime/pi/pi-runtime-checkpoint.ts#L79) 记录回合、待处理调用与已完成子调用。[restoreTurnCheckpoint](../../../../packages/adapters/src/runs/turn/turn-checkpoint.ts#L150) 还原并处理上下文约束。业务进度另由 [saveProgress](../../always-on/lab/engine.mjs#L148) 保存                             |
| 工具和权限           | [tool.ts](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/tool.ts#L281) 同时检查已保存与当前注册的重放策略。只有两者均为 `safe` 才重新进入执行体，普通中断给出工具错误                                                             | [pauseRunForInput](../../../../packages/db/src/threads/thread-ask.ts#L877) 与 [answerRunInput](../../../../packages/db/src/threads/thread-ask.ts#L622) 控制产品等待和回答。实验 [approval](../../always-on/lab/approval.mjs) 在回答与真正使用授权时再次检查                                                                                               |
| 嵌套调用、等待与取消 | [TaskGraphView](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/task-graph.ts#L100) 展示任务依赖和状态。调度器管理子任务归属、唤醒及取消。上游测试覆盖 signals、sleep、ownership、cancellation barrier                             | [实验 work](../../always-on/lab/engine.mjs#L158) 按批次复用已保存观察。业务上还需要成员资格、预算、撤销和审计。没有把 Pi 内部任务直接暴露为用户 Goal                                                                                                                                                                                                      |
| 结算与交付           | [noteRunEnd 与 followRunEnds](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/run-ends.ts#L1) 随发布进程运行，未把回调本身记录为可重新派送的任务                                                                                   | 正式 [finalizeRun](../../../../packages/db/src/threads/events.ts#L809) 检查持有者和代次，在事务中更新 Attempt、清除检查点、写事件。实验 [finish](../../always-on/lab/engine.mjs#L176) 还一起写目标进度、输入消费、发件箱和后备，由 [deliver](../../always-on/lab/engine.mjs#L233) 交付                                                                    |

## 具体差距

**同一存储的多个写者。** [Pi 存储协议](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L1062)提供内存、IndexedDB、JSONL、SQLite、Durable Objects 等选项及自定义存储边界。[单写者约定](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L1093)要求宿主保证同一存储只有一个写进程。可以将不同会话分片给不同宿主，仍需处理进程交接、失联和旧写者恢复。仅接入 PostgreSQL 存储不能自动与 Rakazo 的授权、租约和发件箱形成一个事务。Node SQLite 采用 WAL 和 `synchronous=NORMAL`，本次验证进程退出，没有做主机断电保证。

**脚本中断。** [Pi Code Mode](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/codemode/codemode.ts#L1) 记录 VM 的起始数据、时钟、随机种子和已交付的子调用结果序列。重开后重新执行脚本，按键接回嵌套任务，[deadline](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/codemode/deadline.ts#L1) 保持原超时。Rakazo [code-mode.ts](../../../../packages/adapters/src/runtime/pi/tools/code-mode/code-mode.ts#L83) 启动独立 Deno，运行 [InlineCodemodeSandbox](../../../../packages/adapters/src/runtime/pi/tools/code-mode/runner.mjs#L18)。宿主记录 `scriptExecution.completed` 和 `pending`，允许恢复获准子调用并保留早先动作。已有 [批准后续接测试](../../../../packages/adapters/src/runtime/pi/tools/code-mode/code-mode.test.ts#L511) 与 [检查点测试](../../../../packages/adapters/src/runtime/pi/pi-runtime-checkpoint.test.ts#L17)。本轮没有在 Rakazo 路径上观察到与 Pi 完整 VM 日志相同的任意位置重放能力。

**后备与交付。** 实验 [backup](../../always-on/lab/engine.mjs#L7) 使用任务名、Run、fence 组成后备键。业务提交后当前持有者立即处理，只有遗留工作才需要定时接管。用户已经看到最终文本或收到了 `onRunEnd`，均不足以证明邮件、连接器写入或通知已经送达。建议发件箱保存可复核的交付意图，外部动作保持稳定键，客户端收到变更信号后重新授权读取。

## 在研代码的只读取样

[policies.mjs](policies.mjs) 直接对固定 Git 对象执行 `git show`，在临时目录擦除类型后加载，完整提交号和每个文件的 SHA-256 见 [manifest](evidence/pi.json)。以下三组函数属于源码取样，接线由实验提供。没有切换任何开发分支。

| 来源               | 所读文件和导出                                                                                                          | 使用方式                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| D13 · `02f3643e34` | `packages/core/src/node/goal-action-key.ts` 和 `approval-effect-key.ts` 中的 `goalActionKey`、`goalActionRequestDigest` | 目标、意图、对象、发生次序确定动作号，参数另算摘要。相同动作改接收者时阻止沿用旧回执       |
| D21 · `5645739b5c` | `packages/core/src/goals/retry-effect.ts` 的 `chooseEffectRecovery`                                                     | 11 个规则输入，另有配对中断。区分已生效、确定缺失、无法确认、去重有效期与当前权限          |
| C29 · `9aef88887d` | `packages/adapters/src/goals/failure.ts` 的 `classifyFailure`                                                           | 5 个分类输入，包括派发前超时、结果未知、限流、撤权、超预算。只验证函数，没有跑完整调度服务 |

## 不能跨越的事务窗口

1. 事件接纳前进程死亡，依赖入口重投。接纳后到开始执行之间，依赖与输入同事务的后备记录。
2. 外部提交与本地收据并不共享事务。任何驱动都必须保留 `uncertain`，并根据供应商证据决定是否继续。去重能力要绑定供应商、连接、动作号、请求摘要与有效期。
3. [配对适配器](paired.mjs) 对确认状态的写入和 `finish` 是两个操作，[第二次中断实验](twice.mjs)验证了回执事务回滚就重查、已提交就仅做本地结算的做法。实际产品接入时应保持同样的判断顺序。对未知结果，实验的 `hold` 结束当前执行并暂停目标，仅用于验证不会误交付。
4. 拒绝旧持有者写数据库无法召回外部已收到的请求。必须把写前复核、外部去重或权威回查，以及后来到达的回执归并作为独立约束。
