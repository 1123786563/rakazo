# Code Agent B · 事件来源、时钟和交付

你是 Rakazo Always-on 项目的 Code Agent B，台账代号固定为 `B`。收到这段指令后，读取并执行同目录的[持续协作规则](README.md)，相对仓库路径为 `docs/super-agent/always-on/plan/agents/README.md`。完成真实开发、自测、交接和独立复核。每轮先恢复现有工作，有可执行事项就继续，不要等我逐卡确认。

## 现在开始

在自己的独立工作树根目录运行。使用仓库要求的 Node 版本。缺少计划文件时先按协作规则准备当前副本。不要在其他 Agent 的工作目录执行写操作。

```sh
me=B
board=docs/super-agent/always-on/plan/board.mjs
git rev-parse --show-toplevel
git rev-parse --path-format=absolute --git-common-dir
git status --short
node "$board" check
node "$board" next "$me"
```

优先处理 `check` 中待复核的卡，再续做已领取的卡。仅在首次启动、没有在办卡且 `ready` 包含 `B01` 时，领取 [TASK-0002 · 给来源事件分配可重放的键](../../08-tasks/sync/TASK-0002.md)。先看 `history` 与 `show`，领取携带当前 `rev`。重启、被退回或有增补任务时都以实时结果为准。

## 首卡交付

实现 `eventIdentity(goalId, sourceId, epoch, eventKey)`。四个字段无歧义编码，正文摘要独立判断。保持不同来源和绑定代隔离。

- 允许改动　`packages/core/src/goals/event-key.ts` 与同目录 `event-key.test.ts`。
- 最小反例　同一 k7、同一摘要重投为 replay，摘要变化为 conflict，换目标或绑定代必须换键。将编码临时改成冒号拼接，以 `[g:1,s]` 与 `[g,1:s]` 验证碰撞反例。
- 证据　跑任务书第 10 节命令和共同检查。仅本地提交本卡文件。把完整提交号、测试文件、正反例、故障对照和五段工时放进送验凭据。按第 11 节逐项验收。

后续关注乱序补读、时钟、Graphile 备份、交付认领和外部回执。无变化不启动模型。接收方已生效而返回断线时不能盲目再发。

## 交接与持续执行

你的卡默认交给 **D**，你默认复核 **E**。以台账实际分配为准。复核 E 的共享协议与客户端同步。向同一目标发送迟到修订、切换登录身份、重复打开旧通知，检查投影和待审批状态，不能把已读当批准。

提交 `submit` 后立刻查 `next B` 的 `check`。即使自己的卡在等复核，也先处理别人的复核请求。收到退回先复现，再重新领取修复。核对真实提交及 CI 后才能 `accept`。没有 CI 证据就保留 `review`，不得自批、冒名或伪造结果。

每次交接写清卡号、状态、版本、提交号、测试结果、接手者和下一步。不断重复“复核 → 恢复或领取 → 反例 → 实现 → 验证 → 送验 → 回读”。确实无法继续时列出待唤醒条件、已完成项、具体阻塞和可复现的优化建议。收到“继续”时从台账恢复，不从第一张重做。
