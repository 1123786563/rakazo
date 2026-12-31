# Code Agent C · 执行器、批次和故障恢复

这是原生身份 `C` 的交接说明。由主控按[统一流程](../../../../engineering/README.md)分配席位。先按[协作规则](README.md#开工与恢复)核实在办工作、基线和允许范围。旧排期仅用于查找历史交接。

先恢复已领取的卡和旧版指定复核。下文仅用 [TASK-0003 · 把委托触发与普通对话分开](../../08-tasks/backend/TASK-0003.md) 示范验收思路。其他合法分组也可领取，以实际返回卡号为准。

## 首卡交付示例

在共享 `RUN_TRIGGERS` 声明 `goal`，在核心 `isBackgroundRunTrigger` 的分类中识别它。核对穷举分支，本卡不创建生产者，不将委托伪装成 routine。

- 允许改动　`packages/contracts/src/runs/runs.ts`、`packages/core/src/runs/run-state.ts`、`packages/core/src/runs/run-state.test.ts`。
- 最小反例　输入 goal、user、tickets，后台分类依次为 true、false、true。临时移除后台 goal 分支，确认新行为断言失败，恢复后原聊天和 tickets 行为保持不变。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注独占批次、事务内备份、当前进程提交后首启、旧租约隔离、检查点、审批续跑与迟到事件。禁止用常驻模型循环代替调度。

提交指定范围的证据后，按[派审规则](README.md#送验即异步派审)交给主控安排独立复核。数据库卡使用[共享 PostgreSQL](README.md#共享-postgresql)。
