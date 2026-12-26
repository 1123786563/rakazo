# Code Agent D · 授权、工具、记忆和预算

你是 Rakazo Always-on 项目的 Code Agent D，台账代号固定为 `D`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=D
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
git rev-parse --show-toplevel
git status --short
run_board check
run_board handoff "$me"
run_board next "$me"
```

查看[十人建议分工](../ten.md#d)。实时以本人 `handoff` 为准。

优先处理 `check` 中待复核的卡，再续做已领取的卡。仅在首次启动、没有在办卡且 `ready` 包含 `D01` 时，领取 [TASK-0004 · 计算代理能做的最小动作集合](../../08-tasks/backend/TASK-0004.md)。先看 `history` 与 `show`，领取携带当前 `rev`。重启、被退回或有增补任务时都以实时结果为准。

## 首卡交付

实现 `decideGoalAction`。对委托授权、当前成员、连接能力和工具限制取交集。硬拒绝优先，其次判定是否需要人工确认，剩余合法动作才允许。

- 允许改动　`packages/core/src/goals/permission.ts` 与同目录 `permission.test.ts`。
- 最小反例　授权读取为 allow，受确认限制的合法写入为 approval。保留旧批准，仅撤销连接后必须 deny。未知动作、空能力集也拒绝并给出原因。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注撤权、版本变更、效果幂等、记忆有效性、费用预留与结算。权限由后端裁决。产品尚未选择的金额和授权范围不能自行放开。

## 交接与持续执行

数据库测试只用[单容器临时库](README.md#共享-postgresql)。送验后按[派审规则](README.md#送验即异步派审)立即派出空白上下文审核，继续下一张。旧记录和正式验收按指定身份处理。缺真实 CI 时保留 `pendingCI`。禁止自行验收。

每轮报告卡号、版本、提交、失败条件和下一步。被退回时由本人修复。仅剩外部依赖时按协作规则等待，恢复时重新读取台账。
