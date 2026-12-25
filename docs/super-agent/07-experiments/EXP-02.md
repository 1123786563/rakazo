# EXP-02 三种运行方式如何处理同一次批准

**PASS，限隔离原型。** 2026 年 12 月 24 日，三个候选都完成一次正常归档。工具成功后重试，单靠工作流快照发生两次写入。保留 Rakazo 的效果记录或使用按动作去重的接收方，都把这次重试收敛到同一回执。

## 假设和判据

主助手可把单轮工具选择交给 Mastra，审批、效果和恢复仍由 Rakazo 持有。三路输入均为 `{"actionId":"action-1","title":"周报"}`，工具均为 `record_effect`，首次模型调用号为 `model-call-1`，重试改为 `model-call-2`。

成功要求正常路径各返回一份回执。注入故障后，保留效果记录的两路须返回原回执，两次候选调用只能产生一次接收效果。若只保存流程快照也能防重，则反例应只有一个效果。若接收方已执行且本地未记结果，自动再次执行或声称已交付均判失败。

## 方法和环境

基线 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。Node 26.15.1、npm 11.21.3、tsx 4.23.16、Pi Agent Core 与 Pi AI 1.7.0、`@mastra/core@1.91.0`、Zod 4.3.6。npm 记录中 CLI `mastra` 没有 1.91.0，查询时其最新标签为 1.44.1。[版本原始记录](bridge/registry-checked.json) · [仓库 Pi 依赖](../../../packages/adapters/package.json) · [官方工作流暂停与恢复](https://mastra.ai/docs/workflows/suspend-and-resume)

按[复跑说明](bridge/README.md#运行)安装到独立目录。在同一个根目录执行 `node --import tsx "$scratch/run.mjs"`，完整隔离环境命令见该说明。对照[原始结果](bridge/exp-02.json)中的 `trials`、`lostReceipt`、`parallel` 和 `cancellation`。本实验比较效果与状态，未计时。

| 候选                                 | 真实调用                                                                                                                                                   | 替身与控制变量                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A · Rakazo Pi                        | [PiAgentRuntime.run](../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L138) 解析聊天补全流、执行工具，再读回摘要。[实验入口](bridge/rakazo.mjs#L54) | `modelFetch` 注入脚本 SSE。由夹具在故障后重入一次。                                                      |
| B · Mastra 持有快照                  | [createStep、suspend、getWorkflowRunById、resume 和步骤重试](bridge/mastra.mjs#L81)，工具由 Agent 调用                                                     | `InMemoryStore` 在同一进程保留运行。脚本模型实现 v3 `doGenerate`，接收端先无去重，再单独开启按动作去重。 |
| C · Rakazo 持有效果，Mastra 单轮执行 | [Agent.generate 与 createTool](bridge/mastra.mjs#L42)，调用与 A 相同的[审批状态函数](bridge/rakazo.mjs#L21)                                                | 与 B 共用脚本模型。与 A 共用预批准的内存行和重入方式。                                                   |

故障统一发生在工具已返回、Agent 已拿到摘要、上层步骤尚未确认成功的位置。[同输入驱动](bridge/mastra.mjs#L124)让 B 由 SDK 重试，A 和 C 由实验驱动重入。A、C 实际调用 [toolEffectIdempotencyKey](../../../packages/core/src/node/approval-effect-key.ts#L62)、[重复效果判断、领取与完成](../../../packages/adapters/src/approvals/approval-effect.ts#L456)。这些路径没有运行生产数据库、完整执行器或真实连接器。

## 观察

| 路径           |   正常效果数 | 故障后工具调用数 | 故障后接收效果数 | 两次返回         |
| -------------- | -----------: | ---------------: | ---------------: | ---------------- |
| A              |            1 |                2 |                1 | `ack-1`、`ack-1` |
| B              |            1 |                2 |                2 | `ack-1`、`ack-2` |
| C              |            1 |                2 |                1 | `ack-1`、`ack-1` |
| B 加接收方去重 | 仅重跑故障组 |                2 |                1 | `ack-1`、`ack-1` |

B 的暂停快照读回 `suspended`，恢复后均为 `success`。两种 B 的效果数不同，说明关键变量是接收端能否识别同一动作。A、C 在本地已完成时直接返回旧回执。另一个[丢回执反例](bridge/mastra.mjs#L169)让接收方写入后省略本地完成更新。真实状态函数把 `executing` 转为 `uncertain`，再次进入仍待核对，接收端总计只写一次。

[取消对照](bridge/mastra.mjs#L251)先等工具进入写入前的等待点。调用 `run.cancel()` 后立即放行时，步骤和工具的信号均为 `false`，记录一次模拟效果。等待取消完成再放行时，两个信号均为 `true`，效果为零。两组存储状态均为 `canceled`。这说明终态不能证明先前没有写入。[并行分支与协议映射](EXP-03.md)和[实际点击后恢复](EXP-07.md)另外核验。

[已有回归](bridge/pi-baseline.txt)共 21 项通过。[审批文件](../../../packages/adapters/src/runs/executor/executor-approval-pi.test.ts#L19)替换了 Pi Agent，[检查点文件](../../../packages/adapters/src/runs/executor/executor-computer-checkpoint.test.ts#L520)使用受控模型与执行依赖。两份测试只补充回归证据。

## 问题、决策和验证缺口

**设计推断。** 保留 A 作为现有执行路径，C 用于需要受限规划的单轮任务。B 可用于无副作用的局部编排。写入前后均需核对授权和运行代数。取消时先持久化撤权，停止尚未派发的写入，对已发出的动作查单。禁止用模型调用号、工作流成功或取消终态推断交付。详见 [Mastra 接入](../04-integrations/mastra.md)。

**尚未验证。** 脚本模型无法说明真实模型的规划质量。内存行没有数据库隔离、进程重启、并发租约和接收方持久性。异常注入也未终止操作系统进程。跨 Run 的业务动作去重、真实接收方的查单能力及取消与远端已受理的竞争仍须独立验证。

## 真实模型联合补验

[一次委托到一次收件](live/README.md)把本地 MLX、Mastra、Pi 工具、独立子上下文、Rakazo 附件、PG 通知、真实 Graphile 后备、AG-UI 和 assistant-ui 放入同一轮执行。两次重建测试库均得到相同报告和一条收件。桥接策略与测试授权固定，未验证开放式工具选择和生产部署。
