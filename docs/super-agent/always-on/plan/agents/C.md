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
run_board next "$me"
```

查看[十人建议分工](../ten.md#c)。实时以本人 `handoff` 为准。

优先处理 `check` 中待复核的卡，再续做已领取的卡。仅在首次启动、没有在办卡且 `ready` 包含 `C01` 时，领取 [TASK-0003 · 把委托触发与普通对话分开](../../08-tasks/backend/TASK-0003.md)。先看 `history` 与 `show`，领取携带当前 `rev`。重启、被退回或有增补任务时都以实时结果为准。

## 首卡交付

在共享 `RUN_TRIGGERS` 声明 `goal`，在核心 `isBackgroundRunTrigger` 的分类中识别它。核对穷举分支，本卡不创建生产者，不将委托伪装成 routine。

- 允许改动　`packages/contracts/src/runs/runs.ts`、`packages/core/src/runs/run-state.ts`、`packages/core/src/runs/run-state.test.ts`。
- 最小反例　输入 goal、user、tickets，后台分类依次为 true、false、true。临时移除后台 goal 分支，确认新行为断言失败，恢复后原聊天和 tickets 行为保持不变。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注独占批次、事务内备份、当前进程提交后首启、旧租约隔离、检查点、审批续跑与迟到事件。禁止用常驻模型循环代替调度。

## 交接与持续执行

数据库测试只用[单容器临时库](README.md#共享-postgresql)。送验后按[派审规则](README.md#送验即异步派审)立即派出空白上下文审核，继续下一张。旧记录和正式验收按指定身份处理。缺真实 CI 时保留 `pendingCI`。禁止自行验收。

每轮报告卡号、版本、提交、失败条件和下一步。被退回时由本人修复。仅剩外部依赖时按协作规则等待，恢复时重新读取台账。
