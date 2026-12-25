# Rakazo 已有能力和统一助手的缺口

最接近“替我独立做一部分，做完告诉我”的实现是 [startBackgroundHelper](../../../packages/adapters/src/tasks/background-helpers.ts#L109)。它已经创建独立线程和运行，结果可回到原聊天。群聊 Handoff 则让另一位群成员接续一个阶段。主助手可以保留两者，在确需多步委托时补上业务版本、权限交集、依赖和验收。

源码按[基准和磁盘清单](rakazo-architecture.md)复核。K 编号对应[目标职责](../03-architecture/overview.md)，R 编号对应[资产处置](rakazo-reuse-matrix.md)。没有将设计文档或在研分支当成本机产品实现。下表按操作入口盘点，功能需同时满足账号、服务器配置和权限。

## Bot、成员与线程

| 场景          | 输入和当前行为                                                                                                      | 拒绝、恢复或权限边界                                                                                                                                           | 源码                                                                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 新建助手   | 用户发 `bots.create`，服务器用 actor 创建 Bot、Thread 和基础记忆，之后尝试启动介绍轮                                | 介绍轮失败记日志，已建立的 Bot 仍可返回。统一助手应优先绑定已有 Bot，不能每次从消息重建                                                                        | [create](../../../apps/api/src/routes/bots.ts#L316)、[createBot](../../../packages/db/src/bots/bot-repository.ts#L599)、[Bot 与 Thread 写入](../../../packages/db/src/bots/bot-repository.ts#L724)、[初始记忆](../../../packages/db/src/bots/bot-repository.ts#L782) |
| B2 管理助手   | 列表、导入预览、导入、复制、更新、归档、恢复、删除是独立请求                                                        | 归档可恢复。不能把销毁等同归档。创建过另一个 Bot 不自动取得管理权                                                                                              | [importPreview 与 duplicate](../../../apps/api/src/routes/bots.ts#L326)、[archive 和 restore](../../../apps/api/src/routes/bots.ts#L605)、[createdByWhere](../../../packages/adapters/src/bots/child-bots.ts#L247)                                                   |
| B3 限定能看谁 | `access` 默认 `space`。空间所有者可见该空间全部 Bot，普通成员可见全空间 Bot、自有 Bot 和自己列名的 Bot              | `selected` 限定对象。能见 Bot 不等于能读其他成员的私聊。看原始 SQL 查询时也要核对应可见性条件                                                                  | [Bot 字段](../../../packages/db/prisma/schema.prisma#L1462)、[visibleBotWhere](../../../packages/db/src/bots/bot-access.ts#L93)、[visibleBotSql](../../../packages/db/src/bots/bot-access.ts#L114)                                                                   |
| B4 编辑与共享 | 拥有 Bot 或空间的人可管理共享。其他人编辑共享会话中的选定 Bot 取决于成员角色，全空间 Bot 取决于空间角色             | 私聊模式收紧设置编辑，列名 editor 不自动取得管理权。服务还检查 actor 和资源是否仍在同一空间                                                                    | [canManageBotAccessRecord](../../../packages/db/src/bots/bot-access.ts#L127)、[canEditBotRecord](../../../packages/db/src/bots/bot-access.ts#L140)、[setBotAccess](../../../packages/db/src/bots/bot-access.ts#L352)                                                 |
| B5 共享与私聊 | `conversationMode` 默认 `shared`。私聊为成员取得独立线程，`memberBotId + memberUserId` 唯一。支线还核对父消息和本人 | [assertThreadVisible](../../../packages/db/src/bots/member-threads.ts#L37)拒绝他人私聊。文件和笔记用 `memberVisibleWhere`。不得把普通 Bot 单聊一律称为成员私聊 | [成员线程](../../../packages/db/src/bots/member-threads.ts#L96)、[唯一键](../../../packages/db/prisma/schema.prisma#L1637)、[resolveThreadTarget](../../../apps/api/src/threads/thread-target.ts#L199)                                                               |
| B6 新建群     | `groups.create` 预检 Bot，再在事务里锁空间和按稳定顺序重查 Bot，创建 ChatGroup、有序 ChatGroupMember 和群 Thread    | `selected` Bot 不能入群，避免并发改共享范围时被绕过。ChatGroupMember 表示群中的 Bot，群里提及的人另行解析                                                      | [群路由](../../../apps/api/src/routes/bots.ts#L762)、[assertSpaceBots](../../../packages/db/src/spaces/groups.ts#L121)、[锁后复查](../../../packages/db/src/spaces/groups.ts#L178)、[createGroup](../../../packages/db/src/spaces/groups.ts#L464)                    |
| B7 业务看板   | 开启对应能力时可列板、建票、移动票                                                                                  | 票据可表达负责人和工作跟踪。不能直接充当有租约、依赖和审批的一次执行                                                                                           | [boardEnabled](../../../apps/api/src/routes/context.ts#L745)、[tickets.create](../../../apps/api/src/routes/boards.ts#L136)、[tickets.move](../../../apps/api/src/routes/boards.ts#L159)                                                                             |

请求身份先经 [signedIn](../../../apps/api/src/routes/context.ts#L703)，数据库另有 [runAsTenant](../../../packages/db/src/database/row-security.ts#L30)、[受保护模型清单](../../../packages/db/src/database/row-security.ts#L114)和 [withRowLevelSecurity](../../../packages/db/src/database/row-security.ts#L450)。系统上下文需要明确用途。目标扩表仍需加入行安全保护，成员退出再加入时要按目标协议核对成员实例。不能只在前端隐藏入口。

## 一条消息可以唤醒多少个 Bot

| 输入                   | 收件人规则                                                                                                                                                                                                                                         | 落库和例外                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单 Bot 会话只点名人    | [botChatRecipients](../../../apps/api/src/threads/thread-target.ts#L160)返回通知对象。若没有同时点名该 Bot，就不唤醒它                                                                                                                             | [assertBotChatRecipients](../../../apps/api/src/threads/thread-target.ts#L170)排除私聊和选定可见的 Bot，并检查成员。消息可被保存而没有新 Run                                                 |
| 群内点名、回复或广播   | [groupSendTargets](../../../apps/api/src/threads/thread-target.ts#L122)分开人员和 Bot，再由 [resolveGroupTargets](../../../packages/core/src/composer/group-mentions.ts#L236)选目标。明确提及优先，次为仍在群里的被回复 Bot，均无则全体 Bot 为候选 | [锁后重算](../../../apps/api/src/threads/thread-dispatch.ts#L657)成员，解析附件和人名。纯函数里的失效回复会退到广播，不能据此推断实际陈旧请求通过了上层校验                                  |
| 无指名但有提问等待本人 | 检查属于发送者且能用文字回答的最近一个问题，只交给对应 Bot                                                                                                                                                                                         | [待答分支](../../../apps/api/src/threads/thread-dispatch.ts#L700)不会把其他人的问题或仅能点击的审批当普通文本答复                                                                            |
| 多 Bot 在不同状态      | [按 Bot 分流](../../../apps/api/src/threads/thread-dispatch.ts#L791)先尝试答复待答运行，活跃成员按条件追加 SteeringMessage，其余成员各建 Task、Run                                                                                                 | [逐成员处理](../../../apps/api/src/threads/thread-dispatch.ts#L835)共用一条源 Message，派生 nonce 区分 Bot。广播的 `groupReplyOptional` 允许静默，不能把成员数当成答复数、并发数或独立验收数 |

## 五种协作动作不能互换

| 动作              | 实际运行和结果去向                                                                                                                                                                                                                                                                                                                     | 限制与重放                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 创建常驻 Bot   | [spawnBot](../../../packages/adapters/src/bots/child-bots.ts#L77)调用仓库创建真实 Bot，需要启动时由 [ensureSpawnRun](../../../packages/adapters/src/bots/child-bots.ts#L178)创建 Task 和 Run                                                                                                                                           | 会增加长期资产。归档、删除和所属群均有生命周期。一次性分支不应自动创建整套助手                                                                                                                                                                                                                                                                                                   |
| C2 发同伴消息     | [message_bot](../../../packages/adapters/src/runs/tools/run-tools-messaging.ts#L365)调用 [messageBot](../../../packages/adapters/src/messaging/bot-messages.ts#L181)。处理意图、路由和材料，按分支建同伴运行或复用投递。[returnDelegatedReplyQuietly](../../../packages/adapters/src/messaging/bot-messages.ts#L752)可将结果送回请求者 | [botMessageRoute](../../../packages/adapters/src/messaging/bot-messages.ts#L146)要求私聊对私聊且保持同一成员，禁止自己给自己发以及 `selected` 发送方或接收方。请求或问题的结果回传有[跳数例外](../../../packages/adapters/src/messaging/bot-messages.ts#L245)。跨空间已连接助手另走 [messageConnectedAgent](../../../packages/adapters/src/bots/agent-connections.ts#L291)       |
| C3 群内 Handoff   | [handoff_to_bot](../../../packages/adapters/src/runs/tools/run-tools-messaging.ts#L448)先处理文件和当前阶段叙述，再由 [handoffToGroupBot](../../../packages/adapters/src/bots/group-handoff.ts#L30)写交接。原群成功后置 `handedOff`，由 [handoffEndedTurn](../../../packages/adapters/src/runs/lifecycle/run-fail.ts#L53)识别          | 私聊拒绝。来自群的转交不能越群，群外须给群 ID。广播已覆盖所有成员时[工具选择](../../../packages/adapters/src/runs/assembly/run-assembly-capabilities.ts#L858)可禁用交接。跳数是防循环保护，不能当作产品协作预算                                                                                                                                                                  |
| C4 群内发布       | [post_to_group](../../../packages/adapters/src/runs/tools/run-tools-messaging.ts#L481)选择可发布群、复制允许分享的文件、按投递键发消息                                                                                                                                                                                                 | 私聊拒绝。发到群会扩大受众。发布状态与移交阶段所有权分开，不能用它传私有分支材料                                                                                                                                                                                                                                                                                                 |
| C5 一次性后台助手 | [run_subagent](../../../packages/adapters/src/runs/tools/run-tools-messaging.ts#L294)传任务、指令、模型和效果键。原聊天看到卡片，助手有独立线程、Task、Run。[returnHelperOutcome](../../../packages/adapters/src/tasks/background-helpers.ts#L279)更新卡片，符合条件时向原聊天启动结果轮                                               | [backgroundHelpersAllowed](../../../packages/adapters/src/tasks/background-helpers.ts#L59)排除结果轮递归，模型提供方与 ID 成对。每个 Bot 的[并行上限](../../../packages/adapters/src/runtime/pi/tools/pi-runtime-subagent.ts#L3)默认 4，可配置。它和[同伴链上限 100](../../../packages/core/src/bots/bot-messages.ts#L17)、[Mira 手记中的 3](mira-observations.json#L86)含义各异 |

### Handoff 的事务边界

1. [锁群和线程](../../../packages/adapters/src/bots/group-handoff.ts#L54)，线程按 ID 去重排序。重查原运行、写历史的租约、源群范围和发送 Bot 是否仍在群中。
2. [查交接收据](../../../packages/adapters/src/bots/group-handoff.ts#L104)。群内以原 runId 确定阶段，群外可用独立 deliveryKey。已有消息须同时找到接续运行和交接事件，残缺时返回错误。
3. 新交接才[解析接收 Bot 和跳数](../../../packages/adapters/src/bots/group-handoff.ts#L140)。拒绝非成员、自转、不可解析的来源和超过上限的交接。事务写 handoff 消息块、[Task、follow_up Run、group.handoff 事件](../../../packages/adapters/src/bots/group-handoff.ts#L189)。[提交后唤醒](../../../packages/adapters/src/bots/group-handoff.ts#L236)。
4. 适用场景是清晰的群内接棒。没有同一计划内多个输入齐备、迟到分支丢弃或跨 Run 效果核对的语义。

### 后台助手的事务边界

1. [启动事务](../../../packages/adapters/src/tasks/background-helpers.ts#L153)按需锁群，再锁源线程和 Bot。按 `spaceId + background-helper:effectKey` 重查。重复请求沿用原卡。按 Bot 数仍在占用名额的运行，满额时返回受限结果。
2. 检查原租约，写卡片和原线程事件。新建[助手专用线程](../../../packages/adapters/src/tasks/background-helpers.ts#L192)，保留私聊成员范围，再写自己的 Task 和 Run。[提交后](../../../packages/adapters/src/tasks/background-helpers.ts#L264)才通知和唤醒。
3. [结果事务](../../../packages/adapters/src/tasks/background-helpers.ts#L295)锁源线程，重读卡片。停止、群归档或群已空时只结卡。继续前核验成员和 Bot，按条件[建立回传轮](../../../packages/adapters/src/tasks/background-helpers.ts#L417)。[stopBackgroundHelper](../../../packages/adapters/src/tasks/running-helpers.ts#L42)以当前 Bot、源线程和卡片 ID 确认目标，停止后再查已发生的效果。
4. [目标方案](../03-architecture/overview.md)需在已有交付和结果轮之前判断当前批次、来源摘要、授权版本和验收条件。不要让每个助手和总协调者都向用户宣布完成。

## 其他可接入能力

| 功能                    | 当前入口与输入反馈                                                                                                                                                                                                                                                                                                                                                           | 异常、恢复与目标差距                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1 执行、模型、上下文   | [runModelChoice](../../../packages/adapters/src/models/model-selection.ts#L1234)、[createRuntimeContextPolicy](../../../packages/adapters/src/runtime/context/runtime-context.ts#L192)、[execute](../../../packages/adapters/src/runs/executor/executor.ts#L101)从模型连接、Bot 和当前回合生成可执行请求                                                                     | 认领失败不执行。提案端口只能给候选，不能替代租约、调度或实际工具权限。详见[运行事务](rakazo-architecture.md)                                                                                                                   |
| P2 控制、失败与续做     | [stopThreadRuns](../../../packages/adapters/src/runs/lifecycle/thread-stop.ts#L60)与 [retryThreadRun](../../../apps/api/src/threads/thread-retry.ts#L93)区分停止与显式重试。后者核对是否允许并查 `retryOfRunId`                                                                                                                                                              | [loadRunTurnState](../../../packages/db/src/runs/run-turn-checkpoint.ts#L50)和[恢复阻碍](../../../packages/adapters/src/runs/lifecycle/run-recovery.ts#L25)决定可恢复上下文。新 Run 不能令旧效果失效。修改长期目标另按代数限制 |
| P3 工具、审批与外部效果 | [gateToolCall](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L149)、[answerRunInput](../../../packages/db/src/threads/thread-ask.ts#L622)、[claimEffect](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L378)把提议、答复和派发分开                                                                                                               | 已答复冲突应重读。给跨轮动作绑定有期限的预览、当前权限和稳定业务键，未知效果先查单                                                                                                                                             |
| P4 附件与交付           | [sendAttachmentBlocks](../../../apps/api/src/threads/thread-image-admission.ts#L216)、[writeRunFile](../../../packages/adapters/src/runs/tools/run-tools-files.ts#L452)、[attachWorkspaceFileToThread](../../../packages/adapters/src/storage/thread-artifacts.ts#L44)分别负责准入、执行空间、线程附件                                                                       | 能下载不证明事实成立。来源缺失、过期链接、不同账号、字节不符须分开报告。见[交付记录](../07-experiments/product/delivery.json)                                                                                                  |
| P5 记忆与技能           | [searchMemoryNotes](../../../packages/adapters/src/memory/memory-query.ts#L63)、[remember](../../../packages/adapters/src/runs/tools/run-tools-memory.ts#L296)、[installSkillOnComputer](../../../packages/adapters/src/runs/tools/skill-install.ts#L38)提供查询、记忆写和技能安装                                                                                           | 模型误判保存意图的[首轮反例](../07-experiments/product/README.md)要求独立核权。安装技能并不授予该任务读取私密资料或调用账号的权利                                                                                              |
| P6 连接器、电脑和浏览器 | [connectorTool](../../../packages/adapters/src/runs/tools/run-tools-integrations.ts#L47)、[scopeConnectorTools](../../../packages/adapters/src/integrations/connector-accounts.ts#L40)、[pageBrowserTool](../../../packages/adapters/src/runs/tools/run-tools-computer.ts#L244)、[电脑租约](../../../packages/adapters/src/runs/lifecycle/run-attempt.ts#L238)按作用域取能力 | 实例或授权失效时不转用另一账户或用户本机。新提供方仍须真实环境和撤权测试。不能把浏览器扩展、账号连接和电脑控制视为同一许可                                                                                                     |
| P7 定时与外部入站       | [createRoutineAnnouncer](../../../apps/api/src/routines/routines.ts#L340)、[Routine 路由](../../../apps/api/src/routes/routines.ts#L349)、[Webhook](../../../apps/api/src/webhooks/webhook.ts#L39)、[receiveBotEmail](../../../apps/api/src/email/email-inbound.ts#L102)各有入站路径                                                                                         | 到时、回调或新信只能代表一个来源，需要校验归属、去重与过期。目标等待不再维护第二套日历                                                                                                                                         |
| P8 实时事件、通知、观测 | [followThreadEvents](../../../packages/db/src/threads/event-stream.ts#L73)、[notifyRun](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L134)、[createPiTelemetryExporter](../../../packages/adapters/src/runtime/pi/usage/pi-telemetry-otel.ts#L161)分别交付可见事件、提醒和遥测                                                                         | 断线按游标或授权快照恢复。提醒不等于已读，遥测不作扣款收据。新目标信号不放正文、密钥或完整来源                                                                                                                                 |
| P9 三端和非聊天表面     | [Web 消息](../../../apps/web/src/pages/shell/chat/message-view.tsx#L108)、[Electron 桥](../../../apps/desktop/src/preload/preload.cjs#L42)、[Expo 答复](../../../apps/mobile/lib/thread/thread-answer.ts#L19)各有原路径。CLI、Exact、官网、扩展见[应用清单](rakazo-architecture.md)                                                                                          | 三端共用授权结果，原生操作由宿主控制。按版本、能力与撤权降级，保持现有聊天可用                                                                                                                                                 |

## 直接验证的范围

[探针](evidence/routing.mjs)直接导入磁盘中的 Core 与 DB 纯函数，传入两位合成 Bot 和一个人，另测角色和跳数。未替换函数或访问数据库。[实际结果](evidence/routing.txt)中有 7 个收件场景、3 个跳数边界和 5 组角色。两轮独立 Node 进程的输出逐字节相同。

| 合成输入                                                     | 断言及实际结果                                                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 不点名、回复 b、点名 a 同时回复 b                            | 依次为 a 和 b 都可静默、只选 b、只选 a                                             |
| 仅点名人、混合点名、名字有前缀、失效回复                     | 依次为无 Bot 且通知人、点名的两个 Bot 加人、只选长名、广播候选                     |
| 无前一跳、前一跳 99、100                                     | 新跳数 1、100、101。仅 101 超限                                                    |
| 未列名成员、共享 editor、私聊 editor、Bot 所有者、空间所有者 | 按能见 Bot、能编辑、能管理的顺序为 000、110、100、111、111。没有测试打开他人工作区 |

从仓库根执行。Node 26.15.1 和 tsx 4.23.16。任一断言失败或输出与[保留样本](evidence/routing.txt)不符都需要调查。

```sh
set -eu
e=docs/super-agent/01-research/evidence
mkdir -p .tmp/sa-audit/phase2/research
out=$(mktemp -d .tmp/sa-audit/phase2/research/routing.XXXXXXXX)
for n in 1 2
do
  TSX_DISABLE_CACHE=1 node --import tsx "$e/routing.mjs" > "$out/$n.txt"
  cmp "$e/routing.txt" "$out/$n.txt"
done
```

这些断言只覆盖给定函数的分支，未测试并发事务、线程实际投递、RLS 或客户端展示。首轮[真实 PostgreSQL 回归](../07-experiments/EXP-01.md)、[审批竞争](../07-experiments/product/approval.md)、[跨会话附件](../07-experiments/product/delivery.md)另有独立输入和局限。本轮没有重启那些试验。

## 六个现有测试文件的离线回归

2026-12-25 使用同一工作区的 Vitest 5.1.2 与 Node 26.15.1，每次一个 worker，独立临时目录，关闭缓存。两次均为 339 项通过、0 失败、0 跳过。[按文件结果与源码指纹](evidence/unit-results.tsv)保留第一次启动失败和随后两次完整结果。测试中包含存储与外部依赖替身，不代表真实数据库锁或供应商验证。

| 现有文件                                                                                        | 每轮通过 | 主要验证                       |
| ----------------------------------------------------------------------------------------------- | -------- | ------------------------------ |
| [group-handoff.test.ts](../../../packages/adapters/src/bots/group-handoff.test.ts)              | 27       | 群内所有权、目标、附件和跳数   |
| [messaging/bot-messages.test.ts](../../../packages/adapters/src/messaging/bot-messages.test.ts) | 124      | 同伴路由、回复与不可达分支     |
| [background-helpers.test.ts](../../../packages/adapters/src/tasks/background-helpers.test.ts)   | 30       | 助手启动限制、模型、卡片与回传 |
| [bots/bot-messages.test.ts](../../../packages/core/src/bots/bot-messages.test.ts)               | 51       | 消息边界和同伴链规则           |
| [group-mentions.test.ts](../../../packages/core/src/composer/group-mentions.test.ts)            | 104      | 点名、人名边界和收件人         |
| [bot-access.test.ts](../../../packages/db/src/bots/bot-access.test.ts)                          | 3        | Bot 权限纯函数                 |

第一次把 `VERIFY_DATABASE` 和 `COPY_TEST_DATABASE` 设为字符串 `0`，六个文件都在初始化阶段报 `Invalid URL`，执行 0 项。[测试环境](../../../packages/testkit/src/pin-test-env.ts#L91)按字符串真值决定是否解析迁移地址，[Vitest 选集](../../../vitest.config.ts#L46)却判断是否等于 `1`。失败发生在建连接前。以下命令移除两个变量，同时用原生配置加载器替代初次告警的 runner。未用数据库或启动产品。

```sh
set -eu
mkdir -p .tmp/sa-audit/phase2/research
for n in 1 2
do
  dest=$(mktemp -d .tmp/sa-audit/phase2/research/unit.XXXXXXXX)
  TMPDIR="$PWD/$dest" CI=1 env -u VERIFY_DATABASE -u COPY_TEST_DATABASE \
    node_modules/.bin/vitest run --configLoader native --no-cache --maxWorkers 1 \
    --reporter=json --outputFile="$dest/results.json" \
    packages/adapters/src/bots/group-handoff.test.ts \
    packages/adapters/src/messaging/bot-messages.test.ts \
    packages/adapters/src/tasks/background-helpers.test.ts \
    packages/core/src/bots/bot-messages.test.ts \
    packages/core/src/composer/group-mentions.test.ts \
    packages/db/src/bots/bot-access.test.ts
  node -e 'const x = JSON.parse(require("node:fs").readFileSync(process.argv[1])); require("node:assert/strict").deepEqual([x.testResults.length, x.numTotalTests, x.numPassedTests], [6,339,339])' "$dest/results.json"
done
```
