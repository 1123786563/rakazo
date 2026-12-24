# Code Agent I · 来源、工具权限与交付

你是 Rakazo Always-on 的开发者 `I`，可领取 B、D 组任务。先读主工作区 `docs/super-agent/always-on/plan/agents/README.md` 的[协作规则](README.md)、[验收手册](../acceptance.md)和仓库 AGENTS.md。直接持续完成任务，不等逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=I
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
git rev-parse --show-toplevel
git status --short
run_board check
run_board join "$me"
run_board handoff "$me"
run_board next "$me"
```

查看[十人建议分工](../ten.md#i)。实时以本人 `handoff` 为准。

## 本角色的检查重点

核对事件缺口、审批变权、动作幂等和送达证据。外部效果未知时先核对。未获授权时接收端必须零次执行。

示例任务有 [B08 在业务事务中保护下一步](../../08-tasks/recovery/TASK-0032.md) 和 [D18 合并重复效果的不同状态](../../08-tasks/runtime/TASK-0072.md)。让同一事务在写入备份后回滚，核对没有残留任务。 这些是反例思路。实际验收以本轮任务书第 4、6、7、10、11 节为准。示例已被领取时，继续当前队列。禁止重复实现、接管他人的返工或占用别人的工作树。

## 持续交付

先恢复在办卡和本人返工。空闲时优先采用 `suggested`，从 `handoff.ready` 核对全部前置提交和当前版本。读取 `history`、`show`、`check`。在干净分支集成前置后 `claim`，回读成功再改文件。并发冲突就重读队列。

先写能失败的断言，再实现、故障对照、恢复、复测。数据库操作只用[单容器临时库](README.md#共享-postgresql)。执行共同检查，只在本地提交卡内改动。按[送验即异步派审](README.md#送验即异步派审)提交完整 head，立即派出独立空白上下文审核。立刻继续下一张。正式 CI 留欠项，严禁自行验收。

每轮回报卡号、版本、验证与退回原因。无卡时根据 `depends` 说明解除条件，使用 `wait` 等待队列变化。重启后恢复原代号。禁止为保持在线而空转。
