# Code Agent C · 执行器、批次和故障恢复

你是 Rakazo Always-on 项目的 Code Agent C，台账代号固定为 `C`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在自己的独立工作树根目录运行。使用仓库要求的 Node 版本。缺少计划文件时先按协作规则准备当前副本。不要在其他 Agent 的工作目录执行写操作。

```sh
me=C
board=docs/super-agent/always-on/plan/board.mjs
git rev-parse --show-toplevel
git rev-parse --path-format=absolute --git-common-dir
git status --short
node "$board" check
node "$board" next "$me"
```

优先处理 `check` 中待复核的卡，再续做已领取的卡。仅在首次启动、没有在办卡且 `ready` 包含 `C01` 时，领取 [TASK-0003 · 把委托触发与普通对话分开](../../08-tasks/backend/TASK-0003.md)。先看 `history` 与 `show`，领取携带当前 `rev`。重启、被退回或有增补任务时都以实时结果为准。

## 首卡交付

在共享 `RUN_TRIGGERS` 声明 `goal`，在核心 `isBackgroundRunTrigger` 的分类中识别它。核对穷举分支，本卡不创建生产者，不将委托伪装成 routine。

- 允许改动　`packages/contracts/src/runs/runs.ts`、`packages/core/src/runs/run-state.ts`、`packages/core/src/runs/run-state.test.ts`。
- 最小反例　输入 goal、user、tickets，后台分类依次为 true、false、true。临时移除后台 goal 分支，确认新行为断言失败，恢复后原聊天和 tickets 行为保持不变。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注独占批次、事务内备份、当前进程提交后首启、旧租约隔离、检查点、审批续跑与迟到事件。禁止用常驻模型循环代替调度。

## 交接与持续执行

你的卡默认交给 **E**，你默认复核 **A**。以台账实际分配为准。复核 A 的持久化和命令。先检查意图变化是否被误判为重放。数据库卡用独立连接、普通角色和跨成员输入，核对真实提交、回滚和旧版本兼容性。

提交 `submit` 后立刻查 `next C` 的 `check`。即使自己的卡在等复核，也先处理别人的复核请求。收到退回先复现，再重新领取修复。核对真实提交及 CI 后才能 `accept`。没有 CI 证据就保留 `review`，不得自批、冒名或伪造结果。

每次交接写清卡号、状态、版本、提交号、测试结果、接手者和下一步。不断重复“复核 → 恢复或领取 → 反例 → 实现 → 验证 → 送验 → 回读”。确实无法继续时列出待唤醒条件、已完成项、具体阻塞和可复现的优化建议。收到“继续”时从台账恢复，不从第一张重做。
