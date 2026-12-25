# EXP-03 并行工具结果如何到达同一会话

**PASS，限事件编解码和本地对照。** 2026 年 12 月 24 日，真实工具结果经过 AG-UI 的 SSE 编码与解码后，两个同名调用仍归到各自分支。直接拼接重复或乱序的合法文本增量会得到错误正文。

## 假设、候选和判据

候选一直接采用 `HttpAgent.messages` 累积文本。候选二在可见状态更新前核对范围、运行、事件号和次序。候选三放弃受损流，通过授权读取替换整个视图。三者分别回答传输、识别缺口、恢复事实三个问题。

正常流必须还原输入标题、工具回执与摘要。两个分支必须同时进入工具，再按指定顺序结束。调用号相同仍要保留两个独立结果。若重复增量改变修复后的正文、缺口被静默拼接、迟到包使客户端重新打开已结束的运行，或取消被投影成成功，就判失败。

## 环境与复跑

Rakazo `16b0fdafb452cc99d1d1a88a6212f21c837873c0`，Node 26.15.1，`@mastra/core@1.91.0`，`@ag-ui/core`、`@ag-ui/encoder` 和 `@ag-ui/client` 均为 1.0.7。[发布记录](bridge/registry-checked.json) · [事件规范](https://docs.ag-ui.com/concepts/events) · [编码器](https://docs.ag-ui.com/sdk/js/encoder)

按[独立安装命令](bridge/README.md#运行)准备 `scratch`，从仓库根运行 `node --import tsx "$scratch/run.mjs"`。观察[运行原始记录](bridge/exp-02.json)的 `parallel`、`cancellation`，再核对[协议原始记录](bridge/exp-03-07.json)的 `decodedByRoute`、`protocol`、`parallel`、`cancelled` 和 `ui`。无计时比较。

## 输入和方法

1. [同输入三路](EXP-02.md)分别返回一次“周报”归档。用 Pi 的 `tool` 事件、执行结果及文本，或 Mastra 的 `toolCalls[].payload`、`toolResults[].payload` 和 `text` 构造事件。协议不接收完整业务参数。工具参数只保留标题，省略合成动作号。
2. [Mastra 并行步骤](bridge/mastra.mjs#L196)使用两个只读工具实例，标题分别为“正文”和“附表”。两个脚本模型都选择 `same-call`。工具在同一等待点会合，B 完成后才允许 A 返回。父会话按完成顺序编码，分支号与调用号共同区分结果。
3. [实际编码和解码](bridge/ag-ui.mjs#L75)使用 `EventSchema.parse`、`EventEncoder.encode`、`TextEncoder` 和 `HttpAgent.runAgent`。注入的 fetch 返回按 13 字节切片的 SSE 流。分别收集 SDK 的 `onEvent` 和 `messages`，再交给 [assistant-ui](EXP-07.md)。
4. [反例](bridge/ag-ui.mjs#L130)复制或交换两个合法增量。另对应用层检查器注入缺号、同号异载、异范围、终态后迟到和缺终态。重复流从 SDK 回调取回，经去重再送入相同解码链，检验正文。

## 观测

| 输入                                 | 实际输出                                                    | 处理                                                             |
| ------------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| 三个候选的正常输出                   | 各有 `周报已存档` 和 `ack-1`                                | 两个 UI 版本各渲染一张工具卡                                     |
| 合法增量重复                         | `周报周报已存档`                                            | 同号同载去重，再解码得 `周报已存档`                              |
| 合法增量交换                         | `已存档周报`                                                | 下一序号不连续，返回 `gap`                                       |
| 缺失、冲突、异范围、终态后迟到、截断 | `gap`、`conflict`、`scope`、`closed`、`incomplete`          | 原型放弃整批，授权补读路径见 EXP-07                              |
| 两个在途只读工具                     | 峰值 2，完成顺序 B、A                                       | `b/same-call` 对应附表 `read-b`，`a/same-call` 对应正文 `read-a` |
| 审批暂停、取消完成                   | `RUN_FINISHED.outcome.type` 分别为 `interrupt`、`cancelled` | 取消与写入相撞的记录禁止按“无效果取消”投影                       |

## 问题、决策和验证缺口

**设计推断。** 采用 [AG-UI 适配表](../04-integrations/ag-ui.md)传输有权限查看的片段。客户端给同一授权视图维护独立游标，临时流发生缺口时重读。`metadata` 中的事件身份和顺序由 Rakazo 提供。客户端自报的顺序不能决定审批、持久状态或业务动作去重。

**替身。** 模型为本地脚本，工具读取合成输入，分支完成顺序由等待点控制。分支结果先收集，再编码回放。对照中的序号检查是原型逻辑。它未修改 SDK 内部已经累积的文本。

**尚未验证。** 实际代理断流、缓冲、跨实例多写者分配提交序号、生产重放窗口和并行字节交织尚未实测。缺口已在两个模拟客户端版本中触发授权补读，未部署服务端断点续传。

## 追加证伪

见[撤权与重试的五路对照](authority/README.md)和[PostgreSQL 双连接竞争](postgres/README.md)。分开统计重复请求、实际效果和撤权后请求。这两组实验分别复跑两轮。
