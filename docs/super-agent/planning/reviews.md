# 交付顺序与复核清单

725 张任务归为 245 个交付单元，按依赖分为 32 层。首批是 D01.prep 至 D10.prep。共 69 个单元标注[交互走查](#interaction)。

[按人领卡](../tasks/README.md) · [按目标找卡](journeys.md) · [写入交接](ownership.md) · [完整依赖 JSON](reviews.json)

每个 PR 编号代表建议一起审阅的改动，尚未创建远端 PR。卡片仍逐张领取和回写。下表的顺序按依赖计算，和每日时段是不同维度。

首批从当前主干独立开始。其余单元先核对每项直接前置。实现、异常分支和行为测试归为同一个改动，避免半成品提前合入。

同批单元没有互相依赖，但同一开发者仍按卡片顺序执行。交互改动先交给产品负责人走查。未取得确认时保持待评审。

依赖层表示上游交付的先后，不要求等上一层所有人做完。评审可先核对单元测试，等对应入口接好后再用同一候选版本补齐实测证据。任务交接、PR 合入与发布验收分开记录。

## 依赖层次

| 层  | 可启动的交付单元                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)                                                             |
| 2   | [PR-D01.setup](reviews.md#pr-d01-setup)、[PR-D02.setup](reviews.md#pr-d02-setup)、[PR-D03.setup](reviews.md#pr-d03-setup)、[PR-D04.setup](reviews.md#pr-d04-setup)、[PR-D05.setup](reviews.md#pr-d05-setup)、[PR-D06.setup](reviews.md#pr-d06-setup)、[PR-D07.setup](reviews.md#pr-d07-setup)、[PR-D08.setup](reviews.md#pr-d08-setup)、[PR-D09.setup](reviews.md#pr-d09-setup)、[PR-D10.setup](reviews.md#pr-d10-setup)                                         |
| 3   | [PR-D01.intent](reviews.md#pr-d01-intent)                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4   | [PR-D01.graph](reviews.md#pr-d01-graph)、[PR-D02.receipt](reviews.md#pr-d02-receipt)、[PR-D03.fast](reviews.md#pr-d03-fast)、[PR-D04.route](reviews.md#pr-d04-route)、[PR-D05.start](reviews.md#pr-d05-start)、[PR-D06.profile](reviews.md#pr-d06-profile)、[PR-D07.catalog](reviews.md#pr-d07-catalog)、[PR-D08.messages](reviews.md#pr-d08-messages)、[PR-D09.shell](reviews.md#pr-d09-shell)、[PR-D10.text](reviews.md#pr-d10-text)                           |
| 5   | [PR-D01.cursor](reviews.md#pr-d01-cursor)、[PR-D02.root](reviews.md#pr-d02-root)、[PR-D03.model](reviews.md#pr-d03-model)、[PR-D04.normalize](reviews.md#pr-d04-normalize)、[PR-D05.sequence](reviews.md#pr-d05-sequence)、[PR-D06.timeout](reviews.md#pr-d06-timeout)、[PR-D07.alias](reviews.md#pr-d07-alias)、[PR-D08.composer](reviews.md#pr-d08-composer)、[PR-D09.newchat](reviews.md#pr-d09-newchat)、[PR-D10.send](reviews.md#pr-d10-send)               |
| 6   | [PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.fence](reviews.md#pr-d02-fence)、[PR-D03.mock](reviews.md#pr-d03-mock)、[PR-D04.ready](reviews.md#pr-d04-ready)、[PR-D05.delta](reviews.md#pr-d05-delta)、[PR-D06.create](reviews.md#pr-d06-create)、[PR-D07.schema](reviews.md#pr-d07-schema)、[PR-D08.restore](reviews.md#pr-d08-restore)、[PR-D09.search](reviews.md#pr-d09-search)、[PR-D10.focus](reviews.md#pr-d10-focus)                                 |
| 7   | [PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)                                                                  |
| 8   | [PR-D01.M1](reviews.md#pr-d01-m1)、[PR-D02.M1](reviews.md#pr-d02-m1)、[PR-D03.M1](reviews.md#pr-d03-m1)、[PR-D04.M1](reviews.md#pr-d04-m1)、[PR-D05.M1](reviews.md#pr-d05-m1)、[PR-D06.M1](reviews.md#pr-d06-m1)、[PR-D07.M1](reviews.md#pr-d07-m1)、[PR-D08.M1](reviews.md#pr-d08-m1)、[PR-D09.M1](reviews.md#pr-d09-m1)、[PR-D10.M1](reviews.md#pr-d10-m1)                                                                                                     |
| 9   | [PR-D01.join](reviews.md#pr-d01-join)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 10  | [PR-D01.partial](reviews.md#pr-d01-partial)、[PR-D02.plan](reviews.md#pr-d02-plan)、[PR-D03.budget](reviews.md#pr-d03-budget)、[PR-D04.delegate](reviews.md#pr-d04-delegate)、[PR-D05.progress](reviews.md#pr-d05-progress)、[PR-D06.lease](reviews.md#pr-d06-lease)、[PR-D07.read](reviews.md#pr-d07-read)、[PR-D08.steps](reviews.md#pr-d08-steps)、[PR-D09.tasks](reviews.md#pr-d09-tasks)、[PR-D10.list](reviews.md#pr-d10-list)                             |
| 11  | [PR-D01.terminal](reviews.md#pr-d01-terminal)、[PR-D02.step](reviews.md#pr-d02-step)、[PR-D03.repair](reviews.md#pr-d03-repair)、[PR-D04.retry](reviews.md#pr-d04-retry)、[PR-D05.error](reviews.md#pr-d05-error)、[PR-D06.classify](reviews.md#pr-d06-classify)、[PR-D07.expired](reviews.md#pr-d07-expired)、[PR-D08.failure](reviews.md#pr-d08-failure)、[PR-D09.issues](reviews.md#pr-d09-issues)、[PR-D10.problem](reviews.md#pr-d10-problem)               |
| 12  | [PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.aggregate](reviews.md#pr-d02-aggregate)、[PR-D03.abort](reviews.md#pr-d03-abort)、[PR-D04.barrier](reviews.md#pr-d04-barrier)、[PR-D05.cancel](reviews.md#pr-d05-cancel)、[PR-D06.kill](reviews.md#pr-d06-kill)、[PR-D07.abort](reviews.md#pr-d07-abort)、[PR-D08.stop](reviews.md#pr-d08-stop)、[PR-D09.close](reviews.md#pr-d09-close)、[PR-D10.cancel](reviews.md#pr-d10-cancel)                           |
| 13  | [PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)                                                              |
| 14  | [PR-D01.M2](reviews.md#pr-d01-m2)、[PR-D02.M2](reviews.md#pr-d02-m2)、[PR-D03.M2](reviews.md#pr-d03-m2)、[PR-D04.M2](reviews.md#pr-d04-m2)、[PR-D05.M2](reviews.md#pr-d05-m2)、[PR-D06.M2](reviews.md#pr-d06-m2)、[PR-D07.M2](reviews.md#pr-d07-m2)、[PR-D08.M2](reviews.md#pr-d08-m2)、[PR-D09.M2](reviews.md#pr-d09-m2)、[PR-D10.M2](reviews.md#pr-d10-m2)                                                                                                     |
| 15  | [PR-D01.consent](reviews.md#pr-d01-consent)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 16  | [PR-D01.conflict](reviews.md#pr-d01-conflict)、[PR-D02.decide](reviews.md#pr-d02-decide)、[PR-D03.defer](reviews.md#pr-d03-defer)、[PR-D04.wait](reviews.md#pr-d04-wait)、[PR-D05.ask](reviews.md#pr-d05-ask)、[PR-D06.control](reviews.md#pr-d06-control)、[PR-D07.approve](reviews.md#pr-d07-approve)、[PR-D08.card](reviews.md#pr-d08-card)、[PR-D09.alerts](reviews.md#pr-d09-alerts)、[PR-D10.approve](reviews.md#pr-d10-approve)                           |
| 17  | [PR-D01.capability](reviews.md#pr-d01-capability)、[PR-D02.cascade](reviews.md#pr-d02-cascade)、[PR-D03.resume](reviews.md#pr-d03-resume)、[PR-D04.stop](reviews.md#pr-d04-stop)、[PR-D05.decision](reviews.md#pr-d05-decision)、[PR-D06.pause](reviews.md#pr-d06-pause)、[PR-D07.receipt](reviews.md#pr-d07-receipt)、[PR-D08.stale](reviews.md#pr-d08-stale)、[PR-D09.tabs](reviews.md#pr-d09-tabs)、[PR-D10.refresh](reviews.md#pr-d10-refresh)               |
| 18  | [PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.inbox](reviews.md#pr-d02-inbox)、[PR-D03.capability](reviews.md#pr-d03-capability)、[PR-D04.replan](reviews.md#pr-d04-replan)、[PR-D05.takeover](reviews.md#pr-d05-takeover)、[PR-D06.screen](reviews.md#pr-d06-screen)、[PR-D07.tool](reviews.md#pr-d07-tool)、[PR-D08.preview](reviews.md#pr-d08-preview)、[PR-D09.control](reviews.md#pr-d09-control)、[PR-D10.screen](reviews.md#pr-d10-screen)           |
| 19  | [PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)                                                                    |
| 20  | [PR-D01.M3](reviews.md#pr-d01-m3)、[PR-D02.M3](reviews.md#pr-d02-m3)、[PR-D03.M3](reviews.md#pr-d03-m3)、[PR-D04.M3](reviews.md#pr-d04-m3)、[PR-D05.M3](reviews.md#pr-d05-m3)、[PR-D06.M3](reviews.md#pr-d06-m3)、[PR-D07.M3](reviews.md#pr-d07-m3)、[PR-D08.M3](reviews.md#pr-d08-m3)、[PR-D09.M3](reviews.md#pr-d09-m3)、[PR-D10.M3](reviews.md#pr-d10-m3)                                                                                                     |
| 21  | [PR-D01.locator](reviews.md#pr-d01-locator)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 22  | [PR-D01.wake](reviews.md#pr-d01-wake)、[PR-D02.binding](reviews.md#pr-d02-binding)、[PR-D03.context](reviews.md#pr-d03-context)、[PR-D04.offline](reviews.md#pr-d04-offline)、[PR-D05.device](reviews.md#pr-d05-device)、[PR-D06.upload](reviews.md#pr-d06-upload)、[PR-D07.import](reviews.md#pr-d07-import)、[PR-D08.attach](reviews.md#pr-d08-attach)、[PR-D09.picker](reviews.md#pr-d09-picker)、[PR-D10.device](reviews.md#pr-d10-device)                   |
| 23  | [PR-D01.visibility](reviews.md#pr-d01-visibility)、[PR-D02.delivery](reviews.md#pr-d02-delivery)、[PR-D03.memory](reviews.md#pr-d03-memory)、[PR-D04.dispatch](reviews.md#pr-d04-dispatch)、[PR-D05.notify](reviews.md#pr-d05-notify)、[PR-D06.reap](reviews.md#pr-d06-reap)、[PR-D07.trigger](reviews.md#pr-d07-trigger)、[PR-D08.unread](reviews.md#pr-d08-unread)、[PR-D09.schedule](reviews.md#pr-d09-schedule)、[PR-D10.push](reviews.md#pr-d10-push)       |
| 24  | [PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.scope](reviews.md#pr-d02-scope)、[PR-D03.privacy](reviews.md#pr-d03-privacy)、[PR-D04.owner](reviews.md#pr-d04-owner)、[PR-D05.filter](reviews.md#pr-d05-filter)、[PR-D06.isolate](reviews.md#pr-d06-isolate)、[PR-D07.revoke](reviews.md#pr-d07-revoke)、[PR-D08.clear](reviews.md#pr-d08-clear)、[PR-D09.bridge](reviews.md#pr-d09-bridge)、[PR-D10.switch](reviews.md#pr-d10-switch)                         |
| 25  | [PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)                                            |
| 26  | [PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)                                                                                                     |
| 27  | [PR-E01](reviews.md#pr-e01)、[PR-E02](reviews.md#pr-e02)、[PR-E03](reviews.md#pr-e03)                                                                                                                                                                                                                                                                                                                                                                            |
| 28  | [PR-E04](reviews.md#pr-e04)、[PR-E05](reviews.md#pr-e05)、[PR-E06](reviews.md#pr-e06)                                                                                                                                                                                                                                                                                                                                                                            |
| 29  | [PR-E07](reviews.md#pr-e07)、[PR-E08](reviews.md#pr-e08)、[PR-E09](reviews.md#pr-e09)                                                                                                                                                                                                                                                                                                                                                                            |
| 30  | [PR-E10](reviews.md#pr-e10)、[PR-E11](reviews.md#pr-e11)、[PR-E12](reviews.md#pr-e12)                                                                                                                                                                                                                                                                                                                                                                            |
| 31  | [PR-E13](reviews.md#pr-e13)、[PR-E14](reviews.md#pr-e14)、[PR-E15](reviews.md#pr-e15)                                                                                                                                                                                                                                                                                                                                                                            |
| 32  | [PR-D01.release](reviews.md#pr-d01-release)、[PR-D02.release](reviews.md#pr-d02-release)、[PR-D03.release](reviews.md#pr-d03-release)、[PR-D04.release](reviews.md#pr-d04-release)、[PR-D05.release](reviews.md#pr-d05-release)、[PR-D06.release](reviews.md#pr-d06-release)、[PR-D07.release](reviews.md#pr-d07-release)、[PR-D08.release](reviews.md#pr-d08-release)、[PR-D09.release](reviews.md#pr-d09-release)、[PR-D10.release](reviews.md#pr-d10-release) |

<a id="interaction"></a>

## 交互评审范围

[PR-D08.setup](reviews.md#pr-d08-setup)、[PR-D09.setup](reviews.md#pr-d09-setup)、[PR-D10.setup](reviews.md#pr-d10-setup)、[PR-D08.messages](reviews.md#pr-d08-messages)、[PR-D09.shell](reviews.md#pr-d09-shell)、[PR-D10.text](reviews.md#pr-d10-text)、[PR-D08.composer](reviews.md#pr-d08-composer)、[PR-D09.newchat](reviews.md#pr-d09-newchat)、[PR-D10.send](reviews.md#pr-d10-send)、[PR-D08.restore](reviews.md#pr-d08-restore)、[PR-D09.search](reviews.md#pr-d09-search)、[PR-D10.focus](reviews.md#pr-d10-focus)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)、[PR-D08.M1](reviews.md#pr-d08-m1)、[PR-D09.M1](reviews.md#pr-d09-m1)、[PR-D10.M1](reviews.md#pr-d10-m1)、[PR-D08.steps](reviews.md#pr-d08-steps)、[PR-D09.tasks](reviews.md#pr-d09-tasks)、[PR-D10.list](reviews.md#pr-d10-list)、[PR-D08.failure](reviews.md#pr-d08-failure)、[PR-D09.issues](reviews.md#pr-d09-issues)、[PR-D10.problem](reviews.md#pr-d10-problem)、[PR-D08.stop](reviews.md#pr-d08-stop)、[PR-D09.close](reviews.md#pr-d09-close)、[PR-D10.cancel](reviews.md#pr-d10-cancel)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)、[PR-D08.M2](reviews.md#pr-d08-m2)、[PR-D09.M2](reviews.md#pr-d09-m2)、[PR-D10.M2](reviews.md#pr-d10-m2)、[PR-D08.card](reviews.md#pr-d08-card)、[PR-D09.alerts](reviews.md#pr-d09-alerts)、[PR-D10.approve](reviews.md#pr-d10-approve)、[PR-D08.stale](reviews.md#pr-d08-stale)、[PR-D09.tabs](reviews.md#pr-d09-tabs)、[PR-D10.refresh](reviews.md#pr-d10-refresh)、[PR-D08.preview](reviews.md#pr-d08-preview)、[PR-D09.control](reviews.md#pr-d09-control)、[PR-D10.screen](reviews.md#pr-d10-screen)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D08.M3](reviews.md#pr-d08-m3)、[PR-D09.M3](reviews.md#pr-d09-m3)、[PR-D10.M3](reviews.md#pr-d10-m3)、[PR-D08.attach](reviews.md#pr-d08-attach)、[PR-D09.picker](reviews.md#pr-d09-picker)、[PR-D10.device](reviews.md#pr-d10-device)、[PR-D08.unread](reviews.md#pr-d08-unread)、[PR-D09.schedule](reviews.md#pr-d09-schedule)、[PR-D10.push](reviews.md#pr-d10-push)、[PR-D08.clear](reviews.md#pr-d08-clear)、[PR-D09.bridge](reviews.md#pr-d09-bridge)、[PR-D10.switch](reviews.md#pr-d10-switch)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E04](reviews.md#pr-e04)、[PR-E06](reviews.md#pr-e06)、[PR-E10](reviews.md#pr-e10)、[PR-E11](reviews.md#pr-e11)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)

## 逐项核对

每次先在本次开发所基于的主干上运行相同样例，记录提交、环境和原始计数 B。新能力不存在时写明缺少旧路径，记录可比较的原有动作。下列上限是验收要求。完成前保存实际计数与 B，不能预填通过或声称更快。文档卡核对缺漏数，时间与费用样本不足时保留未验证状态。

<a id="pr-d01-prep"></a>

### PR-D01.prep　契约与验收 · 源码追踪与样本

第 1 层 · D01 · 160 分钟 · [D01-001](../tasks/D01/D01-001.md)、[D01-002](../tasks/D01/D01-002.md)、[D01-003](../tasks/D01/D01-003.md)、[D01-004](../tasks/D01/D01-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D01-1.md`、`docs/super-agent/implementation/D01-2.md`、`docs/super-agent/implementation/D01-3.md`、`docs/super-agent/implementation/D01-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 契约与验收、记录可复用的错误与取消路径 · 契约与验收、列出四个接入点及参数来源 · 契约与验收、保存「生成分域请求键」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D01-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 sendHasContent 对照 packages/contracts/src/threads/events.ts，定位传入字段、真实调用者和第一个可观察输出。只有空白的目标与带合法附件的发送各走一次，不能仅按文案认定无效。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d02-prep"></a>

### PR-D02.prep　数据与恢复 · 源码追踪与样本

第 1 层 · D02 · 160 分钟 · [D02-001](../tasks/D02/D02-001.md)、[D02-002](../tasks/D02/D02-002.md)、[D02-003](../tasks/D02/D02-003.md)、[D02-004](../tasks/D02/D02-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D02-1.md`、`docs/super-agent/implementation/D02-2.md`、`docs/super-agent/implementation/D02-3.md`、`docs/super-agent/implementation/D02-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 数据与恢复、记录可复用的错误与取消路径 · 数据与恢复、列出四个接入点及参数来源 · 数据与恢复、保存「按线程序号取事件页」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D02-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 ownSentTask 对照 packages/db/prisma/schema.prisma，定位传入字段、真实调用者和第一个可观察输出。共享会话把消息并入已有运行时，发送人与运行拥有者不同，不得返回他人的私有任务。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d03-prep"></a>

### PR-D03.prep　模型与运行时 · 源码追踪与样本

第 1 层 · D03 · 160 分钟 · [D03-001](../tasks/D03/D03-001.md)、[D03-002](../tasks/D03/D03-002.md)、[D03-003](../tasks/D03/D03-003.md)、[D03-004](../tasks/D03/D03-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D03-1.md`、`docs/super-agent/implementation/D03-2.md`、`docs/super-agent/implementation/D03-3.md`、`docs/super-agent/implementation/D03-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 模型与运行时、记录可复用的错误与取消路径 · 模型与运行时、列出四个接入点及参数来源 · 模型与运行时、保存「解析计划JSON」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D03-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 execute 对照 packages/adapters/src/runs/turn/run-model-turn.ts，定位传入字段、真实调用者和第一个可观察输出。请求在首片段前取消和工具已发出后取消分别追踪，第二种不能假定未生效。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d04-prep"></a>

### PR-D04.prep　编排 · 源码追踪与样本

第 1 层 · D04 · 160 分钟 · [D04-001](../tasks/D04/D04-001.md)、[D04-002](../tasks/D04/D04-002.md)、[D04-003](../tasks/D04/D04-003.md)、[D04-004](../tasks/D04/D04-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D04-1.md`、`docs/super-agent/implementation/D04-2.md`、`docs/super-agent/implementation/D04-3.md`、`docs/super-agent/implementation/D04-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 编排、记录可复用的错误与取消路径 · 编排、列出四个接入点及参数来源 · 编排、保存「限制子任务递归」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D04-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 returnHelperOutcome 对照 packages/adapters/src/tasks/background-helpers.ts，定位传入字段、真实调用者和第一个可观察输出。同一子项回执送两次，再送回一条取消后的旧结果，找出拒绝位置或缺口。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d05-prep"></a>

### PR-D05.prep　事件与API · 源码追踪与样本

第 1 层 · D05 · 160 分钟 · [D05-001](../tasks/D05/D05-001.md)、[D05-002](../tasks/D05/D05-002.md)、[D05-003](../tasks/D05/D05-003.md)、[D05-004](../tasks/D05/D05-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D05-1.md`、`docs/super-agent/implementation/D05-2.md`、`docs/super-agent/implementation/D05-3.md`、`docs/super-agent/implementation/D05-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 事件与API、记录可复用的错误与取消路径 · 事件与API、列出四个接入点及参数来源 · 事件与API、保存「读取发送回执生成响应」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D05-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 sendThreadMessage 对照 apps/api/src/threads/thread-send.ts，定位传入字段、真实调用者和第一个可观察输出。同一 nonce 先发原内容再改内容，核对现有重放与拟新增异参冲突的差异。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d06-prep"></a>

### PR-D06.prep　计算机 · 源码追踪与样本

第 1 层 · D06 · 160 分钟 · [D06-001](../tasks/D06/D06-001.md)、[D06-002](../tasks/D06/D06-002.md)、[D06-003](../tasks/D06/D06-003.md)、[D06-004](../tasks/D06/D06-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D06-1.md`、`docs/super-agent/implementation/D06-2.md`、`docs/super-agent/implementation/D06-3.md`、`docs/super-agent/implementation/D06-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 计算机、记录可复用的错误与取消路径 · 计算机、列出四个接入点及参数来源 · 计算机、保存「复用有效实例句柄」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D06-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 E2BSandboxProvider 对照 packages/adapters/src/computers/sandbox/remote-desktop-sandbox.ts，定位传入字段、真实调用者和第一个可观察输出。分别追踪模板不存在与实例已销毁的错误分支，不能将二者都当作成功清理。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d07-prep"></a>

### PR-D07.prep　连接器 · 源码追踪与样本

第 1 层 · D07 · 160 分钟 · [D07-001](../tasks/D07/D07-001.md)、[D07-002](../tasks/D07/D07-002.md)、[D07-003](../tasks/D07/D07-003.md)、[D07-004](../tasks/D07/D07-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D07-1.md`、`docs/super-agent/implementation/D07-2.md`、`docs/super-agent/implementation/D07-3.md`、`docs/super-agent/implementation/D07-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 连接器、记录可复用的错误与取消路径 · 连接器、列出四个接入点及参数来源 · 连接器、保存「生成稳定动作请求键」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D07-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 ConnectorRegistry 对照 packages/adapters/src/providers/integration/executor/executor-approval.ts，定位传入字段、真实调用者和第一个可观察输出。无 scope、连接撤销、提交后回执未知各找一个阻断位置，禁止三者都自动重发。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d08-prep"></a>

### PR-D08.prep　聊天 · 源码追踪与样本

第 1 层 · D08 · 160 分钟 · [D08-001](../tasks/D08/D08-001.md)、[D08-002](../tasks/D08/D08-002.md)、[D08-003](../tasks/D08/D08-003.md)、[D08-004](../tasks/D08/D08-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D08-1.md`、`docs/super-agent/implementation/D08-2.md`、`docs/super-agent/implementation/D08-3.md`、`docs/super-agent/implementation/D08-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 聊天、记录可复用的错误与取消路径 · 聊天、列出四个接入点及参数来源 · 聊天、保存「关联临时消息与发送回执」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D08-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 useHelperDetails 对照 apps/web/src/pages/shell/chat/chat-column.tsx，定位传入字段、真实调用者和第一个可观察输出。断线后收到同一图片消息，追踪原始附件序位与渲染消息是否会分离。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d09-prep"></a>

### PR-D09.prep　工作台 · 源码追踪与样本

第 1 层 · D09 · 160 分钟 · [D09-001](../tasks/D09/D09-001.md)、[D09-002](../tasks/D09/D09-002.md)、[D09-003](../tasks/D09/D09-003.md)、[D09-004](../tasks/D09/D09-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D09-1.md`、`docs/super-agent/implementation/D09-2.md`、`docs/super-agent/implementation/D09-3.md`、`docs/super-agent/implementation/D09-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 工作台、记录可复用的错误与取消路径 · 工作台、列出四个接入点及参数来源 · 工作台、保存「按目录分组去重会话」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D09-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 AppRailLayout 对照 apps/web/src/pages/shell/chat/chat-column.tsx，定位传入字段、真实调用者和第一个可观察输出。展开预览后关闭侧窗，对照停止任务，确认两者不会调用同一取消操作。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d10-prep"></a>

### PR-D10.prep　移动 · 源码追踪与样本

第 1 层 · D10 · 160 分钟 · [D10-001](../tasks/D10/D10-001.md)、[D10-002](../tasks/D10/D10-002.md)、[D10-003](../tasks/D10/D10-003.md)、[D10-004](../tasks/D10/D10-004.md)

- [ ] 核对前置。从主干独立开始
- [ ] 仅改 `docs/super-agent/implementation/D10-1.md`、`docs/super-agent/implementation/D10-2.md`、`docs/super-agent/implementation/D10-3.md`、`docs/super-agent/implementation/D10-4.md`。
- [ ] 交付内容为标记调用入口和现有返回类型 · 移动、记录可复用的错误与取消路径 · 移动、列出四个接入点及参数来源 · 移动、保存「按会话保存本地草稿」的两组脱敏对照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git diff --no-index /dev/null docs/super-agent/implementation/D10-4.md | head -40`。
- [ ] 从仓库核对实际调用。从 Thread 对照 apps/mobile/app/thread.tsx，定位传入字段、真实调用者和第一个可观察输出。后台换账号后打开旧通知，找到阻止原会话写入新页面的分支。
- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。

<a id="pr-d01-setup"></a>

### PR-D01.setup　契约与验收 · 开工条件与基础实现

第 2 层 · D01 · 220 分钟 · [D01-005](../tasks/D01/D01-005.md)、[D01-006](../tasks/D01/D01-006.md)、[D01-007](../tasks/D01/D01-007.md)、[D01-008](../tasks/D01/D01-008.md)

- [ ] 核对前置。[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/commands.ts`、`packages/contracts/src/index.ts`、`docs/super-agent/implementation/D01-setup-3.md`。
- [ ] 交付内容为从原型提取带版本命令类型、增加审批必须指定效果引用的校验、在共享入口导出命令、跑契约检查并记录无效命令结果。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node check.mjs`。
- [ ] [D01-005](../tasks/D01/D01-005.md) 实际走查。从 poc/contracts.ts 提取命令的公共字段和允许动作，沿用共享 ID 类型。留存「从原型提取带版本命令类型」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。拒绝样本生成的可执行命令为零。
- [ ] [D01-006](../tasks/D01/D01-006.md) 实际走查。对批准和拒绝都要求效果引用，普通暂停不要求。留存「增加审批必须指定效果引用的校验」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。缺目标的决定通过数为零。
- [ ] [D01-007](../tasks/D01/D01-007.md) 实际走查。按仓库约定暴露命令与类型，消费者只从公共入口导入。留存「在共享入口导出命令」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。重复导出名为零。
- [ ] [D01-008](../tasks/D01/D01-008.md) 实际走查。运行原型并从共享入口分别传入有效和无效样本，记下分支与拒绝字段。留存「跑契约检查并记录无效命令结果」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。六次输入应有三次通过和三次明确拒绝。

<a id="pr-d02-setup"></a>

### PR-D02.setup　数据与恢复 · 开工条件与基础实现

第 2 层 · D02 · 220 分钟 · [D02-005](../tasks/D02/D02-005.md)、[D02-006](../tasks/D02/D02-006.md)、[D02-007](../tasks/D02/D02-007.md)、[D02-008](../tasks/D02/D02-008.md)

- [ ] 核对前置。[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/20270104150000_agent_plan/migration.sql`。
- [ ] 交付内容为按已评审草案追加计划表、追加步骤表及唯一约束、追加收件箱和交付表的复合键、在隔离库生成只增迁移并核对旧代码可读。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm --filter @rakazo/db exec prisma validate`。
- [ ] [D02-005](../tasks/D02/D02-005.md) 实际走查。按 data.md 增加计划头与版本列，保留旧 Task 字段可读。留存「按已评审草案追加计划表」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。每个 taskId 的计划头不超过一条。
- [ ] [D02-006](../tasks/D02/D02-006.md) 实际走查。以任务、代数和步骤键做复合主键，约束子 Run 引用。留存「追加步骤表及唯一约束」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。三个不同复合键恰好写三行。
- [ ] [D02-007](../tasks/D02/D02-007.md) 实际走查。为输入按来源去重，为交付按接收者、渠道、语义键去重，复查查询索引。留存「追加收件箱和交付表的复合键」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。一个来源记录，两条不同目标的交付记录。
- [ ] [D02-008](../tasks/D02/D02-008.md) 实际走查。生成只增的迁移 SQL，在隔离实例应用后用旧版读取一份任务。留存「在隔离库生成只增迁移并核对旧代码可读」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。旧任务丢失数和重复根绑定均为零。

<a id="pr-d03-setup"></a>

### PR-D03.setup　模型与运行时 · 开工条件与基础实现

第 2 层 · D03 · 220 分钟 · [D03-005](../tasks/D03/D03-005.md)、[D03-006](../tasks/D03/D03-006.md)、[D03-007](../tasks/D03/D03-007.md)、[D03-008](../tasks/D03/D03-008.md)

- [ ] 核对前置。[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/model.ts`、`docs/super-agent/implementation/D03-setup-3.md`。
- [ ] 交付内容为注册可选Mastra动态加载函数、用既有模型配置构造模型选择输入、用固定模型跑一次结构化规划、记录Pi与候选路径的同输入结果差异。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node compare.mjs`。
- [ ] [D03-005](../tasks/D03/D03-005.md) 实际走查。只在已启用且需要规划的分支动态载入已锁定的 Mastra 模块。留存「注册可选Mastra动态加载函数」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。关闭规划时额外模型请求为零。
- [ ] [D03-006](../tasks/D03/D03-006.md) 实际走查。从共享连接设置读取可用模型及能力，在服务端生成候选模型输入。留存「用既有模型配置构造模型选择输入」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。输出含凭据的字段为零。
- [ ] [D03-007](../tasks/D03/D03-007.md) 实际走查。组装候选输出解析，等待完整流结束才读取步骤。留存「用固定模型跑一次结构化规划」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。候选计划生成阶段子运行和工具调用均为零。
- [ ] [D03-008](../tasks/D03/D03-008.md) 实际走查。运行 compare.mjs，列出 A、B、C 结果、调用边界及桩差异。留存「记录Pi与候选路径的同输入结果差异」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。三种路径的结果偏差为零。

<a id="pr-d04-setup"></a>

### PR-D04.setup　编排 · 开工条件与基础实现

第 2 层 · D04 · 220 分钟 · [D04-005](../tasks/D04/D04-005.md)、[D04-006](../tasks/D04/D04-006.md)、[D04-007](../tasks/D04/D04-007.md)、[D04-008](../tasks/D04/D04-008.md)

- [ ] 核对前置。[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/fixtures.ts`、`docs/super-agent/implementation/D04-setup-3.md`。
- [ ] 交付内容为保存三文件无敏感数据样例、保存两成功一失败回执、固定并行屏障时间顺序样例、保存取消后迟到结果样例。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/background-helpers.test.ts`。
- [ ] [D04-005](../tasks/D04/D04-005.md) 实际走查。写明每份内容 2、3、4、版本和预期来源顺序。留存「保存三文件无敏感数据样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一来源在汇总中出现一次。
- [ ] [D04-006](../tasks/D04/D04-006.md) 实际走查。为三条回执写入不同步骤键与尝试号，区分可重试和未知结果。留存「保存两成功一失败回执」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。成功的两项需要重做的次数为零。
- [ ] [D04-007](../tasks/D04/D04-007.md) 实际走查。令 B 在 20 回传，A 在 30 回传，C 最早在 30 启动。留存「固定并行屏障时间顺序样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。正常样例 C 在前置完成前的启动数为零。
- [ ] [D04-008](../tasks/D04/D04-008.md) 实际走查。在版本 4 记录取消，再追加 A 的版本 3 成功回执。留存「保存取消后迟到结果样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。取消后的新增分派和交付均为零。

<a id="pr-d05-setup"></a>

### PR-D05.setup　事件与API · 开工条件与基础实现

第 2 层 · D05 · 220 分钟 · [D05-005](../tasks/D05/D05-005.md)、[D05-006](../tasks/D05/D05-006.md)、[D05-007](../tasks/D05/D05-007.md)、[D05-008](../tasks/D05/D05-008.md)

- [ ] 核对前置。[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `apps/api/src/threads/super-agent/fixture.ts`、`docs/super-agent/implementation/D05-setup-3.md`。
- [ ] 交付内容为构造消息开始和结束事件、加入一条工具事件及返回、生成丢包重连样例、导出供客户端使用的无账号JSON快照。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node server.mjs`。
- [ ] [D05-005](../tasks/D05/D05-005.md) 实际走查。依次建立开始、正文两片、结束和运行终态，用稳定键编号。留存「构造消息开始和结束事件」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。一个流只有一次开始和一次结束。
- [ ] [D05-006](../tasks/D05/D05-006.md) 实际走查。用同一个 k1 串起调用、参数结束和返回，去掉敏感字段。留存「加入一条工具事件及返回」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。配对后孤立结果为零。
- [ ] [D05-007](../tasks/D05/D05-007.md) 实际走查。第一批只送 1、3，补读后再送 2、3、4，记录水位。留存「生成丢包重连样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。补读一次，最终四条不同序号。
- [ ] [D05-008](../tasks/D05/D05-008.md) 实际走查。生成不含真实账户的快照，记录每份输入与预期可见序列，让 Web 和移动读同一份。留存「导出供客户端使用的无账号JSON快照」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。三份快照均可解析且隐私字段为零。

<a id="pr-d06-setup"></a>

### PR-D06.setup　计算机 · 开工条件与基础实现

第 2 层 · D06 · 220 分钟 · [D06-005](../tasks/D06/D06-005.md)、[D06-006](../tasks/D06/D06-006.md)、[D06-007](../tasks/D06/D06-007.md)、[D06-008](../tasks/D06/D06-008.md)

- [ ] 核对前置。[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `docs/super-agent/implementation/D06-setup-0.md`、`docs/super-agent/implementation/D06-setup-1.md`、`docs/super-agent/implementation/D06-setup-2.md`、`docs/super-agent/implementation/D06-setup-3.md`。
- [ ] 交付内容为在已交付KVM主机核对模板与超时配置、使用测试模板创建并释放一个实例、验证测试桌面截图并记录尺寸、用测试文件确认读回后删除实例。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/e2b/e2b-sandbox.test.ts`。
- [ ] [D06-005](../tasks/D06/D06-005.md) 实际走查。核对模板 ID 的脱敏别名、正超时和截图能力，标明未支持的项目。留存「在已交付KVM主机核对模板与超时配置」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。本次只读检查创建实例为零。
- [ ] [D06-006](../tasks/D06/D06-006.md) 实际走查。创建一台测试实例，记录句柄别名，在 finally 路径释放并查询结束状态。留存「使用测试模板创建并释放一个实例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。成功路径恰好创建一台，退出后遗留零台。
- [ ] [D06-007](../tasks/D06/D06-007.md) 实际走查。截图并比对实际宽高、四角位置与声明的屏幕能力，结束后释放实例。留存「验证测试桌面截图并记录尺寸」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。有效首帧一张，测试退出后运行实例为零。
- [ ] [D06-008](../tasks/D06/D06-008.md) 实际走查。上传后在实例内按授权引用读回，比较长度及摘要后释放测试资源。留存「用测试文件确认读回后删除实例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。读回恰为 64 字节，残留实例零台。

<a id="pr-d07-setup"></a>

### PR-D07.setup　连接器 · 开工条件与基础实现

第 2 层 · D07 · 220 分钟 · [D07-005](../tasks/D07/D07-005.md)、[D07-006](../tasks/D07/D07-006.md)、[D07-007](../tasks/D07/D07-007.md)、[D07-008](../tasks/D07/D07-008.md)

- [ ] 核对前置。[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/descriptor.ts`、`docs/super-agent/implementation/D07-setup-2.md`、`docs/super-agent/implementation/D07-setup-3.md`。
- [ ] 交付内容为核对自托管测试目录动作格式、登记默认关闭的连接能力、保存测试授权成功的脱敏回调、保存撤销后读取失败样例。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node lab.mjs`。
- [ ] [D07-005](../tasks/D07/D07-005.md) 实际走查。对照动作名、input schema、必要 scopes 与连接引用，记录服务是否支持。留存「核对自托管测试目录动作格式」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。目录读取不应执行任何业务动作。
- [ ] [D07-006](../tasks/D07/D07-006.md) 实际走查。声明默认关闭、能力与连接路径，保持旧入口默认值。留存「登记默认关闭的连接能力」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。默认状态下对网关请求为零。
- [ ] [D07-007](../tasks/D07/D07-007.md) 实际走查。只保留成员别名、过期时间和请求引用，记录回调前后的授权代数。留存「保存测试授权成功的脱敏回调」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一回调最多确认一次。
- [ ] [D07-008](../tasks/D07/D07-008.md) 实际走查。先查目录再发起只读动作，记录本地阻止或上游拒绝与回读状态。留存「保存撤销后读取失败样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。撤权后的成功读取和自动重试都为零。

<a id="pr-d08-setup"></a>

### PR-D08.setup　聊天 · 开工条件与基础实现

第 2 层 · D08 · 220 分钟 · [D08-005](../tasks/D08/D08-005.md)、[D08-006](../tasks/D08/D08-006.md)、[D08-007](../tasks/D08/D08-007.md)、[D08-008](../tasks/D08/D08-008.md)

- [ ] 核对前置。[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/adapter.ts`、`docs/super-agent/implementation/D08-setup-3.md`。
- [ ] 交付内容为对固定消息调用官方转换器、映射一个工具结果、验证附件引用不会被序列化为路径、记录官方与外部状态适配器的重放差异。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node lab.mjs`。
- [ ] [D08-005](../tasks/D08/D08-005.md) 实际走查。用官方转换器往返一次，核对正文、角色、键与次序。留存「对固定消息调用官方转换器」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。转换前后文本条数均为二。
- [ ] [D08-006](../tasks/D08/D08-006.md) 实际走查。将调用和结果映射为一个展示块，另存领域原始值。留存「映射一个工具结果」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。相同调用键只有一个可见块。
- [ ] [D08-007](../tasks/D08/D08-007.md) 实际走查。按消息键和原始部件序位恢复图像引用，比较官方往返结果。留存「验证附件引用不会被序列化为路径」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。恢复后图像一次，未授权图像零次。
- [ ] [D08-008](../tasks/D08/D08-008.md) 实际走查。比较中断、重复正文、附件位置与卸载后订阅数。留存「记录官方与外部状态适配器的重放差异」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。重放后额外消息和卸载后残留订阅均为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-setup"></a>

### PR-D09.setup　工作台 · 开工条件与基础实现

第 2 层 · D09 · 220 分钟 · [D09-005](../tasks/D09/D09-005.md)、[D09-006](../tasks/D09/D09-006.md)、[D09-007](../tasks/D09/D09-007.md)、[D09-008](../tasks/D09/D09-008.md)

- [ ] 核对前置。[PR-D09.prep](reviews.md#pr-d09-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D10.prep](reviews.md#pr-d10-prep)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/frame.tsx`、`docs/super-agent/implementation/D09-setup-2.md`、`docs/super-agent/implementation/D09-setup-3.md`。
- [ ] 交付内容为从Astryx模板提取布局容器、接入现有主题语义映射、核对浅色和深色文字可读性、在Electron验证窄窗收起。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `cd docs/super-agent/poc && node ui.mjs`。
- [ ] [D09-005](../tasks/D09/D09-005.md) 实际走查。仅提取导航、正文与预览的容器层级，保留原尺寸关系。留存「从Astryx模板提取布局容器」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一会话只挂载一个聊天容器。
- [ ] [D09-006](../tasks/D09/D09-006.md) 实际走查。把背景、前景、分隔线和焦点映射到已有语义令牌，隔离模板重置样式。留存「接入现有主题语义映射」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。一次主题切换新增消息请求为零。
- [ ] [D09-007](../tasks/D09/D09-007.md) 实际走查。在浅色和深色下依次 Tab 经过工作区、正文和预览，保存脱敏对照。留存「核对浅色和深色文字可读性」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。两个主题的不可达主要操作均为零。
- [ ] [D09-008](../tasks/D09/D09-008.md) 实际走查。收窄窗口后返回正文，再恢复宽度，记录选中项和焦点。留存「在Electron验证窄窗收起」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。缩放前后同一任务，额外取消请求为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-setup"></a>

### PR-D10.setup　移动 · 开工条件与基础实现

第 2 层 · D10 · 220 分钟 · [D10-005](../tasks/D10/D10-005.md)、[D10-006](../tasks/D10/D10-006.md)、[D10-007](../tasks/D10/D10-007.md)、[D10-008](../tasks/D10/D10-008.md)

- [ ] 核对前置。[PR-D10.prep](reviews.md#pr-d10-prep)、[PR-D01.prep](reviews.md#pr-d01-prep)、[PR-D02.prep](reviews.md#pr-d02-prep)、[PR-D03.prep](reviews.md#pr-d03-prep)、[PR-D04.prep](reviews.md#pr-d04-prep)、[PR-D05.prep](reviews.md#pr-d05-prep)、[PR-D06.prep](reviews.md#pr-d06-prep)、[PR-D07.prep](reviews.md#pr-d07-prep)、[PR-D08.prep](reviews.md#pr-d08-prep)、[PR-D09.prep](reviews.md#pr-d09-prep)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/sample.ts`、`docs/super-agent/implementation/D10-setup-2.md`、`docs/super-agent/implementation/D10-setup-3.md`。
- [ ] 交付内容为加载脱敏快照到本地样例、映射一条审批事件到原生动作、在iOS模拟器记录原生确认流程、在Android模拟器记录返回操作。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec tsc --noEmit -p apps/mobile/tsconfig.json`。
- [ ] [D10-005](../tasks/D10/D10-005.md) 实际走查。把脱敏快照映射为原生列表可读取的数据，保留部件序位。留存「加载脱敏快照到本地样例」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。加载一份快照不触发第二次发送。
- [ ] [D10-006](../tasks/D10/D10-006.md) 实际走查。把批准、拒绝和用户关闭映射为三种原生回调，保留原引用。留存「映射一条审批事件到原生动作」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。关闭时写请求为零，确认时至多一次。
- [ ] [D10-007](../tasks/D10/D10-007.md) 实际走查。点确认并在另一次操作中取消，记录两次请求计数，检查返回焦点。留存「在iOS模拟器记录原生确认流程」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。两轮操作累计一个有效提交。
- [ ] [D10-008](../tasks/D10/D10-008.md) 实际走查。按系统返回键，再重新进入会话检查决定状态和草稿。留存「在Android模拟器记录返回操作」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。系统返回导致的提交为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-intent"></a>

### PR-D01.intent　把直接回答映射为reply

第 3 层 · D01 · 150 分钟 · [D01-009](../tasks/D01/D01-009.md)、[D01-010](../tasks/D01/D01-010.md)、[D01-011](../tasks/D01/D01-011.md)

- [ ] 核对前置。[PR-D01.setup](reviews.md#pr-d01-setup)、[PR-D02.setup](reviews.md#pr-d02-setup)、[PR-D03.setup](reviews.md#pr-d03-setup)、[PR-D04.setup](reviews.md#pr-d04-setup)、[PR-D05.setup](reviews.md#pr-d05-setup)、[PR-D06.setup](reviews.md#pr-d06-setup)、[PR-D07.setup](reviews.md#pr-d07-setup)、[PR-D08.setup](reviews.md#pr-d08-setup)、[PR-D09.setup](reviews.md#pr-d09-setup)、[PR-D10.setup](reviews.md#pr-d10-setup)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/intent.ts`、`packages/contracts/src/threads/super-agent/intent.test.ts`。
- [ ] 交付内容为把直接回答映射为reply。消费结构化 reply 判定；空白目标不产生 dispatch，禁止按问候词匹配。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/intent.test.ts`。
- [ ] [D01-009](../tasks/D01/D01-009.md) 实际走查。在空会话发送问候，令当前回合返回 reply，再在决策入口把目标替换为空白。记录路由返回值和本轮新增计划数，确认问候可直接回复，空白目标无可执行路由。
- [ ] 对照基线 B。同一回合重复校验 3 次，任一次创建计划或委派即失败。

<a id="pr-d01-graph"></a>

### PR-D01.graph　校验拓扑顺序

第 4 层 · D01 · 150 分钟 · [D01-012](../tasks/D01/D01-012.md)、[D01-013](../tasks/D01/D01-013.md)、[D01-014](../tasks/D01/D01-014.md)

- [ ] 核对前置。[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/graph.ts`、`packages/contracts/src/threads/super-agent/graph.test.ts`。
- [ ] 交付内容为校验拓扑顺序。顺序遍历并维护已出现键集合；未见前置或重复键返回问题索引。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/graph.test.ts`。
- [ ] [D01-012](../tasks/D01/D01-012.md) 实际走查。在规划器依次送入提取材料的 A 和汇总的 B，第二次让 B 依赖自己。保存每次通过校验的键序列，在错误列表核对自环指向从零计数的第 1 项，B 未加入已见集合。
- [ ] 对照基线 B。含 12 步的顺序链只需访问 12 行，遇第 2 行自环仍读取第 3 行即失败。

<a id="pr-d02-receipt"></a>

### PR-D02.receipt　按成员查找已有发送回执

第 4 层 · D02 · 150 分钟 · [D02-009](../tasks/D02/D02-009.md)、[D02-010](../tasks/D02/D02-010.md)、[D02-011](../tasks/D02/D02-011.md)

- [ ] 核对前置。[PR-D02.setup](reviews.md#pr-d02-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/receipt.ts`、`packages/adapters/src/runs/lifecycle/super-agent/receipt.test.ts`。
- [ ] 交付内容为按成员查找已有发送回执。先核验成员，再按线程与 nonce 读回执，比较原发送人。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/receipt.test.ts`。
- [ ] [D02-009](../tasks/D02/D02-009.md) 实际走查。在共享会话保存一次发送回执，模拟首次应答丢失后由原成员重试，再由同空间另一成员查询相同 nonce。按线程和 nonce 清点 Message 行，核对原发送者看到原任务与序号，另一人看不到该回执。
- [ ] 对照基线 B。同一成员并发重试 4 次，若累计超过 1 条消息或 1 个根任务即失败。

<a id="pr-d03-fast"></a>

### PR-D03.fast　保留普通Pi回答分支

第 4 层 · D03 · 150 分钟 · [D03-009](../tasks/D03/D03-009.md)、[D03-010](../tasks/D03/D03-010.md)、[D03-011](../tasks/D03/D03-011.md)

- [ ] 核对前置。[PR-D03.setup](reviews.md#pr-d03-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/fast.ts`、`packages/adapters/src/runs/turn/super-agent/fast.test.ts`。
- [ ] 交付内容为保留普通Pi回答分支。直接回复沿用当前回合，记录模型调用次数确保没有第二次规划。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/fast.test.ts`。
- [ ] [D03-009](../tasks/D03/D03-009.md) 实际走查。从空会话发送问候，让测试模型在本轮直接作答，再在模型流打开前取消同样的请求。按 runId 比对 Pi 请求次数、规划器请求次数与可见回复，正常有一条正文，提前取消没有调用。
- [ ] 对照基线 B。单轮直接问答调用模型超过 1 次或触发 1 次额外规划即失败。

<a id="pr-d04-route"></a>

### PR-D04.route　解析模型的结构化路由决定

第 4 层 · D04 · 150 分钟 · [D04-009](../tasks/D04/D04-009.md)、[D04-010](../tasks/D04/D04-010.md)、[D04-011](../tasks/D04/D04-011.md)

- [ ] 核对前置。[PR-D04.setup](reviews.md#pr-d04-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/route.ts`、`packages/adapters/src/tasks/super-agent/route.test.ts`。
- [ ] 交付内容为解析模型的结构化路由决定。按 reply、plan、ask 分流，未知值返回结构化问题，禁止静默派发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/route.test.ts`。
- [ ] [D04-009](../tasks/D04/D04-009.md) 实际走查。在当前模型回合结束时交给协调器一条直接回复决定，再保持目标不变，把模式改成未定义的 sendNow。按同一运行记录返回的路由、问题字段与新增 helper 数，正常进入回复，未知模式只能返回 decision 校验错误。
- [ ] 对照基线 B。把未知模式连续送入 4 次，创建 1 个计划或启动 1 个助手即失败。

<a id="pr-d05-start"></a>

### PR-D05.start　映射运行开始事件

第 4 层 · D05 · 150 分钟 · [D05-009](../tasks/D05/D05-009.md)、[D05-010](../tasks/D05/D05-010.md)、[D05-011](../tasks/D05/D05-011.md)

- [ ] 核对前置。[PR-D05.setup](reviews.md#pr-d05-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `apps/api/src/threads/super-agent/start.ts`、`apps/api/src/threads/super-agent/start.test.ts`。
- [ ] 交付内容为映射运行开始事件。映射 RUN_STARTED，按同一运行的首帧设置已开始标记。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/start.test.ts`。
- [ ] [D05-009](../tasks/D05/D05-009.md) 实际走查。在空会话交办绘制路线图，订阅运行事件，再把第 7 条开始记录送入同一投影器。按会话和运行分组核对帧清单，首次增加 1 条 RUN_STARTED，重放后已开始集合仍只有原运行。
- [ ] 对照基线 B。同一开始事件重放 5 次，累计出现第 2 条开始帧即失败。

<a id="pr-d06-profile"></a>

### PR-D06.profile　解析可用沙箱能力

第 4 层 · D06 · 150 分钟 · [D06-009](../tasks/D06/D06-009.md)、[D06-010](../tasks/D06/D06-010.md)、[D06-011](../tasks/D06/D06-011.md)

- [ ] 核对前置。[PR-D06.setup](reviews.md#pr-d06-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/profile.ts`、`packages/adapters/src/providers/computer/cube/super-agent/profile.test.ts`。
- [ ] 交付内容为解析可用沙箱能力。只在配置完整且显式启用时返回可连接能力，探测失败标不可用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/profile.test.ts`。
- [ ] [D06-009](../tasks/D06/D06-009.md) 实际走查。在计算机连接设置中启用测试配置，让模拟端点只确认截图和键盘能力，再去掉桌面模板重新保存。记录配置校验结果、探测请求次数和可用能力名，完整配置不列暂停，缺模板时不探测也不显示可连接。
- [ ] 对照基线 B。连续校验 3 次缺模板配置，发出 1 次探测或创建 1 个实例即失败。

<a id="pr-d07-catalog"></a>

### PR-D07.catalog　将目录动作转成候选项

第 4 层 · D07 · 150 分钟 · [D07-009](../tasks/D07/D07-009.md)、[D07-010](../tasks/D07/D07-010.md)、[D07-011](../tasks/D07/D07-011.md)

- [ ] 核对前置。[PR-D07.setup](reviews.md#pr-d07-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/catalog.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/catalog.test.ts`。
- [ ] 交付内容为将目录动作转成候选项。解析目录中的动作标识、输入与授权范围，丢弃无结构条目。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/catalog.test.ts`。
- [ ] [D07-009](../tasks/D07/D07-009.md) 实际走查。在测试连接的动作目录导入读取本人资料的条目，移去输入声明后用同一目录键刷新。比对任务可选动作和输入描述，完整条目含名称、布尔必填项与只读范围，缺声明时旧候选也被移除。
- [ ] 对照基线 B。同一份目录连续刷新 4 次，出现第 2 个同名动作或保留 1 个无输入声明的动作即失败。

<a id="pr-d08-messages"></a>

### PR-D08.messages　把文本消息交给官方转换器

第 4 层 · D08 · 150 分钟 · [D08-009](../tasks/D08/D08-009.md)、[D08-010](../tasks/D08/D08-010.md)、[D08-011](../tasks/D08/D08-011.md)

- [ ] 核对前置。[PR-D08.setup](reviews.md#pr-d08-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/messages.tsx`、`apps/web/src/pages/shell/chat/super-agent/messages.test.ts`。
- [ ] 交付内容为把文本消息交给官方转换器。用官方转换器映射正文，保留原始附件序位和消息键。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/messages.test.ts`。
- [ ] [D08-009](../tasks/D08/D08-009.md) 实际走查。在聊天列附表提问再追问合计，让末次回复分别返回文字和空串，先保留附件序位，再用官方转换器处理非空正文。对照转换前后的消息键和末行文本，确认空回复只留下三行，首条消息的附件仍在第二个部件位置。
- [ ] 对照基线 B。同一快照送入转换器 3 次，正文最多 4 行，表格标签超过 1 个即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-shell"></a>

### PR-D09.shell　切换导航与会话布局

第 4 层 · D09 · 150 分钟 · [D09-009](../tasks/D09/D09-009.md)、[D09-010](../tasks/D09/D09-010.md)、[D09-011](../tasks/D09/D09-011.md)

- [ ] 核对前置。[PR-D09.setup](reviews.md#pr-d09-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/shell.tsx`、`apps/web/src/pages/shell/super-agent/shell.test.ts`。
- [ ] 交付内容为切换导航与会话布局。按可用宽度切换布局，窄屏仅保留当前内容层。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/shell.test.ts`。
- [ ] [D09-009](../tasks/D09/D09-009.md) 实际走查。在宽窗选中报价会话，将可用宽度收至 390 像素，检查正文仍是原会话且列表已收起。保存两种宽度下可见栏及键盘焦点顺序，确认窄窗的隐藏列表没有可聚焦项。
- [ ] 对照基线 B。在两种宽度间往返 3 次，窄窗同时出现 2 层内容或会话切换 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-text"></a>

### PR-D10.text　将助手文本转为原生消息行

第 4 层 · D10 · 150 分钟 · [D10-009](../tasks/D10/D10-009.md)、[D10-010](../tasks/D10/D10-010.md)、[D10-011](../tasks/D10/D10-011.md)

- [ ] 核对前置。[PR-D10.setup](reviews.md#pr-d10-setup)、[PR-D01.intent](reviews.md#pr-d01-intent)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/text.tsx`、`apps/mobile/components/thread/super-agent/text.test.ts`。
- [ ] 交付内容为将助手文本转为原生消息行。按原顺序组合文本，空片段不另建原生行。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/text.test.ts`。
- [ ] [D10-009](../tasks/D10/D10-009.md) 实际走查。在手机会话连续接收同一条回复的两段文字，再将首段改为空串，检查气泡和朗读内容。对照消息键、原生列表行数与无障碍朗读文本，首段为空时只读出第二段。
- [ ] 对照基线 B。在两段之间插入 5 个空片段，产生第 2 个气泡或丢失 1 个有效字即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-cursor"></a>

### PR-D01.cursor　定义会话游标比较

第 5 层 · D01 · 150 分钟 · [D01-015](../tasks/D01/D01-015.md)、[D01-016](../tasks/D01/D01-016.md)、[D01-017](../tasks/D01/D01-017.md)

- [ ] 核对前置。[PR-D01.graph](reviews.md#pr-d01-graph)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/cursor.ts`、`packages/contracts/src/threads/super-agent/cursor.test.ts`。
- [ ] 交付内容为定义会话游标比较。先核对线程再比较水位，返回 advance、duplicate 或 gap。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/cursor.test.ts`。
- [ ] [D01-015](../tasks/D01/D01-015.md) 实际走查。桌面保存松林会话水位 8 后重连，先推送本会话第 9 条事件，再从相同初态换成河流会话的第 9 条。截取松林会话的游标和事件应用次数，前者推进至 9，跨会话时保留 8 且没有应用正文。
- [ ] 对照基线 B。同一会话连续重放第 9 条 5 次，若水位写入超过 1 次即失败。

<a id="pr-d02-root"></a>

### PR-D02.root　查找当前用户根任务

第 5 层 · D02 · 150 分钟 · [D02-012](../tasks/D02/D02-012.md)、[D02-013](../tasks/D02/D02-013.md)、[D02-014](../tasks/D02/D02-014.md)

- [ ] 核对前置。[PR-D02.receipt](reviews.md#pr-d02-receipt)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/root.ts`、`packages/adapters/src/runs/lifecycle/super-agent/root.test.ts`。
- [ ] 交付内容为查找当前用户根任务。对照 ownSentTask，取本人消息关联的任务，不能直接信任共享 run。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/root.test.ts`。
- [ ] [D02-012](../tasks/D02/D02-012.md) 实际走查。在共享会话发送合计请求，分别让消息归入本人运行和另一成员正在处理的运行，回读消息所对应的任务。比对 Message.runId、Run.userId 和返回的任务键，第二次应返回空且未为他人的运行建立根任务映射。
- [ ] 对照基线 B。重复查询同一消息 5 次，若产生 1 条新任务或其他成员的任务键出现 1 次即失败。

<a id="pr-d03-model"></a>

### PR-D03.model　读取当前连接模型

第 5 层 · D03 · 150 分钟 · [D03-012](../tasks/D03/D03-012.md)、[D03-013](../tasks/D03/D03-013.md)、[D03-014](../tasks/D03/D03-014.md)

- [ ] 核对前置。[PR-D03.fast](reviews.md#pr-d03-fast)、[PR-D03.setup](reviews.md#pr-d03-setup)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/model.ts`、`packages/adapters/src/runs/turn/super-agent/model.test.ts`。
- [ ] 交付内容为读取当前连接模型。由授权连接解析模型引用并核对结构化输出能力，缺失时回旧路径。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/model.test.ts`。
- [ ] [D03-012](../tasks/D03/D03-012.md) 实际走查。在测试空间为规划回合选用带结构化输出的连接，撤下该连接后重开相同的材料比较请求。保存模型解析结果与实际调用分支，正常只见 model-study，缺连接时规划不可用且原 Pi 路径可选。
- [ ] 对照基线 B。缺连接时连续解析 3 次，出现 1 次规划请求或自动借用 1 个其他成员的连接即失败。

<a id="pr-d04-normalize"></a>

### PR-D04.normalize　规范步骤键与目标

第 5 层 · D04 · 150 分钟 · [D04-012](../tasks/D04/D04-012.md)、[D04-013](../tasks/D04/D04-013.md)、[D04-014](../tasks/D04/D04-014.md)

- [ ] 核对前置。[PR-D04.route](reviews.md#pr-d04-route)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/normalize.ts`、`packages/adapters/src/tasks/super-agent/normalize.test.ts`。
- [ ] 交付内容为规范步骤键与目标。去首尾空格后再判空和判重，不改变用户正文内部字符。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/normalize.test.ts`。
- [ ] [D04-012](../tasks/D04/D04-012.md) 实际走查。在步骤录入入口粘贴含首尾空格的键和目标，保留目标中间的两个空格，再用全空白的目标重新录入。逐字比对规范化结果，确认 price 无外侧空格、A 与 B 间仍有两个空格，空目标不占用步骤键。
- [ ] 对照基线 B。将同一规范化结果重复处理 3 次，出现 1 处内部字符变化或同键入表超过 1 次即失败。

<a id="pr-d05-sequence"></a>

### PR-D05.sequence　计算连续事件窗口

第 5 层 · D05 · 150 分钟 · [D05-012](../tasks/D05/D05-012.md)、[D05-013](../tasks/D05/D05-013.md)、[D05-014](../tasks/D05/D05-014.md)

- [ ] 核对前置。[PR-D05.start](reviews.md#pr-d05-start)
- [ ] 仅改 `apps/api/src/threads/super-agent/sequence.ts`、`apps/api/src/threads/super-agent/sequence.test.ts`。
- [ ] 交付内容为计算连续事件窗口。按可见水位推进，重复丢弃，发现未解释缺口先回读。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/sequence.test.ts`。
- [ ] [D05-012](../tasks/D05/D05-012.md) 实际走查。让桌面重连并补读会话，先传第 1、2 条，再从同一起点只给第 1、3 条，确认第 3 条等补读后才显示。比对补读参数、实际投影序号和保存的游标，完整页到 2，缺口未获过滤说明时停在 1。
- [ ] 对照基线 B。第 2 条仍在补读时再送 3 次第 3 条，并行补读超过 1 个或提前应用第 3 条即失败。

<a id="pr-d06-timeout"></a>

### PR-D06.timeout　限定实例存活时间

第 5 层 · D06 · 150 分钟 · [D06-012](../tasks/D06/D06-012.md)、[D06-013](../tasks/D06/D06-013.md)、[D06-014](../tasks/D06/D06-014.md)

- [ ] 核对前置。[PR-D06.profile](reviews.md#pr-d06-profile)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/timeout.ts`、`packages/adapters/src/providers/computer/cube/super-agent/timeout.test.ts`。
- [ ] 交付内容为限定实例存活时间。统一毫秒单位，拒绝非正值并限制到允许上限。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/timeout.test.ts`。
- [ ] [D06-012](../tasks/D06/D06-012.md) 实际走查。在桌面创建入口填入 90000 毫秒，再改为 0，截取组装创建请求前的时限校验结果。核对校验输出和模拟 SDK 的参数，正值原样传递，零值不发创建请求也不退回默认时限。
- [ ] 对照基线 B。并发校验 3 个 180000 毫秒的请求，任一输出超过 120000 毫秒或被再次乘以 1000 即失败。

<a id="pr-d07-alias"></a>

### PR-D07.alias　选择已授权连接引用

第 5 层 · D07 · 150 分钟 · [D07-012](../tasks/D07/D07-012.md)、[D07-013](../tasks/D07/D07-013.md)、[D07-014](../tasks/D07/D07-014.md)

- [ ] 核对前置。[PR-D07.catalog](reviews.md#pr-d07-catalog)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/alias.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/alias.test.ts`。
- [ ] 交付内容为选择已授权连接引用。过滤不属于该成员的连接，再按候选数返回选择状态。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/alias.test.ts`。
- [ ] [D07-012](../tasks/D07/D07-012.md) 实际走查。甲在会话选择表格服务，先只连接预算用表，再加一份复核用表，乙的私人连接始终保留在测试数据中。比对候选别名和选中的连接引用，单项时自动选择预算用表，两项时等待甲选择，两次都看不到乙的连接。
- [ ] 对照基线 B。甲有 2 份可选表时重复打开 3 次，自动执行 1 次动作或泄露 1 个乙的别名即失败。

<a id="pr-d08-composer"></a>

### PR-D08.composer　映射提交中的输入状态

第 5 层 · D08 · 150 分钟 · [D08-012](../tasks/D08/D08-012.md)、[D08-013](../tasks/D08/D08-013.md)、[D08-014](../tasks/D08/D08-014.md)

- [ ] 核对前置。[PR-D08.messages](reviews.md#pr-d08-messages)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/composer.tsx`、`apps/web/src/pages/shell/chat/super-agent/composer.test.ts`。
- [ ] 交付内容为映射提交中的输入状态。仅匹配当前提交回执后清空，提交期间新输入不得被清除。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/composer.test.ts`。
- [ ] [D08-012](../tasks/D08/D08-012.md) 实际走查。在网页输入核对请求并回车，先延迟回执，再分别返回受理和失败。保存回执前后的输入框值与重试请求键，确认失败保留原句，成功只清掉匹配的草稿。
- [ ] 对照基线 B。等待回执时再输入 2 个字，旧回执清掉其中 1 个字或额外发送 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-newchat"></a>

### PR-D09.newchat　绑定工作区新会话入口

第 5 层 · D09 · 150 分钟 · [D09-012](../tasks/D09/D09-012.md)、[D09-013](../tasks/D09/D09-013.md)、[D09-014](../tasks/D09/D09-014.md)

- [ ] 核对前置。[PR-D09.shell](reviews.md#pr-d09-shell)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/newchat.tsx`、`packages/contracts/src/clients/desktop.ts`、`apps/web/src/pages/shell/super-agent/newchat.test.ts`。
- [ ] 交付内容为绑定工作区新会话入口。新会话携带工作区别名引用，授权失效进入重选。 同时声明可选目录选择方法，旧桌面和 Web 继续用原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/newchat.test.ts`。
- [ ] [D09-012](../tasks/D09/D09-012.md) 实际走查。从最近工作区的样品清单点新建会话，撤销目录授权后回到同一入口再试。记录新会话携带的引用和输入框旁的别名，撤权后核对重选提示与会话新增数。
- [ ] 对照基线 B。撤权后连续点击 3 次，创建 1 个绑定旧目录的会话或向网页传递 1 条绝对路径即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-send"></a>

### PR-D10.send　绑定原生输入提交

第 5 层 · D10 · 150 分钟 · [D10-012](../tasks/D10/D10-012.md)、[D10-013](../tasks/D10/D10-013.md)、[D10-014](../tasks/D10/D10-014.md)

- [ ] 核对前置。[PR-D10.text](reviews.md#pr-d10-text)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/send.tsx`、`apps/mobile/components/thread/super-agent/send.test.ts`。
- [ ] 交付内容为绑定原生输入提交。非空才提交，等待回执时保留草稿与同一请求键。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/send.test.ts`。
- [ ] [D10-012](../tasks/D10/D10-012.md) 实际走查。在原生输入框键入盘点请求并轻点发送，延迟回执后检查草稿，再以纯空格和零附件尝试发送。记录输入框内容、发送控件状态和新增发件记录的请求键，空白输入不进入发件箱。
- [ ] 对照基线 B。受理回执返回前连点 4 次，创建第 2 个请求键、发出第 2 次提交或提前清空草稿即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-nonce"></a>

### PR-D01.nonce　生成分域请求键

第 6 层 · D01 · 150 分钟 · [D01-018](../tasks/D01/D01-018.md)、[D01-019](../tasks/D01/D01-019.md)、[D01-020](../tasks/D01/D01-020.md)

- [ ] 核对前置。[PR-D01.cursor](reviews.md#pr-d01-cursor)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/nonce.ts`、`packages/contracts/src/threads/super-agent/nonce.test.ts`。
- [ ] 交付内容为生成分域请求键。将三个字段按固定顺序编码为元组，避免分隔符碰撞。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/nonce.test.ts`。
- [ ] [D01-018](../tasks/D01/D01-018.md) 实际走查。在发送回执匹配前重放松林会话的请求键，换另一名成员用相同 nonce 再算一次。并排保存编码后的元组，确认前一次能匹配已有键，换成员后第二项改变且原键仍可命中。
- [ ] 对照基线 B。两名成员各重算同一请求 10 次，去重后键数多于或少于 2 均失败。

<a id="pr-d02-fence"></a>

### PR-D02.fence　比较写入租约代数

第 6 层 · D02 · 150 分钟 · [D02-015](../tasks/D02/D02-015.md)、[D02-016](../tasks/D02/D02-016.md)、[D02-017](../tasks/D02/D02-017.md)

- [ ] 核对前置。[PR-D02.root](reviews.md#pr-d02-root)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/fence.ts`、`packages/adapters/src/runs/lifecycle/super-agent/fence.test.ts`。
- [ ] 交付内容为比较写入租约代数。把持有者、代数和有效期写进同一个更新条件，检查影响行数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/fence.test.ts`。
- [ ] [D02-015](../tasks/D02/D02-015.md) 实际走查。让同名执行进程重启后取得第 8 代租约，分别用新租约和旧进程滞留的第 7 代凭据保存进度。保留条件更新的影响行数，回读 Run 的租约代数和检查点，过时代数不能把 read-1 改成 read-2。
- [ ] 对照基线 B。第 7 代进程并发回写 3 次，若累计影响 1 行或新增 1 条进度事件即失败。

<a id="pr-d03-mock"></a>

### PR-D03.mock　把固定计划交给Mastra测试模型

第 6 层 · D03 · 150 分钟 · [D03-015](../tasks/D03/D03-015.md)、[D03-016](../tasks/D03/D03-016.md)、[D03-017](../tasks/D03/D03-017.md)

- [ ] 核对前置。[PR-D03.model](reviews.md#pr-d03-model)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/mock.ts`、`packages/adapters/src/runs/turn/super-agent/mock.test.ts`。
- [ ] 交付内容为把固定计划交给Mastra测试模型。用 createMockModel v2 输出三个固定步骤，收集 textStream 直到结束。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/mock.test.ts`。
- [ ] [D03-015](../tasks/D03/D03-015.md) 实际走查。在离线规划测试中把固定文本交给 Mastra 的 createMockModel v2，读完 textStream 后换空文本再跑。保留流结束标记和拼接后的步骤键，核对三步顺序及总价依赖两项读取，空流须给出空输出错误。
- [ ] 对照基线 B。每轮只消费 1 条测试流，重复开启第 2 条流或发出 1 个外部模型请求即失败。

<a id="pr-d04-ready"></a>

### PR-D04.ready　选择无依赖步骤

第 6 层 · D04 · 150 分钟 · [D04-015](../tasks/D04/D04-015.md)、[D04-016](../tasks/D04/D04-016.md)、[D04-017](../tasks/D04/D04-017.md)

- [ ] 核对前置。[PR-D04.normalize](reviews.md#pr-d04-normalize)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/ready.ts`、`packages/adapters/src/tasks/super-agent/ready.test.ts`。
- [ ] 交付内容为选择无依赖步骤。从待执行集合扣除已有运行，前置全成功才返回步骤键。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/ready.test.ts`。
- [ ] [D04-015](../tasks/D04/D04-015.md) 实际走查。向协调器提交两项独立读取和一项依赖两者的合计，再将第一项标记为已启动后重算。保存派发前的运行集合与本轮就绪列表，初次出现 A、B，再算只剩 B，C 仍在等待。
- [ ] 对照基线 B。在 A 已运行且尚未完成时重算 5 次，A 或 C 被重新选中 1 次即失败。

<a id="pr-d05-delta"></a>

### PR-D05.delta　映射文本增量

第 6 层 · D05 · 150 分钟 · [D05-015](../tasks/D05/D05-015.md)、[D05-016](../tasks/D05/D05-016.md)、[D05-017](../tasks/D05/D05-017.md)

- [ ] 核对前置。[PR-D05.sequence](reviews.md#pr-d05-sequence)
- [ ] 仅改 `apps/api/src/threads/super-agent/delta.ts`、`apps/api/src/threads/super-agent/delta.test.ts`。
- [ ] 交付内容为映射文本增量。同消息拼接正文片段，结束标记后不再追加。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/delta.test.ts`。
- [ ] [D05-015](../tasks/D05/D05-015.md) 实际走查。在会话回放中先送正文“总计”，再送数字 9，另一次在数字抵达前插入同一消息的结束帧。读取消息缓存与正文帧序列，开放时只拼出一条“总计9”，关闭后缓存停在“总计”且无新增片段。
- [ ] 对照基线 B。相同序号的数字片段送 4 次，消息中出现第 2 个 9 或另建消息即失败。

<a id="pr-d06-create"></a>

### PR-D06.create　将创建参数转为SDK请求

第 6 层 · D06 · 150 分钟 · [D06-015](../tasks/D06/D06-015.md)、[D06-016](../tasks/D06/D06-016.md)、[D06-017](../tasks/D06/D06-017.md)

- [ ] 核对前置。[PR-D06.timeout](reviews.md#pr-d06-timeout)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/create.ts`、`packages/adapters/src/providers/computer/cube/super-agent/create.test.ts`。
- [ ] 交付内容为将创建参数转为SDK请求。先校验授权，传入已确认模板和时限，只保留实例引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/create.test.ts`。
- [ ] [D06-015](../tasks/D06/D06-015.md) 实际走查。从任务页启动表单测试桌面，再移除本次创建授权并从空状态重试，观察模拟 SDK 的创建调用。核对 SDK 收到的模板和毫秒值以及持久化字段名，成功只留 box-form 引用，拒绝后无实例记录。
- [ ] 对照基线 B。同一启动操作并发到达 2 次，创建超过 1 个桌面或保存 1 个内部连接字段即失败。

<a id="pr-d07-schema"></a>

### PR-D07.schema　转换输入必填字段

第 6 层 · D07 · 150 分钟 · [D07-015](../tasks/D07/D07-015.md)、[D07-016](../tasks/D07/D07-016.md)、[D07-017](../tasks/D07/D07-017.md)

- [ ] 核对前置。[PR-D07.alias](reviews.md#pr-d07-alias)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/schema.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/schema.test.ts`。
- [ ] 交付内容为转换输入必填字段。从动作声明提取必填键，区分缺失与合法的 false。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/schema.test.ts`。
- [ ] [D07-015](../tasks/D07/D07-015.md) 实际走查。选择读取本人资料并关闭附带群组，再从模拟调用入口完全移去该字段，对比请求构造结果。记录必填检查给出的缺失字段列表和模拟服务收到的请求体，false 被完整保留，只有缺字段的调用被拦截。
- [ ] 对照基线 B。连续提交 3 份缺字段的输入，服务收到 1 个请求或验证器把显式 false 判为缺失即失败。

<a id="pr-d08-restore"></a>

### PR-D08.restore　合并历史消息与增量

第 6 层 · D08 · 150 分钟 · [D08-015](../tasks/D08/D08-015.md)、[D08-016](../tasks/D08/D08-016.md)、[D08-017](../tasks/D08/D08-017.md)

- [ ] 核对前置。[PR-D08.composer](reviews.md#pr-d08-composer)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/restore.tsx`、`apps/web/src/pages/shell/chat/super-agent/restore.test.ts`。
- [ ] 交付内容为合并历史消息与增量。按消息键合并已有文本，以游标去重断线重放。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/restore.test.ts`。
- [ ] [D08-015](../tasks/D08/D08-015.md) 实际走查。断开聊天流后以游标 41 恢复，给同一消息送入下一帧，再用原快照回放游标内的帧。同时记录恢复前后的消息行数、末行正文和事件游标，旧帧不得重复追加开头的数量。
- [ ] 对照基线 B。在新帧之后重放同一帧 5 次，正文出现第 2 个“件”或游标超过 42 即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-search"></a>

### PR-D09.search　过滤最近会话

第 6 层 · D09 · 150 分钟 · [D09-015](../tasks/D09/D09-015.md)、[D09-016](../tasks/D09/D09-016.md)、[D09-017](../tasks/D09/D09-017.md)

- [ ] 核对前置。[PR-D09.newchat](reviews.md#pr-d09-newchat)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/search.tsx`、`apps/web/src/pages/shell/super-agent/search.test.ts`。
- [ ] 交付内容为过滤最近会话。在授权可见列表中筛选并按更新时间稳定排序。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/search.test.ts`。
- [ ] [D09-015](../tasks/D09/D09-015.md) 实际走查。在最近会话搜索框输入“核价”，比较两条同名周报的时间，再改搜“交接”。记录可见行的标题和更新时间，核对较新的周报排在前面，无结果时旧行消失且出现空态。
- [ ] 对照基线 B。对同一批可见会话重复过滤 4 次，增加 1 条重复结果或为逐条读取正文发起 1 次请求即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-focus"></a>

### PR-D10.focus　前台恢复时刷新快照

第 6 层 · D10 · 150 分钟 · [D10-015](../tasks/D10/D10-015.md)、[D10-016](../tasks/D10/D10-016.md)、[D10-017](../tasks/D10/D10-017.md)

- [ ] 核对前置。[PR-D10.send](reviews.md#pr-d10-send)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/focus.tsx`、`apps/mobile/components/thread/super-agent/focus.test.ts`。
- [ ] 交付内容为前台恢复时刷新快照。只在回到前台的转换时补读一次，卸载取消监听。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/focus.test.ts`。
- [ ] [D10-015](../tasks/D10/D10-015.md) 实际走查。从当前聊天退到后台，待新消息到达后恢复前台，再在已激活状态重复派发聚焦通知。记录前后台转换与快照调用的顺序，比较一次恢复和重复聚焦各自的增量请求及最后应用的游标。
- [ ] 对照基线 B。单次返回前台期间连续触发 5 次聚焦，补读超过 1 次或退出会话后留下 1 个监听即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d02-page"></a>

### PR-D02.page　按线程序号取事件页

第 7 层 · D02 · 150 分钟 · [D02-018](../tasks/D02/D02-018.md)、[D02-019](../tasks/D02/D02-019.md)、[D02-020](../tasks/D02/D02-020.md)

- [ ] 核对前置。[PR-D02.fence](reviews.md#pr-d02-fence)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/page.ts`、`packages/adapters/src/runs/lifecycle/super-agent/page.test.ts`。
- [ ] 交付内容为按线程序号取事件页。按 seq 升序读 limit 加一行，以实际最后一行作为 through。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/page.test.ts`。
- [ ] [D02-018](../tasks/D02/D02-018.md) 实际走查。在线程中预置五条有序事件，重连后从水位 2 取两条，再将请求水位设为最后一条。记录结果里的序号、水位与下一页标记，确认探测到的第 5 条没有进入第一页，空页保留水位 5。
- [ ] 对照基线 B。每次请求只取 2 条事件，数据库返回超过 3 行或为探测下一页多查 1 次总数即失败。

<a id="pr-d03-decode"></a>

### PR-D03.decode　解析计划JSON

第 7 层 · D03 · 150 分钟 · [D03-018](../tasks/D03/D03-018.md)、[D03-019](../tasks/D03/D03-019.md)、[D03-020](../tasks/D03/D03-020.md)

- [ ] 核对前置。[PR-D03.mock](reviews.md#pr-d03-mock)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/decode.ts`、`packages/adapters/src/runs/turn/super-agent/decode.test.ts`。
- [ ] 交付内容为解析计划JSON。parseModelJson 只截取对象并尝试修复。待完整流结束后严格解析最外层数组再过 graph，残缺输入拒绝派发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/decode.test.ts`。
- [ ] [D03-018](../tasks/D03/D03-018.md) 实际走查。在流结束入口送入完整步骤数组，再去掉最外层右方括号，检查解析器会不会把内部对象误当整份计划。保存候选计划的代数和键集合，截断时只记录结构化错误，确认没有修补残缺数组后继续派发。
- [ ] 对照基线 B。把完整数组拆成 4 片，结束前解析 1 次或结束后生成超过 1 份候选计划即失败。

<a id="pr-d04-depth"></a>

### PR-D04.depth　限制子任务递归

第 7 层 · D04 · 150 分钟 · [D04-018](../tasks/D04/D04-018.md)、[D04-019](../tasks/D04/D04-019.md)、[D04-020](../tasks/D04/D04-020.md)

- [ ] 核对前置。[PR-D04.ready](reviews.md#pr-d04-ready)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/depth.ts`、`packages/adapters/src/tasks/super-agent/depth.test.ts`。
- [ ] 交付内容为限制子任务递归。复用 backgroundHelpersAllowed，禁止 helper 和结果回合递归派发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/depth.test.ts`。
- [ ] [D04-018](../tasks/D04/D04-018.md) 实际走查。由用户发起材料核对，再在派出的子助手回合中尝试调用相同的委派工具。对比父回合和 helper 回合的工具表与 Run.delegatedFromRunId，只有父回合获得委派能力，家族中没有孙运行。
- [ ] 对照基线 B。依次在 helper 与 helper_result 回合各提交 2 次委派，新增 1 个下级运行即失败。

<a id="pr-d05-replay"></a>

### PR-D05.replay　读取发送回执生成响应

第 7 层 · D05 · 150 分钟 · [D05-018](../tasks/D05/D05-018.md)、[D05-019](../tasks/D05/D05-019.md)、[D05-020](../tasks/D05/D05-020.md)

- [ ] 核对前置。[PR-D05.delta](reviews.md#pr-d05-delta)
- [ ] 仅改 `apps/api/src/threads/super-agent/replay.ts`、`apps/api/src/threads/super-agent/replay.test.ts`。
- [ ] 交付内容为读取发送回执生成响应。核对请求摘要，相同返回原回执，不同拒绝覆盖。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/replay.test.ts`。
- [ ] [D05-018](../tasks/D05/D05-018.md) 实际走查。在发送已提交后模拟回执丢失，原样重发路线图请求，再保留 nonce 改发统计表请求。比对两次响应与发送前的 Message、Run 记录，原请求拿回序号 6，冲突时原摘要和两张表的行数不变。
- [ ] 对照基线 B。并发重送同一已受理请求 4 次，新增 1 条消息、任务或运行即失败。

<a id="pr-d06-attach"></a>

### PR-D06.attach　复用有效实例句柄

第 7 层 · D06 · 150 分钟 · [D06-018](../tasks/D06/D06-018.md)、[D06-019](../tasks/D06/D06-019.md)、[D06-020](../tasks/D06/D06-020.md)

- [ ] 核对前置。[PR-D06.create](reviews.md#pr-d06-create)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/attach.ts`、`packages/adapters/src/providers/computer/cube/super-agent/attach.test.ts`。
- [ ] 交付内容为复用有效实例句柄。未过期先 connect；已失效时返回显式重建需求。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/attach.test.ts`。
- [ ] [D06-018](../tasks/D06/D06-018.md) 实际走查。清空进程内句柄后重新打开同一个测试桌面，第二次把实例有效期缩至当前时刻再打开。比对模拟 SDK 的 connect 和 create 调用记录，有效时连接原实例，到期时只返回需要重建的状态。
- [ ] 对照基线 B。同一进程的 4 个并发打开请求只能共用 1 次连接，额外连接或自动新建 1 次即失败。

<a id="pr-d07-identity"></a>

### PR-D07.identity　生成稳定动作请求键

第 7 层 · D07 · 150 分钟 · [D07-018](../tasks/D07/D07-018.md)、[D07-019](../tasks/D07/D07-019.md)、[D07-020](../tasks/D07/D07-020.md)

- [ ] 核对前置。[PR-D07.schema](reviews.md#pr-d07-schema)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/identity.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/identity.test.ts`。
- [ ] 交付内容为生成稳定动作请求键。按稳定键序生成请求摘要，嵌套字段变化应改变结果。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/identity.test.ts`。
- [ ] [D07-018](../tasks/D07/D07-018.md) 实际走查。在同一成员的表格查询中交换对象键顺序后重送，再维持 nonce 只改内层年份。仅对 actorId、actionId、args 和 nonce 组成的对象用 stableJsonValue 排序后算 SHA256，比较原摘要与两次重放摘要。
- [ ] 对照基线 B。同组参数以 4 种键序送入，得到超过 1 个摘要或不同年份复用原回执即失败。

<a id="pr-d08-pending"></a>

### PR-D08.pending　关联临时消息与发送回执

第 7 层 · D08 · 150 分钟 · [D08-018](../tasks/D08/D08-018.md)、[D08-019](../tasks/D08/D08-019.md)、[D08-020](../tasks/D08/D08-020.md)

- [ ] 核对前置。[PR-D08.restore](reviews.md#pr-d08-restore)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/pending.tsx`、`apps/web/src/pages/shell/chat/super-agent/pending.test.ts`。
- [ ] 交付内容为关联临时消息与发送回执。就地替换临时消息并保持滚动锚点，失败仍可重试。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/pending.test.ts`。
- [ ] [D08-018](../tasks/D08/D08-018.md) 实际走查。把待发送的库存问题滚到可见位置，让发送分别返回消息编号和失败，再从失败行点重发。记录回执前后的行键、滚动锚点和重发请求键，成功就地替换，失败时原行仍可操作。
- [ ] 对照基线 B。同一回执及对应快照各到达 2 次，库存问题多出 1 行或滚动锚点移动 1 行即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-groups"></a>

### PR-D09.groups　按目录分组去重会话

第 7 层 · D09 · 150 分钟 · [D09-018](../tasks/D09/D09-018.md)、[D09-019](../tasks/D09/D09-019.md)、[D09-020](../tasks/D09/D09-020.md)

- [ ] 核对前置。[PR-D09.search](reviews.md#pr-d09-search)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/groups.tsx`、`apps/web/src/pages/shell/super-agent/groups.test.ts`。
- [ ] 交付内容为按目录分组去重会话。用工作区引用分组、线程键去重，无绑定时归入最近。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/groups.test.ts`。
- [ ] [D09-018](../tasks/D09/D09-018.md) 实际走查。在侧栏加载有重叠会话的两页记录，让第二个会话先绑定同一目录，再解除绑定。按分组记录去重后的会话键，核对同目录只有一组，解绑的会话只出现在最近列表。
- [ ] 对照基线 B。同一页追加 3 次，任一会话跨组重复 1 次或新增第 2 个相同目录分组即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-draft"></a>

### PR-D10.draft　按会话保存本地草稿

第 7 层 · D10 · 150 分钟 · [D10-018](../tasks/D10/D10-018.md)、[D10-019](../tasks/D10/D10-019.md)、[D10-020](../tasks/D10/D10-020.md)

- [ ] 核对前置。[PR-D10.focus](reviews.md#pr-d10-focus)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/draft.tsx`、`apps/mobile/components/thread/super-agent/draft.test.ts`。
- [ ] 交付内容为按会话保存本地草稿。按账号和线程分隔存储，匹配的成功回执才清理。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/draft.test.ts`。
- [ ] [D10-018](../tasks/D10/D10-018.md) 实际走查。用两个演示账号在同名会话保存不同草稿，返回首个会话，在发送成功前后分别重新进入。比较两个账号各自恢复的输入框和草稿数，只有运费消息的匹配回执能清除对应草稿。
- [ ] 对照基线 B。相同成功回执重放 3 次，删除超过 1 份草稿或让任一账号看到对方的草稿即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-m1"></a>

### PR-D01.M1　导出命令和事件类型到共享入口

第 8 层 · D01 · 105 分钟 · [D01-021](../tasks/D01/D01-021.md)、[D01-022](../tasks/D01/D01-022.md)

- [ ] 核对前置。[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)、[PR-D01.setup](reviews.md#pr-d01-setup)
- [ ] 仅改 `packages/contracts/src/index.ts`、`docs/super-agent/implementation/D01-M1.md`。
- [ ] 交付内容为在共享入口显式导出带版本命令和事件类型，调用方保留既有 threadSendInput。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent`。
- [ ] [D01-021](../tasks/D01/D01-021.md) 实际走查。从包的公共入口导入命令与事件，分别送入旧线程消息和带版本的暂停命令，比较解析投影。留存原入口与接入后的返回、实际调用次数及异常对照。旧样本和新样本各读两次，解析失败和重复事件均为零。
- [ ] 对照基线 B。旧样本和新样本各读两次，解析失败和重复事件均为零。

<a id="pr-d02-m1"></a>

### PR-D02.M1　在发送事务保存根任务映射

第 8 层 · D02 · 105 分钟 · [D02-021](../tasks/D02/D02-021.md)、[D02-022](../tasks/D02/D02-022.md)

- [ ] 核对前置。[PR-D02.page](reviews.md#pr-d02-page)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `apps/api/src/threads/thread-dispatch.ts`、`docs/super-agent/implementation/D02-M1.md`。
- [ ] 交付内容为在发送事务内用本人消息回执定位根 Task，复用既有 Run，不拆共享对话。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent`。
- [ ] [D02-021](../tasks/D02/D02-021.md) 实际走查。在隔离库中直接提交两次相同发送事务，再让另一成员共享同一个运行，核对返回的根任务和消息归属。留存原入口与接入后的返回、实际调用次数及异常对照。同成员同 nonce 并发两次，根 Task 至多一条。
- [ ] 对照基线 B。同成员同 nonce 并发两次，根 Task 至多一条。

<a id="pr-d03-m1"></a>

### PR-D03.M1　在模型回合增加可关闭的计划分支

第 8 层 · D03 · 105 分钟 · [D03-021](../tasks/D03/D03-021.md)、[D03-022](../tasks/D03/D03-022.md)

- [ ] 核对前置。[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `packages/adapters/src/runs/turn/run-model-turn.ts`、`docs/super-agent/implementation/D03-M1.md`。
- [ ] 交付内容为用连接能力选择规划器，保留直接回答及无可用模型时的旧执行路径。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent`。
- [ ] [D03-021](../tasks/D03/D03-021.md) 实际走查。以相同连接分别提交普通问答与需规划的测试目标。禁用候选能力再提交一次，检查每次模型调用数。留存原入口与接入后的返回、实际调用次数及异常对照。一次问答只启动原有一个模型回合。
- [ ] 对照基线 B。一次问答只启动原有一个模型回合。

<a id="pr-d04-m1"></a>

### PR-D04.M1　启动前按结构化决定选择路径

第 8 层 · D04 · 105 分钟 · [D04-021](../tasks/D04/D04-021.md)、[D04-022](../tasks/D04/D04-022.md)

- [ ] 核对前置。[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `packages/adapters/src/runs/tools/run-tools-messaging.ts`、`docs/super-agent/implementation/D04-M1.md`。
- [ ] 交付内容为在委派入口接入结构化决定，直接回复绕开 helper，复用现有触发限制。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent`。
- [ ] [D04-021](../tasks/D04/D04-021.md) 实际走查。在当前模型回合结束时交给协调器一条直接回复决定，再保持目标不变，把模式改成未定义的 sendNow。按同一运行记录返回的路由、问题字段与新增 helper 数，正常进入回复，未知模式只能返回 decision 校验错误。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。直接回答和递归请求分别创建零个 helper。

<a id="pr-d05-m1"></a>

### PR-D05.M1　将事件投影接入已鉴权线程读取

第 8 层 · D05 · 105 分钟 · [D05-021](../tasks/D05/D05-021.md)、[D05-022](../tasks/D05/D05-022.md)

- [ ] 核对前置。[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `apps/api/src/routes/threads.ts`、`docs/super-agent/implementation/D05-M1.md`。
- [ ] 交付内容为在已鉴权的线程读取路径按游标生成投影，旧请求继续返回原格式。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent`。
- [ ] [D05-021](../tasks/D05/D05-021.md) 实际走查。用已鉴权的测试线程读取入口分别补读 1、2 和 1、3 的事件页，再用另一空间的游标读取。核对响应和缺口位置。留存原入口与接入后的返回、实际调用次数及异常对照。重放相同序号产生的重复消息为零。
- [ ] 对照基线 B。重放相同序号产生的重复消息为零。

<a id="pr-d06-m1"></a>

### PR-D06.M1　将SDK工厂接入RemoteDesktop接口

第 8 层 · D06 · 105 分钟 · [D06-021](../tasks/D06/D06-021.md)、[D06-022](../tasks/D06/D06-022.md)

- [ ] 核对前置。[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/cube-sandbox.ts`、`docs/super-agent/implementation/D06-M1.md`。
- [ ] 交付内容为在提供方内导出默认关闭的描述符与 RemoteDesktopSdk 工厂。仅注入正时限和已确认模板，先不登记到全局目录。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent`。
- [ ] [D06-021](../tasks/D06/D06-021.md) 实际走查。直接向隔离工厂传已获准模板和正超时，再移除模板或授权。记录 SDK 创建次数，释放实例。当前不依赖任务页。留存原入口与接入后的返回、实际调用次数及异常对照。一次合法创建只分配一个句柄，失效输入分配零个。
- [ ] 对照基线 B。一次合法创建只分配一个句柄，失效输入分配零个。

<a id="pr-d07-m1"></a>

### PR-D07.M1　绑定目录读取到连接设置

第 8 层 · D07 · 105 分钟 · [D07-021](../tasks/D07/D07-021.md)、[D07-022](../tasks/D07/D07-022.md)

- [ ] 核对前置。[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)、[PR-D07.setup](reviews.md#pr-d07-setup)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/descriptor.ts`、`docs/super-agent/implementation/D07-M1.md`。
- [ ] 交付内容为按成员与连接权限提供目录摘要，只展示有动作定义的条目。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent`。
- [ ] [D07-021](../tasks/D07/D07-021.md) 实际走查。把测试网关提供的同名连接和缺少输入声明的动作交给本地描述符，复查目录摘要、选择状态与授权次数。留存原入口与接入后的返回、实际调用次数及异常对照。同一配置读取目录两次不得创建新的授权。
- [ ] 对照基线 B。同一配置读取目录两次不得创建新的授权。

<a id="pr-d08-m1"></a>

### PR-D08.M1　将受控消息列表接到聊天列

第 8 层 · D08 · 105 分钟 · [D08-021](../tasks/D08/D08-021.md)、[D08-022](../tasks/D08/D08-022.md)

- [ ] 核对前置。[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `apps/web/src/pages/shell/chat/chat-column.tsx`、`docs/super-agent/implementation/D08-M1.md`。
- [ ] 交付内容为在聊天列接入受控消息列表的首屏投影，保留旧正文和附件回退。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent`。
- [ ] [D08-021](../tasks/D08/D08-021.md) 实际走查。在聊天列附表提问再追问合计，让末次回复分别返回文字和空串，先保留附件序位，再用官方转换器处理非空正文。对照转换前后的消息键和末行文本，确认空回复只留下三行，首条消息的附件仍在第二个部件位置。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。同一消息重复到达两次仍只显示一行和一份附件。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-m1"></a>

### PR-D09.M1　将工作台挂到现有会话外壳

第 8 层 · D09 · 105 分钟 · [D09-021](../tasks/D09/D09-021.md)、[D09-022](../tasks/D09/D09-022.md)

- [ ] 核对前置。[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D10.draft](reviews.md#pr-d10-draft)
- [ ] 仅改 `apps/web/src/pages/shell/app-rail.tsx`、`docs/super-agent/implementation/D09-M1.md`。
- [ ] 交付内容为复用导航入口呈现最近会话与工作区分组，窄窗选择后收起列表。仅检测到可选的 device.pickWorkspaceDirectory 方法且任务能力启用时显示选目录入口。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent`。
- [ ] [D09-021](../tasks/D09/D09-021.md) 实际走查。挂载无桌面桥接能力的浏览器和旧桌面版，确认不能选本地目录。在隔离组件中传入已授权的引用，验证分组与选择后回落。留存原入口与接入后的返回、实际调用次数及异常对照。同一会话在同一分组只出现一次。
- [ ] 对照基线 B。同一会话在同一分组只出现一次。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-m1"></a>

### PR-D10.M1　将原生消息行挂到thread路由

第 8 层 · D10 · 105 分钟 · [D10-021](../tasks/D10/D10-021.md)、[D10-022](../tasks/D10/D10-022.md)

- [ ] 核对前置。[PR-D10.draft](reviews.md#pr-d10-draft)、[PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)
- [ ] 仅改 `apps/mobile/components/thread/thread-message-list.tsx`、`docs/super-agent/implementation/D10-M1.md`。
- [ ] 交付内容为把当前会话的消息片段按稳定键交给原生列表，保留原有滚动锚点。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent`。
- [ ] [D10-021](../tasks/D10/D10-021.md) 实际走查。在手机会话连续接收同一条回复的两段文字，再将首段改为空串，检查气泡和朗读内容。对照消息键、原生列表行数与无障碍朗读文本，首段为空时只读出第二段。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。两段连续正文渲染一个逻辑消息，重复片段不增行。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-join"></a>

### PR-D01.join　计算前置满足集合

第 9 层 · D01 · 150 分钟 · [D01-023](../tasks/D01/D01-023.md)、[D01-024](../tasks/D01/D01-024.md)、[D01-025](../tasks/D01/D01-025.md)

- [ ] 核对前置。[PR-D01.M1](reviews.md#pr-d01-m1)、[PR-D02.M1](reviews.md#pr-d02-m1)、[PR-D03.M1](reviews.md#pr-d03-m1)、[PR-D04.M1](reviews.md#pr-d04-m1)、[PR-D05.M1](reviews.md#pr-d05-m1)、[PR-D06.M1](reviews.md#pr-d06-m1)、[PR-D07.M1](reviews.md#pr-d07-m1)、[PR-D08.M1](reviews.md#pr-d08-m1)、[PR-D09.M1](reviews.md#pr-d09-m1)、[PR-D10.M1](reviews.md#pr-d10-m1)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/join.ts`、`packages/contracts/src/threads/super-agent/join.test.ts`。
- [ ] 交付内容为计算前置满足集合。用缺失键集合决定 ready，返回仍需等待的步骤。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/join.test.ts`。
- [ ] [D01-023](../tasks/D01/D01-023.md) 实际走查。在汇总步骤 C 的前置检查处注入两张完成回执，再暂扣核价步骤 B 的回执。保留 C 的判定结果和待等键清单，核对齐备时列表为空，缺 B 时没有放行 C。
- [ ] 对照基线 B。仅收到 A 时重放其完成回执 4 次，出现 1 次 C 的就绪判定即失败。

<a id="pr-d01-partial"></a>

### PR-D01.partial　区分必选与可选失败

第 10 层 · D01 · 150 分钟 · [D01-026](../tasks/D01/D01-026.md)、[D01-027](../tasks/D01/D01-027.md)、[D01-028](../tasks/D01/D01-028.md)

- [ ] 核对前置。[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/partial.ts`、`packages/contracts/src/threads/super-agent/partial.test.ts`。
- [ ] 交付内容为区分必选与可选失败。先检查必选失败，再检查可选缺失，未终结时保持 running。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/partial.test.ts`。
- [ ] [D01-026](../tasks/D01/D01-026.md) 实际走查。对照表已生成而图表制作失败，先把图表设为可选，再用相同结果将图表列为必交。记录计划终态和缺失清单，核对可选图表归入 partial，必交图表失败时没有完整交付记录。
- [ ] 对照基线 B。同一组回执按两种顺序各计算 1 次，必交失败被判为 completed 或 partial 达 1 次即失败。

<a id="pr-d02-plan"></a>

### PR-D02.plan　写入有版本的计划头

第 10 层 · D02 · 150 分钟 · [D02-023](../tasks/D02/D02-023.md)、[D02-024](../tasks/D02/D02-024.md)、[D02-025](../tasks/D02/D02-025.md)

- [ ] 核对前置。[PR-D02.M1](reviews.md#pr-d02-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/plan.ts`、`packages/adapters/src/runs/lifecycle/super-agent/plan.test.ts`。
- [ ] 交付内容为写入有版本的计划头。条件插入计划头，冲突时回读原版本，拒绝盲覆盖。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/plan.test.ts`。
- [ ] [D02-023](../tasks/D02/D02-023.md) 实际走查。在已有根任务的隔离库提交首份计划，再预置相同版本但目标不同的计划头并提交原请求。按 taskId 查询拟新增的 AgentPlan，保存写入行数与回读的目标，冲突时必须保留先到的目标和版本。
- [ ] 对照基线 B。两个连接同时首次提交，计划头超过 1 行或首版版本号被推进至 2 即失败。

<a id="pr-d03-budget"></a>

### PR-D03.budget　预留子调用预算

第 10 层 · D03 · 150 分钟 · [D03-023](../tasks/D03/D03-023.md)、[D03-024](../tasks/D03/D03-024.md)、[D03-025](../tasks/D03/D03-025.md)

- [ ] 核对前置。[PR-D03.M1](reviews.md#pr-d03-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/budget.ts`、`packages/adapters/src/runs/turn/super-agent/budget.test.ts`。
- [ ] 交付内容为预留子调用预算。先扣预留再核对请求，拒绝时预算不能变为负数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/budget.test.ts`。
- [ ] [D03-023](../tasks/D03/D03-023.md) 实际走查。为单价步骤申请 60 个输出令牌，再从同样的 100 个可用额度出发申请 101 个。保存申请前后的可用额和预留额，核对成功后两项合计 100，超额时余额不变且没有模型请求。
- [ ] 对照基线 B。两个子步骤同时各申请 60，总额度只有 100 时，批准 2 个请求或可用额度低于 0 即失败。

<a id="pr-d04-delegate"></a>

### PR-D04.delegate　映射单步到现有helper输入

第 10 层 · D04 · 150 分钟 · [D04-023](../tasks/D04/D04-023.md)、[D04-024](../tasks/D04/D04-024.md)、[D04-025](../tasks/D04/D04-025.md)

- [ ] 核对前置。[PR-D04.M1](reviews.md#pr-d04-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/delegate.ts`、`packages/adapters/src/tasks/super-agent/delegate.test.ts`。
- [ ] 交付内容为映射单步到现有helper输入。生成单步最小指令与来源清单；复用现有附件授权过滤。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/delegate.test.ts`。
- [ ] [D04-023](../tasks/D04/D04-023.md) 实际走查。在父会话附上库存表，只把提取数量的目标交给子助手，再令步骤引用另一会话未授权的附件。检查助手输入和子线程附件消息，授权时只复制 stock-a，越权时没有相应文件消息或新助手。
- [ ] 对照基线 B。同一绑定重放 3 次，子线程出现超过 1 份库存表副本或出现 1 份其他会话附件即失败。

<a id="pr-d05-progress"></a>

### PR-D05.progress　投影子任务完成数

第 10 层 · D05 · 150 分钟 · [D05-023](../tasks/D05/D05-023.md)、[D05-024](../tasks/D05/D05-024.md)、[D05-025](../tasks/D05/D05-025.md)

- [ ] 核对前置。[PR-D05.M1](reviews.md#pr-d05-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `apps/api/src/threads/super-agent/progress.ts`、`apps/api/src/threads/super-agent/progress.test.ts`。
- [ ] 交付内容为投影子任务完成数。只聚合当前版本数量，不透传隐藏子会话。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/progress.test.ts`。
- [ ] [D05-023](../tasks/D05/D05-023.md) 实际走查。给三份资料各派一项提取，在父会话送入第一项完成通知，再重置进度并换成上版计划的迟到通知。逐字段核对父会话快照和步骤计数，现版显示 1/3，旧版保持 0/3，两次都查不到子会话标识和草稿。
- [ ] 对照基线 B。同一完成通知重放 6 次，已完成数超过 1 或向父会话附带 1 个子会话字段即失败。

<a id="pr-d06-lease"></a>

### PR-D06.lease　判断同一桌面写租约

第 10 层 · D06 · 150 分钟 · [D06-023](../tasks/D06/D06-023.md)、[D06-024](../tasks/D06/D06-024.md)、[D06-025](../tasks/D06/D06-025.md)

- [ ] 核对前置。[PR-D06.M1](reviews.md#pr-d06-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/lease.ts`、`packages/adapters/src/providers/computer/cube/super-agent/lease.test.ts`。
- [ ] 交付内容为判断同一桌面写租约。单个桌面只接受当前持有者写入，其他请求返回等待。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/lease.test.ts`。
- [ ] [D06-023](../tasks/D06/D06-023.md) 实际走查。让提取任务持有共享桌面，再让复核任务用同一桌面申请输入，检查第二项是否等待。在两次输入前后核对执行租约的 runId、fence 与模拟桌面的输入来源，只有 run-a 获准，竞争者不改变现有租约。
- [ ] 对照基线 B。两个运行各尝试输入 3 次，租约有效期内出现第 2 个写入者或持有者被替换即失败。

<a id="pr-d07-read"></a>

### PR-D07.read　构造只读动作请求

第 10 层 · D07 · 150 分钟 · [D07-023](../tasks/D07/D07-023.md)、[D07-024](../tasks/D07/D07-024.md)、[D07-025](../tasks/D07/D07-025.md)

- [ ] 核对前置。[PR-D07.M1](reviews.md#pr-d07-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/read.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/read.test.ts`。
- [ ] 交付内容为构造只读动作请求。使用配置的服务地址和目录动作构造 POST 请求，保留 input 包络。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/read.test.ts`。
- [ ] [D07-023](../tasks/D07/D07-023.md) 实际走查。在已授权的本地连接点读取本人资料，让测试传输层截获请求，再禁用连接并重复查询。核对传输层的请求数、方法、目录动作路径和 input 外层对象，启用时各匹配一次，禁用后没有新请求。
- [ ] 对照基线 B。同一已受理查询复用原回执重放 3 次，累计发出第 2 个请求或改用配置以外的地址即失败。

<a id="pr-d08-steps"></a>

### PR-D08.steps　折叠展示子任务进度

第 10 层 · D08 · 150 分钟 · [D08-023](../tasks/D08/D08-023.md)、[D08-024](../tasks/D08/D08-024.md)、[D08-025](../tasks/D08/D08-025.md)

- [ ] 核对前置。[PR-D08.M1](reviews.md#pr-d08-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/steps.tsx`、`apps/web/src/pages/shell/chat/super-agent/steps.test.ts`。
- [ ] 交付内容为折叠展示子任务进度。默认收起过程，展开仅展示用户可见步骤与来源。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/steps.test.ts`。
- [ ] [D08-023](../tasks/D08/D08-023.md) 实际走查。在三步核价任务完成首步时点开进度摘要，检查公开的标题与材料名，排除另附的内部记录。截取展开前后进度及可访问名称列表，逐项核对三个公开来源，检查隐藏记录的标识没有进入列表。
- [ ] 对照基线 B。连续开合 4 次仍只显示 1 条摘要，展开超过 3 行或出现 1 个内部标识即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-tasks"></a>

### PR-D09.tasks　展示按状态排序的事项

第 10 层 · D09 · 150 分钟 · [D09-023](../tasks/D09/D09-023.md)、[D09-024](../tasks/D09/D09-024.md)、[D09-025](../tasks/D09/D09-025.md)

- [ ] 核对前置。[PR-D09.M1](reviews.md#pr-d09-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/tasks.tsx`、`apps/web/src/pages/shell/super-agent/tasks.test.ts`。
- [ ] 交付内容为展示按状态排序的事项。按待本人处理、进行中、终态排序，组内按更新时间。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/tasks.test.ts`。
- [ ] [D09-023](../tasks/D09/D09-023.md) 实际走查。打开事项列表，将最新的发货审批处理至完成，观察发货事项是否从首行移到末行。保存处理前后的三个标题、更新时间和待处理计数，确认运行项按时间倒序，终态在末尾。
- [ ] 对照基线 B。完成快照连续到达 3 次，发货事项仍列首位、出现第 2 行副本或待处理计数不为 0 即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-list"></a>

### PR-D10.list　将执行步骤映射到原生列表

第 10 层 · D10 · 150 分钟 · [D10-023](../tasks/D10/D10-023.md)、[D10-024](../tasks/D10/D10-024.md)、[D10-025](../tasks/D10/D10-025.md)

- [ ] 核对前置。[PR-D10.M1](reviews.md#pr-d10-m1)、[PR-D01.join](reviews.md#pr-d01-join)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/list.tsx`、`apps/mobile/components/thread/super-agent/list.test.ts`。
- [ ] 交付内容为将执行步骤映射到原生列表。用稳定步骤键更新列表行，空数组不隐藏聊天正文。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/list.test.ts`。
- [ ] [D10-023](../tasks/D10/D10-023.md) 实际走查。在原生聊天列表显示读取报价的进度，随后用空步骤列表刷新，保留同一条聊天正文。记录步骤行键、进度数字和正文气泡，空数组应移除进度行并保留正文。
- [ ] 对照基线 B。同一步骤先后收到 3 次进度更新，列表中同键行超过 1 条或正文气泡消失即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-terminal"></a>

### PR-D01.terminal　实现终态转移表

第 11 层 · D01 · 150 分钟 · [D01-029](../tasks/D01/D01-029.md)、[D01-030](../tasks/D01/D01-030.md)、[D01-031](../tasks/D01/D01-031.md)

- [ ] 核对前置。[PR-D01.partial](reviews.md#pr-d01-partial)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/terminal.ts`、`packages/contracts/src/threads/super-agent/terminal.test.ts`。
- [ ] 交付内容为实现终态转移表。按允许转移表返回目标状态；拒绝后原状态不变。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/terminal.test.ts`。
- [ ] [D01-029](../tasks/D01/D01-029.md) 实际走查。在任务详情取消正在执行的计划，待终态回读后用之前打开的页面提交恢复。按请求记录转移表返回值，并核对取消前后和恢复尝试后的阶段，最后一次仍为 cancelled。
- [ ] 对照基线 B。向同一已取消计划连续提交 3 次恢复，新增 1 个运行或发生 1 次阶段转移即失败。

<a id="pr-d02-step"></a>

### PR-D02.step　按步骤键绑定子Run

第 11 层 · D02 · 150 分钟 · [D02-026](../tasks/D02/D02-026.md)、[D02-027](../tasks/D02/D02-027.md)、[D02-028](../tasks/D02/D02-028.md)

- [ ] 核对前置。[PR-D02.plan](reviews.md#pr-d02-plan)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/step.ts`、`packages/adapters/src/runs/lifecycle/super-agent/step.test.ts`。
- [ ] 交付内容为按步骤键绑定子Run。在创建 helper 的同一事务绑定复合键，重复调用先查已有绑定。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/step.test.ts`。
- [ ] [D02-026](../tasks/D02/D02-026.md) 实际走查。让两个执行者同时领取第 2 版计划的报价步骤，再使用旧版步骤键向同一计划头请求委派。按任务、计划代数和步骤键核对 AgentStep.childRunId、helper 的 Run 和卡片，正例两次返回同一运行，旧版没有新行。
- [ ] 对照基线 B。同一步骤并发领取 2 次，产生第 2 个子运行、步骤绑定或委派卡片即失败。

<a id="pr-d03-repair"></a>

### PR-D03.repair　限制格式修复次数

第 11 层 · D03 · 150 分钟 · [D03-026](../tasks/D03/D03-026.md)、[D03-027](../tasks/D03/D03-027.md)、[D03-028](../tasks/D03/D03-028.md)

- [ ] 核对前置。[PR-D03.budget](reviews.md#pr-d03-budget)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/repair.ts`、`packages/adapters/src/runs/turn/super-agent/repair.test.ts`。
- [ ] 交付内容为限制格式修复次数。首次只附校验问题给修复回合；耗尽时交回用户且停止派发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/repair.test.ts`。
- [ ] [D03-026](../tasks/D03/D03-026.md) 实际走查。让规划模型把第二步写成自环，在修复回合再返回同一个自环，观察何时把问题交回用户。比对修复请求附带的问题位置和修复调用次数，第二次无效时保留追问意图并停止委派。
- [ ] 对照基线 B。连续收到 3 份无效候选时，新增修复回合超过 1 个或派发 1 个子运行即失败。

<a id="pr-d04-retry"></a>

### PR-D04.retry　只重试瞬时读取失败

第 11 层 · D04 · 150 分钟 · [D04-026](../tasks/D04/D04-026.md)、[D04-027](../tasks/D04/D04-027.md)、[D04-028](../tasks/D04/D04-028.md)

- [ ] 核对前置。[PR-D04.delegate](reviews.md#pr-d04-delegate)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/retry.ts`、`packages/adapters/src/tasks/super-agent/retry.test.ts`。
- [ ] 交付内容为只重试瞬时读取失败。区分只读超时、永久失败与未知写；只读重试消耗一次额度。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/retry.test.ts`。
- [ ] [D04-026](../tasks/D04/D04-026.md) 实际走查。让读取测试表的第一次调用超时，再让写入请求在发出后丢失回执，分别送入重试判定。对照 Attempt 序号、ExternalEffect 状态和模拟服务调用清单，读取可以再试一次，写入保留未知状态等待对账。
- [ ] 对照基线 B。首次超时后额外读取超过 1 次或结果未知时额外写入 1 次即失败。

<a id="pr-d05-error"></a>

### PR-D05.error　映射失败终止事件

第 11 层 · D05 · 150 分钟 · [D05-026](../tasks/D05/D05-026.md)、[D05-027](../tasks/D05/D05-027.md)、[D05-028](../tasks/D05/D05-028.md)

- [ ] 核对前置。[PR-D05.progress](reviews.md#pr-d05-progress)
- [ ] 仅改 `apps/api/src/threads/super-agent/error.ts`、`apps/api/src/threads/super-agent/error.test.ts`。
- [ ] 交付内容为映射失败终止事件。用允许的错误码映射 RUN_ERROR，终止后不得再发 FINISHED。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/error.test.ts`。
- [ ] [D05-026](../tasks/D05/D05-026.md) 实际走查。让资料读取器耗尽重试后上报超时，再用含诊断标记的未知错误码重放，两个分支都追加迟到的完成事件。检查客户端接收的帧类型和公开错误字段，超时保留 timeout，未知码降为 unavailable，两次均无诊断标记和完成帧。
- [ ] 对照基线 B。失败后连续送入 2 条完成事件，若出现 1 条 RUN_FINISHED 或第 2 条 RUN_ERROR 即失败。

<a id="pr-d06-classify"></a>

### PR-D06.classify　标记实例异常类别

第 11 层 · D06 · 150 分钟 · [D06-026](../tasks/D06/D06-026.md)、[D06-027](../tasks/D06/D06-027.md)、[D06-028](../tasks/D06/D06-028.md)

- [ ] 核对前置。[PR-D06.lease](reviews.md#pr-d06-lease)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/classify.ts`、`packages/adapters/src/providers/computer/cube/super-agent/classify.test.ts`。
- [ ] 交付内容为标记实例异常类别。把限流与模板错误映射为不同恢复策略，移除底层响应正文。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/classify.test.ts`。
- [ ] [D06-026](../tasks/D06/D06-026.md) 实际走查。让模板查询的模拟服务先返回限流和 4 秒等待提示，再改为模板缺失，观察恢复策略。保存分类结果与下一次可执行时间，429 延后 4000 毫秒，模板缺失没有重试安排，两份响应均无底层诊断正文。
- [ ] 对照基线 B。同一次模板缺失错误被重复处理 3 次，生成 1 条重试任务或把原始响应带入错误信息即失败。

<a id="pr-d07-expired"></a>

### PR-D07.expired　映射过期授权响应

第 11 层 · D07 · 150 分钟 · [D07-026](../tasks/D07/D07-026.md)、[D07-027](../tasks/D07/D07-027.md)、[D07-028](../tasks/D07/D07-028.md)

- [ ] 核对前置。[PR-D07.read](reviews.md#pr-d07-read)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/expired.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/expired.test.ts`。
- [ ] 交付内容为映射过期授权响应。将 401 映射到重新授权状态，禁止无限重连。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/expired.test.ts`。
- [ ] [D07-026](../tasks/D07/D07-026.md) 实际走查。让资料连接在读取时返回 401，保持重新授权卡未处理，再回放同一连接的失败响应。按连接引用统计待处理卡与自动请求，首次出现 1 张重新授权卡，重复失败复用原卡，两次均无自动重连。
- [ ] 对照基线 B。连续收到 5 个相同的 401，出现第 2 张重新授权卡或自动重试 1 次即失败。

<a id="pr-d08-failure"></a>

### PR-D08.failure　展示局部失败的可恢复操作

第 11 层 · D08 · 150 分钟 · [D08-026](../tasks/D08/D08-026.md)、[D08-027](../tasks/D08/D08-027.md)、[D08-028](../tasks/D08/D08-028.md)

- [ ] 核对前置。[PR-D08.steps](reviews.md#pr-d08-steps)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/failure.tsx`、`apps/web/src/pages/shell/chat/super-agent/failure.test.ts`。
- [ ] 交付内容为展示局部失败的可恢复操作。根据服务端可重试能力显示操作，重试期间禁止二次点击。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/failure.test.ts`。
- [ ] [D08-026](../tasks/D08/D08-026.md) 实际走查。让报价表读取超时，分别以允许和禁止重试的状态打开失败行，尝试重新读取。对照失败说明和重试按钮可用状态，按步骤统计重试请求，已读取的原单不应再请求。
- [ ] 对照基线 B。前次重试未返回时再点 3 次，报价表的重试超过 1 次或原单被重新读取 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-issues"></a>

### PR-D09.issues　绑定失败详情侧栏

第 11 层 · D09 · 150 分钟 · [D09-026](../tasks/D09/D09-026.md)、[D09-027](../tasks/D09/D09-027.md)、[D09-028](../tasks/D09/D09-028.md)

- [ ] 核对前置。[PR-D09.tasks](reviews.md#pr-d09-tasks)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/issues.tsx`、`apps/web/src/pages/shell/super-agent/issues.test.ts`。
- [ ] 交付内容为绑定失败详情侧栏。绑定选中任务的失败详情，关闭后焦点返回列表项。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/issues.test.ts`。
- [ ] [D09-026](../tasks/D09/D09-026.md) 实际走查。从核对报价这一行进入失败详情，再用缺少详情的快照打开同一侧栏，按返回关闭。对照两次可见的原因和操作，记录关闭后的焦点所在行，缺详情时仍可回到核对报价。
- [ ] 对照基线 B。缺详情时连续开关侧栏 3 次，多出 1 个重试入口或焦点有 1 次离开原事项即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-problem"></a>

### PR-D10.problem　显示失败原因与原生重试

第 11 层 · D10 · 150 分钟 · [D10-026](../tasks/D10/D10-026.md)、[D10-027](../tasks/D10/D10-027.md)、[D10-028](../tasks/D10/D10-028.md)

- [ ] 核对前置。[PR-D10.list](reviews.md#pr-d10-list)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/problem.tsx`、`apps/mobile/components/thread/super-agent/problem.test.ts`。
- [ ] 交付内容为显示失败原因与原生重试。原生菜单仅对可重试错误提供动作，错误文本取安全摘要。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/problem.test.ts`。
- [ ] [D10-026](../tasks/D10/D10-026.md) 实际走查。在手机点开附件读取失败提示，分别载入可重试和不可重试的错误，展开原生操作菜单。保存错误摘要和菜单项的无障碍名称，检查两种状态都没有诊断标记，禁重试时无重试请求。
- [ ] 对照基线 B。不可重试菜单反复打开 3 次，出现 1 项重试操作或展示 1 处原始诊断文字即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-output"></a>

### PR-D01.output　核验成果引用清单

第 12 层 · D01 · 150 分钟 · [D01-032](../tasks/D01/D01-032.md)、[D01-033](../tasks/D01/D01-033.md)、[D01-034](../tasks/D01/D01-034.md)

- [ ] 核对前置。[PR-D01.terminal](reviews.md#pr-d01-terminal)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/output.ts`、`packages/contracts/src/threads/super-agent/output.test.ts`。
- [ ] 交付内容为核验成果引用清单。按引用核对 digest 与存在性，返回缺失项列表。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/output.test.ts`。
- [ ] [D01-032](../tasks/D01/D01-032.md) 实际走查。在发布前给对照表和说明附上摘要，再让成果仓库只返回对照表。对照清单快照逐项检查已核验和缺失引用，少说明时应保留表格且没有发布链接。
- [ ] 对照基线 B。对两项清单重复核验 3 次，每轮扫描超过 2 份成果或缺项时出现 1 个发布链接即失败。

<a id="pr-d02-aggregate"></a>

### PR-D02.aggregate　记录单个子任务终态

第 12 层 · D02 · 150 分钟 · [D02-029](../tasks/D02/D02-029.md)、[D02-030](../tasks/D02/D02-030.md)、[D02-031](../tasks/D02/D02-031.md)

- [ ] 核对前置。[PR-D02.step](reviews.md#pr-d02-step)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/aggregate.ts`、`packages/adapters/src/runs/lifecycle/super-agent/aggregate.test.ts`。
- [ ] 交付内容为记录单个子任务终态。按子运行和代数匹配非终态行，重复回执影响行数为零。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/aggregate.test.ts`。
- [ ] [D02-029](../tasks/D02/D02-029.md) 实际走查。让税费读取助手报告失败，随后重放同一代、同一子运行的迟到成功回执。保存两次条件更新的行数与步骤终态，核对首次失败只追加一次事件，迟到回执保留 failed。
- [ ] 对照基线 B。失败提交后并发补发 5 条成功回执，新增 1 条终态事件或覆盖 1 行即失败。

<a id="pr-d03-abort"></a>

### PR-D03.abort　向模型请求传递中断

第 12 层 · D03 · 150 分钟 · [D03-029](../tasks/D03/D03-029.md)、[D03-030](../tasks/D03/D03-030.md)、[D03-031](../tasks/D03/D03-031.md)

- [ ] 核对前置。[PR-D03.repair](reviews.md#pr-d03-repair)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/abort.ts`、`packages/adapters/src/runs/turn/super-agent/abort.test.ts`。
- [ ] 交付内容为向模型请求传递中断。把同一 AbortSignal 交给调用，清理监听并忽略终止后的回调。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/abort.test.ts`。
- [ ] [D03-029](../tasks/D03/D03-029.md) 实际走查。让离线模型先输出合计，点击停止并确认模型收到中断，再让桩在中断后回调两个文本片段。记录请求收到的中断信号、可见文本和清理后的监听数，迟到片段被忽略且未生成完成事件。
- [ ] 对照基线 B。同一运行连按停止 3 次，模型收到超过 1 次中断或结束后剩余 1 个监听器即失败。

<a id="pr-d04-barrier"></a>

### PR-D04.barrier　检查汇总屏障

第 12 层 · D04 · 150 分钟 · [D04-029](../tasks/D04/D04-029.md)、[D04-030](../tasks/D04/D04-030.md)、[D04-031](../tasks/D04/D04-031.md)

- [ ] 核对前置。[PR-D04.retry](reviews.md#pr-d04-retry)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/barrier.ts`、`packages/adapters/src/tasks/super-agent/barrier.test.ts`。
- [ ] 交付内容为检查汇总屏障。按当前计划去重回执，最后一项完成才允许唯一汇总。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/barrier.test.ts`。
- [ ] [D04-029](../tasks/D04/D04-029.md) 实际走查。在两个子助手返回时把完成回执交给协调事务，再把 B 的回执换成旧计划的成功记录。按根运行与计划代数核对成功键集合、待等键和汇总认领数，旧版 B 不得补齐本版缺口。
- [ ] 对照基线 B。最后两份回执并发提交且各重放 2 次，同一计划代数出现第 2 个汇总运行即失败。

<a id="pr-d05-cancel"></a>

### PR-D05.cancel　传递用户取消意图

第 12 层 · D05 · 150 分钟 · [D05-029](../tasks/D05/D05-029.md)、[D05-030](../tasks/D05/D05-030.md)、[D05-031](../tasks/D05/D05-031.md)

- [ ] 核对前置。[PR-D05.error](reviews.md#pr-d05-error)
- [ ] 仅改 `apps/api/src/threads/super-agent/cancel.ts`、`apps/api/src/threads/super-agent/cancel.test.ts`。
- [ ] 交付内容为传递用户取消意图。验证命令与成员身份，提交取消后返回新版本。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/cancel.test.ts`。
- [ ] [D05-029](../tasks/D05/D05-029.md) 实际走查。让两项提取同时运行，在任务详情点击取消，再在相同起始状态下用滞留于第 4 版的手机提交取消。按根任务检查命令回执与两个子运行的停止请求，匹配时版本升至 6，旧版返回冲突并保留第 5 版运行态。
- [ ] 对照基线 B。相同取消命令并发提交 2 次，根版本增加超过 1 或任一子运行收到第 2 次停止请求即失败。

<a id="pr-d06-kill"></a>

### PR-D06.kill　将释放请求映射到kill

第 12 层 · D06 · 150 分钟 · [D06-029](../tasks/D06/D06-029.md)、[D06-030](../tasks/D06/D06-030.md)、[D06-031](../tasks/D06/D06-031.md)

- [ ] 核对前置。[PR-D06.classify](reviews.md#pr-d06-classify)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/kill.ts`、`packages/adapters/src/providers/computer/cube/super-agent/kill.test.ts`。
- [ ] 交付内容为将释放请求映射到kill。核验归属后调用 kill；仅明确不存在可等同已释放。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/kill.test.ts`。
- [ ] [D06-029](../tasks/D06/D06-029.md) 实际走查。取消测试任务并由租约持有者请求释放，让模拟 SDK 分别确认删除和明确返回实例已不存在。对照 kill 的目标、实例清单与租约行，首次减少 1 个实例，已不存在时不再减少，两次都结束租约。
- [ ] 对照基线 B。同一桌面重复清理 3 次，真实删除超过 1 次、为清理唤醒实例或把超时当作已释放即失败。

<a id="pr-d07-abort"></a>

### PR-D07.abort　中断未提交的动作

第 12 层 · D07 · 150 分钟 · [D07-029](../tasks/D07/D07-029.md)、[D07-030](../tasks/D07/D07-030.md)、[D07-031](../tasks/D07/D07-031.md)

- [ ] 核对前置。[PR-D07.expired](reviews.md#pr-d07-expired)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/abort.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/abort.test.ts`。
- [ ] 交付内容为中断未提交的动作。以是否提交为界，提交前取消，提交后未知转对账。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/abort.test.ts`。
- [ ] [D07-029](../tasks/D07/D07-029.md) 实际走查。让追加表格行的请求停在传输前再取消，第二次等模拟网关收件、尚未返回回执时取消。比对网关收件计数和 ExternalEffect 状态，发送前为 0 次，发送后只有 1 次且结果标为待核对。
- [ ] 对照基线 B。未确认结果时连续触发 3 次恢复，出现第 2 次写请求或直接记为成功即失败。

<a id="pr-d08-stop"></a>

### PR-D08.stop　绑定停止按钮状态

第 12 层 · D08 · 150 分钟 · [D08-029](../tasks/D08/D08-029.md)、[D08-030](../tasks/D08/D08-030.md)、[D08-031](../tasks/D08/D08-031.md)

- [ ] 核对前置。[PR-D08.failure](reviews.md#pr-d08-failure)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/stop.tsx`、`apps/web/src/pages/shell/chat/super-agent/stop.test.ts`。
- [ ] 交付内容为绑定停止按钮状态。首击锁定操作直到服务端回执，不能乐观写完成。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/stop.test.ts`。
- [ ] [D08-029](../tasks/D08/D08-029.md) 实际走查。在运行中的核价会话点击停止，暂缓服务器回执，在等待期间再次点击同一按钮。抓取首次点击与再次点击各自新增的取消请求，核对任务版本及等待提示，回执前不能显示已取消。
- [ ] 对照基线 B。回执延迟期间连点 5 次，只能发出 1 次取消，提前切到任一终态即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-close"></a>

### PR-D09.close　关闭面板保留进行中任务

第 12 层 · D09 · 150 分钟 · [D09-029](../tasks/D09/D09-029.md)、[D09-030](../tasks/D09/D09-030.md)、[D09-031](../tasks/D09/D09-031.md)

- [ ] 核对前置。[PR-D09.issues](reviews.md#pr-d09-issues)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/close.tsx`、`apps/web/src/pages/shell/super-agent/close.test.ts`。
- [ ] 交付内容为关闭面板保留进行中任务。只更新视图选中态，验证关闭时无取消命令。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/close.test.ts`。
- [ ] [D09-029](../tasks/D09/D09-029.md) 实际走查。打开两个子项仍在运行的任务详情，按退出键关闭侧栏，再按一次退出键。记录两次关闭各自的选中态变更数、取消请求数及子项运行状态，第二次应保持原样。
- [ ] 对照基线 B。同一关闭事件触发 3 次，选中态变更超过 1 次或向父子任务发出 1 条取消命令即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-cancel"></a>

### PR-D10.cancel　绑定原生停止确认

第 12 层 · D10 · 150 分钟 · [D10-029](../tasks/D10/D10-029.md)、[D10-030](../tasks/D10/D10-030.md)、[D10-031](../tasks/D10/D10-031.md)

- [ ] 核对前置。[PR-D10.problem](reviews.md#pr-d10-problem)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/cancel.tsx`、`apps/mobile/components/thread/super-agent/cancel.test.ts`。
- [ ] 交付内容为绑定原生停止确认。系统确认回调才发取消，返回手势不能触发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/cancel.test.ts`。
- [ ] [D10-029](../tasks/D10/D10-029.md) 实际走查。在手机详情点停止，先在系统弹窗确认，再复位同一任务并用系统返回手势退出弹窗。分别记录确认回调与返回手势新增的取消命令，核对版本 4 和服务器回执前的任务阶段。
- [ ] 对照基线 B。同一弹窗的确认回调触发 2 次，发出超过 1 次取消或仅返回就发出 1 次取消即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d02-artifact"></a>

### PR-D02.artifact　查验文件归属

第 13 层 · D02 · 150 分钟 · [D02-032](../tasks/D02/D02-032.md)、[D02-033](../tasks/D02/D02-033.md)、[D02-034](../tasks/D02/D02-034.md)

- [ ] 核对前置。[PR-D02.aggregate](reviews.md#pr-d02-aggregate)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/artifact.ts`、`packages/adapters/src/runs/lifecycle/super-agent/artifact.test.ts`。
- [ ] 交付内容为查验文件归属。通过 Artifact.runId 查 Run.threadId 和成员权限。缺记录或缺授权时拒绝，不假设 Artifact 有 threadId 或 deletedAt。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/artifact.test.ts`。
- [ ] [D02-032](../tasks/D02/D02-032.md) 实际走查。在有权会话选择第 2 版对照表，通过所属运行核对线程，再让测试库返回已删除的空记录。对照 Artifact.hash、所属 Run.threadId 与响应字段，正例只返回引用、版本和摘要，缺行时没有读取文件。
- [ ] 对照基线 B。对已删除引用连续回读 3 次，若触发 1 次对象存储读取或返回 1 个存储地址即失败。

<a id="pr-d03-evidence"></a>

### PR-D03.evidence　校验汇总中的来源编号

第 13 层 · D03 · 150 分钟 · [D03-032](../tasks/D03/D03-032.md)、[D03-033](../tasks/D03/D03-033.md)、[D03-034](../tasks/D03/D03-034.md)

- [ ] 核对前置。[PR-D03.abort](reviews.md#pr-d03-abort)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/evidence.ts`、`packages/adapters/src/runs/turn/super-agent/evidence.test.ts`。
- [ ] 交付内容为校验汇总中的来源编号。求引用与授权来源的差集，列出未知编号并阻止交付。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/evidence.test.ts`。
- [ ] [D03-032](../tasks/D03/D03-032.md) 实际走查。让汇总模型引用甲、乙两份报价，再把第二条引用换成当前会话中不存在的编号。保存引用编号与授权清单的差集，正常差集为空，出现 quote-z 时回读交付记录应没有新增报告。
- [ ] 对照基线 B。对同一未知编号重复引用 3 次，未知清单出现超过 1 项或触发 1 次交付即失败。

<a id="pr-d04-verify"></a>

### PR-D04.verify　核对最终交付物

第 13 层 · D04 · 150 分钟 · [D04-032](../tasks/D04/D04-032.md)、[D04-033](../tasks/D04/D04-033.md)、[D04-034](../tasks/D04/D04-034.md)

- [ ] 核对前置。[PR-D04.barrier](reviews.md#pr-d04-barrier)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/verify.ts`、`packages/adapters/src/tasks/super-agent/verify.test.ts`。
- [ ] 交付内容为核对最终交付物。核验报告与来源摘要一致，缺失返回待修复项。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/verify.test.ts`。
- [ ] [D04-032](../tasks/D04/D04-032.md) 实际走查。生成报价报告后在完成事务前核验报告和来源摘要，再把来源换成同名的新版本。保存核验清单与 Artifact.hash 对照结果，首次两项通过，换版后只将来源列入修复项并阻止报告交付。
- [ ] 对照基线 B。对两份引用每轮最多核验 2 个摘要，来源不符时新增 1 条完成通知即失败。

<a id="pr-d05-finish"></a>

### PR-D05.finish　映射成果消息和结束顺序

第 13 层 · D05 · 150 分钟 · [D05-032](../tasks/D05/D05-032.md)、[D05-033](../tasks/D05/D05-033.md)、[D05-034](../tasks/D05/D05-034.md)

- [ ] 核对前置。[PR-D05.cancel](reviews.md#pr-d05-cancel)
- [ ] 仅改 `apps/api/src/threads/super-agent/finish.ts`、`apps/api/src/threads/super-agent/finish.test.ts`。
- [ ] 交付内容为映射成果消息和结束顺序。先发送成果正文和消息结束帧，最后结束运行。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/finish.test.ts`。
- [ ] [D05-032](../tasks/D05/D05-032.md) 实际走查。在对照表生成后请求结束运行，另一次在核验前移除必交的报告引用，观察会话末条消息与完成标记。按序号 21 的帧下标核对正文、消息结束和运行结束顺序，缺报告时核对游标仍为 20 且没有空成果链接。
- [ ] 对照基线 B。完成记录重放 3 次，只能生成 1 个报告消息和 1 个结束帧，任一重复即失败。

<a id="pr-d06-file"></a>

### PR-D06.file　映射报告下载为字节流

第 13 层 · D06 · 150 分钟 · [D06-032](../tasks/D06/D06-032.md)、[D06-033](../tasks/D06/D06-033.md)、[D06-034](../tasks/D06/D06-034.md)

- [ ] 核对前置。[PR-D06.kill](reviews.md#pr-d06-kill)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/file.ts`、`packages/adapters/src/providers/computer/cube/super-agent/file.test.ts`。
- [ ] 交付内容为映射报告下载为字节流。按块累计大小，超限终止流并清理未完成文件。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/file.test.ts`。
- [ ] [D06-032](../tasks/D06/D06-032.md) 实际走查。在成果预览中下载分块报告，先送 6 字节，再让第二块把累计长度推到 9 字节并保留第三块待取。比对读取块数与临时目录清单，正常报告长度为 6，超限在第 2 块取消读取并清除未完成文件。
- [ ] 对照基线 B。连续下载超限样本 3 次，任一次读到第 3 块或最终遗留 1 个临时文件即失败。

<a id="pr-d07-result"></a>

### PR-D07.result　归一化动作返回摘要

第 13 层 · D07 · 150 分钟 · [D07-032](../tasks/D07/D07-032.md)、[D07-033](../tasks/D07/D07-033.md)、[D07-034](../tasks/D07/D07-034.md)

- [ ] 核对前置。[PR-D07.abort](reviews.md#pr-d07-abort)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/result.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/result.test.ts`。
- [ ] 交付内容为归一化动作返回摘要。限制返回正文长度，大结果只给可鉴权引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/result.test.ts`。
- [ ] [D07-032](../tasks/D07/D07-032.md) 实际走查。让模拟网关返回紧凑的计数对象，在结果适配入口分别把内联上限设为 12 和 10 字节。按 UTF-8 统计正文的 11 字节并检查消息投影，低于上限时保留对象，超限时只给可鉴权引用且无截断正文。
- [ ] 对照基线 B。同一超限结果投影 3 次，内联正文累计超过 0 字节或出现第 2 个成果引用即失败。

<a id="pr-d08-report"></a>

### PR-D08.report　绑定报告预览入口

第 13 层 · D08 · 150 分钟 · [D08-032](../tasks/D08/D08-032.md)、[D08-033](../tasks/D08/D08-033.md)、[D08-034](../tasks/D08/D08-034.md)

- [ ] 核对前置。[PR-D08.stop](reviews.md#pr-d08-stop)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/report.tsx`、`apps/web/src/pages/shell/chat/super-agent/report.test.ts`。
- [ ] 交付内容为绑定报告预览入口。点击按引用请求预览，链接过期时只刷新授权。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/report.test.ts`。
- [ ] [D08-032](../tasks/D08/D08-032.md) 实际走查。在成果消息点击第二版采购对照表，重置后让预览授权过期，再点同一版本。记录预览标题与版本，并分别统计文件读取和授权刷新，过期时只出现重新读取提示。
- [ ] 对照基线 B。同一过期引用在刷新期间被点 3 次，授权刷新超过 1 次或使用旧链接读取 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-library"></a>

### PR-D09.library　展示成果列表

第 13 层 · D09 · 150 分钟 · [D09-032](../tasks/D09/D09-032.md)、[D09-033](../tasks/D09/D09-033.md)、[D09-034](../tasks/D09/D09-034.md)

- [ ] 核对前置。[PR-D09.close](reviews.md#pr-d09-close)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/library.tsx`、`apps/web/src/pages/shell/super-agent/library.test.ts`。
- [ ] 交付内容为展示成果列表。先过滤不可见记录，再按成果版本倒序排列。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/library.test.ts`。
- [ ] [D09-032](../tasks/D09/D09-032.md) 实际走查。在资料库展开费用表的两个版本，收回第二版访问权后重新打开版本列表。记录可见版本、默认选中项和预览请求，核实第二版被隐藏后只剩第一版且没有尝试读取第二版。
- [ ] 对照基线 B。对撤权后的列表刷新 3 次，第二版进入结果或被预取 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-open"></a>

### PR-D10.open　绑定成果预览导航

第 13 层 · D10 · 150 分钟 · [D10-032](../tasks/D10/D10-032.md)、[D10-033](../tasks/D10/D10-033.md)、[D10-034](../tasks/D10/D10-034.md)

- [ ] 核对前置。[PR-D10.cancel](reviews.md#pr-d10-cancel)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/open.tsx`、`apps/mobile/components/thread/super-agent/open.test.ts`。
- [ ] 交付内容为绑定成果预览导航。通过现有 artifact 路由传不透明引用，失效回到来源。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/open.test.ts`。
- [ ] [D10-032](../tasks/D10/D10-032.md) 实际走查。在原生聊天轻点第二版报价附件，返回后让测试引用失效，再从原消息点开附件。记录导航栈顶、版本参数和预览读取次数，成功打开指定版本，失效时保留来源会话并提示。
- [ ] 对照基线 B。失效引用连点 3 次，新增 1 层空白预览、回退到其他版本或读取 1 次文件内容即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-m2"></a>

### PR-D01.M2　把图校验器接入计划解析

第 14 层 · D01 · 105 分钟 · [D01-035](../tasks/D01/D01-035.md)、[D01-036](../tasks/D01/D01-036.md)

- [ ] 核对前置。[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)、[PR-D01.graph](reviews.md#pr-d01-graph)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/graph.ts`、`docs/super-agent/implementation/D01-M2.md`。
- [ ] 交付内容为在候选计划解析器调用拓扑检查，给出第一个无效步骤的键和位置。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent`。
- [ ] [D01-035](../tasks/D01/D01-035.md) 实际走查。直接给计划解析器两份步骤列表，先 A 后 B 依赖 A，再把 B 放到 A 前，核对失败位置和派发计数。留存原入口与接入后的返回、实际调用次数及异常对照。同图重复解析两次输出序列一致，错误图派发次数为零。
- [ ] 对照基线 B。同图重复解析两次输出序列一致，错误图派发次数为零。

<a id="pr-d02-m2"></a>

### PR-D02.M2　在子任务创建事务写入步骤绑定

第 14 层 · D02 · 105 分钟 · [D02-035](../tasks/D02/D02-035.md)、[D02-036](../tasks/D02/D02-036.md)

- [ ] 核对前置。[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `packages/adapters/src/tasks/background-helpers.ts`、`docs/super-agent/implementation/D02-M2.md`。
- [ ] 交付内容为在 helperRun 创建的同一事务写入步骤绑定，冲突复用已有绑定，提交后再唤醒。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent`。
- [ ] [D02-035](../tasks/D02/D02-035.md) 实际走查。对同一个步骤键并发请求两个 helper，再让一笔事务在绑定后回滚，对比子运行、绑定和唤醒行。留存原入口与接入后的返回、实际调用次数及异常对照。同键双写后仅一条有效绑定和一个子运行。
- [ ] 对照基线 B。同键双写后仅一条有效绑定和一个子运行。

<a id="pr-d03-m2"></a>

### PR-D03.M2　在汇总回合注入来源摘要

第 14 层 · D03 · 105 分钟 · [D03-035](../tasks/D03/D03-035.md)、[D03-036](../tasks/D03/D03-036.md)

- [ ] 核对前置。[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `packages/adapters/src/runs/assembly/run-assembly-context.ts`、`docs/super-agent/implementation/D03-M2.md`。
- [ ] 交付内容为将获准的来源摘要注入当前汇总回合，缓存前缀不放每轮来源。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent`。
- [ ] [D03-035](../tasks/D03/D03-035.md) 实际走查。让汇总模型引用甲、乙两份报价，再把第二条引用换成当前会话中不存在的编号。保存引用编号与授权清单的差集，正常差集为空，出现 quote-z 时回读交付记录应没有新增报告。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。来源数等于获准引用去重数，不追加第二份历史。

<a id="pr-d04-m2"></a>

### PR-D04.M2　在子运行完成时核对汇总条件

第 14 层 · D04 · 105 分钟 · [D04-035](../tasks/D04/D04-035.md)、[D04-036](../tasks/D04/D04-036.md)

- [ ] 核对前置。[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/run-complete.ts`、`docs/super-agent/implementation/D04-M2.md`。
- [ ] 交付内容为在子执行成功回传路径关联步骤回执，汇总前验证当前版本和全部必要步骤。保留每项原始回执。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent`。
- [ ] [D04-035](../tasks/D04/D04-035.md) 实际走查。在两个子助手返回时把完成回执交给协调事务，再把 B 的回执换成旧计划的成功记录。按根运行与计划代数核对成功键集合、待等键和汇总认领数，旧版 B 不得补齐本版缺口。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。两个必要项只到一个时汇总零次，齐备后恰好一次。

<a id="pr-d05-m2"></a>

### PR-D05.M2　把任务进度接入线程快照

第 14 层 · D05 · 105 分钟 · [D05-035](../tasks/D05/D05-035.md)、[D05-036](../tasks/D05/D05-036.md)

- [ ] 核对前置。[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `apps/api/src/threads/thread-snapshot.ts`、`docs/super-agent/implementation/D05-M2.md`。
- [ ] 交付内容为在同一次可见快照读取中聚合步骤完成数与成果引用，不返回子线程正文。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent`。
- [ ] [D05-035](../tasks/D05/D05-035.md) 实际走查。从同一快照入口读取三步进度，把必要项改为失败后重读。核对可见完成数、产物引用和客户端请求数。留存原入口与接入后的返回、实际调用次数及异常对照。三项任务读取时不得为每个子项再发客户端请求。
- [ ] 对照基线 B。三项任务读取时不得为每个子项再发客户端请求。

<a id="pr-d06-m2"></a>

### PR-D06.M2　将下载接到既有文件流

第 14 层 · D06 · 105 分钟 · [D06-035](../tasks/D06/D06-035.md)、[D06-036](../tasks/D06/D06-036.md)

- [ ] 核对前置。[PR-D06.file](reviews.md#pr-d06-file)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)、[PR-D06.M1](reviews.md#pr-d06-m1)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/cube-sandbox.ts`、`docs/super-agent/implementation/D06-M2.md`。
- [ ] 交付内容为将下载适配到现有文件读取路径，限制流大小并在中断时清理部分结果。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent`。
- [ ] [D06-035](../tasks/D06/D06-035.md) 实际走查。从隔离工厂得到文件读取接口，先送 6 字节分块，再超过 8 字节上限。观察停止读取、部分文件清理和发布次数。留存原入口与接入后的返回、实际调用次数及异常对照。完整小文件只读取一遍，超限发布零次。
- [ ] 对照基线 B。完整小文件只读取一遍，超限发布零次。

<a id="pr-d07-m2"></a>

### PR-D07.M2　接入授权动作请求与结果映射

第 14 层 · D07 · 105 分钟 · [D07-035](../tasks/D07/D07-035.md)、[D07-036](../tasks/D07/D07-036.md)

- [ ] 核对前置。[PR-D07.result](reviews.md#pr-d07-result)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/provider.ts`、`docs/super-agent/implementation/D07-M2.md`。
- [ ] 交付内容为把获准只读动作接到现有 ConnectorProvider 的调用与回执约定。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent`。
- [ ] [D07-035](../tasks/D07/D07-035.md) 实际走查。直接用隔离 ConnectorProvider 调用一次获准的只读动作，随后返回 401。比对请求次数与需要重连的结果。留存原入口与接入后的返回、实际调用次数及异常对照。每个合法只读请求只有一次网络调用，过期后无循环重试。
- [ ] 对照基线 B。每个合法只读请求只有一次网络调用，过期后无循环重试。

<a id="pr-d08-m2"></a>

### PR-D08.M2　绑定进度与成果入口

第 14 层 · D08 · 105 分钟 · [D08-035](../tasks/D08/D08-035.md)、[D08-036](../tasks/D08/D08-036.md)

- [ ] 核对前置。[PR-D08.report](reviews.md#pr-d08-report)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `apps/web/src/pages/shell/chat/helper-details.tsx`、`docs/super-agent/implementation/D08-M2.md`。
- [ ] 交付内容为把任务已完成数量和成果入口接到过程详情，展开时再显示来源。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent`。
- [ ] [D08-035](../tasks/D08/D08-035.md) 实际走查。在成果消息点击第二版采购对照表，重置后让预览授权过期，再点同一版本。记录预览标题与版本，并分别统计文件读取和授权刷新，过期时只出现重新读取提示。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。双击展开收起不额外触发模型或任务。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-m2"></a>

### PR-D09.M2　把事项选中态接到详情窗格

第 14 层 · D09 · 105 分钟 · [D09-035](../tasks/D09/D09-035.md)、[D09-036](../tasks/D09/D09-036.md)

- [ ] 核对前置。[PR-D09.library](reviews.md#pr-d09-library)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D10.open](reviews.md#pr-d10-open)
- [ ] 仅改 `apps/web/src/pages/shell/side-panel.tsx`、`docs/super-agent/implementation/D09-M2.md`。
- [ ] 交付内容为把选中事项关联到侧栏，关闭只清视图选择并将焦点还给来源项。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent`。
- [ ] [D09-035](../tasks/D09/D09-035.md) 实际走查。打开两个子项仍在运行的任务详情，按退出键关闭侧栏，再按一次退出键。记录两次关闭各自的选中态变更数、取消请求数及子项运行状态，第二次应保持原样。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。关闭面板触发取消或重新派发的次数为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-m2"></a>

### PR-D10.M2　接入步骤列表与成果导航

第 14 层 · D10 · 105 分钟 · [D10-035](../tasks/D10/D10-035.md)、[D10-036](../tasks/D10/D10-036.md)

- [ ] 核对前置。[PR-D10.open](reviews.md#pr-d10-open)、[PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)
- [ ] 仅改 `apps/mobile/components/thread/thread-screen.tsx`、`docs/super-agent/implementation/D10-M2.md`。
- [ ] 交付内容为在当前任务行接入步骤列表和成果导航，返回时保留会话选择。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent`。
- [ ] [D10-035](../tasks/D10/D10-035.md) 实际走查。在原生聊天轻点第二版报价附件，返回后让测试引用失效，再从原消息点开附件。记录导航栈顶、版本参数和预览读取次数，成功打开指定版本，失效时保留来源会话并提示。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。一次点击只打开一个成果页面，再返回不重发目标。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-consent"></a>

### PR-D01.consent　核对决策与请求版本

第 15 层 · D01 · 150 分钟 · [D01-037](../tasks/D01/D01-037.md)、[D01-038](../tasks/D01/D01-038.md)、[D01-039](../tasks/D01/D01-039.md)

- [ ] 核对前置。[PR-D01.M2](reviews.md#pr-d01-m2)、[PR-D02.M2](reviews.md#pr-d02-m2)、[PR-D03.M2](reviews.md#pr-d03-m2)、[PR-D04.M2](reviews.md#pr-d04-m2)、[PR-D05.M2](reviews.md#pr-d05-m2)、[PR-D06.M2](reviews.md#pr-d06-m2)、[PR-D07.M2](reviews.md#pr-d07-m2)、[PR-D08.M2](reviews.md#pr-d08-m2)、[PR-D09.M2](reviews.md#pr-d09-m2)、[PR-D10.M2](reviews.md#pr-d10-m2)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/consent.ts`、`packages/contracts/src/threads/super-agent/consent.test.ts`。
- [ ] 交付内容为核对决策与请求版本。三项全部相同才允许继续，输入变化须重新获取同意。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/consent.test.ts`。
- [ ] [D01-037](../tasks/D01/D01-037.md) 实际走查。从手机提交写入说明的第 3 版批准，再在相同待批状态下提交网页缓存的第 2 版批准。截取服务端比对后的版本与允许标志，核对旧批准保留第 3 版待批状态且未触发工具。
- [ ] 对照基线 B。重放过期批准 5 次，新增授权数或工具调用数任一达到 1 即失败。

<a id="pr-d01-conflict"></a>

### PR-D01.conflict　合并两端快照

第 16 层 · D01 · 150 分钟 · [D01-040](../tasks/D01/D01-040.md)、[D01-041](../tasks/D01/D01-041.md)、[D01-042](../tasks/D01/D01-042.md)

- [ ] 核对前置。[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/conflict.ts`、`packages/contracts/src/threads/super-agent/conflict.test.ts`。
- [ ] 交付内容为合并两端快照。仅用同任务更新版本替换本地快照，等版本保留原引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/conflict.test.ts`。
- [ ] [D01-040](../tasks/D01/D01-040.md) 实际走查。在审批页保留第 2 版快照，分别送入版本 3 的新快照和版本 1 的延迟快照。保存合并后的版本、阶段和对象引用比较结果，确认只替换为第 3 版，迟到版本保持原引用。
- [ ] 对照基线 B。连续送入同一份第 3 版快照 6 次，缓存对象替换超过 1 次即失败。

<a id="pr-d02-decide"></a>

### PR-D02.decide　用条件更新消费审批

第 16 层 · D02 · 150 分钟 · [D02-037](../tasks/D02/D02-037.md)、[D02-038](../tasks/D02/D02-038.md)、[D02-039](../tasks/D02/D02-039.md)

- [ ] 核对前置。[PR-D02.M2](reviews.md#pr-d02-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/decide.ts`、`packages/adapters/src/runs/lifecycle/super-agent/decide.test.ts`。
- [ ] 交付内容为用条件更新消费审批。更新条件包含待批状态与版本，成功后版本只增一次。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/decide.test.ts`。
- [ ] [D02-037](../tasks/D02/D02-037.md) 实际走查。网页和手机同时打开第 1 版写入请求，先提交网页批准，再让手机带着旧版本提交同一决定。检查 ExternalEffect 的状态、计划头版本和新增收件记录，第二次写入影响零行并回读第 2 版。
- [ ] 对照基线 B。两个连接并发批准同一版本，成功写入超过 1 次、版本超过 2 或收件记录超过 1 条即失败。

<a id="pr-d03-defer"></a>

### PR-D03.defer　将需审批工具转为挂起意图

第 16 层 · D03 · 150 分钟 · [D03-037](../tasks/D03/D03-037.md)、[D03-038](../tasks/D03/D03-038.md)、[D03-039](../tasks/D03/D03-039.md)

- [ ] 核对前置。[PR-D03.M2](reviews.md#pr-d03-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/defer.ts`、`packages/adapters/src/runs/turn/super-agent/defer.test.ts`。
- [ ] 交付内容为将需审批工具转为挂起意图。先保存调用摘要与检查点，返回等待意图，工具调用计数为零。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/defer.test.ts`。
- [ ] [D03-037](../tasks/D03/D03-037.md) 实际走查。提交受限的复制请求，等运行时保存检查点并挂起，在用户作出决定前重放原调用。对照效果摘要和检查点引用，首次出现一张待批卡，重放仍指向原卡，两次都没有调用复制工具。
- [ ] 对照基线 B。同一效果重复进入待批分支 4 次，新增待批卡超过 1 张或审批前执行工具 1 次即失败。

<a id="pr-d04-wait"></a>

### PR-D04.wait　将审批暂停记录为等待

第 16 层 · D04 · 150 分钟 · [D04-037](../tasks/D04/D04-037.md)、[D04-038](../tasks/D04/D04-038.md)、[D04-039](../tasks/D04/D04-039.md)

- [ ] 核对前置。[PR-D04.M2](reviews.md#pr-d04-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/wait.ts`、`packages/adapters/src/tasks/super-agent/wait.test.ts`。
- [ ] 交付内容为将审批暂停记录为等待。保存等待原因和恢复位置，释放计算资源但保留效果引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/wait.test.ts`。
- [ ] [D04-037](../tasks/D04/D04-037.md) 实际走查。在导出步骤触发待批，检查当前执行租约释放情况，再用上一代租约尝试提交同一等待请求。核对 Run、Attempt 和效果记录，当前代挂起后能通过检查点找回 effect-export，旧代请求不能释放新租约。
- [ ] 对照基线 B。同一审批请求并发到达 2 次，生成第 2 张审批卡、遗失 1 个效果引用或留下 1 个运行中尝试即失败。

<a id="pr-d05-ask"></a>

### PR-D05.ask　编码待审批卡数据

第 16 层 · D05 · 150 分钟 · [D05-037](../tasks/D05/D05-037.md)、[D05-038](../tasks/D05/D05-038.md)、[D05-039](../tasks/D05/D05-039.md)

- [ ] 核对前置。[PR-D05.M2](reviews.md#pr-d05-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `apps/api/src/threads/super-agent/ask.ts`、`apps/api/src/threads/super-agent/ask.test.ts`。
- [ ] 交付内容为编码待审批卡数据。输出动作、目标和影响范围白名单字段，省略凭据。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/ask.test.ts`。
- [ ] [D05-037](../tasks/D05/D05-037.md) 实际走查。在会话请求向收支表追加两行，停在待审批卡，再由适配器在内部参数中加入遮挡项后重新投影。对照两次卡片序列化字段及投影器舍弃的字段名，卡片只列动作、目标、行数与绑定引用，外部写入计数保持 0。
- [ ] 对照基线 B。同一待批动作回放 3 次，若出现第 2 张待批卡或有 1 个原始参数进入响应即失败。

<a id="pr-d06-control"></a>

### PR-D06.control　核对控制授权

第 16 层 · D06 · 150 分钟 · [D06-037](../tasks/D06/D06-037.md)、[D06-038](../tasks/D06/D06-038.md)、[D06-039](../tasks/D06/D06-039.md)

- [ ] 核对前置。[PR-D06.M2](reviews.md#pr-d06-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/control.ts`、`packages/adapters/src/providers/computer/cube/super-agent/control.test.ts`。
- [ ] 交付内容为核对控制授权。输入前再次比较接管代数，不一致不发送键鼠。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/control.test.ts`。
- [ ] [D06-037](../tasks/D06/D06-037.md) 实际走查。在测试表单点击预览，另一次在助手准备点击后由用户接管，等代数更新再放行原点击请求。比对动作授权、输入瞬间的代数和表单点击计数，第 6 代匹配时加 1，接管升至第 7 代时不变。
- [ ] 对照基线 B。接管后重送 5 个旧代数键鼠动作，任一到达桌面即失败。

<a id="pr-d07-approve"></a>

### PR-D07.approve　生成写操作审批摘要

第 16 层 · D07 · 150 分钟 · [D07-037](../tasks/D07/D07-037.md)、[D07-038](../tasks/D07/D07-038.md)、[D07-039](../tasks/D07/D07-039.md)

- [ ] 核对前置。[PR-D07.M2](reviews.md#pr-d07-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/approve.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/approve.test.ts`。
- [ ] 交付内容为生成写操作审批摘要。按白名单提取影响对象与范围，隐藏连接密钥和完整原始参数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/approve.test.ts`。
- [ ] [D07-037](../tasks/D07/D07-037.md) 实际走查。向预算表的支出列申请追加一行，再从模拟适配器带入内部配置和授权字段，停在审批预览。比对两份审批卡实际展示字段及过滤掉的字段名，动作、目标、列名和行数相同，卡片不含行值或授权信息。
- [ ] 对照基线 B。重复预览同一写入 3 次，外部表新增 1 行或任一预览含 1 个未列入白名单的参数即失败。

<a id="pr-d08-card"></a>

### PR-D08.card　展示审批对象与范围

第 16 层 · D08 · 150 分钟 · [D08-037](../tasks/D08/D08-037.md)、[D08-038](../tasks/D08/D08-038.md)、[D08-039](../tasks/D08/D08-039.md)

- [ ] 核对前置。[PR-D08.M2](reviews.md#pr-d08-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/card.tsx`、`apps/web/src/pages/shell/chat/super-agent/card.test.ts`。
- [ ] 交付内容为展示审批对象与范围。展示批准对象与影响范围，决定后冻结按钮。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/card.test.ts`。
- [ ] [D08-037](../tasks/D08/D08-037.md) 实际走查。打开保存草稿的审批卡，核对目标和影响范围，拒绝后重新打开同一条消息。对照两次打开时的可用按钮、决定和草稿箱条数，已拒绝的卡片不能再次批准。
- [ ] 对照基线 B。拒绝回执送达 2 次后，可操作按钮超过 0 个或草稿箱增加 1 条记录即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-alerts"></a>

### PR-D09.alerts　聚合待审批数量

第 16 层 · D09 · 150 分钟 · [D09-037](../tasks/D09/D09-037.md)、[D09-038](../tasks/D09/D09-038.md)、[D09-039](../tasks/D09/D09-039.md)

- [ ] 核对前置。[PR-D09.M2](reviews.md#pr-d09-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/alerts.tsx`、`apps/web/src/pages/shell/super-agent/alerts.test.ts`。
- [ ] 交付内容为聚合待审批数量。以待批效果键去重，已处理回执同步移除。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/alerts.test.ts`。
- [ ] [D09-037](../tasks/D09/D09-037.md) 实际走查。在工作台接收同一份草稿的重复待批通知，再从手机拒绝，观察待办角标。将待批效果键集合与角标逐次比对，检查拒绝回执只移除对应项且网页没有再次提交决定。
- [ ] 对照基线 B。同一待批通知抵达 5 次时角标不能超过 1，拒绝后仍显示 1 个待批项即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-approve"></a>

### PR-D10.approve　用原生Alert提交审批

第 16 层 · D10 · 150 分钟 · [D10-037](../tasks/D10/D10-037.md)、[D10-038](../tasks/D10/D10-038.md)、[D10-039](../tasks/D10/D10-039.md)

- [ ] 核对前置。[PR-D10.M2](reviews.md#pr-d10-m2)、[PR-D01.consent](reviews.md#pr-d01-consent)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/approve.tsx`、`apps/mobile/components/thread/super-agent/approve.test.ts`。
- [ ] 交付内容为用原生Alert提交审批。原生确认回调携带原版本，关闭弹窗不产生决定。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/approve.test.ts`。
- [ ] [D10-037](../tasks/D10/D10-037.md) 实际走查。在手机打开发布公告的审批卡，在系统确认框允许一次，再从相同待批状态打开并取消。按效果引用统计决定请求，检查确认携带弹窗展示的版本 7，取消后仍待批且客户端没有发布公告。
- [ ] 对照基线 B。同一确认框回调触发 2 次，决定请求超过 1 次或关闭弹窗产生 1 条决定即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-capability"></a>

### PR-D01.capability　筛选桌面能力

第 17 层 · D01 · 150 分钟 · [D01-043](../tasks/D01/D01-043.md)、[D01-044](../tasks/D01/D01-044.md)、[D01-045](../tasks/D01/D01-045.md)

- [ ] 核对前置。[PR-D01.conflict](reviews.md#pr-d01-conflict)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/capability.ts`、`packages/contracts/src/threads/super-agent/capability.test.ts`。
- [ ] 交付内容为筛选桌面能力。从能力集合推导可用面板，禁止由 shell 推断 screen。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/capability.test.ts`。
- [ ] [D01-043](../tasks/D01/D01-043.md) 实际走查。让测试设备先报告屏幕和命令行能力，再撤下屏幕能力并重新打开计算机面板。保存两次能力清单与可用面板名称，检查仅支持命令行时仍可用命令行且无屏幕订阅。
- [ ] 对照基线 B。仅报告 shell 时重复展开面板 3 次，产生 1 次截图读取或屏幕订阅即失败。

<a id="pr-d02-cascade"></a>

### PR-D02.cascade　取父任务未结束的孩子

第 17 层 · D02 · 150 分钟 · [D02-040](../tasks/D02/D02-040.md)、[D02-041](../tasks/D02/D02-041.md)、[D02-042](../tasks/D02/D02-042.md)

- [ ] 核对前置。[PR-D02.decide](reviews.md#pr-d02-decide)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/cascade.ts`、`packages/adapters/src/runs/lifecycle/super-agent/cascade.test.ts`。
- [ ] 交付内容为取父任务未结束的孩子。限定直属孩子与活跃状态，只返回需要中断的运行键。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/cascade.test.ts`。
- [ ] [D02-040](../tasks/D02/D02-040.md) 实际走查。取消含两个助手的根任务，其中一项已经完成，再把活跃助手归入另一个根运行后重做筛选。比对 Run 的父键、状态和传给中断入口的列表，核对只选中直属且活跃的 run-a，已完成项不变。
- [ ] 对照基线 B。以相同快照重复筛选 3 次，每轮多于 1 个候选或选中 1 个其他父任务的孩子即失败。

<a id="pr-d03-resume"></a>

### PR-D03.resume　从检查点恢复工具结果

第 17 层 · D03 · 150 分钟 · [D03-040](../tasks/D03/D03-040.md)、[D03-041](../tasks/D03/D03-041.md)、[D03-042](../tasks/D03/D03-042.md)

- [ ] 核对前置。[PR-D03.defer](reviews.md#pr-d03-defer)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/resume.ts`、`packages/adapters/src/runs/turn/super-agent/resume.test.ts`。
- [ ] 交付内容为从检查点恢复工具结果。比对批准与检查点版本，将已知工具结果补回一次。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/resume.test.ts`。
- [ ] [D03-040](../tasks/D03/D03-040.md) 实际走查。用已批准的第 3 版决定和已知复制回执恢复回合，再以第 2 版决定尝试恢复同一检查点。查看恢复后的工具消息与效果记录，匹配时 call-copy 只补入现有回执，过期时保留检查点并拒绝追加。
- [ ] 对照基线 B。将同一批准回执回放 3 次，结果块超过 1 个或重新执行 1 次复制即失败。

<a id="pr-d04-stop"></a>

### PR-D04.stop　向一个子任务传递取消

第 17 层 · D04 · 150 分钟 · [D04-040](../tasks/D04/D04-040.md)、[D04-041](../tasks/D04/D04-041.md)、[D04-042](../tasks/D04/D04-042.md)

- [ ] 核对前置。[PR-D04.wait](reviews.md#pr-d04-wait)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/stop.ts`、`packages/adapters/src/tasks/super-agent/stop.test.ts`。
- [ ] 交付内容为向一个子任务传递取消。只向仍活跃孩子发送取消，重复终止不再发送。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/stop.test.ts`。
- [ ] [D04-040](../tasks/D04/D04-040.md) 实际走查。在会话中展开图表助手并点击停止，另一次让图表先完成再送达同一个停止请求。比对卡片关联的运行号、状态和中断调用记录，只有活跃的 run-chart 收到停止，已完成图表仍可读。
- [ ] 对照基线 B。对同一助手连续点击停止 3 次，中断超过 1 次或中断 1 个其他助手即失败。

<a id="pr-d05-decision"></a>

### PR-D05.decision　解析审批命令

第 17 层 · D05 · 150 分钟 · [D05-040](../tasks/D05/D05-040.md)、[D05-041](../tasks/D05/D05-041.md)、[D05-042](../tasks/D05/D05-042.md)

- [ ] 核对前置。[PR-D05.ask](reviews.md#pr-d05-ask)
- [ ] 仅改 `apps/api/src/threads/super-agent/decision.ts`、`apps/api/src/threads/super-agent/decision.test.ts`。
- [ ] 交付内容为解析审批命令。拒绝缺决定的请求，明确区分 false 与未填写。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/decision.test.ts`。
- [ ] [D05-040](../tasks/D05/D05-040.md) 实际走查。在手机审批卡明确点拒绝，再从同一待批状态提交缺少决定的命令，检查后者仍能作出选择。对照决定回执和待批记录，明确的 false 写入一次拒绝并升到第 9 版，空值保留第 8 版且无决定。
- [ ] 对照基线 B。手机和网页同时拒绝同一版本，新增决定超过 1 条或触发 1 次外部写入即失败。

<a id="pr-d06-pause"></a>

### PR-D06.pause　保存暂停前句柄

第 17 层 · D06 · 150 分钟 · [D06-040](../tasks/D06/D06-040.md)、[D06-041](../tasks/D06/D06-041.md)、[D06-042](../tasks/D06/D06-042.md)

- [ ] 核对前置。[PR-D06.control](reviews.md#pr-d06-control)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/pause.ts`、`packages/adapters/src/providers/computer/cube/super-agent/pause.test.ts`。
- [ ] 交付内容为保存暂停前句柄。检查暂停能力后保留恢复句柄，失败不报告已暂停。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/pause.test.ts`。
- [ ] [D06-040](../tasks/D06/D06-040.md) 实际走查。从运行中的账本任务请求暂停，分别加载支持暂停和只支持截图的能力清单，检查恢复入口。对照暂停确认记录与检查点，成功时检查点保存原实例引用，缺能力时仍显示运行中且没有暂停回执。
- [ ] 对照基线 B。已确认暂停后再收到 2 次相同请求，累计调用暂停超过 1 次或生成第 2 个恢复句柄即失败。

<a id="pr-d07-receipt"></a>

### PR-D07.receipt　核验已批准动作指纹

第 17 层 · D07 · 150 分钟 · [D07-040](../tasks/D07/D07-040.md)、[D07-041](../tasks/D07/D07-041.md)、[D07-042](../tasks/D07/D07-042.md)

- [ ] 核对前置。[PR-D07.approve](reviews.md#pr-d07-approve)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/receipt.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/receipt.test.ts`。
- [ ] 交付内容为核验已批准动作指纹。重新计算动作摘要，匹配且未消费才进入执行。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/receipt.test.ts`。
- [ ] [D07-040](../tasks/D07/D07-040.md) 实际走查。在手机批准追加数值 4，分别用原参数和改为 5 的参数从批准后的检查点恢复。把 actionId、connectionRef 和 args 组成对象，经 stableJsonValue 排序后算 SHA256，对照审批摘要与认领行数，参数变化时回到待批。
- [ ] 对照基线 B。两个执行者同时认领同一有效审批，成功认领超过 1 次或改值请求消费原审批即失败。

<a id="pr-d08-stale"></a>

### PR-D08.stale　同步其他端审批结果

第 17 层 · D08 · 150 分钟 · [D08-040](../tasks/D08/D08-040.md)、[D08-041](../tasks/D08/D08-041.md)、[D08-042](../tasks/D08/D08-042.md)

- [ ] 核对前置。[PR-D08.card](reviews.md#pr-d08-card)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/stale.tsx`、`apps/web/src/pages/shell/chat/super-agent/stale.test.ts`。
- [ ] 交付内容为同步其他端审批结果。仅应用更新审批快照，其他端已处理时移除操作。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/stale.test.ts`。
- [ ] [D08-040](../tasks/D08/D08-040.md) 实际走查。保持网页审批卡打开，在手机批准后同步网页，再让已处理的卡收到更早的待批快照。保存每次快照前后的版本、决定和按钮数，核对网页没有为手机的决定补发请求。
- [ ] 对照基线 B。连续送入 4 份低版本快照，历史决定被覆盖 1 次或按钮重新启用 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-tabs"></a>

### PR-D09.tabs　恢复侧栏选中标签

第 17 层 · D09 · 150 分钟 · [D09-040](../tasks/D09/D09-040.md)、[D09-041](../tasks/D09/D09-041.md)、[D09-042](../tasks/D09/D09-042.md)

- [ ] 核对前置。[PR-D09.alerts](reviews.md#pr-d09-alerts)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/tabs.tsx`、`apps/web/src/pages/shell/super-agent/tabs.test.ts`。
- [ ] 交付内容为恢复侧栏选中标签。按会话还原仍有效的标签，不存在则回到正文。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/tabs.test.ts`。
- [ ] [D09-040](../tasks/D09/D09-040.md) 实际走查。在费用会话选中复核标签，切到另一会话再返回，随后删除复核标签并重复切换。核对两次回到费用会话后的选中标签与正文焦点，并检查另一会话的笔记选择未改变。
- [ ] 对照基线 B。删除复核标签后往返 4 次，重新打开失效标签 1 次或覆盖其他会话偏好 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-refresh"></a>

### PR-D10.refresh　处理审批版本冲突

第 17 层 · D10 · 150 分钟 · [D10-040](../tasks/D10/D10-040.md)、[D10-041](../tasks/D10/D10-041.md)、[D10-042](../tasks/D10/D10-042.md)

- [ ] 核对前置。[PR-D10.approve](reviews.md#pr-d10-approve)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/refresh.tsx`、`apps/mobile/components/thread/super-agent/refresh.test.ts`。
- [ ] 交付内容为处理审批版本冲突。发生版本冲突立即回读，禁止自动再次批准。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/refresh.test.ts`。
- [ ] [D10-040](../tasks/D10/D10-040.md) 实际走查。让网页先批准公告，手机提交原版本触发冲突，分别让随后的状态回读成功和失败。截取手机的决定状态和游标变化，统计冲突后快照读取与批准请求，回读失败只能提示刷新。
- [ ] 对照基线 B。一次冲突后补读超过 1 次或自动重新提交 1 条批准命令即失败，重复打开终态卡片也不得提交。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-action"></a>

### PR-D01.action　匹配动作所需范围

第 18 层 · D01 · 150 分钟 · [D01-046](../tasks/D01/D01-046.md)、[D01-047](../tasks/D01/D01-047.md)、[D01-048](../tasks/D01/D01-048.md)

- [ ] 核对前置。[PR-D01.capability](reviews.md#pr-d01-capability)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/action.ts`、`packages/contracts/src/threads/super-agent/action.test.ts`。
- [ ] 交付内容为匹配动作所需范围。逐项验证范围是授权子集，返回可用动作名。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/action.test.ts`。
- [ ] [D01-046](../tasks/D01/D01-046.md) 实际走查。在只读台账连接上打开动作选择器，依次送入读取条目和要求读写两项范围的更新动作。保存候选动作、缺少的范围与返回的动作名，核对读取可见、更新不可见，授权清单没有扩大。
- [ ] 对照基线 B。对只读连接重新筛选 4 次，写动作入选 1 次或触发 1 次连接器执行即失败。

<a id="pr-d02-inbox"></a>

### PR-D02.inbox　保存来源去重键

第 18 层 · D02 · 150 分钟 · [D02-043](../tasks/D02/D02-043.md)、[D02-044](../tasks/D02/D02-044.md)、[D02-045](../tasks/D02/D02-045.md)

- [ ] 核对前置。[PR-D02.cascade](reviews.md#pr-d02-cascade)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/inbox.ts`、`packages/adapters/src/runs/lifecycle/super-agent/inbox.test.ts`。
- [ ] 交付内容为保存来源去重键。复合唯一键冲突时返回旧事件，不能创建第二个备份。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/inbox.test.ts`。
- [ ] [D02-043](../tasks/D02/D02-043.md) 实际走查。在收件入口重投目录连接的第 18 号更新，再用另一个已授权测试空间提交同一个来源键。按空间、来源实例和来源键查询 AgentInbox，核对原空间复用旧事件，第二空间有独立记录和备份。
- [ ] 对照基线 B。同空间两个进程同时重投 4 次，单个复合键关联超过 1 行收件记录或 1 个备份任务即失败。

<a id="pr-d03-capability"></a>

### PR-D03.capability　按工具描述裁剪屏幕输入

第 18 层 · D03 · 150 分钟 · [D03-043](../tasks/D03/D03-043.md)、[D03-044](../tasks/D03/D03-044.md)、[D03-045](../tasks/D03/D03-045.md)

- [ ] 核对前置。[PR-D03.resume](reviews.md#pr-d03-resume)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/capability.ts`、`packages/adapters/src/runs/turn/super-agent/capability.test.ts`。
- [ ] 交付内容为按工具描述裁剪屏幕输入。检查视觉模态和授权，仅允许的回合加载图像字节。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/capability.test.ts`。
- [ ] [D03-043](../tasks/D03/D03-043.md) 实际走查。给本轮模型附上一张已授权的表单截图，保留授权并把连接能力改成仅文本后再次组装输入。在模型请求中区分图像块和文本摘要，对照截图仓库读取计数，文本模式只出现表单摘要。
- [ ] 对照基线 B。文本模式连续组装 3 轮，取回 1 次截图字节或插入 1 个图像块即失败。

<a id="pr-d04-replan"></a>

### PR-D04.replan　生成替代步骤版本

第 18 层 · D04 · 150 分钟 · [D04-043](../tasks/D04/D04-043.md)、[D04-044](../tasks/D04/D04-044.md)、[D04-045](../tasks/D04/D04-045.md)

- [ ] 核对前置。[PR-D04.stop](reviews.md#pr-d04-stop)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/replan.ts`、`packages/adapters/src/tasks/super-agent/replan.test.ts`。
- [ ] 交付内容为生成替代步骤版本。只替换失败节点，来源或授权变化时使关联结果失效。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/replan.test.ts`。
- [ ] [D04-043](../tasks/D04/D04-043.md) 实际走查。让甲表提取成功、乙表读取失败，保留来源摘要和权限并为 B 选择替代步骤，再尝试替换已经成功的 A。比对新旧步骤记录、来源摘要和派发清单，合法替代仅启动 B2，误选 A 时不创建第 3 版。
- [ ] 对照基线 B。相同第 2 版替代请求并发提交 2 次，创建超过 1 个新版本或再次执行 A 达 1 次即失败。

<a id="pr-d05-takeover"></a>

### PR-D05.takeover　投影计算机接管事件

第 18 层 · D05 · 150 分钟 · [D05-043](../tasks/D05/D05-043.md)、[D05-044](../tasks/D05/D05-044.md)、[D05-045](../tasks/D05/D05-045.md)

- [ ] 核对前置。[PR-D05.decision](reviews.md#pr-d05-decision)
- [ ] 仅改 `apps/api/src/threads/super-agent/takeover.ts`、`apps/api/src/threads/super-agent/takeover.test.ts`。
- [ ] 交付内容为投影计算机接管事件。只发布接管状态与可执行动作，过滤连接凭据。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/takeover.test.ts`。
- [ ] [D05-043](../tasks/D05/D05-043.md) 实际走查。在隔离桌面请求接管，用持有者与另一位有查看权的成员分别打开同一计算机状态面板。核对两份状态响应的动作列表和字段集合，仅持有者看到释放动作，两端都显示自动输入暂停且不返回连接项。
- [ ] 对照基线 B。接管期间重连 3 次，旁观者拿到 1 个控制动作或任一响应带回 1 个连接凭据字段即失败。

<a id="pr-d06-screen"></a>

### PR-D06.screen　验证截图内容类型

第 18 层 · D06 · 150 分钟 · [D06-043](../tasks/D06/D06-043.md)、[D06-044](../tasks/D06/D06-044.md)、[D06-045](../tasks/D06/D06-045.md)

- [ ] 核对前置。[PR-D06.pause](reviews.md#pr-d06-pause)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/screen.ts`、`packages/adapters/src/providers/computer/cube/super-agent/screen.test.ts`。
- [ ] 交付内容为验证截图内容类型。比对 PNG 类型与字节头，空帧不替换上一张有效画面。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/screen.test.ts`。
- [ ] [D06-043](../tasks/D06/D06-043.md) 实际走查。打开桌面预览，在第 27 帧后分别返回单像素 PNG 和标记为 PNG 的空响应，观察画面是否被清空。只记录类型、字节数和可见帧号，68 字节时推进到 28，空响应时仍显示 27，不保存截图内容。
- [ ] 对照基线 B。连续 5 个空帧或类型不匹配的响应中，替换上张有效预览 1 次即失败。

<a id="pr-d07-tool"></a>

### PR-D07.tool　将目录工具限制在当前环境

第 18 层 · D07 · 150 分钟 · [D07-043](../tasks/D07/D07-043.md)、[D07-044](../tasks/D07/D07-044.md)、[D07-045](../tasks/D07/D07-045.md)

- [ ] 核对前置。[PR-D07.receipt](reviews.md#pr-d07-receipt)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/tool.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/tool.test.ts`。
- [ ] 交付内容为将目录工具限制在当前环境。仅在所需环境能力齐全时向当前任务暴露动作。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/tool.test.ts`。
- [ ] [D07-043](../tasks/D07/D07-043.md) 实际走查。给网页取证任务挂载带截图能力的浏览器，再切换到只能浏览和读文件的环境重新装配工具。检查传给本轮模型的动作名与缺失能力列表，完整环境提供网页截图，去掉截图能力后动作消失且无调用。
- [ ] 对照基线 B。同一任务重建工具清单 4 次，出现第 2 个同名工具或缺截图能力时仍暴露 1 个截图动作即失败。

<a id="pr-d08-preview"></a>

### PR-D08.preview　绑定查看计算机按钮

第 18 层 · D08 · 150 分钟 · [D08-043](../tasks/D08/D08-043.md)、[D08-044](../tasks/D08/D08-044.md)、[D08-045](../tasks/D08/D08-045.md)

- [ ] 核对前置。[PR-D08.stale](reviews.md#pr-d08-stale)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/preview.tsx`、`apps/web/src/pages/shell/chat/super-agent/preview.test.ts`。
- [ ] 交付内容为绑定查看计算机按钮。按能力打开只读预览，不在消息正文保留访问凭据。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/preview.test.ts`。
- [ ] [D08-043](../tasks/D08/D08-043.md) 实际走查。在带桌面会话的执行消息点击查看计算机，再关闭屏幕能力后重新打开聊天。记录侧栏可见性、预览请求与输入租约数量，检查消息正文只展示入口，关闭能力后入口消失。
- [ ] 对照基线 B。预览已打开时重复点击 3 次，活动预览超过 1 个、取得 1 个输入租约或正文出现 1 个访问凭据即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-control"></a>

### PR-D09.control　展示接管状态切换

第 18 层 · D09 · 150 分钟 · [D09-043](../tasks/D09/D09-043.md)、[D09-044](../tasks/D09/D09-044.md)、[D09-045](../tasks/D09/D09-045.md)

- [ ] 核对前置。[PR-D09.tabs](reviews.md#pr-d09-tabs)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/control.tsx`、`apps/web/src/pages/shell/super-agent/control.test.ts`。
- [ ] 交付内容为展示接管状态切换。接管状态来自服务端，离线和租约失效时禁用输入。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/control.test.ts`。
- [ ] [D09-043](../tasks/D09/D09-043.md) 实际走查。在另一端接管测试桌面后打开网页预览，再断开设备，尝试从只读窗口输入。记录接管提示、控件禁用状态和输入事件发送数，离线后保留只读限制并给出断线提示。
- [ ] 对照基线 B。断线或租约失效后连续按键 5 次，发送 1 条键盘事件或自动续接 1 次租约即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-screen"></a>

### PR-D10.screen　加载只读屏幕预览

第 18 层 · D10 · 150 分钟 · [D10-043](../tasks/D10/D10-043.md)、[D10-044](../tasks/D10/D10-044.md)、[D10-045](../tasks/D10/D10-045.md)

- [ ] 核对前置。[PR-D10.refresh](reviews.md#pr-d10-refresh)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/screen.tsx`、`apps/mobile/components/thread/super-agent/screen.test.ts`。
- [ ] 交付内容为加载只读屏幕预览。进入后台释放帧订阅，恢复后只显示最新授权画面。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/screen.test.ts`。
- [ ] [D10-043](../tasks/D10/D10-043.md) 实际走查。在手机只读预览中接收下一帧，再把应用送入后台并投递同一测试帧。只记录帧序号和订阅计数，核对前台采用第 34 帧，后台解除订阅且没有增加远程输入。
- [ ] 对照基线 B。连续进出后台 3 次，前台并行订阅超过 1 条、后台保留 1 条或恢复时显示更旧帧即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d02-due"></a>

### PR-D02.due　计算到期定时器

第 19 层 · D02 · 150 分钟 · [D02-046](../tasks/D02/D02-046.md)、[D02-047](../tasks/D02/D02-047.md)、[D02-048](../tasks/D02/D02-048.md)

- [ ] 核对前置。[PR-D02.inbox](reviews.md#pr-d02-inbox)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/due.ts`、`packages/adapters/src/runs/lifecycle/super-agent/due.test.ts`。
- [ ] 交付内容为计算到期定时器。注入当前时间，比较同一时区时间点，停用优先于到期。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/due.test.ts`。
- [ ] [D02-046](../tasks/D02/D02-046.md) 实际走查。固定时钟到报价检查的到期瞬间，用带时区的计划时间触发定时入口，再模拟停用后迟到的同一触发。记录换算后的到期时间与候选列表，启用时命中等值时间点，停用时不向收件箱写入唤醒。
- [ ] 对照基线 B。停用后重复送达 6 次到期通知，只要新增 1 个运行或 1 条唤醒事件即失败。

<a id="pr-d03-tools"></a>

### PR-D03.tools　将允许动作转换成工具声明

第 19 层 · D03 · 150 分钟 · [D03-046](../tasks/D03/D03-046.md)、[D03-047](../tasks/D03/D03-047.md)、[D03-048](../tasks/D03/D03-048.md)

- [ ] 核对前置。[PR-D03.capability](reviews.md#pr-d03-capability)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/tools.ts`、`packages/adapters/src/runs/turn/super-agent/tools.test.ts`。
- [ ] 交付内容为将允许动作转换成工具声明。在工具注册前过滤禁用项；保留必填字段和输入类型。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/tools.test.ts`。
- [ ] [D03-046](../tasks/D03/D03-046.md) 实际走查。在连接动作目录启用读取报价行，检查发送给模型的工具定义，再停用动作并重新组装工具集。保留工具名、必填字段及行号类型，核对停用后显式工具和延迟加载目录都不含 read_quote。
- [ ] 对照基线 B。同一动作被目录重复返回 2 次时，注册超过 1 个同名工具或禁用后留有 1 个执行入口即失败。

<a id="pr-d04-policy"></a>

### PR-D04.policy　取委派工具交集

第 19 层 · D04 · 150 分钟 · [D04-046](../tasks/D04/D04-046.md)、[D04-047](../tasks/D04/D04-047.md)、[D04-048](../tasks/D04/D04-048.md)

- [ ] 核对前置。[PR-D04.replan](reviews.md#pr-d04-replan)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/policy.ts`、`packages/adapters/src/tasks/super-agent/policy.test.ts`。
- [ ] 交付内容为取委派工具交集。求权限交集，空集时不向模型声明任何工具。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/policy.test.ts`。
- [ ] [D04-046](../tasks/D04/D04-046.md) 实际走查。让父助手把读写表格任务委派给只读助手，再把子助手工具清单改成仅发送报告。比对父权限、子权限与最终模型工具表，正常只声明 read_table，无交集时不声明或调用任何工具。
- [ ] 对照基线 B。连续重建 4 次子助手工具表，出现 1 次单方独有工具即失败。

<a id="pr-d05-tool"></a>

### PR-D05.tool　关联工具开始与结果

第 19 层 · D05 · 150 分钟 · [D05-046](../tasks/D05/D05-046.md)、[D05-047](../tasks/D05/D05-047.md)、[D05-048](../tasks/D05/D05-048.md)

- [ ] 核对前置。[PR-D05.takeover](reviews.md#pr-d05-takeover)
- [ ] 仅改 `apps/api/src/threads/super-agent/tool.ts`、`apps/api/src/threads/super-agent/tool.test.ts`。
- [ ] 交付内容为关联工具开始与结果。维护按调用键的开始与结束配对，孤立结果触发快照补读。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/tool.test.ts`。
- [ ] [D05-046](../tasks/D05/D05-046.md) 实际走查。同时启动列目录与读文件，只投递列目录结果，另一次替换为没有开始帧的调用键并观察快照补读。比对待完成调用表、展示结果和快照请求，正常仅列目录得到 3 项，孤立结果不占用两条已有调用。
- [ ] 对照基线 B。同一孤立结果在补读期间重复 5 次，发起第 2 个快照请求或虚构 1 个工具步骤即失败。

<a id="pr-d06-pointer"></a>

### PR-D06.pointer　将预览点击换算到屏幕坐标

第 19 层 · D06 · 150 分钟 · [D06-046](../tasks/D06/D06-046.md)、[D06-047](../tasks/D06/D06-047.md)、[D06-048](../tasks/D06/D06-048.md)

- [ ] 核对前置。[PR-D06.screen](reviews.md#pr-d06-screen)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/pointer.ts`、`packages/adapters/src/providers/computer/cube/super-agent/pointer.test.ts`。
- [ ] 交付内容为将预览点击换算到屏幕坐标。先拒绝预览留白上的点击，再扣除留白按比例换算。不要直接沿用 mapTeachPointer 的边缘钳制。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/pointer.test.ts`。
- [ ] [D06-046](../tasks/D06/D06-046.md) 实际走查。在居中等比显示的测试桌面点击表单中心，再保持横坐标不变点击预览顶部留白。核对预览框内上下各 50 像素的留白和模拟桌面收到的坐标，中心落在 640、400，留白点击不产生坐标。
- [ ] 对照基线 B。连续点顶部留白 4 次，产生 1 个边缘点击或鼠标移动即失败。

<a id="pr-d07-connect"></a>

### PR-D07.connect　绑定授权回调到连接记录

第 19 层 · D07 · 150 分钟 · [D07-046](../tasks/D07/D07-046.md)、[D07-047](../tasks/D07/D07-047.md)、[D07-048](../tasks/D07/D07-048.md)

- [ ] 核对前置。[PR-D07.tool](reviews.md#pr-d07-tool)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/connect.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/connect.test.ts`。
- [ ] 交付内容为绑定授权回调到连接记录。回调仅绑定发起成员未过期的请求，重复回调不得新建。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/connect.test.ts`。
- [ ] [D07-046](../tasks/D07/D07-046.md) 实际走查。在连接设置发起资料授权，让测试回调分别在有效期最后 1 毫秒和到期瞬间抵达。按发起成员和待处理键检查连接行，未过期时原行变成已连接，到期后没有绑定新账号或新增记录。
- [ ] 对照基线 B。同一授权回调并发送达 3 次，出现第 2 次成功绑定或新增 1 条连接记录即失败。

<a id="pr-d08-calls"></a>

### PR-D08.calls　折叠工具调用与结果

第 19 层 · D08 · 150 分钟 · [D08-046](../tasks/D08/D08-046.md)、[D08-047](../tasks/D08/D08-047.md)、[D08-048](../tasks/D08/D08-048.md)

- [ ] 核对前置。[PR-D08.preview](reviews.md#pr-d08-preview)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/calls.tsx`、`apps/web/src/pages/shell/chat/super-agent/calls.test.ts`。
- [ ] 交付内容为折叠工具调用与结果。按调用键归并一行，展开时显示过滤后的结果。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/calls.test.ts`。
- [ ] [D08-046](../tasks/D08/D08-046.md) 实际走查。展开库存工具记录，送入匹配调用的成功结果，再以带测试诊断标记的错误结果复现。记录工具行数与展开后的可访问文本，核对成功显示数量，失败显示摘要且找不到诊断标记。
- [ ] 对照基线 B。同一调用的结果重放 3 次，多出 1 行工具记录或泄露 1 处原始错误即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-settings"></a>

### PR-D09.settings　显示连接器授权状态

第 19 层 · D09 · 150 分钟 · [D09-046](../tasks/D09/D09-046.md)、[D09-047](../tasks/D09/D09-047.md)、[D09-048](../tasks/D09/D09-048.md)

- [ ] 核对前置。[PR-D09.control](reviews.md#pr-d09-control)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/settings.tsx`、`apps/web/src/pages/shell/super-agent/settings.test.ts`。
- [ ] 交付内容为显示连接器授权状态。展示别名与授权状态，过期连接提供重新授权入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/settings.test.ts`。
- [ ] [D09-046](../tasks/D09/D09-046.md) 实际走查。从空间菜单打开连接设置，找到仓储演示账号，让服务端返回过期状态后查看操作。保存该行别名、授权状态与可用操作，检查过期才出现重连，页面和导航参数均无凭据。
- [ ] 对照基线 B。过期状态同步 3 次，同一账号出现第 2 个重连按钮或未经点击就启动 1 次授权即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-account"></a>

### PR-D10.account　展示需重新授权的动作

第 19 层 · D10 · 150 分钟 · [D10-046](../tasks/D10/D10-046.md)、[D10-047](../tasks/D10/D10-047.md)、[D10-048](../tasks/D10/D10-048.md)

- [ ] 核对前置。[PR-D10.screen](reviews.md#pr-d10-screen)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/account.tsx`、`apps/mobile/components/thread/super-agent/account.test.ts`。
- [ ] 交付内容为展示需重新授权的动作。仅传连接引用到设置页，界面不携带凭据。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/account.test.ts`。
- [ ] [D10-046](../tasks/D10/D10-046.md) 实际走查。从手机任务的库存授权过期提示进入连接设置，第二次让测试状态额外携带一个诊断参数。比较两次导航的参数名和页面可访问文本，只有连接引用进入路由，测试标记不得出现。
- [ ] 对照基线 B。同一过期状态刷新 4 次，新增 1 个含敏感参数的导航记录或自动执行 1 次连接动作即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-m3"></a>

### PR-D01.M3　把版本校验接入决策入口

第 20 层 · D01 · 105 分钟 · [D01-049](../tasks/D01/D01-049.md)、[D01-050](../tasks/D01/D01-050.md)

- [ ] 核对前置。[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D01.setup](reviews.md#pr-d01-setup)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/commands.ts`、`docs/super-agent/implementation/D01-M3.md`。
- [ ] 交付内容为将 effect 引用和预期版本校验接在批准与拒绝分支，保留其他命令原状。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent`。
- [ ] [D01-049](../tasks/D01/D01-049.md) 实际走查。向决策解析入口依次传入匹配版本的批准、明确拒绝和旧版本批准，比对可消费的决定数。留存原入口与接入后的返回、实际调用次数及异常对照。重放旧版本不得生成第二个可消费的决定。
- [ ] 对照基线 B。重放旧版本不得生成第二个可消费的决定。

<a id="pr-d02-m3"></a>

### PR-D02.M3　在审批事务写收件箱与备份任务

第 20 层 · D02 · 105 分钟 · [D02-049](../tasks/D02/D02-049.md)、[D02-050](../tasks/D02/D02-050.md)

- [ ] 核对前置。[PR-D02.due](reviews.md#pr-d02-due)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)
- [ ] 仅改 `packages/db/src/threads/thread-ask.ts`、`docs/super-agent/implementation/D02-M3.md`。
- [ ] 交付内容为在有效审批的提交事务内登记输入和已键控的备份，沿用已有决定归属检查。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent`。
- [ ] [D02-049](../tasks/D02/D02-049.md) 实际走查。两个数据库连接以同一版本提交决定，其中一轮在登记备份后回滚。分别查决定、收件记录与备份行。留存原入口与接入后的返回、实际调用次数及异常对照。两端批准同一版本，消费次数为一，失败提交外发为零。
- [ ] 对照基线 B。两端批准同一版本，消费次数为一，失败提交外发为零。

<a id="pr-d03-m3"></a>

### PR-D03.M3　在原回合恢复获准调用

第 20 层 · D03 · 105 分钟 · [D03-049](../tasks/D03/D03-049.md)、[D03-050](../tasks/D03/D03-050.md)

- [ ] 核对前置。[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/run-effects.ts`、`docs/super-agent/implementation/D03-M3.md`。
- [ ] 交付内容为恢复前匹配决定、工具和检查点，将已知结果作为原调用的后续消息。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent`。
- [ ] [D03-049](../tasks/D03/D03-049.md) 实际走查。用已批准的第 3 版决定和已知复制回执恢复回合，再以第 2 版决定尝试恢复同一检查点。查看恢复后的工具消息与效果记录，匹配时 call-copy 只补入现有回执，过期时保留检查点并拒绝追加。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。同一批准重连三次，已确认的外部操作新增调用为零。

<a id="pr-d04-m3"></a>

### PR-D04.M3　将取消传播接入子任务停止

第 20 层 · D04 · 105 分钟 · [D04-049](../tasks/D04/D04-049.md)、[D04-050](../tasks/D04/D04-050.md)

- [ ] 核对前置。[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/thread-stop.ts`、`docs/super-agent/implementation/D04-M3.md`。
- [ ] 交付内容为以父运行和成员为范围选择仍在执行的子项，沿用现有事务与停止信号。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent`。
- [ ] [D04-049](../tasks/D04/D04-049.md) 实际走查。从取消入口停止同一父任务的两个子项，同时让另一目标继续。待提交后重送成功回执，检查终态。留存原入口与接入后的返回、实际调用次数及异常对照。连续取消两次，每个活跃子项至多收到一次有效停止。
- [ ] 对照基线 B。连续取消两次，每个活跃子项至多收到一次有效停止。

<a id="pr-d05-m3"></a>

### PR-D05.M3　将审批决策路由接到条件更新

第 20 层 · D05 · 105 分钟 · [D05-049](../tasks/D05/D05-049.md)、[D05-050](../tasks/D05/D05-050.md)

- [ ] 核对前置。[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D05.M1](reviews.md#pr-d05-m1)
- [ ] 仅改 `apps/api/src/routes/threads.ts`、`docs/super-agent/implementation/D05-M3.md`。
- [ ] 交付内容为将决定与原问题的效果引用及版本一起交给提交接口，把零行更新映射为冲突。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent`。
- [ ] [D05-049](../tasks/D05/D05-049.md) 实际走查。对同一待批记录发送两个已鉴权请求，分别批准和拒绝。记录冲突响应、最终版本与外部请求数。留存原入口与接入后的返回、实际调用次数及异常对照。冲突分支外部操作数为零，成功回执仅一条。
- [ ] 对照基线 B。冲突分支外部操作数为零，成功回执仅一条。

<a id="pr-d06-m3"></a>

### PR-D06.M3　接入桌面接管锁

第 20 层 · D06 · 105 分钟 · [D06-049](../tasks/D06/D06-049.md)、[D06-050](../tasks/D06/D06-050.md)

- [ ] 核对前置。[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D06.M2](reviews.md#pr-d06-m2)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/cube-sandbox.ts`、`docs/super-agent/implementation/D06-M3.md`。
- [ ] 交付内容为在发送指针或键盘输入之前重新检查当前持有者与控制代数。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent`。
- [ ] [D06-049](../tasks/D06/D06-049.md) 实际走查。通过隔离工厂连接带测试标记的桌面，先发送合法点击。暂停下一次调用，切换控制代数后放行旧点击，核对输入次数。留存原入口与接入后的返回、实际调用次数及异常对照。接管后的旧代数输入到达实例的次数为零。
- [ ] 对照基线 B。接管后的旧代数输入到达实例的次数为零。

<a id="pr-d07-m3"></a>

### PR-D07.M3　绑定审批指纹到调用前检查

第 20 层 · D07 · 105 分钟 · [D07-049](../tasks/D07/D07-049.md)、[D07-050](../tasks/D07/D07-050.md)

- [ ] 核对前置。[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D07.M2](reviews.md#pr-d07-m2)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/provider.ts`、`docs/super-agent/implementation/D07-M3.md`。
- [ ] 交付内容为在执行前复核动作摘要、连接代数与本次许可，许可判断仍由共享策略负责。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent`。
- [ ] [D07-049](../tasks/D07/D07-049.md) 实际走查。向本地适配器提供批准追加数值 4 的回执，先保持参数不变，再改成 5。检查测试接收端是否收到旧决定对应的请求。留存原入口与接入后的返回、实际调用次数及异常对照。参数改变导致的未授权提交数为零。
- [ ] 对照基线 B。参数改变导致的未授权提交数为零。

<a id="pr-d08-m3"></a>

### PR-D08.M3　绑定审批卡与接管入口

第 20 层 · D08 · 105 分钟 · [D08-049](../tasks/D08/D08-049.md)、[D08-050](../tasks/D08/D08-050.md)

- [ ] 核对前置。[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)、[PR-D08.M1](reviews.md#pr-d08-m1)
- [ ] 仅改 `apps/web/src/pages/shell/chat/chat-column.tsx`、`docs/super-agent/implementation/D08-M3.md`。
- [ ] 交付内容为把审批卡与授权的只读屏幕预览入口接到当前会话，保留原工具结果。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent`。
- [ ] [D08-049](../tasks/D08/D08-049.md) 实际走查。打开保存草稿的审批卡，核对目标和影响范围，拒绝后重新打开同一条消息。对照两次打开时的可用按钮、决定和草稿箱条数，已拒绝的卡片不能再次批准。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。同一批准双击只有一次请求，未授权屏幕请求为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-m3"></a>

### PR-D09.M3　接入连接状态与预览面板

第 20 层 · D09 · 105 分钟 · [D09-049](../tasks/D09/D09-049.md)、[D09-050](../tasks/D09/D09-050.md)

- [ ] 核对前置。[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D10.account](reviews.md#pr-d10-account)
- [ ] 仅改 `apps/web/src/pages/shell/use-right-panel.ts`、`docs/super-agent/implementation/D09-M3.md`。
- [ ] 交付内容为按连接状态和只读能力管理预览与设置入口，切回时验证原标签仍然存在。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent`。
- [ ] [D09-049](../tasks/D09/D09-049.md) 实际走查。在费用会话选中复核标签，切到另一会话再返回，随后删除复核标签并重复切换。核对两次回到费用会话后的选中标签与正文焦点，并检查另一会话的笔记选择未改变。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。同一会话仅一个有效预览订阅，断线输入零次。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-m3"></a>

### PR-D10.M3　把审批入口接到详情页

第 20 层 · D10 · 105 分钟 · [D10-049](../tasks/D10/D10-049.md)、[D10-050](../tasks/D10/D10-050.md)

- [ ] 核对前置。[PR-D10.account](reviews.md#pr-d10-account)、[PR-D01.action](reviews.md#pr-d01-action)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)
- [ ] 仅改 `apps/mobile/components/thread/ask-block.tsx`、`docs/super-agent/implementation/D10-M3.md`。
- [ ] 交付内容为将带版本的用户决定接到原生确认，冲突时刷新原问题。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent`。
- [ ] [D10-049](../tasks/D10/D10-049.md) 实际走查。在手机打开发布公告的审批卡，在系统确认框允许一次，再从相同待批状态打开并取消。按效果引用统计决定请求，检查确认携带弹窗展示的版本 7，取消后仍待批且客户端没有发布公告。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。连续确认两次有效决定仅一条，冲突端自动重试零次。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-locator"></a>

### PR-D01.locator　归一化相对路径段

第 21 层 · D01 · 150 分钟 · [D01-051](../tasks/D01/D01-051.md)、[D01-052](../tasks/D01/D01-052.md)、[D01-053](../tasks/D01/D01-053.md)

- [ ] 核对前置。[PR-D01.M3](reviews.md#pr-d01-m3)、[PR-D02.M3](reviews.md#pr-d02-m3)、[PR-D03.M3](reviews.md#pr-d03-m3)、[PR-D04.M3](reviews.md#pr-d04-m3)、[PR-D05.M3](reviews.md#pr-d05-m3)、[PR-D06.M3](reviews.md#pr-d06-m3)、[PR-D07.M3](reviews.md#pr-d07-m3)、[PR-D08.M3](reviews.md#pr-d08-m3)、[PR-D09.M3](reviews.md#pr-d09-m3)、[PR-D10.M3](reviews.md#pr-d10-m3)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/locator.ts`、`packages/contracts/src/threads/super-agent/locator.test.ts`。
- [ ] 交付内容为归一化相对路径段。按平台拆分路径段，绝对路径、上跳和空根均返回无效。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/locator.test.ts`。
- [ ] [D01-051](../tasks/D01/D01-051.md) 实际走查。从已授权的测试目录选取 docs 下的 a，在解析入口改用带父目录段的相对路径。保存两次解析的路径段与文件读取计数，核对第一次得到两段，第二次在访问文件前停止。
- [ ] 对照基线 B。连续解析 6 个含父目录段的引用，返回 1 个可读句柄或执行 1 次文件读取即失败。

<a id="pr-d01-wake"></a>

### PR-D01.wake　合并同窗口唤醒

第 22 层 · D01 · 150 分钟 · [D01-054](../tasks/D01/D01-054.md)、[D01-055](../tasks/D01/D01-055.md)、[D01-056](../tasks/D01/D01-056.md)

- [ ] 核对前置。[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/wake.ts`、`packages/contracts/src/threads/super-agent/wake.test.ts`。
- [ ] 交付内容为合并同窗口唤醒。使用既有 occurrence 语义区分时间窗，手动运行不参与合并。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/wake.test.ts`。
- [ ] [D01-054](../tasks/D01/D01-054.md) 实际走查。保留周一例行检查的定时记录，重放同一触发时间，再送入下一周周一的定时记录。比对归并后的计划键和时间集合，同一时刻只留一项，隔周的两项各自可查。
- [ ] 对照基线 B。同一时刻触发 8 次并追加 1 次手动运行，定时项与手动项各须保留 1 个，混并即失败。

<a id="pr-d02-binding"></a>

### PR-D02.binding　保存设备授权引用

第 22 层 · D02 · 150 分钟 · [D02-051](../tasks/D02/D02-051.md)、[D02-052](../tasks/D02/D02-052.md)、[D02-053](../tasks/D02/D02-053.md)

- [ ] 核对前置。[PR-D02.M3](reviews.md#pr-d02-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/binding.ts`、`packages/adapters/src/runs/lifecycle/super-agent/binding.test.ts`。
- [ ] 交付内容为保存设备授权引用。只保存不透明授权引用，撤销时比较授权代数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/binding.test.ts`。
- [ ] [D02-051](../tasks/D02/D02-051.md) 实际走查。在桌面测试授权库保存第 4 代目录引用，读回后撤销授权并递增代数，再用旧代数请求解析。对照本机授权记录与返回的引用，正常时只见不透明标识，撤销后不返回句柄，云端无本机路径。
- [ ] 对照基线 B。撤销后将旧代数重放 5 次，签发 1 个新句柄或读取 1 个文件即失败。

<a id="pr-d03-context"></a>

### PR-D03.context　限制工作区引用注入

第 22 层 · D03 · 150 分钟 · [D03-051](../tasks/D03/D03-051.md)、[D03-052](../tasks/D03/D03-052.md)、[D03-053](../tasks/D03/D03-053.md)

- [ ] 核对前置。[PR-D03.M3](reviews.md#pr-d03-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/context.ts`、`packages/adapters/src/runs/turn/super-agent/context.test.ts`。
- [ ] 交付内容为限制工作区引用注入。只注入已授权摘要，剔除宿主路径和未解析引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/context.test.ts`。
- [ ] [D03-051](../tasks/D03/D03-051.md) 实际走查。在桌面授权目录中选择入库表，将文件摘要交给回合组装入口，再把文件引用替换成虚构的宿主绝对路径。查看模型输入中保留的引用和摘要，核对有效句柄有一条摘要，路径输入没有正文、路径或文件读取。
- [ ] 对照基线 B。连续注入 3 个未解析的路径，模型上下文中出现 1 个路径片段或读取 1 个文件即失败。

<a id="pr-d04-offline"></a>

### PR-D04.offline　分离本地资源等待

第 22 层 · D04 · 150 分钟 · [D04-051](../tasks/D04/D04-051.md)、[D04-052](../tasks/D04/D04-052.md)、[D04-053](../tasks/D04/D04-053.md)

- [ ] 核对前置。[PR-D04.M3](reviews.md#pr-d04-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/offline.ts`、`packages/adapters/src/tasks/super-agent/offline.test.ts`。
- [ ] 交付内容为分离本地资源等待。仅阻塞绑定离线设备的节点，不改变无关分支。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/offline.test.ts`。
- [ ] [D04-051](../tasks/D04/D04-051.md) 实际走查。关闭已绑定的测试桌面，提交本地表格和独立云端汇率两个步骤，再将表格步骤改成只依赖已发布的云端资料。按步骤查看等待原因和可运行清单，离线仅挂起依赖本机的一项，云端汇率在两轮都可启动。
- [ ] 对照基线 B。设备离线期间重复计算 3 次，发起 1 次本机读取或把云端汇率置为等待 1 次即失败。

<a id="pr-d05-device"></a>

### PR-D05.device　投影设备离线信号

第 22 层 · D05 · 150 分钟 · [D05-051](../tasks/D05/D05-051.md)、[D05-052](../tasks/D05/D05-052.md)、[D05-053](../tasks/D05/D05-053.md)

- [ ] 核对前置。[PR-D05.M3](reviews.md#pr-d05-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `apps/api/src/threads/super-agent/device.ts`、`apps/api/src/threads/super-agent/device.test.ts`。
- [ ] 交付内容为投影设备离线信号。用设备别名生成等待原因，过滤本机路径。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/device.test.ts`。
- [ ] [D05-051](../tasks/D05/D05-051.md) 实际走查。在本地资料提取前退出桌面端，从手机查看等待原因，再清空测试设备别名并重发离线信号。对照两次等待卡的可见文本和响应字段，有别名时显示资料室电脑，无别名时只显示设备离线，两次都不含本地目录或设备键。
- [ ] 对照基线 B。连续上报离线 4 次，出现第 2 条等待提示或把本地步骤派到云端 1 次即失败。

<a id="pr-d06-upload"></a>

### PR-D06.upload　限定上传文件目标目录

第 22 层 · D06 · 150 分钟 · [D06-051](../tasks/D06/D06-051.md)、[D06-052](../tasks/D06/D06-052.md)、[D06-053](../tasks/D06/D06-053.md)

- [ ] 核对前置。[PR-D06.M3](reviews.md#pr-d06-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/upload.ts`、`packages/adapters/src/providers/computer/cube/super-agent/upload.test.ts`。
- [ ] 交付内容为限定上传文件目标目录。校验授权文件与目标路径，上传后核验摘要。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/upload.test.ts`。
- [ ] [D06-051](../tasks/D06/D06-051.md) 实际走查。在工作区选取已授权的费用表，先上传到任务输入目录，再把目标改到任务根目录外重新提交。核对模拟文件系统的相对清单与上传后读回的摘要，正常只多一份同摘要文件，越界时目录内外都没有新增文件。
- [ ] 对照基线 B。重复提交 3 次越界目标，出现 1 次文件写入或为其创建 1 个目录即失败。

<a id="pr-d07-import"></a>

### PR-D07.import　将授权文件转换为工作区输入

第 22 层 · D07 · 150 分钟 · [D07-051](../tasks/D07/D07-051.md)、[D07-052](../tasks/D07/D07-052.md)、[D07-053](../tasks/D07/D07-053.md)

- [ ] 核对前置。[PR-D07.M3](reviews.md#pr-d07-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/import.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/import.test.ts`。
- [ ] 交付内容为将授权文件转换为工作区输入。验证来源授权和大小后创建输入引用，不自动下载到宿主。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/import.test.ts`。
- [ ] [D07-051](../tasks/D07/D07-051.md) 实际走查。在资料选择器将授权的费用表加入工作区，再让来源元数据报告文件多出 1 字节，重新尝试导入。核对工作区输入引用列表和宿主下载计数，4096 字节仅登记 1 个引用，4097 字节不登记，两次都不下载文件。
- [ ] 对照基线 B。连续选择 3 个超限文件，新增 1 个输入引用或宿主接收 1 字节正文即失败。

<a id="pr-d08-attach"></a>

### PR-D08.attach　处理工作区附件引用

第 22 层 · D08 · 150 分钟 · [D08-051](../tasks/D08/D08-051.md)、[D08-052](../tasks/D08/D08-052.md)、[D08-053](../tasks/D08/D08-053.md)

- [ ] 核对前置。[PR-D08.M3](reviews.md#pr-d08-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/attach.tsx`、`apps/web/src/pages/shell/chat/super-agent/attach.test.ts`。
- [ ] 交付内容为处理工作区附件引用。官方转换往返会丢图。按原始消息和部件索引恢复附件，撤权只移除引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/attach.test.ts`。
- [ ] [D08-051](../tasks/D08/D08-051.md) 实际走查。在同一消息交错放入两段文字和两个文件，撤销报价表授权后移除不可访问的标签。比较恢复前后的部件次序和附件引用，检查订单标签仍可用且原文件删除请求为零。
- [ ] 对照基线 B。往返转换 3 次后，每个获准引用只能出现 1 次，位置变化或误删 1 个原件即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-picker"></a>

### PR-D09.picker　将系统选目录结果转为授权句柄

第 22 层 · D09 · 150 分钟 · [D09-051](../tasks/D09/D09-051.md)、[D09-052](../tasks/D09/D09-052.md)、[D09-053](../tasks/D09/D09-053.md)

- [ ] 核对前置。[PR-D09.M3](reviews.md#pr-d09-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `apps/desktop/src/main/ipc/super-agent/picker.ts`、`apps/desktop/src/main/ipc/super-agent/picker.test.ts`。
- [ ] 交付内容为将系统选目录结果转为授权句柄。仅主进程持有绝对路径，取消选择时不生成持久引用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/desktop/src/main/ipc/super-agent/picker.test.ts`。
- [ ] [D09-051](../tasks/D09/D09-051.md) 实际走查。在桌面工作区点选择目录，用系统选择器确认演示目录，再从相同初态打开选择器并取消。比较设备本地授权表的新增数和渲染进程收到的字段名，只记录别名和引用，不保存路径截图。
- [ ] 对照基线 B。取消选择 3 次，产生 1 条持久授权或向渲染进程返回 1 个绝对路径即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-device"></a>

### PR-D10.device　展示本地设备离线状态

第 22 层 · D10 · 150 分钟 · [D10-051](../tasks/D10/D10-051.md)、[D10-052](../tasks/D10/D10-052.md)、[D10-053](../tasks/D10/D10-053.md)

- [ ] 核对前置。[PR-D10.M3](reviews.md#pr-d10-m3)、[PR-D01.locator](reviews.md#pr-d01-locator)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/device.tsx`、`apps/mobile/components/thread/super-agent/device.test.ts`。
- [ ] 交付内容为展示本地设备离线状态。显示等待设备的原因，恢复后回读实际任务阶段。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/device.test.ts`。
- [ ] [D10-051](../tasks/D10/D10-051.md) 实际走查。让持有本地报价表的演示设备离线，在手机查看任务，再让原设备上线并恢复授权。记录离线提示里的设备别名及上线后的任务回读，核实等待提示仅在服务器确认恢复后移除。
- [ ] 对照基线 B。同一次上线信号连续到达 3 次，任务回读超过 1 次或自动切到其他设备 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-visibility"></a>

### PR-D01.visibility　裁剪成员不可见事件

第 23 层 · D01 · 150 分钟 · [D01-057](../tasks/D01/D01-057.md)、[D01-058](../tasks/D01/D01-058.md)、[D01-059](../tasks/D01/D01-059.md)

- [ ] 核对前置。[PR-D01.wake](reviews.md#pr-d01-wake)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/visibility.ts`、`packages/contracts/src/threads/super-agent/visibility.test.ts`。
- [ ] 交付内容为裁剪成员不可见事件。先取服务端读取水位再过滤正文，隐藏行不进入返回数组。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/visibility.test.ts`。
- [ ] [D01-057](../tasks/D01/D01-057.md) 实际走查。让共享线程的两名读者分别回读同一页，连接请求 4 属于另一人，请求 5 只给第一名读者。对照服务端读取水位和返回的序号，第一人只见 3 与 5，第二人只见 3，两人都推进到 5。
- [ ] 对照基线 B。两端各回读 2 次，任一响应含第 4 条正文或因隐藏行补拉 1 次即失败。

<a id="pr-d02-delivery"></a>

### PR-D02.delivery　认领待交付摘要

第 23 层 · D02 · 150 分钟 · [D02-054](../tasks/D02/D02-054.md)、[D02-055](../tasks/D02/D02-055.md)、[D02-056](../tasks/D02/D02-056.md)

- [ ] 核对前置。[PR-D02.binding](reviews.md#pr-d02-binding)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/delivery.ts`、`packages/adapters/src/runs/lifecycle/super-agent/delivery.test.ts`。
- [ ] 交付内容为认领待交付摘要。条件认领并递增代数，投递在事务后，未知结果先对账。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/delivery.test.ts`。
- [ ] [D02-054](../tasks/D02/D02-054.md) 实际走查。让两个进程认领同一收件人的聊天摘要，在第一个提交后、租约到期前让第二个再试。核对 AgentDelivery 的复合键、租约和代数，按提交时序比对发送记录，未取得租约的进程不发消息。
- [ ] 对照基线 B。并发认领 2 次，代数递增超过 1 次、事务内发送 1 次或未知结果直接重发 1 次均失败。

<a id="pr-d03-memory"></a>

### PR-D03.memory　选取带来源的记忆片段

第 23 层 · D03 · 150 分钟 · [D03-054](../tasks/D03/D03-054.md)、[D03-055](../tasks/D03/D03-055.md)、[D03-056](../tasks/D03/D03-056.md)

- [ ] 核对前置。[PR-D03.context](reviews.md#pr-d03-context)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/memory.ts`、`packages/adapters/src/runs/turn/super-agent/memory.test.ts`。
- [ ] 交付内容为选取带来源的记忆片段。先过滤失效来源，按相关性累加长度到预算即止。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/memory.test.ts`。
- [ ] [D03-054](../tasks/D03/D03-054.md) 实际走查。为同一目录来源准备两条相关记忆，固定计数器和时钟后取用，再把该来源有效期移到昨天。对照入选顺序、来源与累计令牌，正常时两条刚好用完预算，过期后模型请求不含任一片段。
- [ ] 对照基线 B。将预算降为 6 后重复检索 3 次，每轮若超过 6 个令牌或挤掉更相关的单位说明即失败。

<a id="pr-d04-dispatch"></a>

### PR-D04.dispatch　归并来源相同的待办事件

第 23 层 · D04 · 150 分钟 · [D04-054](../tasks/D04/D04-054.md)、[D04-055](../tasks/D04/D04-055.md)、[D04-056](../tasks/D04/D04-056.md)

- [ ] 核对前置。[PR-D04.offline](reviews.md#pr-d04-offline)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/dispatch.ts`、`packages/adapters/src/tasks/super-agent/dispatch.test.ts`。
- [ ] 交付内容为归并来源相同的待办事件。归并同线程更新，审批按效果键保留，取消优先处理。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/dispatch.test.ts`。
- [ ] [D04-054](../tasks/D04/D04-054.md) 实际走查。让协调器在安全点接收同一会话的两次材料更新，再把后一条换成针对导出的批准回执。核对收件箱来源键、唤醒数和处理顺序，普通更新合并，批准按效果键独立保留并先于更新处理。
- [ ] 对照基线 B。同一批次注入 5 个更新和 1 个批准，唤醒超过 1 次或批准丢失、重复消费 1 次均失败。

<a id="pr-d05-notify"></a>

### PR-D05.notify　发布提交后空载荷通知

第 23 层 · D05 · 150 分钟 · [D05-054](../tasks/D05/D05-054.md)、[D05-055](../tasks/D05/D05-055.md)、[D05-056](../tasks/D05/D05-056.md)

- [ ] 核对前置。[PR-D05.device](reviews.md#pr-d05-device)
- [ ] 仅改 `apps/api/src/threads/super-agent/notify.ts`、`apps/api/src/threads/super-agent/notify.test.ts`。
- [ ] 交付内容为发布提交后空载荷通知。提交后才发无内容失效信号；回滚路径不触发通知。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/notify.test.ts`。
- [ ] [D05-054](../tasks/D05/D05-054.md) 实际走查。先让两名成员订阅各自的会话列表，再为甲新建私有会话，分别让写入成功和在提交前回滚。按事务提交时刻比对两个订阅器收到的主题、字节数与列表读取次数，提交后仅甲收到空信号，回滚时两端都不刷新。
- [ ] 对照基线 B。无网络故障时执行 1 次提交和 3 次回滚，累计发布超过 1 次或乙收到 1 条信号即失败。

<a id="pr-d06-reap"></a>

### PR-D06.reap　筛选到期实例回收

第 23 层 · D06 · 150 分钟 · [D06-054](../tasks/D06/D06-054.md)、[D06-055](../tasks/D06/D06-055.md)、[D06-056](../tasks/D06/D06-056.md)

- [ ] 核对前置。[PR-D06.upload](reviews.md#pr-d06-upload)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/reap.ts`、`packages/adapters/src/providers/computer/cube/super-agent/reap.test.ts`。
- [ ] 交付内容为筛选到期实例回收。筛出无接管且已到期的实例，二次核对再清理。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/reap.test.ts`。
- [ ] [D06-054](../tasks/D06/D06-054.md) 实际走查。把闲置实例的时钟推进到到期点，第二轮在回收扫描完成后、实际清理前由用户接管。记录初筛和清理前的两次持有状态，持续闲置时只选中原实例，二次检查发现接管后移出清理列表。
- [ ] 对照基线 B。两个回收进程同时扫到同一到期实例，销毁请求超过 1 次或接管期间发出 1 次销毁即失败。

<a id="pr-d07-trigger"></a>

### PR-D07.trigger　规范连接器事件引用

第 23 层 · D07 · 150 分钟 · [D07-054](../tasks/D07/D07-054.md)、[D07-055](../tasks/D07/D07-055.md)、[D07-056](../tasks/D07/D07-056.md)

- [ ] 核对前置。[PR-D07.import](reviews.md#pr-d07-import)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/trigger.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/trigger.test.ts`。
- [ ] 交付内容为规范连接器事件引用。以连接实例与来源事件组合去重，重复推送复用旧回执。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/trigger.test.ts`。
- [ ] [D07-054](../tasks/D07/D07-054.md) 实际走查。让已授权表格连接推送新增行事件，模拟首次回执在网络中丢失，再由同一连接重投原事件。按空间、服务、连接和事件键核对收件记录与唤醒次数，两次返回同一回执，重投不再唤醒任务。
- [ ] 对照基线 B。同一连接并发推送同一事件 5 次，新增收件记录或首次处理的唤醒次数超过 1 即失败。

<a id="pr-d08-unread"></a>

### PR-D08.unread　标注后台完成结果

第 23 层 · D08 · 150 分钟 · [D08-054](../tasks/D08/D08-054.md)、[D08-055](../tasks/D08/D08-055.md)、[D08-056](../tasks/D08/D08-056.md)

- [ ] 核对前置。[PR-D08.attach](reviews.md#pr-d08-attach)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/unread.tsx`、`apps/web/src/pages/shell/chat/super-agent/unread.test.ts`。
- [ ] 交付内容为标注后台完成结果。比较完成位置与已读位置，当前会话可见后更新。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/unread.test.ts`。
- [ ] [D08-054](../tasks/D08/D08-054.md) 实际走查。停留在其他会话等待库存任务完成，查看侧栏标记，再切回库存会话让结果进入可见区域。对比侧栏未读标记和已读写入位置，后台保持 25，阅读完成后推进至 28。
- [ ] 对照基线 B。结果已读后再次聚焦 3 次，在无更新时重复写入位置 28 达 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-schedule"></a>

### PR-D09.schedule　绑定自动化启停开关

第 23 层 · D09 · 150 分钟 · [D09-054](../tasks/D09/D09-054.md)、[D09-055](../tasks/D09/D09-055.md)、[D09-056](../tasks/D09/D09-056.md)

- [ ] 核对前置。[PR-D09.picker](reviews.md#pr-d09-picker)
- [ ] 仅改 `apps/web/src/pages/shell/super-agent/schedule.tsx`、`apps/web/src/pages/shell/super-agent/schedule.test.ts`。
- [ ] 交付内容为绑定自动化启停开关。待提交期间禁用开关，失败还原，成功回读下一次运行。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/super-agent/schedule.test.ts`。
- [ ] [D09-054](../tasks/D09/D09-054.md) 实际走查。在自动化列表停用每周盘点，延迟更新响应，分别返回停用成功和服务不可用。记录等待时的开关禁用状态及响应后的版本和下次唤醒，成功回读为空，失败恢复原时间与开关。
- [ ] 对照基线 B。更新未返回时连续拨动 4 次，停用请求超过 1 次或成功后仍保留 1 个未来唤醒即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-push"></a>

### PR-D10.push　解析完成通知深链

第 23 层 · D10 · 150 分钟 · [D10-054](../tasks/D10/D10-054.md)、[D10-055](../tasks/D10/D10-055.md)、[D10-056](../tasks/D10/D10-056.md)

- [ ] 核对前置。[PR-D10.device](reviews.md#pr-d10-device)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/push.tsx`、`apps/mobile/components/thread/super-agent/push.test.ts`。
- [ ] 交付内容为解析完成通知深链。先核对当前账号及访问权，再处理通知深链。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/push.test.ts`。
- [ ] [D10-054](../tasks/D10/D10-054.md) 实际走查。在手机通知中心轻点任务完成提醒，分别用有效和已过期的任务引用打开应用。记录当前账号校验、访问判断及导航目的地的顺序，失效时检查列表可见且任务正文没有加载。
- [ ] 对照基线 B。冷启动回调与点击回调同时处理同一通知，打开详情超过 1 次或过期时打开 1 次即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-trace"></a>

### PR-D01.trace　汇总轨迹计数

第 24 层 · D01 · 150 分钟 · [D01-060](../tasks/D01/D01-060.md)、[D01-061](../tasks/D01/D01-061.md)、[D01-062](../tasks/D01/D01-062.md)

- [ ] 核对前置。[PR-D01.visibility](reviews.md#pr-d01-visibility)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/trace.ts`、`packages/contracts/src/threads/super-agent/trace.test.ts`。
- [ ] 交付内容为汇总轨迹计数。按逻辑步骤去重；空分母返回无样本，保留原始计数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent/trace.test.ts`。
- [ ] [D01-060](../tasks/D01/D01-060.md) 实际走查。回放 A 重试成功和 B 最终失败的轨迹，再切换到没有任何尝试的会话。保留原始尝试条数、按步骤统计的终态和成功率，核对三次尝试只计两步，空轨迹无比率。
- [ ] 对照基线 B。重复投递 A 的成功回执 5 次，若成功步数超过 1 或总步数超过 2 即失败。

<a id="pr-d02-scope"></a>

### PR-D02.scope　在查询中限制成员空间

第 24 层 · D02 · 150 分钟 · [D02-057](../tasks/D02/D02-057.md)、[D02-058](../tasks/D02/D02-058.md)、[D02-059](../tasks/D02/D02-059.md)

- [ ] 核对前置。[PR-D02.delivery](reviews.md#pr-d02-delivery)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/scope.ts`、`packages/adapters/src/runs/lifecycle/super-agent/scope.test.ts`。
- [ ] 交付内容为在查询中限制成员空间。将成员关系并入资源查询，已离开与无匹配统一不可见。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/scope.test.ts`。
- [ ] [D02-057](../tasks/D02/D02-057.md) 实际走查。在私有会话回读任务，随后让同一账号退出测试空间并从旧标签页重放读取。比较 SpaceMember 的复合键与任务查询返回行数，退出前命中本人任务，退出后与查询不存在的线程一样返回空。
- [ ] 对照基线 B。成员退出后并发读取 3 次，返回 1 行任务或发出 1 条该任务通知即失败。

<a id="pr-d03-privacy"></a>

### PR-D03.privacy　隔离不同成员的模型上下文

第 24 层 · D03 · 150 分钟 · [D03-057](../tasks/D03/D03-057.md)、[D03-058](../tasks/D03/D03-058.md)、[D03-059](../tasks/D03/D03-059.md)

- [ ] 核对前置。[PR-D03.memory](reviews.md#pr-d03-memory)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/privacy.ts`、`packages/adapters/src/runs/turn/super-agent/privacy.test.ts`。
- [ ] 交付内容为隔离不同成员的模型上下文。检索前约束私有成员，跨成员摘要不能进入模型输入。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/privacy.test.ts`。
- [ ] [D03-057](../tasks/D03/D03-057.md) 实际走查。从私有会话发起历史检索，保持会话归属不变，换成同一空间另一成员的执行身份重放检索。分别记录数据库结果行数和进入上下文的摘要键，所属成员命中 sum-elm，另一成员在读取阶段即无结果。
- [ ] 对照基线 B。两名成员交替检索 6 次，跨成员返回 1 条历史或复用 1 条私有摘要缓存即失败。

<a id="pr-d04-owner"></a>

### PR-D04.owner　核验返回结果的父子关系

第 24 层 · D04 · 150 分钟 · [D04-057](../tasks/D04/D04-057.md)、[D04-058](../tasks/D04/D04-058.md)、[D04-059](../tasks/D04/D04-059.md)

- [ ] 核对前置。[PR-D04.dispatch](reviews.md#pr-d04-dispatch)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/owner.ts`、`packages/adapters/src/tasks/super-agent/owner.test.ts`。
- [ ] 交付内容为核验返回结果的父子关系。对照持久委派记录验证父运行和成员，不接受回执自报身份。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/owner.test.ts`。
- [ ] [D04-057](../tasks/D04/D04-057.md) 实际走查。重启后让子助手带着原始父运行返回核查结果，再由同空间另一成员用相同父子运行号递交回执。对照持久委派关系中的父键、用户和空间，核对合法结果归入 run-map，跨成员结果没有进入父会话。
- [ ] 对照基线 B。并发投递 3 份跨成员回执，新增 1 条父消息或唤醒父运行 1 次即失败。

<a id="pr-d05-filter"></a>

### PR-D05.filter　对事件读取调用成员授权

第 24 层 · D05 · 150 分钟 · [D05-057](../tasks/D05/D05-057.md)、[D05-058](../tasks/D05/D05-058.md)、[D05-059](../tasks/D05/D05-059.md)

- [ ] 核对前置。[PR-D05.notify](reviews.md#pr-d05-notify)
- [ ] 仅改 `apps/api/src/threads/super-agent/filter.ts`、`apps/api/src/threads/super-agent/filter.test.ts`。
- [ ] 交付内容为对事件读取调用成员授权。授权先于事件读取，订阅恢复时再次确认成员。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/filter.test.ts`。
- [ ] [D05-057](../tasks/D05/D05-057.md) 实际走查。在成员甲断开订阅后向私有会话追加两条事件，分别保留和移除甲的空间成员资格，再从游标 13 重连。核对成员查询与事件查询的执行顺序，成员有效时只返回 14、15，撤销时没有事件查询和存活订阅。
- [ ] 对照基线 B。撤销成员连续重连 3 次，出现 1 次事件读取或收到 1 条后续通知即失败。

<a id="pr-d06-isolate"></a>

### PR-D06.isolate　比较实例所属空间

第 24 层 · D06 · 150 分钟 · [D06-057](../tasks/D06/D06-057.md)、[D06-058](../tasks/D06/D06-058.md)、[D06-059](../tasks/D06/D06-059.md)

- [ ] 核对前置。[PR-D06.reap](reviews.md#pr-d06-reap)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/isolate.ts`、`packages/adapters/src/providers/computer/cube/super-agent/isolate.test.ts`。
- [ ] 交付内容为比较实例所属空间。从租约记录确认双重归属，失败时不调用 SDK。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/isolate.test.ts`。
- [ ] [D06-057](../tasks/D06/D06-057.md) 实际走查。让费用任务读取绑定桌面的状态，再用另一空间的会话请求相同实例，保留原任务和实例引用。沿租约的 computerId、runId 回查 Computer 和 Run，核对两行的空间与运行所属任务，跨空间时 SDK 调用数为 0 且租约未改。
- [ ] 对照基线 B。同一实例同时收到原空间和另一空间各 1 个读取，SDK 总调用超过 1 次或返回给另一空间 1 个实例字段即失败。

<a id="pr-d07-revoke"></a>

### PR-D07.revoke　处理撤销连接通知

第 24 层 · D07 · 150 分钟 · [D07-057](../tasks/D07/D07-057.md)、[D07-058](../tasks/D07/D07-058.md)、[D07-059](../tasks/D07/D07-059.md)

- [ ] 核对前置。[PR-D07.trigger](reviews.md#pr-d07-trigger)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/revoke.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/revoke.test.ts`。
- [ ] 交付内容为处理撤销连接通知。撤销后提高授权代数，使旧结果不能恢复连接。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/revoke.test.ts`。
- [ ] [D07-057](../tasks/D07/D07-057.md) 实际走查。在资料查询进行中从设置撤销连接，再让旧授权代数的成功结果晚于撤销通知抵达。对照连接状态、授权代数和工具清单，撤销后从 4 升到 5，旧结果被丢弃且读取动作没有重新出现。
- [ ] 对照基线 B。撤销同一代授权后连续回送 3 个旧结果，发生 1 次恢复连接或代数再次递增即失败。

<a id="pr-d08-clear"></a>

### PR-D08.clear　清空切换空间后的聊天缓存

第 24 层 · D08 · 150 分钟 · [D08-057](../tasks/D08/D08-057.md)、[D08-058](../tasks/D08/D08-058.md)、[D08-059](../tasks/D08/D08-059.md)

- [ ] 核对前置。[PR-D08.unread](reviews.md#pr-d08-unread)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/clear.tsx`、`apps/web/src/pages/shell/chat/super-agent/clear.test.ts`。
- [ ] 交付内容为清空切换空间后的聊天缓存。切换前取消旧订阅，异步回调写入前比较空间代数。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/clear.test.ts`。
- [ ] [D08-057](../tasks/D08/D08-057.md) 实际走查。先在报价空间打开会话，切换到订单空间，分别放行新空间回读和延迟到达的旧回读。记录解除旧订阅、清空旧行和应用快照的先后顺序，截取新回读显示订单与旧回读后空列表。
- [ ] 对照基线 B。切换后再放行 5 次旧回调，旧空间残存订阅或旧报价重新出现的次数超过 0 即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-bridge"></a>

### PR-D09.bridge　限制文件请求到授权根目录

第 24 层 · D09 · 150 分钟 · [D09-057](../tasks/D09/D09-057.md)、[D09-058](../tasks/D09/D09-058.md)、[D09-059](../tasks/D09/D09-059.md)

- [ ] 核对前置。[PR-D09.schedule](reviews.md#pr-d09-schedule)
- [ ] 仅改 `apps/desktop/src/main/ipc/super-agent/bridge.ts`、`apps/desktop/src/main/ipc/super-agent/bridge.test.ts`。
- [ ] 交付内容为限制文件请求到授权根目录。在主进程校验授权代数和实际目标归属，拒绝越界链接。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/desktop/src/main/ipc/super-agent/bridge.test.ts`。
- [ ] [D09-057](../tasks/D09/D09-057.md) 实际走查。在桌面测试目录打开合计表，分别使用根内文件和同名但指向根外的测试链接，请求主进程读取。仅记录授权代数、实际目标所属根的测试引用、返回句柄数和读取字节数，主进程应在读取前拒绝根外目标。
- [ ] 对照基线 B。对根外链接重试 3 次，返回 1 个句柄或读取 1 字节即失败，旧授权代数同样不得放行。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-switch"></a>

### PR-D10.switch　切换账号清理缓存和订阅

第 24 层 · D10 · 150 分钟 · [D10-057](../tasks/D10/D10-057.md)、[D10-058](../tasks/D10/D10-058.md)、[D10-059](../tasks/D10/D10-059.md)

- [ ] 核对前置。[PR-D10.push](reviews.md#pr-d10-push)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/switch.tsx`、`apps/mobile/components/thread/super-agent/switch.test.ts`。
- [ ] 交付内容为切换账号清理缓存和订阅。先解除旧订阅并清空缓存，忽略上个账号的异步回调。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/switch.test.ts`。
- [ ] [D10-057](../tasks/D10/D10-057.md) 实际走查。在手机收件箱切到第二个演示账号，暂缓新快照，再放行上一账号尚未完成的通知回调。记录旧订阅释放、原游标清除和空列表出现的顺序，比较迟到回调前后的导航栈和可见行。
- [ ] 对照基线 B。切换后投递 5 次旧账号通知，触发 1 次导航、恢复 1 条旧消息或保留 1 个旧监听即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d02-recover"></a>

### PR-D02.recover　筛选可恢复任务

第 25 层 · D02 · 150 分钟 · [D02-060](../tasks/D02/D02-060.md)、[D02-061](../tasks/D02/D02-061.md)、[D02-062](../tasks/D02/D02-062.md)

- [ ] 核对前置。[PR-D02.scope](reviews.md#pr-d02-scope)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/super-agent/recover.ts`、`packages/adapters/src/runs/lifecycle/super-agent/recover.test.ts`。
- [ ] 交付内容为筛选可恢复任务。先排除人工和资源等待，再按到期租约筛选可接手运行。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/recover.test.ts`。
- [ ] [D02-060](../tasks/D02/D02-060.md) 实际走查。在隔离库将执行中的运行租约置为过期，重启恢复逻辑，再把同一行改为等待用户且无明确唤醒。保存接手候选和 Attempt 增量，确认过期执行能入选，人工等待保留检查点且不产生新尝试。
- [ ] 对照基线 B。两个恢复进程同时扫描，过期运行新增超过 1 次尝试或人工等待新增 1 次尝试即失败。

<a id="pr-d03-metrics"></a>

### PR-D03.metrics　记录首个可见文本延时

第 25 层 · D03 · 150 分钟 · [D03-060](../tasks/D03/D03-060.md)、[D03-061](../tasks/D03/D03-061.md)、[D03-062](../tasks/D03/D03-062.md)

- [ ] 核对前置。[PR-D03.privacy](reviews.md#pr-d03-privacy)
- [ ] 仅改 `packages/adapters/src/runs/turn/super-agent/metrics.ts`、`packages/adapters/src/runs/turn/super-agent/metrics.test.ts`。
- [ ] 交付内容为记录首个可见文本延时。仅首个可见文本写一次延时，工具块和空流不触发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/metrics.test.ts`。
- [ ] [D03-060](../tasks/D03/D03-060.md) 实际走查。用受控时钟在第 10 毫秒开始回合，第 18 毫秒送入工具块，第 35 毫秒送入首段正文，再改为无正文结束。检查本次运行的 run.first_text_ms 和样本数，正常记录 25 毫秒，无正文时该项缺席且没有零值样本。
- [ ] 对照基线 B。首段正文后再追加 20 段文本，延时被覆盖 1 次或累计样本超过 1 条即失败。

<a id="pr-d04-quiet"></a>

### PR-D04.quiet　判断是否需要主动通知

第 25 层 · D04 · 150 分钟 · [D04-060](../tasks/D04/D04-060.md)、[D04-061](../tasks/D04/D04-061.md)、[D04-062](../tasks/D04/D04-062.md)

- [ ] 核对前置。[PR-D04.owner](reviews.md#pr-d04-owner)
- [ ] 仅改 `packages/adapters/src/tasks/super-agent/quiet.ts`、`packages/adapters/src/tasks/super-agent/quiet.test.ts`。
- [ ] 交付内容为判断是否需要主动通知。先按语义键消重，关键阻塞立即提醒，未变化不写发件箱。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/quiet.test.ts`。
- [ ] [D04-060](../tasks/D04/D04-060.md) 实际走查。让周期检查因目录授权过期而停下，首次提示后保留已送达回执，在阻塞原因不变时再次唤醒。按收件人、渠道和语义键清点发件箱与聊天通知，首次出现一条授权提醒，后续只保留原回执。
- [ ] 对照基线 B。阻塞状态不变时连续触发 5 轮检查，同一接收者在该渠道累计出现第 2 条提醒即失败。

<a id="pr-d05-snapshot"></a>

### PR-D05.snapshot　生成快照与through水位

第 25 层 · D05 · 150 分钟 · [D05-060](../tasks/D05/D05-060.md)、[D05-061](../tasks/D05/D05-061.md)、[D05-062](../tasks/D05/D05-062.md)

- [ ] 核对前置。[PR-D05.filter](reviews.md#pr-d05-filter)
- [ ] 仅改 `apps/api/src/threads/super-agent/snapshot.ts`、`apps/api/src/threads/super-agent/snapshot.test.ts`。
- [ ] 交付内容为生成快照与through水位。同一读事务获得业务快照与水位，过期游标走全量。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/snapshot.test.ts`。
- [ ] [D05-060](../tasks/D05/D05-060.md) 实际走查。用两个数据库连接复现桌面恢复，第一连接读第 3 版与水位，第二连接同时尝试追加第 19 条，再用过期游标重连。记录读事务标识、版本与 through，读锁先取得时两次都配对第 3 版和 18，过期游标只返回完整快照。
- [ ] 对照基线 B。同一恢复请求遇到 2 个并发追加，读取版本与水位跨越 2 个事务或重复构建全量快照即失败。

<a id="pr-d06-key"></a>

### PR-D06.key　映射键盘输入动作

第 25 层 · D06 · 150 分钟 · [D06-060](../tasks/D06/D06-060.md)、[D06-061](../tasks/D06/D06-061.md)、[D06-062](../tasks/D06/D06-062.md)

- [ ] 核对前置。[PR-D06.isolate](reviews.md#pr-d06-isolate)
- [ ] 仅改 `packages/adapters/src/providers/computer/cube/super-agent/key.ts`、`packages/adapters/src/providers/computer/cube/super-agent/key.test.ts`。
- [ ] 交付内容为映射键盘输入动作。输入瞬间复查授权，只向目标实例发送一次文本。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/key.test.ts`。
- [ ] [D06-060](../tasks/D06/D06-060.md) 实际走查。在隔离桌面聚焦空白标签输入框，先于到期前 1 毫秒输入样例文本，再重置表单并在到期瞬间执行同一动作。比较目标桌面的输入调用计数和表单最终值，授权有效时文本只出现一次，到期时输入框仍空。
- [ ] 对照基线 B。同一输入动作被并发交付 2 次，文字重复或其他桌面接收 1 次输入即失败。

<a id="pr-d07-reconcile"></a>

### PR-D07.reconcile　解析外部动作回执

第 25 层 · D07 · 150 分钟 · [D07-060](../tasks/D07/D07-060.md)、[D07-061](../tasks/D07/D07-061.md)、[D07-062](../tasks/D07/D07-062.md)

- [ ] 核对前置。[PR-D07.revoke](reviews.md#pr-d07-revoke)
- [ ] 仅改 `packages/adapters/src/providers/integration/open-connector/super-agent/reconcile.ts`、`packages/adapters/src/providers/integration/open-connector/super-agent/reconcile.test.ts`。
- [ ] 交付内容为解析外部动作回执。仅明确成功回执能落成功，未知结果不得自动重发。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/reconcile.test.ts`。
- [ ] [D07-060](../tasks/D07/D07-060.md) 实际走查。让预算表追加请求发出后丢失响应，从待核对记录查询原回执，模拟网关分别确认成功和返回未知。按效果键核对结果记录与网关收到的追加请求，确认时只记入 1 行结果，未知时保留待核对且不重发。
- [ ] 对照基线 B。连续核对 4 次未知回执，追加请求数比首次发送多 1 次或写入 1 条成功记录即失败。

<a id="pr-d08-runtime"></a>

### PR-D08.runtime　为外部消息列表接入Runtime订阅

第 25 层 · D08 · 150 分钟 · [D08-060](../tasks/D08/D08-060.md)、[D08-061](../tasks/D08/D08-061.md)、[D08-062](../tasks/D08/D08-062.md)

- [ ] 核对前置。[PR-D08.clear](reviews.md#pr-d08-clear)
- [ ] 仅改 `apps/web/src/pages/shell/chat/super-agent/runtime.tsx`、`apps/web/src/pages/shell/chat/super-agent/runtime.test.ts`。
- [ ] 交付内容为为外部消息列表接入Runtime订阅。只挂一个 Runtime，卸载时释放订阅，重挂不重复监听。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/runtime.test.ts`。
- [ ] [D08-060](../tasks/D08/D08-060.md) 实际走查。在聊天列挂载受控消息列表，分别在保留挂载和卸载之后送入第三行快照。记录订阅器的注册、解绑和回调计数，核对挂载时推进至 63，卸载后最后一次提交仍停在 62。
- [ ] 对照基线 B。切换聊天列并重挂 5 次，任一时刻活动监听超过 1 个或最终卸载后仍有 1 个即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-worktree"></a>

### PR-D09.worktree　标记工作树可用性

第 25 层 · D09 · 150 分钟 · [D09-060](../tasks/D09/D09-060.md)、[D09-061](../tasks/D09/D09-061.md)、[D09-062](../tasks/D09/D09-062.md)

- [ ] 核对前置。[PR-D09.bridge](reviews.md#pr-d09-bridge)
- [ ] 仅改 `apps/desktop/src/main/ipc/super-agent/worktree.ts`、`apps/desktop/src/main/ipc/super-agent/worktree.test.ts`。
- [ ] 交付内容为标记工作树可用性。按已确认绑定展示分支，目录失效保留历史但禁止写入。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/desktop/src/main/ipc/super-agent/worktree.test.ts`。
- [ ] [D09-060](../tasks/D09/D09-060.md) 实际走查。在桌面打开已确认分支的工作区，再使对应测试目录不可用，返回会话尝试写入。保存主进程回传的分支可用状态、写入入口和历史条数，失效时显示重选入口并保留三条历史。
- [ ] 对照基线 B。目录失效后尝试保存 2 次，落盘 1 次、自动改绑 1 次或丢失 1 条历史即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-navigation"></a>

### PR-D10.navigation　适配原生更多菜单

第 25 层 · D10 · 150 分钟 · [D10-060](../tasks/D10/D10-060.md)、[D10-061](../tasks/D10/D10-061.md)、[D10-062](../tasks/D10/D10-062.md)

- [ ] 核对前置。[PR-D10.switch](reviews.md#pr-d10-switch)
- [ ] 仅改 `apps/mobile/components/thread/super-agent/navigation.tsx`、`apps/mobile/components/thread/super-agent/navigation.test.ts`。
- [ ] 交付内容为适配原生更多菜单。更多菜单打开时保留当前路由，关闭后恢复焦点。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/navigation.test.ts`。
- [ ] [D10-060](../tasks/D10/D10-060.md) 实际走查。在窄屏手机的聊天标题栏点更多，用系统返回手势关闭菜单，检查焦点回到更多按钮。记录开合前后的原生菜单、当前路由、导航栈深度和无障碍焦点，正文始终停留在同一会话。
- [ ] 对照基线 B。只开合菜单 3 次，导航栈深度变化 1 层或关闭后有 1 次焦点未回到更多按钮即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d01-m4"></a>

### PR-D01.M4　把可见性过滤接入快照测试

第 26 层 · D01 · 105 分钟 · [D01-063](../tasks/D01/D01-063.md)、[D01-064](../tasks/D01/D01-064.md)

- [ ] 核对前置。[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D01.visibility](reviews.md#pr-d01-visibility)
- [ ] 仅改 `packages/contracts/src/threads/super-agent/visibility.test.ts`、`docs/super-agent/implementation/D01-M4.md`。
- [ ] 交付内容为在可见性用例中串联过滤器与快照水位，断言被隐藏行不出现在投影。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/contracts/src/threads/super-agent`。
- [ ] [D01-063](../tasks/D01/D01-063.md) 实际走查。在隔离快照中读可见事件 3、5，隐藏事件 4，连续回放两次并核对快照水位和正文。留存原入口与接入后的返回、实际调用次数及异常对照。连续补读两次，因隐藏行导致的额外请求为零。
- [ ] 对照基线 B。连续补读两次，因隐藏行导致的额外请求为零。

<a id="pr-d02-m4"></a>

### PR-D02.M4　在完成事务写交付记录

第 26 层 · D02 · 105 分钟 · [D02-063](../tasks/D02/D02-063.md)、[D02-064](../tasks/D02/D02-064.md)

- [ ] 核对前置。[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D04.M2](reviews.md#pr-d04-m2)
- [ ] 仅改 `packages/adapters/src/runs/lifecycle/run-complete.ts`、`docs/super-agent/implementation/D02-M4.md`。
- [ ] 交付内容为完成事务只登记待交付的成果引用和语义键，投递由提交后的执行方触发。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent`。
- [ ] [D02-063](../tasks/D02/D02-063.md) 实际走查。用同一报告引用重复调用完成事务，再让两个执行者争用投递权。提交前接收端的请求计数必须为零。留存原入口与接入后的返回、实际调用次数及异常对照。重复完成两次，同接收者同渠道的待交付行不超过一条。
- [ ] 对照基线 B。重复完成两次，同接收者同渠道的待交付行不超过一条。

<a id="pr-d03-m4"></a>

### PR-D03.M4　按连接能力注册记忆读取

第 26 层 · D03 · 105 分钟 · [D03-063](../tasks/D03/D03-063.md)、[D03-064](../tasks/D03/D03-064.md)

- [ ] 核对前置。[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)
- [ ] 仅改 `packages/adapters/src/runs/assembly/run-assembly-history.ts`、`docs/super-agent/implementation/D03-M4.md`。
- [ ] 交付内容为按成员、有效期与剩余预算过滤可用记忆，保留来源用于复核。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent`。
- [ ] [D03-063](../tasks/D03/D03-063.md) 实际走查。为同一目录来源准备两条相关记忆，固定计数器和时钟后取用，再把该来源有效期移到昨天。对照入选顺序、来源与累计令牌，正常时两条刚好用完预算，过期后模型请求不含任一片段。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。总 token 不超过本次预算且越权条数为零。

<a id="pr-d04-m4"></a>

### PR-D04.M4　用定时事件调用既有唤醒入口

第 26 层 · D04 · 105 分钟 · [D04-063](../tasks/D04/D04-063.md)、[D04-064](../tasks/D04/D04-064.md)

- [ ] 核对前置。[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)
- [ ] 仅改 `packages/adapters/src/runs/wakeups/wake-run.ts`、`docs/super-agent/implementation/D04-M4.md`。
- [ ] 交付内容为从已提交的就绪事件构建唤醒，不覆盖已有合法未来时间，按事件引用去重。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent`。
- [ ] [D04-063](../tasks/D04/D04-063.md) 实际走查。用隔离时钟向 wakeRun 提交同周期的两次事件，再加一个未来的未到期事件。比较唤醒次数及已保存的时刻。留存原入口与接入后的返回、实际调用次数及异常对照。同一周期投递两次，仅一条有效继续执行记录。
- [ ] 对照基线 B。同一周期投递两次，仅一条有效继续执行记录。

<a id="pr-d05-m4"></a>

### PR-D05.M4　在提交后发送窄主题通知

第 26 层 · D05 · 105 分钟 · [D05-063](../tasks/D05/D05-063.md)、[D05-064](../tasks/D05/D05-064.md)

- [ ] 核对前置。[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D02.M1](reviews.md#pr-d02-m1)
- [ ] 仅改 `apps/api/src/threads/thread-dispatch.ts`、`docs/super-agent/implementation/D05-M4.md`。
- [ ] 交付内容为在写入完成后发送精确线程的无内容通知，保留已有订阅恢复逻辑。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent`。
- [ ] [D05-063](../tasks/D05/D05-063.md) 实际走查。先让两名成员订阅各自的会话列表，再为甲新建私有会话，分别让写入成功和在提交前回滚。按事务提交时刻比对两个订阅器收到的主题、字节数与列表读取次数，提交后仅甲收到空信号，回滚时两端都不刷新。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。一个提交对同一主题最多一次新通知，定时轮询请求零次。

<a id="pr-d06-m4"></a>

### PR-D06.M4　注册默认关闭的计算机描述符

第 26 层 · D06 · 105 分钟 · [D06-063](../tasks/D06/D06-063.md)、[D06-064](../tasks/D06/D06-064.md)

- [ ] 核对前置。[PR-D06.key](reviews.md#pr-d06-key)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)
- [ ] 仅改 `packages/adapters/src/computers/computer-providers.ts`、`docs/super-agent/implementation/D06-M4.md`。
- [ ] 交付内容为将完整描述符注册到现有提供方目录，默认不启用，按实际探测结果公开能力。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent`。
- [ ] [D06-063](../tasks/D06/D06-063.md) 实际走查。在连接设置启用获准的测试配置，从任务页启动测试桌面，实测截图与接管。释放后关闭提供方并复查旧入口。留存原入口与接入后的返回、实际调用次数及异常对照。未启用时外部握手与实例创建次数均为零。
- [ ] 对照基线 B。未启用时外部握手与实例创建次数均为零。

<a id="pr-d07-m4"></a>

### PR-D07.M4　注册默认关闭的集成描述符

第 26 层 · D07 · 105 分钟 · [D07-063](../tasks/D07/D07-063.md)、[D07-064](../tasks/D07/D07-064.md)

- [ ] 核对前置。[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)
- [ ] 仅改 `packages/adapters/src/integrations/connector-registry.ts`、`docs/super-agent/implementation/D07-M4.md`。
- [ ] 交付内容为在配置存在时注册集成提供方，保持既有默认连接器标识和旧工具解析规则。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent`。
- [ ] [D07-063](../tasks/D07/D07-063.md) 实际走查。通过配置入口启用提供方，打开测试连接后撤权。让旧代数回执迟到，再关掉配置，确认旧目录仍可用。留存原入口与接入后的返回、实际调用次数及异常对照。关闭时不建立网关连接，启用时目录同标识仅一项。
- [ ] 对照基线 B。关闭时不建立网关连接，启用时目录同标识仅一项。

<a id="pr-d08-m4"></a>

### PR-D08.M4　在切换空间时重建Runtime

第 26 层 · D08 · 105 分钟 · [D08-063](../tasks/D08/D08-063.md)、[D08-064](../tasks/D08/D08-064.md)

- [ ] 核对前置。[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D08.M3](reviews.md#pr-d08-m3)
- [ ] 仅改 `apps/web/src/pages/shell/chat/chat-column.tsx`、`docs/super-agent/implementation/D08-M4.md`。
- [ ] 交付内容为空间或成员变化时先释放旧订阅再创建当前运行时，保留本会话未发送内容。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent`。
- [ ] [D08-063](../tasks/D08/D08-063.md) 实际走查。在聊天列挂载受控消息列表，分别在保留挂载和卸载之后送入第三行快照。记录订阅器的注册、解绑和回调计数，核对挂载时推进至 63，卸载后最后一次提交仍停在 62。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。连续切换两次后当前会话只有一个订阅，旧订阅为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d09-m4"></a>

### PR-D09.M4　在主进程注册受限目录选择

第 26 层 · D09 · 105 分钟 · [D09-063](../tasks/D09/D09-063.md)、[D09-064](../tasks/D09/D09-064.md)

- [ ] 核对前置。[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D10.navigation](reviews.md#pr-d10-navigation)
- [ ] 仅改 `apps/desktop/src/main/devices/user-device-ipc.ts`、`apps/desktop/src/main/ipc/ipc-channels.ts`、`apps/desktop/src/preload/preload.cjs`、`docs/super-agent/implementation/D09-M4.md`。
- [ ] 交付内容为沿用 D09-012 的可选契约，登记目录选择通道与预加载调用。在设备 IPC 处理入口复查来源和授权代数，成功只返回引用和别名。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/desktop/src/main/ipc/super-agent apps/web/src/pages/shell/super-agent apps/desktop/src/main/ipc/ipc-channels.test.ts apps/desktop/src/preload/preload.test.ts`。
- [ ] [D09-063](../tasks/D09/D09-063.md) 实际走查。沿共享类型、通道、预加载、主进程与侧栏五处核对后，在 Electron 选择演示目录，再取消第二次选择。退出当前授权后重新打开旧会话。留存原入口与接入后的返回、实际调用次数及异常对照。一个确认动作只建一个授权句柄，取消时零写入。
- [ ] 对照基线 B。一个确认动作只建一个授权句柄，取消时零写入。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-d10-m4"></a>

### PR-D10.M4　挂接前台刷新与通知导航

第 26 层 · D10 · 105 分钟 · [D10-063](../tasks/D10/D10-063.md)、[D10-064](../tasks/D10/D10-064.md)

- [ ] 核对前置。[PR-D10.navigation](reviews.md#pr-d10-navigation)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.worktree](reviews.md#pr-d09-worktree)
- [ ] 仅改 `apps/mobile/app/thread.tsx`、`docs/super-agent/implementation/D10-M4.md`。
- [ ] 交付内容为将通知携带的任务引用绑定到当前会话代数，聚焦后补读再定位。旧流程保留原入口。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent`。
- [ ] [D10-063](../tasks/D10/D10-063.md) 实际走查。在手机通知中心轻点任务完成提醒，分别用有效和已过期的任务引用打开应用。记录当前账号校验、访问判断及导航目的地的顺序，失效时检查列表可见且任务正文没有加载。对比原入口和候选路径，附调用次数。
- [ ] 对照基线 B。一次前台恢复触发至多一次有效补读，无后台轮询。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e01"></a>

### PR-E01　执行端到端场景 · 普通问答

第 27 层 · D01、D04、D07 · 150 分钟 · [D01-065](../tasks/D01/D01-065.md)、[D04-065](../tasks/D04/D04-065.md)、[D07-065](../tasks/D07/D07-065.md)

- [ ] 核对前置。[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)
- [ ] 仅改 `docs/super-agent/implementation/E01-1.md`、`docs/super-agent/implementation/E01-2.md`、`docs/super-agent/implementation/E01-3.md`。
- [ ] 交付内容为每条唯一消息只有一份回答，过程没有子任务。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/fast.test.ts`。
- [ ] [D04-065](../tasks/D04/D04-065.md) 实际走查。依次发一条问候和一次无需工具的追问，逐轮记录答复。执行轨迹与消息数。保存证据后恢复环境。归档两轮测试会话并关闭计数器。
- [ ] 对照基线 B。两轮共两个普通回合，重发新增模型和工具调用均为零。

<a id="pr-e02"></a>

### PR-E02　执行端到端场景 · 多文件研究

第 27 层 · D02、D05、D08 · 150 分钟 · [D02-065](../tasks/D02/D02-065.md)、[D05-065](../tasks/D05/D05-065.md)、[D08-065](../tasks/D08/D08-065.md)

- [ ] 核对前置。[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)
- [ ] 仅改 `docs/super-agent/implementation/E02-1.md`、`docs/super-agent/implementation/E02-2.md`、`docs/super-agent/implementation/E02-3.md`。
- [ ] 交付内容为首份报告三行对应 2、3、4，合计 9。第二份明确缺 c，不能给出完整结论。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/turn/super-agent/decode.test.ts`。
- [ ] [D05-065](../tasks/D05/D05-065.md) 实际走查。要求助手对照三份材料，打开报告并按行回查来源。报告逐格比对。保存证据后恢复环境。撤销测试目录授权，移除该任务的临时副本。
- [ ] 对照基线 B。成功报告只有一份，撤权后读取 c 和虚构的来源均为零。

<a id="pr-e03"></a>

### PR-E03　执行端到端场景 · 并行委派

第 27 层 · D03、D06、D09 · 150 分钟 · [D03-065](../tasks/D03/D03-065.md)、[D06-065](../tasks/D06/D06-065.md)、[D09-065](../tasks/D09/D09-065.md)

- [ ] 核对前置。[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)
- [ ] 仅改 `docs/super-agent/implementation/E03-1.md`、`docs/super-agent/implementation/E03-2.md`、`docs/super-agent/implementation/E03-3.md`。
- [ ] 交付内容为A 未到只显示部分完成。A 到后 C 只启动一次。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/barrier.test.ts`。
- [ ] [D06-065](../tasks/D06/D06-065.md) 实际走查。同时放行 A、B，先给 B 回执，再给 A 回执，保存起止顺序。检查起止时间与父键。保存证据后恢复环境。释放读取通道和测试租约，核对未遗留运行。
- [ ] 对照基线 B。A、B 的执行区间须交叠；C 早于任一前置结束或多于一次即失败。

<a id="pr-e04"></a>

### PR-E04　执行端到端场景 · 操作测试网页

第 28 层 · D04、D07、D10 · 150 分钟 · [D04-066](../tasks/D04/D04-066.md)、[D07-066](../tasks/D07/D07-066.md)、[D10-065](../tasks/D10/D10-065.md)

- [ ] 核对前置。[PR-E01](reviews.md#pr-e01)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)
- [ ] 仅改 `docs/super-agent/implementation/E04-1.md`、`docs/super-agent/implementation/E04-2.md`、`docs/super-agent/implementation/E04-3.md`。
- [ ] 交付内容为首次点击命中输入框，接管后不再有代理输入。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/computer/cube/super-agent/pointer.test.ts`。
- [ ] [D07-066](../tasks/D07/D07-066.md) 实际走查。点击缩小预览内的输入框，键入 TEST42，截图核对回显。截图标记与租约查询。保存证据后恢复环境。释放接管并销毁测试实例，核对实例列表。
- [ ] 对照基线 B。首次提交只回显一次；旧点击实际执行或退出后残留实例均为失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e05"></a>

### PR-E05　执行端到端场景 · 授权连接器

第 28 层 · D05、D08、D01 · 150 分钟 · [D05-066](../tasks/D05/D05-066.md)、[D08-066](../tasks/D08/D08-066.md)、[D01-066](../tasks/D01/D01-066.md)

- [ ] 核对前置。[PR-E02](reviews.md#pr-e02)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E01](reviews.md#pr-e01)
- [ ] 仅改 `docs/super-agent/implementation/E05-1.md`、`docs/super-agent/implementation/E05-2.md`、`docs/super-agent/implementation/E05-3.md`。
- [ ] 交付内容为首次返回合成资料，第二次要求重连，写动作不出现在允许项。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/read.test.ts`。
- [ ] [D08-066](../tasks/D08/D08-066.md) 实际走查。读取测试身份的公开字段，核对请求 input 与结果映射。记录请求数和范围。保存证据后恢复环境。撤销剩余的测试授权与回调，清空合成记录。
- [ ] 对照基线 B。成功读取一次、有效外部写入零次、撤权后无自动重试。

<a id="pr-e06"></a>

### PR-E06　执行端到端场景 · 审批

第 28 层 · D06、D09、D02 · 150 分钟 · [D06-066](../tasks/D06/D06-066.md)、[D09-066](../tasks/D09/D09-066.md)、[D02-066](../tasks/D02/D02-066.md)

- [ ] 核对前置。[PR-E03](reviews.md#pr-e03)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E02](reviews.md#pr-e02)
- [ ] 仅改 `docs/super-agent/implementation/E06-1.md`、`docs/super-agent/implementation/E06-2.md`、`docs/super-agent/implementation/E06-3.md`。
- [ ] 交付内容为拒绝与改目标均无效果；新目标需重新确认。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/providers/integration/open-connector/super-agent/approve.test.ts`。
- [ ] [D09-066](../tasks/D09/D09-066.md) 实际走查。收到审批后先拒绝。另开一笔同类动作，确认目标再批准。模拟服务计数。保存证据后恢复环境。清除测试接收端数据并使待批记录失效。
- [ ] 对照基线 B。批准前计数 0，合法批准后为 1，旧决定重复执行即失败。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e07"></a>

### PR-E07　执行端到端场景 · 失败恢复

第 29 层 · D07、D10、D03 · 150 分钟 · [D07-067](../tasks/D07/D07-067.md)、[D10-066](../tasks/D10/D10-066.md)、[D03-066](../tasks/D03/D03-066.md)

- [ ] 核对前置。[PR-E04](reviews.md#pr-e04)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E03](reviews.md#pr-e03)
- [ ] 仅改 `docs/super-agent/implementation/E07-1.md`、`docs/super-agent/implementation/E07-2.md`、`docs/super-agent/implementation/E07-3.md`。
- [ ] 交付内容为第一轮只补读 b 并交付 9。第二轮转人工对账。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/retry.test.ts`。
- [ ] [D10-066](../tasks/D10/D10-066.md) 实际走查。运行对照任务，保留每一项的尝试计数与最终结果。按步骤统计attempt。保存证据后恢复环境。恢复响应桩与超时设置并确认没有计划重试。
- [ ] 对照基线 B。第一轮尝试分别为 1、2、1，第二轮对未知写的自动重发为零。

<a id="pr-e08"></a>

### PR-E08　执行端到端场景 · 进程重启

第 29 层 · D08、D01、D04 · 150 分钟 · [D08-067](../tasks/D08/D08-067.md)、[D01-067](../tasks/D01/D01-067.md)、[D04-067](../tasks/D04/D04-067.md)

- [ ] 核对前置。[PR-E05](reviews.md#pr-e05)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E04](reviews.md#pr-e04)
- [ ] 仅改 `docs/super-agent/implementation/E08-1.md`、`docs/super-agent/implementation/E08-2.md`、`docs/super-agent/implementation/E08-3.md`。
- [ ] 交付内容为同一个目标恢复并交付一次，旧执行者写回被拒。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/recover.test.ts`。
- [ ] [D01-067](../tasks/D01/D01-067.md) 实际走查。在隔离执行进程提交后停止该进程，等租约过期，启动替代执行者。数据库回执对账。保存证据后恢复环境。关闭隔离执行者和备份，归还临时空间，不影响共享服务。
- [ ] 对照基线 B。按来源键数收件、成果和交付，各一条；过期写入零条。

<a id="pr-e09"></a>

### PR-E09　执行端到端场景 · 取消

第 29 层 · D09、D02、D05 · 150 分钟 · [D09-067](../tasks/D09/D09-067.md)、[D02-067](../tasks/D02/D02-067.md)、[D05-067](../tasks/D05/D05-067.md)

- [ ] 核对前置。[PR-E06](reviews.md#pr-e06)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E05](reviews.md#pr-e05)
- [ ] 仅改 `docs/super-agent/implementation/E09-1.md`、`docs/super-agent/implementation/E09-2.md`、`docs/super-agent/implementation/E09-3.md`。
- [ ] 交付内容为父项与两个子项保持取消，无关运行仍继续。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/stop.test.ts`。
- [ ] [D02-067](../tasks/D02/D02-067.md) 实际走查。用户确认停止父目标，观察两个子项到达安全停止点。校验状态和租约释放。保存证据后恢复环境。停止独立的对照运行，确认原临时资源已释放。
- [ ] 对照基线 B。取消后新增委派、额外交付与未释放输入租约均为零。

<a id="pr-e10"></a>

### PR-E10　执行端到端场景 · 跨端同步

第 30 层 · D10、D03、D06 · 150 分钟 · [D10-067](../tasks/D10/D10-067.md)、[D03-067](../tasks/D03/D03-067.md)、[D06-067](../tasks/D06/D06-067.md)

- [ ] 核对前置。[PR-E07](reviews.md#pr-e07)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E06](reviews.md#pr-e06)
- [ ] 仅改 `docs/super-agent/implementation/E10-1.md`、`docs/super-agent/implementation/E10-2.md`、`docs/super-agent/implementation/E10-3.md`。
- [ ] 交付内容为可见顺序与完整快照一致，水位最终 4，正文不重复。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/sequence.test.ts`。
- [ ] [D03-067](../tasks/D03/D03-067.md) 实际走查。桌面发起云端目标后关闭窗口，Web 在水位 1 断开，再连回原线程。比对可见消息摘要。保存证据后恢复环境。关掉临时重放并恢复正常网络条件。
- [ ] 对照基线 B。未补读前不能展示 3，重连后同一消息重复行数为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e11"></a>

### PR-E11　执行端到端场景 · 手机审批

第 30 层 · D01、D04、D07 · 150 分钟 · [D01-068](../tasks/D01/D01-068.md)、[D04-068](../tasks/D04/D04-068.md)、[D07-068](../tasks/D07/D07-068.md)

- [ ] 核对前置。[PR-E08](reviews.md#pr-e08)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E07](reviews.md#pr-e07)
- [ ] 仅改 `docs/super-agent/implementation/E11-1.md`、`docs/super-agent/implementation/E11-2.md`、`docs/super-agent/implementation/E11-3.md`。
- [ ] 交付内容为一端决定生效，另一端提示已处理并刷新到同一版本。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/mobile/components/thread/super-agent/refresh.test.ts`。
- [ ] [D04-068](../tasks/D04/D04-068.md) 实际走查。两端几乎同时批准，记录两份返回及回读后的版本。比较effect与版本。保存证据后恢复环境。关闭测试会话并撤销设备通知绑定。
- [ ] 对照基线 B。同一效果外部计数 1，过期版本或关闭弹窗新增提交为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e12"></a>

### PR-E12　执行端到端场景 · 成果交付

第 30 层 · D02、D05、D08 · 150 分钟 · [D02-068](../tasks/D02/D02-068.md)、[D05-068](../tasks/D05/D05-068.md)、[D08-068](../tasks/D08/D08-068.md)

- [ ] 核对前置。[PR-E09](reviews.md#pr-e09)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E08](reviews.md#pr-e08)
- [ ] 仅改 `docs/super-agent/implementation/E12-1.md`、`docs/super-agent/implementation/E12-2.md`、`docs/super-agent/implementation/E12-3.md`。
- [ ] 交付内容为v1 仍对应原始摘要。过期后经授权换地址，不能静默切到 v2。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/web/src/pages/shell/chat/super-agent/report.test.ts`。
- [ ] [D05-068](../tasks/D05/D05-068.md) 实际走查。在资料列表预览，再由手机按成果引用打开同一版本。下载摘要校验。保存证据后恢复环境。按测试空间的清理策略撤销临时成果引用。
- [ ] 对照基线 B。同一版本两端字节摘要一致，重复预览新增执行次数为零。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e13"></a>

### PR-E13　执行端到端场景 · 桌面离线

第 31 层 · D03、D06、D09 · 150 分钟 · [D03-068](../tasks/D03/D03-068.md)、[D06-068](../tasks/D06/D06-068.md)、[D09-068](../tasks/D09/D09-068.md)

- [ ] 核对前置。[PR-E10](reviews.md#pr-e10)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E09](reviews.md#pr-e09)
- [ ] 仅改 `docs/super-agent/implementation/E13-1.md`、`docs/super-agent/implementation/E13-2.md`、`docs/super-agent/implementation/E13-3.md`。
- [ ] 交付内容为本地项等待重新授权，云项保留结果，不自动转移设备。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/tasks/super-agent/offline.test.ts`。
- [ ] [D06-068](../tasks/D06/D06-068.md) 实际走查。设备甲离线时启动任务，等云步骤完成后恢复甲。恢复原设备后核对文件。保存证据后恢复环境。撤销两个测试句柄，关闭临时目录。
- [ ] 对照基线 B。离线期间宿主写入和向云端复制均为零，恢复后云项只执行一次。
- [ ] 产品负责人验收实际交互，附操作与结论。

<a id="pr-e14"></a>

### PR-E14　执行端到端场景 · 重复提交

第 31 层 · D04、D07、D10 · 150 分钟 · [D04-069](../tasks/D04/D04-069.md)、[D07-069](../tasks/D07/D07-069.md)、[D10-068](../tasks/D10/D10-068.md)

- [ ] 核对前置。[PR-E11](reviews.md#pr-e11)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E10](reviews.md#pr-e10)
- [ ] 仅改 `docs/super-agent/implementation/E14-1.md`、`docs/super-agent/implementation/E14-2.md`、`docs/super-agent/implementation/E14-3.md`。
- [ ] 交付内容为首次两次返回同一回执，异参拒绝，另一成员互不影响。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run packages/adapters/src/runs/lifecycle/super-agent/receipt.test.ts`。
- [ ] [D07-069](../tasks/D07/D07-069.md) 实际走查。并发提交两次完全相同的请求并核对根任务键。数据库唯一键与消息数。保存证据后恢复环境。结束测试任务并清理该线程的隔离数据。
- [ ] 对照基线 B。原线程消息和根任务各一条，冲突请求额外写入为零。

<a id="pr-e15"></a>

### PR-E15　执行端到端场景 · 成员隔离

第 31 层 · D05、D08、D01 · 150 分钟 · [D05-069](../tasks/D05/D05-069.md)、[D08-069](../tasks/D08/D08-069.md)、[D01-069](../tasks/D01/D01-069.md)

- [ ] 核对前置。[PR-E12](reviews.md#pr-e12)、[PR-D01.M4](reviews.md#pr-d01-m4)、[PR-D02.M4](reviews.md#pr-d02-m4)、[PR-D03.M4](reviews.md#pr-d03-m4)、[PR-D04.M4](reviews.md#pr-d04-m4)、[PR-D05.M4](reviews.md#pr-d05-m4)、[PR-D06.M4](reviews.md#pr-d06-m4)、[PR-D07.M4](reviews.md#pr-d07-m4)、[PR-D08.M4](reviews.md#pr-d08-m4)、[PR-D09.M4](reviews.md#pr-d09-m4)、[PR-D10.M4](reviews.md#pr-d10-m4)、[PR-E11](reviews.md#pr-e11)
- [ ] 仅改 `docs/super-agent/implementation/E15-1.md`、`docs/super-agent/implementation/E15-2.md`、`docs/super-agent/implementation/E15-3.md`。
- [ ] 交付内容为撤权后无法补读，对方标题、路径和正文均不出现。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `pnpm exec vitest run apps/api/src/threads/super-agent/filter.test.ts`。
- [ ] [D08-069](../tasks/D08/D08-069.md) 实际走查。甲正常读取本人报告，再请求乙的报告和事件，核对通知列表。交叉读取与订阅检查。保存证据后恢复环境。撤销测试身份和订阅，核对会话缓存已清。
- [ ] 对照基线 B。跨成员可见记录、越权推送和失效后成功下载次数均为零。

<a id="pr-d01-release"></a>

### PR-D01.release　契约与验收 · 发布前验证

第 32 层 · D01 · 220 分钟 · [D01-070](../tasks/D01/D01-070.md)、[D01-071](../tasks/D01/D01-071.md)、[D01-072](../tasks/D01/D01-072.md)、[D01-073](../tasks/D01/D01-073.md)

- [ ] 核对前置。[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D01-release-1.md`、`docs/super-agent/implementation/D01-release-2.md`、`docs/super-agent/implementation/D01-release-3.md`、`docs/super-agent/implementation/D01-release-4.md`。
- [ ] 交付内容为核对全部事件兼容旧快照、对比三端契约版本、核对验收清单缺口、生成发布契约摘要。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D01-070](../tasks/D01/D01-070.md) 实际走查。分别由旧端和候选端解析，逐项比较正文、角色、游标。留存「核对全部事件兼容旧快照」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。旧字段丢失数为零。
- [ ] [D01-071](../tasks/D01/D01-071.md) 实际走查。对齐线程、版本和动作名，记录差异字段。留存「对比三端契约版本」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。误提交次数为零。
- [ ] [D01-072](../tasks/D01/D01-072.md) 实际走查。逐项对照证据、版本和失败条件，列出未完成责任人。留存「核对验收清单缺口」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。每项三份证据，缺失任一份即不放行。
- [ ] [D01-073](../tasks/D01/D01-073.md) 实际走查。列出新增字段、默认值、兼容读法和回退步骤。留存「生成发布契约摘要」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。新增的不兼容必填字段为零。

<a id="pr-d02-release"></a>

### PR-D02.release　数据与恢复 · 发布前验证

第 32 层 · D02 · 220 分钟 · [D02-069](../tasks/D02/D02-069.md)、[D02-070](../tasks/D02/D02-070.md)、[D02-071](../tasks/D02/D02-071.md)、[D02-072](../tasks/D02/D02-072.md)

- [ ] 核对前置。[PR-E12](reviews.md#pr-e12)、[PR-E15](reviews.md#pr-e15)、[PR-E13](reviews.md#pr-e13)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D02-release-1.md`、`docs/super-agent/implementation/D02-release-2.md`、`docs/super-agent/implementation/D02-release-3.md`、`docs/super-agent/implementation/D02-release-4.md`。
- [ ] 交付内容为隔离库执行升级、旧版只读查询烟测、关闭新写入演练、核对无孤立步骤。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D02-069](../tasks/D02/D02-069.md) 实际走查。应用新增迁移，保存前后约束、索引和行数。留存「隔离库执行升级」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。迁移前后原任务数之差为零。
- [ ] [D02-070](../tasks/D02/D02-070.md) 实际走查。读取同一线程、消息和运行状态，比较升级前投影。留存「旧版只读查询烟测」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。旧记录读取失败数为零。
- [ ] [D02-071](../tasks/D02/D02-071.md) 实际走查。停止新计划写入并确认旧任务仍可运行，核对恢复点。留存「关闭新写入演练」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。关停后的新计划写入零条。
- [ ] [D02-072](../tasks/D02/D02-072.md) 实际走查。按 taskId 与 childRunId 反查未处理项，再核对回收结果。留存「核对无孤立步骤」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。无归属的活动步骤为零。

<a id="pr-d03-release"></a>

### PR-D03.release　模型与运行时 · 发布前验证

第 32 层 · D03 · 220 分钟 · [D03-069](../tasks/D03/D03-069.md)、[D03-070](../tasks/D03/D03-070.md)、[D03-071](../tasks/D03/D03-071.md)、[D03-072](../tasks/D03/D03-072.md)

- [ ] 核对前置。[PR-E13](reviews.md#pr-e13)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D03-release-1.md`、`docs/super-agent/implementation/D03-release-2.md`、`docs/super-agent/implementation/D03-release-3.md`、`docs/super-agent/implementation/D03-release-4.md`。
- [ ] 交付内容为采集基线首字延时、采集候选首字延时、按模型统计Token差异、复核没有重复模型调用。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D03-069](../tasks/D03/D03-069.md) 实际走查。在同一台空闲环境采集首次可见正文时间、错误计数与请求编号。留存「采集基线首字延时」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。无可见输出不得记 0 毫秒。
- [ ] [D03-070](../tasks/D03/D03-070.md) 实际走查。交替执行旧路径和候选路径各五次，保留原始时间序列。留存「采集候选首字延时」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。两侧有效样本任一少于五次不下结论。
- [ ] [D03-071](../tasks/D03/D03-071.md) 实际走查。按模型和目标分开汇总输入输出量，复算一份明细。留存「按模型统计Token差异」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一回执重复记账次数为零。
- [ ] [D03-072](../tasks/D03/D03-072.md) 实际走查。沿调用轨迹找路由、规划、执行和汇总边界。留存「复核没有重复模型调用」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。直接问答额外规划调用为零。

<a id="pr-d04-release"></a>

### PR-D04.release　编排 · 发布前验证

第 32 层 · D04 · 220 分钟 · [D04-070](../tasks/D04/D04-070.md)、[D04-071](../tasks/D04/D04-071.md)、[D04-072](../tasks/D04/D04-072.md)、[D04-073](../tasks/D04/D04-073.md)

- [ ] 核对前置。[PR-E14](reviews.md#pr-e14)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)
- [ ] 仅改 `docs/super-agent/implementation/D04-release-1.md`、`docs/super-agent/implementation/D04-release-2.md`、`docs/super-agent/implementation/D04-release-3.md`、`docs/super-agent/implementation/D04-release-4.md`。
- [ ] 交付内容为执行三份材料自动规划、注入单个读取超时、记录失败后的重新规划、验证一份汇总交付。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D04-070](../tasks/D04/D04-070.md) 实际走查。用真实候选规划器生成分支并检查依赖，保存脱敏轨迹。留存「执行三份材料自动规划」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。缺失来源计数为零。
- [ ] [D04-071](../tasks/D04/D04-071.md) 实际走查。运行原计划并对照各项 attempt 次数。留存「注入单个读取超时」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。额外读取次数不超过一次。
- [ ] [D04-072](../tasks/D04/D04-072.md) 实际走查。对照前后计划代数、复用摘要及授权范围。留存「记录失败后的重新规划」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。旧版本可消费的新增回执为零。
- [ ] [D04-073](../tasks/D04/D04-073.md) 实际走查。同时触发汇总回调，再从会话和资料库回读。留存「验证一份汇总交付」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。每个根任务和计划版本的最终交付恰好一次。

<a id="pr-d05-release"></a>

### PR-D05.release　事件与API · 发布前验证

第 32 层 · D05 · 220 分钟 · [D05-070](../tasks/D05/D05-070.md)、[D05-071](../tasks/D05/D05-071.md)、[D05-072](../tasks/D05/D05-072.md)、[D05-073](../tasks/D05/D05-073.md)

- [ ] 核对前置。[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D05-release-1.md`、`docs/super-agent/implementation/D05-release-2.md`、`docs/super-agent/implementation/D05-release-3.md`、`docs/super-agent/implementation/D05-release-4.md`。
- [ ] 交付内容为对比流与快照结果、切断连接后从游标恢复、测量重复消息数、核对日志已脱敏。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D05-070](../tasks/D05/D05-070.md) 实际走查。按序重放再比对消息键、成果引用和水位。留存「对比流与快照结果」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。可见投影差异为零。
- [ ] [D05-071](../tasks/D05/D05-071.md) 实际走查。断开一端，在另一端追加两条后恢复，记录补读请求。留存「切断连接后从游标恢复」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。事件静止后额外轮询次数为零。
- [ ] [D05-072](../tasks/D05/D05-072.md) 实际走查。重复送入相同帧并用消息键分组。留存「测量重复消息数」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。重复事件产生的额外正文为零。
- [ ] [D05-073](../tasks/D05/D05-073.md) 实际走查。检查候选环境的通知载荷和日志字段。留存「核对日志已脱敏」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。敏感标记匹配次数为零。

<a id="pr-d06-release"></a>

### PR-D06.release　计算机 · 发布前验证

第 32 层 · D06 · 220 分钟 · [D06-069](../tasks/D06/D06-069.md)、[D06-070](../tasks/D06/D06-070.md)、[D06-071](../tasks/D06/D06-071.md)、[D06-072](../tasks/D06/D06-072.md)

- [ ] 核对前置。[PR-E13](reviews.md#pr-e13)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D06-release-1.md`、`docs/super-agent/implementation/D06-release-2.md`、`docs/super-agent/implementation/D06-release-3.md`、`docs/super-agent/implementation/D06-release-4.md`。
- [ ] 交付内容为测试浏览器输入、用户接管后验证代理停止输入、重连后检查文件、核对实例销毁和成本。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D06-069](../tasks/D06/D06-069.md) 实际走查。用预览坐标点击并输入 TEST42，保留输入前后两帧。留存「测试浏览器输入」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。额外输入事件为零。
- [ ] [D06-070](../tasks/D06/D06-070.md) 实际走查。接管后送入点击和按键并核对页面。留存「用户接管后验证代理停止输入」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。旧代数成功输入为零。
- [ ] [D06-071](../tasks/D06/D06-071.md) 实际走查。支持恢复时暂停再连回同一实例，核对摘要。留存「重连后检查文件」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。摘要差异与未授权副本均为零。
- [ ] [D06-072](../tasks/D06/D06-072.md) 实际走查。释放自建实例并回查清单和用量回执。留存「核对实例销毁和成本」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。本轮残留运行实例为零。

<a id="pr-d07-release"></a>

### PR-D07.release　连接器 · 发布前验证

第 32 层 · D07 · 220 分钟 · [D07-070](../tasks/D07/D07-070.md)、[D07-071](../tasks/D07/D07-071.md)、[D07-072](../tasks/D07/D07-072.md)、[D07-073](../tasks/D07/D07-073.md)

- [ ] 核对前置。[PR-E14](reviews.md#pr-e14)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)
- [ ] 仅改 `docs/super-agent/implementation/D07-release-1.md`、`docs/super-agent/implementation/D07-release-2.md`、`docs/super-agent/implementation/D07-release-3.md`、`docs/super-agent/implementation/D07-release-4.md`。
- [ ] 交付内容为授权测试账号、执行只读动作、撤销授权并尝试读取、验证失效提示与审计。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D07-070](../tasks/D07/D07-070.md) 实际走查。在测试环境完成单次连接，核对成员和授予范围。留存「授权测试账号」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一次回调新增连接至多一条。
- [ ] [D07-071](../tasks/D07/D07-071.md) 实际走查。查询一次测试账号并核对 input 与动作名。留存「执行只读动作」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。网关收一条读请求，零条写请求。
- [ ] [D07-072](../tasks/D07/D07-072.md) 实际走查。在测试环境撤销连接，重新查询并打开旧会话。留存「撤销授权并尝试读取」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。撤销后成功动作数为零。
- [ ] [D07-073](../tasks/D07/D07-073.md) 实际走查。比较失效提示、目录和审计记录的动作引用。留存「验证失效提示与审计」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。敏感字段可见数为零。

<a id="pr-d08-release"></a>

### PR-D08.release　聊天 · 发布前验证

第 32 层 · D08 · 220 分钟 · [D08-070](../tasks/D08/D08-070.md)、[D08-071](../tasks/D08/D08-071.md)、[D08-072](../tasks/D08/D08-072.md)、[D08-073](../tasks/D08/D08-073.md)

- [ ] 核对前置。[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D08-release-1.md`、`docs/super-agent/implementation/D08-release-2.md`、`docs/super-agent/implementation/D08-release-3.md`、`docs/super-agent/implementation/D08-release-4.md`。
- [ ] 交付内容为测试两轮聊天、断线重开会话、验证工具卡与最终报告、回退旧聊天列。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D08-070](../tasks/D08/D08-070.md) 实际走查。分别发送正文和含图片追问，核对消息序位。留存「测试两轮聊天」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一图片渲染一次。
- [ ] [D08-071](../tasks/D08/D08-071.md) 实际走查。离开再重新进入会话，补读重叠事件。留存「断线重开会话」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。重连后旧订阅残留为零。
- [ ] [D08-072](../tasks/D08/D08-072.md) 实际走查。展开调用详情并在侧窗查看报告，再返回原会话。留存「验证工具卡与最终报告」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。预览不启动新的工具调用。
- [ ] [D08-073](../tasks/D08/D08-073.md) 实际走查。关闭新渲染路径并用旧列打开相同任务。留存「回退旧聊天列」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。回退时新增历史写入为零。

<a id="pr-d09-release"></a>

### PR-D09.release　工作台 · 发布前验证

第 32 层 · D09 · 220 分钟 · [D09-069](../tasks/D09/D09-069.md)、[D09-070](../tasks/D09/D09-070.md)、[D09-071](../tasks/D09/D09-071.md)、[D09-072](../tasks/D09/D09-072.md)

- [ ] 核对前置。[PR-E13](reviews.md#pr-e13)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E14](reviews.md#pr-e14)
- [ ] 仅改 `docs/super-agent/implementation/D09-release-1.md`、`docs/super-agent/implementation/D09-release-2.md`、`docs/super-agent/implementation/D09-release-3.md`、`docs/super-agent/implementation/D09-release-4.md`。
- [ ] 交付内容为检查桌面目录撤销、在窄屏验证多栏折叠、验证退出后后台继续、检查旧工作台回退。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D09-069](../tasks/D09/D09-069.md) 实际走查。恢复旧标签并尝试读取原文件。留存「检查桌面目录撤销」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。撤销后的有效本地读取为零。
- [ ] [D09-070](../tasks/D09/D09-070.md) 实际走查。在 390、768、1440 三档宽度收放并用键盘返回。留存「在窄屏验证多栏折叠」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。三种宽度均无页面级横向溢出。
- [ ] [D09-071](../tasks/D09/D09-071.md) 实际走查。退出桌面应用，在 Web 回读状态，再恢复原设备。留存「验证退出后后台继续」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。退出触发的云步骤重复启动为零。
- [ ] [D09-072](../tasks/D09/D09-072.md) 实际走查。关闭新工作台再打开原路由并读取成果。留存「检查旧工作台回退」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。切换造成的取消请求为零。

<a id="pr-d10-release"></a>

### PR-D10.release　移动 · 发布前验证

第 32 层 · D10 · 220 分钟 · [D10-069](../tasks/D10/D10-069.md)、[D10-070](../tasks/D10/D10-070.md)、[D10-071](../tasks/D10/D10-071.md)、[D10-072](../tasks/D10/D10-072.md)

- [ ] 核对前置。[PR-E14](reviews.md#pr-e14)、[PR-E15](reviews.md#pr-e15)、[PR-E12](reviews.md#pr-e12)、[PR-E13](reviews.md#pr-e13)
- [ ] 仅改 `docs/super-agent/implementation/D10-release-1.md`、`docs/super-agent/implementation/D10-release-2.md`、`docs/super-agent/implementation/D10-release-3.md`、`docs/super-agent/implementation/D10-release-4.md`。
- [ ] 交付内容为真机后台收通知、点击深链恢复任务、验证跨端审批、对比安卓与iOS错误态。
- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `git rev-parse HEAD`。
- [ ] [D10-069](../tasks/D10/D10-069.md) 实际走查。切后台让任务结束，记录推送回执和系统通知。留存「真机后台收通知」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。同一语义键有效推送最多一次。
- [ ] [D10-070](../tasks/D10/D10-070.md) 实际走查。点击本人通知，再切换账号打开旧通知。留存「点击深链恢复任务」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。跨账号深链成功打开为零。
- [ ] [D10-071](../tasks/D10/D10-071.md) 实际走查。两端并发确认并记录回读后的决定。留存「验证跨端审批」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。有效决定和写回执各一条。
- [ ] [D10-072](../tasks/D10/D10-072.md) 实际走查。在 iOS 和 Android 分别预览失效文件并恢复连接。留存「对比安卓与iOS错误态」的输入、实际结果与反例处置记录。
- [ ] 对照基线 B。恢复后每端活跃订阅至多一个。
