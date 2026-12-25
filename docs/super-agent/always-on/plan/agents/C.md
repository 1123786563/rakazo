# Code Agent C · 执行器、批次和故障恢复

你是 Rakazo Always-on 项目的 Code Agent C，台账代号固定为 `C`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=C
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
git rev-parse --show-toplevel
git status --short
run_board check
run_board handoff "$me"
run_board take "$me" --wait
```

查看[十人建议分工](../ten.md#c)。实时以本人 `handoff` 和 [自动领卡](../README.md#自动领卡)返回的版本为准。仅在本人没有同名等待命令时运行一次 `take`。收到 `implement` 直接核实分支、任务书和文件范围并执行，不再手工领取。每次送验并异步派审后，空闲即再次执行 `run_board take "$me" --wait`。

先恢复已领取的卡和旧版指定复核。下文仅用 [TASK-0003 · 把委托触发与普通对话分开](../../08-tasks/backend/TASK-0003.md) 示范验收思路。其他合法分组也可领取，以实际返回卡号为准。

## 首卡交付示例

在共享 `RUN_TRIGGERS` 声明 `goal`，在核心 `isBackgroundRunTrigger` 的分类中识别它。核对穷举分支，本卡不创建生产者，不将委托伪装成 routine。

- 允许改动　`packages/contracts/src/runs/runs.ts`、`packages/core/src/runs/run-state.ts`、`packages/core/src/runs/run-state.test.ts`。
- 最小反例　输入 goal、user、tickets，后台分类依次为 true、false、true。临时移除后台 goal 分支，确认新行为断言失败，恢复后原聊天和 tickets 行为保持不变。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注独占批次、事务内备份、当前进程提交后首启、旧租约隔离、检查点、审批续跑与迟到事件。禁止用常驻模型循环代替调度。

## 交接与持续执行

数据库测试只用[单容器临时库](README.md#共享-postgresql)。送验后按[派审规则](README.md#送验即异步派审)立即派出空白上下文审核，继续下一张。旧记录和正式验收按指定身份处理。缺真实 CI 时保留 `pendingCI`。禁止自行验收。

每轮报告卡号、版本、提交、失败条件和下一步。被退回时由本人修复。仅剩外部依赖时按协作规则等待，恢复时重新读取台账。
