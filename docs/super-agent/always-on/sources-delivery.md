# 常驻目标的送达与多端恢复

基线为 `17d7b1c8b893d503d46bd6ac84395746c131b243`。以下“现有”指该版本的代码路径，“缺口”指直接复用的限制，“拟接入”指尚未实现的目标能力。

## 用户如何找回上次的工作

现有 [listSpaceRuns](../../../apps/api/src/threads/runs.ts#L135) 按 Space、Bot 可见性和成员会话筛选。部分[后台触发器](../../../apps/api/src/threads/runs.ts#L35)不进列表。`recent` 对每个群或 Bot 只取[最近一条终态](../../../apps/api/src/threads/runs.ts#L266)。等待用户的 Run 还须有[未读且晚于阅读位置的卡片](../../../apps/api/src/threads/runs.ts#L217)。用户在手机看过卡片后，桌面活动列表就可能不再显示它。

| 客户端   | 现有路径                                                                                                                                                                                                                                                                                                                                                                                            | 直接复用的缺口                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web      | [活动页](../../../apps/web/src/pages/space/ActivityList.tsx#L73)在聚焦时重读。[订阅](../../../apps/web/src/pages/shell/use-browser-notifications.ts#L240)收到 `runs` 后按[查询映射](../../../apps/web/src/lib/query/space-changes.ts#L55)刷新。[活动项](../../../apps/web/src/pages/shell/sidebar/shell-sidebar.tsx#L363)用 `?m=` 定位等待消息。                                                    | 点击[普通提醒](../../../apps/web/src/pages/shell/use-shell-navigation.ts#L89)只打开聊天。外部会话求助另有[专门的待答页接口](../../../apps/api/src/routes/threads.ts#L917)。                                                                                                                                                                                                                             |
| Electron | 共用 Web 界面。[启动时处理提醒点击](../../../apps/web/src/pages/shell/use-browser-notifications.ts#L288)与注册推送令牌互不阻塞。[应用链接](../../../apps/desktop/src/main/windows/deep-link.ts#L42)校验 Bot 路径，[按当前服务器解析](../../../apps/desktop/src/main/windows/deep-link.ts#L121)。                                                                                                    | 关闭应用后的原生推送依赖[启用推送的 macOS 构建](../../../apps/desktop/src/main/system/desktop-push.ts#L10)。[桌面在线标志](../../../apps/api/src/account/desktop-push.ts#L17)用于减少重复提醒，无法证明用户已读。                                                                                                                                                                                       |
| Expo     | [活动页](../../../apps/mobile/app/index.tsx#L305)监听 `runs`，[回前台重读](../../../apps/mobile/lib/api/roster-signals.ts#L214)。[点击处理](../../../apps/mobile/lib/notifications/open-notification.ts#L81)先按投递去重，核对登录会话是否已更换，再[确认目标 Space](../../../apps/mobile/app/thread.tsx#L169)。已打开的聊天也会[跳转或刷新](../../../apps/mobile/lib/thread/thread-sync.ts#L329)。 | [推送路由](../../../apps/mobile/lib/notifications/notification-open.ts#L53)只解析 Bot 和群。外部会话推送会[移除无法定位的消息 ID](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L448)。现有 Android [通知服务](../../../apps/mobile/modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt#L103)有轮询逻辑，目标状态不能依赖它。 |

拟接入时按 `spaceId + ownerUserId + goalId` 查询已保存的进度和待办。未读、待批准、外部结果未知分别展示。打开链接时重新鉴权，再定位原卡。旧链接失效或权限撤销时清除过期内容，退回仍有权访问的列表。外部会话缺少原生答复入口时，转到已登录的 Web 待答页。没有推送也能在下次打开时恢复。

## 信号、会话与审批

- 现有 [RPC 中间件](../../../apps/api/src/routes/context.ts#L703)要求登录，并在当前租户下处理请求。`notifications.subscribe` 在 Space 暂停时仅保留[受限主题](../../../apps/api/src/routes/account.ts#L605)。距上次校验已满 [10 秒](../../../apps/api/src/routes/shared.ts#L271)时，服务端在[发送下一帧前复查](../../../apps/api/src/routes/shared.ts#L336)[用户、Space 和暂停状态](../../../apps/api/src/http/rpc-route.ts#L21)，撤权生效有时间差。
- 现有 [publishSpaceChange](../../../packages/db/src/spaces/space-changes.ts#L24) 在提交后发布变化种类。短暂重试后仍可能丢信号。[followSpaceChanges](../../../packages/db/src/spaces/space-changes.ts#L44) 先订阅再发出各类初始信号，同类变更合并，监听器重连后补发。另一路 [ChatAlert](../../../packages/db/src/threads/chat-alerts.ts#L28) 携带内容，仅在连接期间有效。[缓冲区满](../../../packages/db/src/threads/chat-alerts.ts#L54)时可能丢弃提醒。
- 缺口在于[变化枚举](../../../packages/contracts/src/spaces/space.ts#L157)还没有目标专属的变化类型，且[普通分支](../../../apps/api/src/routes/account.ts#L581)默认转发未排除的种类。拟接入时由服务端按用户和 Space 生成专属主题，在普通分支排除该种类，并为旧客户端保留兼容路径。目标更新只经 [notifications.subscribe](../../../packages/contracts/src/threads/threads-rpc.ts#L323) 发出无内容信号。重连、聚焦和回前台都重读，不轮询。切换身份时[重开订阅](../../../apps/mobile/lib/api/roster-signals.ts#L31)并丢弃旧响应。
- 现有 [threads.get](../../../apps/api/src/routes/threads.ts#L274) 在[同一把会话记录锁下](../../../apps/api/src/threads/thread-snapshot.ts#L71)读取消息、活动 Run 和游标。[threads.subscribe](../../../apps/api/src/routes/threads.ts#L357) 从游标续读，在 Bot 会话中复查可见性，并过滤不可见块。[Web](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L410) 与[手机](../../../apps/mobile/lib/thread/thread-answer.ts#L40)用 `runId + messageId` 作答。[回答事务](../../../packages/db/src/threads/thread-ask.ts#L213)校验所属用户和待答消息，核对[待决动作](../../../packages/db/src/threads/thread-ask.ts#L330)，再[把原 Run 改回 queued](../../../packages/db/src/threads/thread-ask.ts#L386)。另一端晚到的回答会得到[冲突](../../../apps/api/src/routes/threads.ts#L197)。
- 现有接口在答复提交后才[唤醒原 Run](../../../apps/api/src/routes/threads.ts#L208)，进程可能在这两步之间退出。[wakeRun](../../../packages/adapters/src/runs/wakeups/wake-run.ts#L11) 记录唤醒错误，[后台修复](../../../packages/adapters/src/runs/wakeups/job-reconciler.ts#L400)可以补发。拟接入时，在同一事务内保存答复、结束等待并写入带键备份。提交后立即续跑原 Run。冲突时重读卡片。执行前再核对授权、目标和内容，推送点击不直接批准。

## 不同通道的回执能证明什么

### 站内提醒与推送

现有[完成提醒](../../../packages/adapters/src/runs/lifecycle/run-complete.ts#L282)受触发器、未读标记、正文和后续 Run 限制。[notifyRun](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L134) 对后台触发器仅放行求助和接管。普通完成消息可能发给 [Space 内所有有权查看该 Bot 的成员](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L203)，随后按[个人静音和稍后提醒设置](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L469)过滤。[手机推送前](../../../packages/adapters/src/runs/lifecycle/run-notifications.ts#L490)还可复查回复是否已读。长时间排队或等待接管时，系统按 [Run 和 updatedAt](../../../packages/adapters/src/runs/lifecycle/stuck-work.ts#L149) 区分本次提醒，[推送被接受后](../../../packages/adapters/src/runs/lifecycle/stuck-work.ts#L311)才标记。

现有 Expo 适配器[复查与登录会话绑定的令牌](../../../packages/adapters/src/notifications/expo-push.ts#L539)，[桌面推送](../../../packages/adapters/src/notifications/expo-push.ts#L446)尽量跳过正在收取提醒的设备。任一设备的发送返回成功，[聚合结果](../../../packages/adapters/src/notifications/expo-push.ts#L637)即可为 `delivered`。调用 [send](../../../packages/adapters/src/notifications/expo-push.ts#L242) 时，调用方拿不到这个返回值。拿到 ticket 后尝试[安排回执检查](../../../packages/adapters/src/notifications/expo-push.ts#L521)。[push.receipt](../../../packages/adapters/src/runs/wakeups/background-job-handlers.ts#L549) 调用 [checkReceipt](../../../packages/adapters/src/notifications/expo-push.ts#L473)，遇到无效设备会清理令牌，回执缺失只记日志。

这些回执无法证明全部设备送达、用户已读或审批已完成。私有委托若把正文写入共享聊天，仅改推送收件人仍会泄露。拟接入时先按所有者保存结果和待办，再按接收者与事件版本去重。锁屏只显示必要提示。按授权、静音和紧急性决定是否通知，保留通道接受、设备回执与用户操作各自的证据。

### 对外发消息

现有 [run.continue](../../../packages/adapters/src/runs/wakeups/background-job-handlers.ts#L252) 在执行后调用 [deliverRun](../../../packages/adapters/src/messaging/messaging-delivery.ts#L82)。它会检查来源和会话关联。例如[定时回复](../../../packages/adapters/src/messaging/messaging-delivery.ts#L164)须仍绑定原聊天，[群发路径](../../../packages/adapters/src/messaging/messaging-delivery.ts#L400)遇到私下答复或损坏的消息块会停止。私信[拆分消息与附件](../../../packages/adapters/src/messaging/messaging-delivery.ts#L308)后按段建立幂等键。[recordIn](../../../packages/adapters/src/messaging/messaging-outbound-queue.ts#L186) 锁定会话，在同一事务内写入[发件记录](../../../packages/db/prisma/schema.prisma#L3549)和备份任务，提交后[立即发送](../../../packages/adapters/src/messaging/messaging-delivery.ts#L244)。

现有 [claimHead](../../../packages/adapters/src/messaging/messaging-outbound-queue.ts#L460) 先写 `status = sent`，此时 `providerHandle` 仍为 `null`。[finish](../../../packages/adapters/src/messaging/messaging-outbound-queue.ts#L523) 才写入接受状态或合并先到的回执，并按领取时间匹配记录、撤销备份。[状态回调](../../../apps/api/src/messaging/messaging-runtime.ts#L241)按[提供方和句柄](../../../packages/adapters/src/messaging/messaging-delivery-status.ts#L93)关联，[合并规则](../../../packages/adapters/src/messaging/messaging-delivery-status.ts#L38)阻止迟到事件降级已送达或已读的状态。

缺口出现在[备份接管过期的发送记录](../../../packages/adapters/src/messaging/messaging-outbound-queue.ts#L493)时。[Chat SDK](../../../packages/adapters/src/messaging/chat-sdk-surface.ts#L397) 只有在平台支持 `postOnce`、请求带键、无附件且不广播时才走该接口。对方已经接收而本地尚未落账时，直接复用普通重试可能重复发送。拟接入时先核对接收者及授权，为每个逻辑动作固定幂等键。结果不明时先查回执。只有对方保证按同键去重或确认未执行，且授权仍有效时，才自动重试。其余保留未知并请求核对。

### API 任务回调

现有 [watchTask](../../../apps/api/src/bot-access/bot-access.ts#L289) 在同一事务里登记回调和检查任务。[Run 结束](../../../packages/adapters/src/runs/executor/executor.ts#L63)会提前唤醒，[同一 Task 的检查](../../../packages/adapter-kit/src/background-jobs.ts#L537)串行执行。[deliverTaskCallback](../../../packages/adapters/src/tasks/task-callbacks.ts#L94) 重读最新 Run、密钥授权和成员资格。回调只接受[公网 HTTPS 默认端口地址](../../../packages/adapters/src/tasks/task-callbacks.ts#L33)，以[任务、Run 和状态](../../../packages/adapters/src/tasks/task-callbacks.ts#L128)构造稳定 ID，发送[带签名的请求](../../../packages/adapters/src/tasks/task-callbacks.ts#L162)。收到成功响应后才[按原地址和签发密钥记账](../../../packages/adapters/src/tasks/task-callbacks.ts#L141)。

缺口在于 [TaskCallback](../../../packages/db/prisma/schema.prisma#L1775) 仅保留最近送出的状态，等待输入时按问题文本摘要区分。相同问题可能合并，响应丢失也可能重复投递。拟接入时为跨批次的目标变更分配独立事件序号，要求接收方按投递 ID 去重。

## 本机动作如何交接

- 现有手机使用统计工具在[批准前选定设备](../../../packages/adapters/src/devices/tools/phone-app-usage.ts#L14)。[invokeDevice](../../../packages/adapters/src/devices/execution/device-invocations.ts#L61) 校验 Run 租约，按 `effectId` 保存调用和过期任务。[领取与回报](../../../apps/api/src/routes/devices.ts#L31)要求当前会话对应的配对凭据。只有[支持使用统计的 Android 设备](../../../apps/mobile/lib/devices/app-usage.ts#L12)能处理这一调用，且须在[应用处于前台](../../../apps/mobile/lib/devices/device-runtime.ts#L57)时领取。[重启后](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L909)等同一调用的结果。[到期](../../../packages/adapters/src/devices/execution/device-invocations.ts#L180)时未领取记为 `expired`，已领取未回报记为 `uncertain`。[迟到或重复的回报](../../../packages/adapters/src/devices/execution/device-invocations.ts#L303)不生效。
- 现有[桌面原生应用](../../../apps/web/src/lib/platform/serve-mac-apps.ts#L42)和[移动日历](../../../apps/mobile/lib/personal-calendar/use-device-calendar.ts#L65)共用 [serveNativeRequests](../../../packages/core/src/devices/serve-native-requests.ts#L12)。同一 `attemptId` 可重试领取和回报，此函数不会重试 [perform](../../../packages/core/src/devices/serve-native-requests.ts#L49)，执行时抛错则上报 `uncertain`。恢复时按[原写入键](../../../packages/adapters/src/personal-calendar/recover-native-write.ts#L20)查询[关联 Run 的回执](../../../packages/adapters/src/personal-calendar/native-calendar.ts#L532)。另一路桌面主机受[本机授权](../../../apps/desktop/src/main/devices/user-device.ts#L394)约束，[网关](../../../packages/adapters/src/computers/host/user-device-gateway.ts#L507)找不到活动连接会报离线。
- 拟接入时固定授权设备及动作版本。离线时保留待办、截止时间和原动作标识，释放 Run 租约。设备恢复后先查回执，已领取但结果不明的写入等待核对。禁止静默换设备、改用云端或把前台能力视为后台常驻能力。

## 离线核验

在基线版本用 Node 26.13.1、Vitest 5.1.2 分两组运行现有单测，分别通过 374 项、86 项。合并复跑同一批 24 个文件，460 项全部通过。覆盖订阅鉴权、断线恢复、通知过滤、回执乱序、回调签名、点击去重和设备领取。Vite 提示 `runner` 已弃用，Node 提示 `v8.queryObjects` 属于实验性接口。

在仓库根目录用 Bash 或 Zsh 运行以下命令即可复跑。测试使用替身和内存数据，未连接 Postgres、真实推送或第三方收件人，也未启动桌面、浏览器或移动端端到端测试。数据库锁、真实设备行为和拟接入方案仅有源码分析或设计说明。

```bash
work="$(mktemp -d)"
env -i PATH="$PATH" HOME="$work" TMPDIR="$work" \
  node_modules/.bin/vitest run --no-cache --configLoader runner --maxWorkers 2 \
  packages/adapters/src/{notifications/expo-push,tasks/task-callbacks}.test.ts \
  packages/adapters/src/{devices/tools/phone-app-usage,messaging/messaging-delivery-status}.test.ts \
  packages/adapters/src/runs/lifecycle/{run-notifications,stuck-work}.test.ts \
  packages/core/src/devices/serve-native-requests.test.ts \
  packages/db/src/{spaces/space-changes,threads/chat-alerts}.test.ts \
  apps/api/src/{http/rpc-route,routes/shared,threads/chat-alerts,threads/runs}.test.ts \
  apps/web/src/lib/query/{space-changes,thread-events}.test.ts \
  apps/web/src/pages/shell/use-browser-notifications.test.tsx \
  apps/desktop/src/main/{system/desktop-push,windows/deep-link}.test.ts \
  apps/mobile/lib/{api/roster-signals.test.tsx,devices/device-runtime.test.ts} \
  apps/mobile/lib/notifications/{notification-open,open-notification}.test.ts \
  apps/mobile/lib/thread/{thread-answer,thread-foreground}.test.ts
```
