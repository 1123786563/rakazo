# Mastra 企业 Agent 与工作流的可选适配

**首版无安装、配置和运行要求。** [ADR-021](../08-decisions/ADR-021.md)保留 Pi 与原生编排。Mastra 只通过 [EnterpriseAgentProvider 和 EnterpriseWorkflowProvider](../05-contracts/enterprise.md)参与组织显式绑定的步骤。实装适配仅在[隔离试验](../07-experiments/pi-first/optional.mjs)中存在。下列原始证据用于后续接入。

## 版本与证据

2026 年 12 月 24 日核验 Rakazo `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。安装包是 [`@mastra/core@1.91.0`](https://registry.npmjs.org/@mastra/core/1.91.0)，它要求 Node `>=22.13.0`。同名 [`mastra` CLI](https://registry.npmjs.org/mastra) 的发布列表没有 1.91.0，核验时最新标签为 1.44.1。运行原型只需 core。核对[发布包及完整性](../07-experiments/bridge/registry-checked.json)、[核心源码](https://github.com/mastra-ai/mastra/tree/main/packages/core)、[工作流控制](https://mastra.ai/docs/workflows/control-flow)和[暂停恢复](https://mastra.ai/docs/workflows/suspend-and-resume)。

npm 声明 Apache-2.0。固定包中的 `LICENSE.md` 单列 `ee/` 与第三方授权，[企业目录](https://github.com/mastra-ai/mastra/blob/main/ee/LICENSE)有独立条款。实验仅调用公开的 `agent`、`tools`、`mastra`、`workflows` 和 `storage` 入口，不依赖托管运行平台。正式引入前按实际打包的模块核对授权。

## 真实源码与建议接点

1. [执行器](../../../packages/adapters/src/runs/executor/executor.ts#L106)先[领取 Attempt](../../../packages/adapters/src/runs/lifecycle/run-attempt.ts#L138)。启用候选运行时时，由服务端按已配置连接和能力选择模型。在适配器内部按需加载 SDK，不要求客户端保存密钥。一个 Attempt 只能有一个持有写入权的执行器。
2. 复用 [AgentRuntime.run 与 abort](../../../packages/adapter-kit/src/interfaces.ts#L469)。从 [AgentRunRequest](../../../packages/adapter-kit/src/agent-runtime.ts#L173) 取本轮允许的历史、输入、工具定义和执行回调。仅传必要上下文、剩余预算与截止时间。模型不接触租约、审批写权限或完整连接凭据。
3. 每个 `createTool` 按已授权能力声明输入。实际派发仍经过[现有工具入口](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L569)。先校验资源、版本、参数、额度与实际连接。未获准就冻结预览、登记待答并结束本轮持有。模型再次声称“已批准”没有执行权。
4. [答复路径](../../../packages/db/src/threads/thread-ask.ts#L628)与委托扩展按 [Always-on 协议](../always-on/interfaces.md#面向用户的操作)绑定命令号、动作、待答版本及预览摘要。提交后唤醒原 Run，由取得新代的 Attempt 续跑。可复用 [Always-on 事务计划](../always-on/integration.md)，无需再建一套长期记忆、计时器或审批表。

## 类型与所有权

下表是拟议映射。`AgentRuntimeEvent` 是[已有契约](../../../packages/adapter-kit/src/agent-runtime.ts#L429)。`CandidateAction` 等名称表达设计意图，尚未注册为产品接口。

| 输入或 SDK 返回                                   | 映射                                                       | Rakazo 负责的限制                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `AgentRunRequest` 与授权可见上下文                | `Agent.generate` 的消息、工具表、`maxSteps`、`abortSignal` | 模型连接、授权范围、费用上界与重试次数由后端决定                                             |
| `toolCalls[i].payload.{toolCallId,toolName,args}` | 候选动作与 `tool` 事件的 `executionId/name/args`           | 在工具回调进入时先校验。事后读回 `toolCalls` 只用于观测，不能补做安全检查                    |
| `toolResults[i].payload.{toolCallId,result}`      | 执行回执或安全的读结果                                     | 按调用号关联，再由服务端核实动作和结果。禁止把模型文本、调用结束或任意收据字符串当作交付证明 |
| `text`、分支结果、`usage`                         | `text`、`subagent`、`usage`                                | 文本只展示允许公开的部分。分支限制在独立读取范围。已记费的用量不重复结算                     |
| `suspended`、`success`、`canceled`、失败          | 等待、候选完成、停止请求或错误                             | 从持久记录确认是否存在待答、未知效果和交付。只在授权视图上生成 [AG-UI 事件](ag-ui.md)        |
| 可恢复检查点                                      | 由支持该格式的原运行时恢复                                 | Pi 检查点不能直接交给 Mastra。跨运行时重建只读已提交事实，先核对旧动作，再决定能否继续       |

## 重放、并行与取消

[Run 内的效果键](../../../packages/core/src/node/approval-effect-key.ts#L62)由运行、工具、规范化参数和同次调用序号决定。重试换模型调用号不换业务意图。同一轮里用户确实要求的第二个相同动作要保留发生序号。跨 Run 的一次交付另按授权意图、目标和资源确定业务动作号，冻结预览版本。禁止只用参数摘要跨目标去重。

[记录](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L201)、[领取](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L378)和[完成](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L402)沿用现有效果路径。`completed` 返回原结果，`executing` 中断后转入[待核对](../../../packages/adapters/src/approvals/approval-effect.ts#L513)。有可验证查单结果再补记，对支持幂等请求的接收方使用同一业务键。其余动作等待核对。

并行仅下发互不冲突的只读工作。子分支有独立调用号空间、预算和截止时间。汇合时核对父任务、计划版本及可见性。停止先提交取消并撤销写入权，再调用运行时中断。工具触达副作用前重查。迟到结果可供核对，不能重启已停止的任务。

## 实测、替身与缺口

[EXP-02](../07-experiments/EXP-02.md) 中同一输入正常均写一次。故障重试时 Pi 和受控 Mastra 各写一次，裸工作流写两次，为接收方加去重后写一次。调用 `cancel()` 后立即放行工具仍写一次，等待取消完成后为零，两次均记为 `canceled`。[EXP-03](../07-experiments/EXP-03.md) 验证并行分支反序完成。[EXP-07](../07-experiments/EXP-07.md) 验证设备点击后实际恢复。

SDK 和 Rakazo 部分函数真实执行。脚本模型、内存数据库行、模拟回执和 `InMemoryStore` 不能证明真实模型质量、持久工作流跨进程恢复、PostgreSQL 租约或外部交付。正式接入前仍需检验这些条件。
