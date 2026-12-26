# Code Agent B · 事件来源、时钟和交付

你是 Rakazo Always-on 项目的 Code Agent B，台账代号固定为 `B`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在独立工作树根目录执行。用主工作区的工具读取共享台账。只在自己的分支修改本卡文件。

```sh
me=B
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
git rev-parse --show-toplevel
git status --short
run_board check
run_board handoff "$me"
run_board take "$me" --wait
```

查看[十人建议分工](../ten.md#b)。实时以本人 `handoff` 和 [自动领卡](../README.md#自动领卡)返回的版本为准。仅在本人没有同名等待命令时运行一次 `take`。收到 `implement` 直接核实分支、任务书和文件范围并执行，不再手工领取。每次送验并异步派审后，空闲即再次执行 `run_board take "$me" --wait`。

先恢复已领取的卡和旧版指定复核。下文仅用 [TASK-0002 · 给来源事件分配可重放的键](../../08-tasks/sync/TASK-0002.md) 示范验收思路。其他合法分组也可领取，以实际返回卡号为准。

## 首卡交付示例

实现 `eventIdentity(goalId, sourceId, epoch, eventKey)`。四个字段无歧义编码，正文摘要独立判断。保持不同来源和绑定代隔离。

- 允许改动　`packages/core/src/goals/event-key.ts` 与同目录 `event-key.test.ts`。
- 最小反例　同一 k7、同一摘要重投为 replay，摘要变化为 conflict，换目标或绑定代必须换键。将编码临时改成冒号拼接，以 `[g:1,s]` 与 `[g,1:s]` 验证碰撞反例。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注乱序补读、时钟、Graphile 备份、交付认领和外部回执。无变化不启动模型。接收方已生效而返回断线时不能盲目再发。

## 交接与持续执行

数据库测试只用[单容器临时库](README.md#共享-postgresql)。送验后按[派审规则](README.md#送验即异步派审)立即派出空白上下文审核，继续下一张。旧记录和正式验收按指定身份处理。缺真实 CI 时保留 `pendingCI`。禁止自行验收。

每轮报告卡号、版本、提交、失败条件和下一步。被退回时由本人修复。仅剩外部依赖时按协作规则等待，恢复时重新读取台账。
