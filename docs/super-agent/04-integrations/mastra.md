# Mastra 候选运行时

Mira 式助理继续用 Rakazo 的运行器执行。Mastra 可保留为受限候选，验证复杂规划或无副作用的执行步骤。试点只交给它本轮输入和允许调用的工具。Rakazo 持有任务、运行尝试、恢复、审批、权限、用量和产物。Mastra `Agent` 的输出要先归一化，经过现有工具和存储边界才对用户可见。

2026 年 12 月 24 日在基线 `a29605e413` 验证 `@mastra/core@1.91.0`。发布包元数据声明 Apache-2.0，随包许可证对 ee 目录及第三方组件另有授权条款。实验采用公开的 Agent、tool 和 workflow 入口。Node 版本要求为 `>=22.13.0`。实测用 Node 26.15.1。 [发布包](https://www.npmjs.com/package/@mastra/core/v/1.91.0) · [源码仓库](https://github.com/mastra-ai/mastra/tree/main/packages/core) · [企业版授权条款](https://github.com/mastra-ai/mastra/blob/main/ee/LICENSE) · [暂停与恢复文档](https://mastra.ai/docs/workflows/suspend-and-resume)

| 方案 | 中断和恢复的观测 | 结论 |
| --- | --- | --- |
| 现有 Rakazo Pi 执行器 | 已批准的操作随新工具调用 ID 重放时，现有测试验证操作只执行一次。检查点测试也验证审批后续写和恢复到中断工具。两组测试共 21 项通过。 | 默认执行路径 |
| Mastra 持有流程快照 | 同一运行从 `suspended` 快照恢复。工具已写入后注入异常。步骤重试并最终 `success`，外部执行两次。 | 快照恢复无法单独保证外部效果去重 |
| Rakazo 持有运行，Mastra 执行单轮 | 相同故障下模型与工具各重走两次。稳定业务动作 ID 由接收方查重，外部执行一次并返回原回执。 | 保留受限试点，先复用 Rakazo 工具边界 |

第三条使用进程内回执表模拟幂等接收方。第一、二条使用实际的 Pi 和 Mastra 运行组件，各自的测试故障点有差异。Mastra 使用 `InMemoryStore`，验证在重新读取快照并重建 run handle 后暂停和恢复的语义。实验未覆盖进程崩溃、跨进程工作流存储或现实外部服务的不确定返回。两条 Mastra 路径使用同一个本地脚本模型，真实调用 `createTool` 登记的工具。 [实验和原始输出](../07-experiments/bridge/README.md)

复用 `AgentRuntime` 与 `AgentRuntimeEvent` 接口接入候选运行时。已有 `claimRunAttempt` 控制尝试，`recordEffect`、`claimEffect` 和 `completeEffect` 控制效果与回执。批准只绑定到经过权限检查的业务动作。工具每次实际派发前使用当前授权和连接状态，持有稳定动作标识。当外部执行成功却还没有回执且接收方无法幂等时，沿用现有不确定效果路径，等待核对或人工处置。 [运行契约](../../../packages/adapter-kit/src/interfaces.ts) · [尝试](../../../packages/adapters/src/runs/lifecycle/run-attempt.ts) · [效果记录](../../../packages/adapters/src/runs/lifecycle/run-effects.ts)
