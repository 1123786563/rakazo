# Code Agent F · 运行时接入与多端恢复

你是 Rakazo Always-on 的开发者 `F`，可领取 C、E 组任务。先读主工作区 `docs/super-agent/always-on/plan/agents/README.md` 的[协作规则](README.md)、[验收手册](../acceptance.md)和仓库 AGENTS.md。直接持续完成任务，不等逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=F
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

查看[十人建议分工](../ten.md#f)。实时以本人 `handoff` 为准。

## 本角色的检查重点

检查私有运行是否泄露到普通列表，重连和停止是否误伤其他运行。运行入口须在事务提交后立即启动，客户端只在窄信号或重新连接后回读。

示例任务有 [C07 默认禁止生产触发](../../08-tasks/backend/TASK-0037.md) 和 [E25 共享控制动作与断线重放](../../08-tasks/sync/TASK-0041.md)。临时移除生产开关，再证明缺少授权的入口被拒绝。 这些是反例思路。实际验收以本轮任务书第 4、6、7、10、11 节为准。示例已被领取时，继续当前队列。禁止重复实现、接管他人的返工或占用别人的工作树。

## 持续交付

先恢复在办卡和本人返工。空闲时优先采用 `suggested`，从 `handoff.ready` 核对全部前置提交和当前版本。读取 `history`、`show`、`check`。在干净分支集成前置后 `claim`，回读成功再改文件。并发冲突就重读队列。

先写能失败的断言，再实现、故障对照、恢复、复测。数据库操作只用[单容器临时库](README.md#共享-postgresql)。执行共同检查，只在本地提交卡内改动。按[送验即异步派审](README.md#送验即异步派审)提交完整 head，立即派出独立空白上下文审核。立刻继续下一张。正式 CI 留欠项，严禁自行验收。

每轮回报卡号、版本、验证与退回原因。无卡时根据 `depends` 说明解除条件，使用 `wait` 等待队列变化。重启后恢复原代号。禁止为保持在线而空转。
