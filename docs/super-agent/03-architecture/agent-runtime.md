# 运行时与工具循环

复用 [RunExecutor](../../../packages/adapters/src/runs/executor/executor.ts#L101) 的认领、组装、模型回合和 finally 释放。普通问题仍走 [PiAgentRuntime](../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L138)。目标批次只是多了不可伪造的执行范围。模型与连接从原共享设置按能力选取。在研分支合入前，设计期夹具模拟 Goal 上下文，不补第二份产品 runtime。

| 时点 | 确定性代码 | 模型可做的选择 |
|---|---|---|
| 认领后 | 检查成员、代数、时限、预算、输入版本和挂起效果 | 无 |
| 请求前 | 准备最小上下文，列出经过裁剪的工具，按真实 callId 预留 | 解释需求、选择有能力的候选、提问 |
| 工具调用 | 解析未知输入，检查额度、连接、效果分类、审批摘要和租约。走 [applyTool](../../../packages/adapters/src/runs/tools/run-tools.ts#L157) | 在限定参数内提议，不接触凭据 |
| 结果返回 | 限长、脱敏、记录来源和外部效果、释放开销、更新检查点 | 汇总、判断矛盾、提出替代来源 |
| 结算 | 原子检查代数与 fence，持久化证据和待办，只有验证通过才发布 | 解释完成项和未完成项 |

## 两条合法执行路线

1. 纯 Rakazo。原生工具回调在 [modelTurnRequest](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L452) 连接 gate，完成后回填原 Run。
2. 受限混合。已配置的 [Mastra](../04-integrations/mastra.md) 仅接收脱敏输入和候选工具描述，返回 PlanDraft 或动作建议。调用发生在一次现有 Attempt 内，使用同一 AbortSignal、费用计量、模型连接与时间上限。SDK 自身的历史、自动写工具和持久调度关闭。遇到不可翻译的权限或模型能力时，回到原生只读流程或提示能力缺失。

禁止同一动作先由 SDK execute 真实写，再由 Rakazo 重放。只在当前效果状态明确且调用未发出时允许替代路线。[对照](../07-experiments/authority/README.md)显示业务键能限制生效次数，仍须派发时实时鉴权。
