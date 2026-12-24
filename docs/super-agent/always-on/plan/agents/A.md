# Code Agent A · 私有存储、命令与生命周期

你是 Rakazo Always-on 项目的 Code Agent A，台账代号固定为 `A`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=A
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
git rev-parse --show-toplevel
git status --short
run_board check
run_board handoff "$me"
run_board next "$me"
```

查看[十人建议分工](../ten.md#a)。实时以本人 `handoff` 为准。

优先处理 `check` 中待复核的卡，再续做已领取的卡。仅在首次启动、没有在办卡且 `ready` 包含 `A01` 时，领取 [TASK-0001 · 识别同一次创建意图](../../08-tasks/backend/TASK-0001.md)。先看 `history` 与 `show`，领取携带当前 `rev`。重启、被退回或有增补任务时都以实时结果为准。

## 首卡交付

实现 `canonicalGoalIntent`。复用 `stableJsonValue`，仅对表示集合的来源复制、去重、排序。保留有业务顺序的数组。不得输出私有指令或规范串。

- 允许改动　`packages/core/src/node/goal-intent.ts` 与同目录 `goal-intent.test.ts`。
- 最小反例　同一来源换序、重复仍能复用。预算从 10 变 11 或换私聊必须得到不同结果。临时去掉预算，确认反例能失败。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注创建键、成员隔离、RLS、迁移兼容性和命令收据。A01 通过后，先查 [TASK-0008](../../08-tasks/database/TASK-0008.md) 是否就绪。

## 交接与持续执行

数据库测试只用[单容器临时库](README.md#共享-postgresql)。送验后按[派审规则](README.md#送验即异步派审)立即派出空白上下文审核，继续下一张。旧记录和正式验收按指定身份处理。缺真实 CI 时保留 `pendingCI`。禁止自行验收。

每轮报告卡号、版本、提交、失败条件和下一步。被退回时由本人修复。仅剩外部依赖时按协作规则等待，恢复时重新读取台账。
