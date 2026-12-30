# 跨端覆盖矩阵

脚本路径表示已定位的实现。待补项是验收设计。两者均须用实际运行回执判定。实际执行见 [TEST-REPORT.md](TEST-REPORT.md)。P0 涉及服务不可用、丢数据、越权或账务错误。P1 涉及主要功能、跨端更新或恢复异常。P2 涉及次要功能和交互。

| 用例                               | 优先级 | Web                        | Electron                                   | Android / iOS                               | 共享证据                                     |
| ---------------------------------- | ------ | -------------------------- | ------------------------------------------ | ------------------------------------------- | -------------------------------------------- |
| F01.R 打开中的共享附件             | P0     | 预览正文与成员变更         | 预览及移除后的读回                         | shared-preview、shared-closed 和 APKsim     | relay-access、verify-preview、authorization  |
| A01 注册、登录、退出与会话恢复     | P0     | auth-lifecycle、X01.1/5/10 | setup、X01.1/5/10                          | Cloud 公开入口和 X01.1/5/10                 | user-device-sessions                         |
| B01 Bot 创建、修改、使用、删除     | P0     | bot-crud、X01.2/9          | X01.2/4/9                                  | X01.2/4/9，创建入口另有 smoke               | product/journeys                             |
| M01 发送、收到回复、持久化         | P0     | X01.3/5、chat              | X01.3/5                                    | X01.3/5                                     | product/journeys                             |
| F01 文件上传、读取与权限           | P1     | 下载、预览 X01.8           | 上传、发送 X01.8                           | 预览、前后台 X01.8                          | product/attachments                          |
| O01 工作空间及成员权限             | P0     | X01.6/7                    | X01.6/7                                    | 原生链接 X01.6/7                            | organization-members / authorization         |
| P01 checkout、额度、拒付和重试 | P0 | billing-paywall、未登录回跳页 | P01.R 打包版 Linux 协议回跳与重启 | 商店与管理权限控制入口，未调用商店 | billing / billing-webhook / billing-checkout |
| X01 跨端同步、去重、重连、重启     | P0/P1  | Playwright Chrome          | Playwright Electron                        | Maestro                                     | 离线脚本模型，见下表                         |
| X02 真实模型接力                   | P0     | T3 Code 浏览器             | 非焦点 Electron                            | Android apksim / iOS Maestro                | X02.0–X02.5、X02.C、X02.D、X02.F，见实测门槛 |
| N01 原生窗口和键盘行为             | P1     | 不适用                     | window-drag / setup                        | X01.8、keyboard-lifecycle / native-features | 不适用                                       |
| G01 Always-on 试点权限、恢复与幂等 | P0     | Goals 组件、G01.0          | G01.0                                      | Goals 组件                                  | trial-bootstrap、真实 Worker、回档与滚动对照 |
| S01 默认服务、注册/登录切换        | P1     | 公开入口                   | Cloud 选择                                 | cloud-sign-in.yaml                          | 无生产凭据与支付                             |
| V01 营销站首屏加载                 | P2     | 桌面和 iPhone 视口         | 不适用                                     | 非原生测试                                  | www / homepage-screenshots                   |

## 平台补充范围

| 编号                         | 风险 | 测试位置                              | 边界                                                                                                       |
| ---------------------------- | ---- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| D01                          | P0   | PostgreSQL 18，仓库备份和旁路恢复     | 验证导入回滚，未读已有个人数据卷                                                                           |
| N02 / N03                    | P1   | Android 截图包                        | 登录和通知进入会话，依赖系统通知栏                                                                         |
| N04 / N06                    | P2   | Android 截图包                        | 繁体中文和折叠宽屏                                                                                         |
| N05 / N08                    | P1   | Android 截图包                        | 草稿、键盘、系统文件选择、PDF 正文与原生通话                                                               |
| N07                          | P0   | Android Maestro 和 APKsim             | 创建和删除额外组织，先保留初始组织                                                                         |
| N09                          | P1   | iOS 专用图库包                        | catalog.json 中 22 个场景各自计数。与 Cloud 互通分列                                                       |
| N10                          | P1   | Android 与 iOS                        | 通知权限前台策略。系统设置授权后再次注册由单元验证                                                         |
| N11                          | P1   | Android 截图包                        | 注册服务器检索和清空筛选，包含在 N02                                                                       |
| N12                          | P1   | Web、Android 和 iOS                   | 网页或合成 API 注册，原生创建 Bot，分别关闭画面自动交还及手动交还，完整模式回到 Web 核对消息和数据库       |
| N13.classic、N13.walkthrough | P1   | Chrome、API 和 PostgreSQL             | 经典问卷与分步问卷，隔离试用前后状态对照                                                                   |
| N13.ios                      | P1   | iOS 目录版、API 和 PostgreSQL         | 引导、付费页、模拟结账、重启、无模型拒绝、未发送消息清理                                                   |
| D02                          | P0   | 隔离 Docker 拓扑                      | 立即执行和 Worker 暂停恢复，核对原任务处理代次                                                             |
| G01.V                        | P0   | Chrome、Electron、Expo 与 Postgres    | 在同一私聊核对普通部署、兼容试点、缺失 Worker 能力。未授权来源不能创建目标，需核对真实界面和服务端许可回执 |
| D02.F                        | P0   | Docker 测试拓扑                       | 迁移失败时拒绝启动 API，移除故障后重跑接管                                                                 |
| X01.F                        | P0   | 两个应用窗口、手机、API 和 PostgreSQL | 重复提交必须被呈现和存储断言发现                                                                           |
| P01.F                        | P0   | 共享计费测试                          | 错判付款要触发指定断言                                                                                     |
| G01.F                        | P0   | 独立 PostgreSQL 实验                  | 到期和并发响应，五轮正反对照                                                                               |
| G01.W                        | P0   | Worker 和 PostgreSQL                  | 真实锁竞争下的回执与清理提交顺序，单独连接和连接池各三次正反对照                                           |
| G01.L                        | P1   | Always-on 实验环境                    | 事件、交接、并行、恢复、隔离、审批、投递、预算、产品命令、数据库重启及回归                                 |

## 已实现的联动用例

下表描述自动化的目标和各端分工。实测状态以 [互通验收记录](INTEROP-REPORT.md) 为准。X01.1 至 X01.10 是离线脚本模型的一条联动测试。机器回执可接受仅一个原生平台。四端发布验收必须在同一轮包含 Web、Electron、Android、iOS，并标记首个失败及被阻断步骤。X01.F 在 X01.4 后、X01.5 的重启前快照处预期失败。

| 编号   | 风险 | Chrome               | Electron             | Android 和 iOS         | 接口与数据层                           |
| ------ | ---- | -------------------- | -------------------- | ---------------------- | -------------------------------------- |
| X01.1  | P0   | 表单注册             | 密码登录、原生桥接   | 选定隔离服务、密码登录 | 同一用户独立会话，桌面设备连接         |
| X01.2  | P0   | 创建 Bot             | 在线发现并打开       | 收件箱发现并打开       | Bot、对话 ID 与账号对应                |
| X01.3  | P0   | 发送、接收           | 接收                 | 读 Web 消息、各自回发  | 各端标记唯一，模型回复，顺序和作者正确 |
| X01.4  | P1   | 离线和恢复           | 改 Bot 名、发消息    | 新名称和桌面回执       | 断线期间写入，重连补读                 |
| X01.5  | P0   | 刷新页面             | 退出进程重启         | 关闭应用重启           | 历史记录与消息 ID、序号、作者一致      |
| X01.6  | P0   | 接受共享空间邀请     | 打开共享会话         | 通过原生链接打开       | 成员可读所有者消息                     |
| X01.7  | P0   | 失去共享权限         | 失去共享权限         | 同一原生链接失效       | 成员记录消失，个人空间与所有者仍可读   |
| X01.8  | P1   | 预览、下载、比对字节 | 发送合成文本文件     | 预览并切换前后台       | 仅一条附件记录和文件块，ID 和长度一致  |
| X01.9  | P0   | 确认删除本轮 Bot     | 在线回到 Chief       | 重启后收件箱无该 Bot   | Bot 及其会话删除                       |
| X01.10 | P0   | 退出、读取受保护会话 | 另一会话有效，再退出 | 各端独立退出           | 合成账号会话数逐端递减到零             |

## 路由与功能清单交叉核对

运行 `node scripts/feature-map/parity.mjs --json`。基线清单中有 13 组 88 个不同的功能标识。其中 84 项列出 Web 入口，80 项列出 Expo 入口，11 项说明移动端差异。同一功能可以有多条路由，也可以仅有设置面板。数字只统计索引项，不代表用例数或通过率。Electron 共享 Web 渲染，另有独立服务器配置、应用窗口、设备桥和本机服务。公开入口和个人服务器的验收分别记录。

| 功能组           | 清单项 | Web | Expo | 风险和主要检查                                                                               |
| ---------------- | -----: | --: | ---: | -------------------------------------------------------------------------------------------- |
| 登录、账户       |     10 |   8 |    8 | P0 会话与密钥，A01、A01.R、SEC05。移动端可以请求重置，密码设置在 Web。邀请奖励与接受邀请不同 |
| 收件箱与空间     |      7 |   7 |    6 | P0 空间隔离，O01、X01.6–7、SEC06。P1 搜索、未读、归档与分组。命令面板限桌面形态              |
| 聊天             |     18 |  18 |   17 | P0 发送、回复、历史，M01、M01.1、M01.R、X02。P1 审批、卡片、附件、取消和清理                 |
| Bot              |      9 |   9 |    9 | P0 新建、使用、删除，B01、X01.2/9、W13。P1 简介、指令、模型、知识和归档                      |
| 群组             |      3 |   3 |    3 | P0 空间权限与私聊隔离，SEC01。P1 提及和管理                                                  |
| 计算机           |      2 |   2 |    2 | P0 授权与隔离，SEC02。P1 控制、释放与状态                                                    |
| 例行任务         |      3 |   3 |    3 | P1 计划、运行、停止和恢复                                                                    |
| 页面及文件       |      4 |   4 |    4 | P0 数据与分享可见性，F01.R、SEC03。P1 打开、下载与编辑                                       |
| 语音、通话与会议 |      4 |   4 |    4 | P1 选择提供方、通话控制与路由，外部音频提供方未接入                                          |
| 应用与工具       |      7 |   7 |    7 | P0 授权，SEC04。P1 集成目录、MCP、技能、模板和导入                                           |
| 设置             |     10 |   9 |   10 | P0 账户与密钥，A01.R、SEC05。P1 偏好、模型、记忆和客户端同意                                 |
| 组织与计费       |      5 |   5 |    4 | P0 权限、账单与余额，O01、SEC06、P01、P01.R。管理后台只有 Web 入口                           |
| 原生与平台       |      6 |   5 |    3 | P1 通知、链接与更新。移动端依赖商店更新，公开内容和键盘快捷键有平台限制                      |

首次输出 20 条差异。5 个 overlay 的误报已通过修正扫描器解决，见缺陷报告。其余 15 个位置由已注册的路由和面板补充到本次验收表。应用存在入口不能证明其在当前空间已开通。未更改实验性客户端 Exact 的功能状态。

| 补录位置                                                                           | 风险 | 执行依据和范围                                                             |
| ---------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------- |
| Web `/app/mail`、Expo `mail/index`                                                 | P1   | Mail 17 项与移动回复 1 项单元测试。未向外发信                              |
| Web `/app/calendar`、Expo `calendar/index`                                         | P1   | Calendar 9 项，原生日历窗口 3 项和草稿 5 项。未同步真实日历                |
| Web `/app/collections`、`/app/collections/:collectionId`、Expo `collections/index` | P1   | Collections 11 项，移动记录草稿 8 项。没有将详情页逐一计作真实客户端通过   |
| Web `/goals/:goalId`                                                               | P0   | G01。组件、API 试点门控与持久化单列。普通空间不开启试点                    |
| Web `settings:live`、`panel:side-chat`、`panel:helper`                             | P1   | PointAskSettings 3 项、use-side-chats 1 项。助手详情面板已定位，未单独验收 |
| Expo `(settings)/organization/activity`、`(settings)/organization/integrations`    | P0   | O01 验证角色和撤权。未将账户权限测试等同于这两个页面逐项通过               |
| Expo `(settings)/feedback/index`、`new-section`                                    | P2   | 反馈及收件箱分区页面已定位。没有向外提交反馈，分区创建无单独原生通过证据   |

补录项的组件结果来自前端报告中文件级记录，已包含在前端组。API 级别的角色拒绝只证明该接口的行为。

## P0 发布证据索引

编号在 [TEST-CASES.md](TEST-CASES.md) 定义。表中“已有”指源码已实现相应检查，“待补”指关联断言或执行入口还有缺口。记录每轮的提交及工作树状态、构建、平台、用例编号、夹具标记、阶段与退出码、断言工件、跳过原因和清理结果。Playwright 调用的 Maestro 是父旅程的子工件。反向实验只有在预定阶段命中指定断言，并有同配置的干净对照时才计为检出。

| 用例                         | 已有入口（仓库相对路径）                                                                                                                                                                                                                                                                                                                               | 有效断言与待补边界                                                                                                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01.V | `apps/web/e2e/interop/check-relay-control.mjs` 和 `verify-sessions.mjs` | 在改密回执副本逐项破坏七个条件，再核实恢复。该项验证检测能力，不能代替真实客户端执行。 |
| A01、A01.R                   | `apps/web/e2e/account/auth-lifecycle.spec.ts`、`apps/api/src/auth/user-device-sessions.postgres.test.ts`、`apps/web/e2e/interop/session-journey.mjs`                                                                                                                                                                                                   | `packages/testkit/src/product/authorization.test.ts` 校验四个旧会话失效。补充使用表单注册和设置改密、前后两次登录并核对原线程的客户端回执。`verify-sessions.mjs` 检查会话数、客户端和持久化结果。                                                                   |
| B01                          | `apps/web/e2e/bots/bot-crud.spec.ts`；`apps/web/e2e/interop/cloud.interop.ts`；`apps/web/e2e/interop/lifecycle.ts`                                                                                                                                                                                                                                     | 简介和 CRUD 由 Web 检查。X01 中 Web 创建及删除，Electron 改名，移动端观察。各移动端独立写入和删除待实测。                                                                                                                                                           |
| M01、M01.1、M01.R            | `packages/testkit/src/product/journeys.test.ts`；`apps/web/e2e/interop/receipts.ts`                                                                                                                                                                                                                                                                    | 同 nonce 重放与副作用、离线脚本回复与历史已有。Web 在 `apps/web/e2e/chat/composer-send-failure.spec.ts` 经真实服务提交后丢失首次回执，再刷新重发，CI 核对原编号与持久记录。独立的 verify-retries.mjs 交叉核对四端丢回执后的数据库和界面。真实推理由 X02 单列。      |
| O01、SEC06 | `apps/api/src/spaces/organization-members.postgres.test.ts`、`apps/web/e2e/spaces/organization-members.spec.ts`、`packages/testkit/src/product/authorization.test.ts`、`apps/web/e2e/interop/verify-roles.mjs` | 四端同时查看活动日志，管理员降为普通成员，移除他人事件，重新授权后再查看。手机集成页第二次降级，最后移出组织并回读个人空间。 |
| F01、F01.R、SEC03            | `packages/testkit/src/product/attachments.test.ts`；`apps/api/src/content/artifact-routes.test.ts`；`apps/api/src/content/artifacts.postgres.test.ts`；`apps/web/e2e/interop/lifecycle.ts`                                                                                                                                                             | 现有文件路由权限、个人附件字节与预览。`product/authorization.test.ts` 验证共享附件撤权。`product/attachments.test.ts` 由分享链接切到指定访客再改私有，核对正文、页内图片及授权行。原生已开预览另验。                                                                |
| SEC01                        | `packages/contracts/src/spaces/groups.ts`、`packages/testkit/src/product/private-bot-groups.postgres.test.ts`、`apps/mobile/e2e/ios-screenshots/flows/thread.yaml`                                                                                                                                                                                     | 群的成员列表由 Bot 构成。群对整个空间的用户可见。私聊与群聊的记忆隔离有生产执行入口，客户端群聊撤权需独立回读。                                                                                                                                                     |
| SEC02                        | `packages/testkit/src/product/authorization.test.ts`；`apps/api/src/auth/user-device-sessions.postgres.test.ts`                                                                                                                                                                                                                                        | 授权套件通过 HTTP 对照撤权前后的列表、假电脑写入和所有者操作。`apps/api/src/computers/member-computers.postgres.test.ts` 另验成员电脑清理。已打开的原生通道另验。                                                                                                   |
| SEC04                        | `packages/testkit/src/product/authorization.test.ts`、`packages/testkit/src/product/journeys.test.ts`                                                                                                                                                                                                                                                  | 授权套件经真实审批入口检查成员移除、旧批准拒绝、运行取消、接收器零写入及所有者单次批准。原生旧卡片消失待补。                                                                                                                                                        |
| SEC05                        | `packages/testkit/src/product/authorization.test.ts`；`apps/mobile/e2e/ios-screenshots/flows/vault.yaml`                                                                                                                                                                                                                                               | 已有跨账户资源隔离、私有审批规则、兼容头部不出 DTO 与保管库界面。`packages/testkit/src/product/bot-secrets.test.ts` 使用离线接收器核对 Bot 失去授权后无法继续调用。                                                                                                 |
| P01、P01.R | `apps/web/e2e/account/billing-paywall.spec.ts`、`apps/web/e2e/account/desktop-checkout.spec.ts`、`apps/web/e2e/interop/checkout*.mjs`、`apps/mobile/e2e/ios-screenshots/flows/billing.yaml` | 包含桌面发起、T3 无会话回调、系统协议恢复、实际账本及重启回读。浏览器和虚拟桌面之间传递实际链接。商店与真实付款不执行。 |
| P01.1、P01.F                 | `apps/api/src/billing/billing-checkout.postgres.test.ts`；`apps/api/src/billing/billing-webhook.test.ts`；`packages/db/src/billing/model-credits.postgres.test.ts`；`packages/db/src/billing/model-credit-cap.postgres.test.ts`；`packages/db/src/billing/model-credit-grant.postgres.test.ts`；`docs/testing/cross-platform/check-billing-control.sh` | 结账、事件处理与账本各层已有，争议扣留及旧读防回补由数据库套件检查。故障只检查激活误当付款；跨 HTTP 的同账本对照待补 P01.R。                                                                                                                                        |
| X01、X01.1–5、X01.F          | `apps/web/e2e/interop/cloud.interop.ts`；`apps/web/e2e/interop/receipts.ts`；`apps/mobile/.maestro/interop/exchange.yaml`、`restore.yaml`（同目录）；`docs/testing/cross-platform/verify-interop.mjs`                                                                                                                                                  | 后段绑定独立会话和桌面桥，Web/Electron/API/SQL 比对历史 ID；移动端按阶段核对文本和位置。Chrome 复网带聚焦，仅能归因于合并的恢复路径。单独断网的订阅与恢复见 X01.R。故障必须命中重启前 SQL 的「Exactly one persisted user message and one reply per planned send」。 |
| X01.R、X01.L                 | `run-reconnect.sh`，`apps/web/e2e/interop/{network-gate,reconnect,relay-*,verify-relay}.mjs`，`apps/mobile/.maestro/interop/{offline,reconnect,renamed,before-remove,removed}.yaml`，`real-apksim.py`                                                                                                                                                  | 四端分别断开、未刷新补读、重启和改名，另验成员移除、附件落盘和前台删除。这里由产品注册接口建临时账号，保留初始会话供核对。                                                                                                                                          |
| X01.6–7                      | `apps/web/e2e/interop/access.ts`；`apps/mobile/.maestro/interop/authorized.yaml`、`revoked.yaml`（同目录）                                                                                                                                                                                                                                             | API 邀请接受与撤权、旧线程读拒绝、个人与所有者读成功、成员清零；原生读旧链接。原生邀请 UI、在途写入或订阅撤权、预览清除需要单独实测。                                                                                                                               |
| X01.8–10                     | `apps/web/e2e/interop/lifecycle.ts`；`apps/mobile/.maestro/interop/file.yaml`、`sign-out.yaml`（同目录）                                                                                                                                                                                                                                               | 个人附件含字节与正文核对；删除保留 Chief 并在移动冷启核验；退出有会话计数和两桌面渲染端的拒绝。移动在线删除与原生旧会话直接请求待实测。                                                                                                                             |
| G01、G01.0、G01.1、G01.V     | `apps/web/e2e/interop/receipts.ts`；`apps/api/src/goals/trial-bootstrap.postgres.test.ts`；`apps/web/e2e/interop/goal-trial.mjs`；`apps/mobile/.maestro/goal-trial.yaml`                                                                                                                                                                               | 普通空间 bootstrap 关闭，兼容性组合和试点许可检查分别归档。空许可和零目标只支持无授权场景。                                                                                                                                                                         |
| G01.2、G01.F、G01.W          | `packages/testkit/src/goals/answer-crash.postgres.test.ts`；`packages/testkit/src/goals/timed-recovery.postgres.test.ts`；`docs/super-agent/always-on/lab/clock-control.mjs`；`docs/testing/always-on/check-completion.mjs`                                                                                                                            | 崩溃恢复、截止时间跨锁、提交前后清理分别归档；发布接管回执须绑定生产入口、旧代拒绝、原任务及一次效果，D02 的通用聊天交接另计。                                                                                                                                      |
| D01、D02、D02.F              | `packages/testkit/src/infra/compose.backup.test.ts`；`docs/testing/cross-platform/check-backup.sh`；`docs/testing/cross-platform/check-deployment.sh`；`docs/testing/cross-platform/check-migration-gate.sh`                                                                                                                                           | 模式与损坏导入回滚、API 停止窗口内 Worker 接管、迁移退出 29 且 API 未启动。合成消息、文件与账本的应用角色恢复待补 D01 数据对照。                                                                                                                                    |
| W13、N07                     | `apps/web/e2e/golden.spec.ts`；`apps/mobile/.maestro/organizations.yaml`                                                                                                                                                                                                                                                                               | Web 宽窄布局、停止控件及中断查询恢复；绑定当前线程和运行编号，核对停止后查询的取消终态。Android 原生组织新增、筛选与删除；数据库数量及 iOS 实测另计。                                                                                                               |
| N09.auth、N09.thread         | `apps/mobile/e2e/ios-screenshots/flows/auth.yaml`；`docs/testing/cross-platform/verify-ios-auth.mjs`；`apps/mobile/e2e/ios-screenshots/flows/thread.yaml`                                                                                                                                                                                              | 认证错误界面及指定窗口日志 401 上限；预置会话的菜单、多选计数和附件正文。消息生产和群聊隔离分别归 M01、SEC01。                                                                                                                                                      |
| X02.0–5、X02.C、X02.D、X02.F | `docs/testing/cross-platform/run-real-model.sh`、`real-apksim.py`、`apps/mobile/.maestro/interop/real-model.yaml`、`apps/web/e2e/interop/` 下的 `real-model.mjs`、`real-client.mjs`、`verify-real-clients.mjs`、`check-real-history.mjs`、`verify-real-duplicate.mjs`                                                                                  | 本地真实模型、四方独立登录、顺序发信、重启后读回。分别做回执变体与真实额外提交。标准 Android Maestro 和 APKsim 分开验收。                                                                                                                                           |

PR 的普通 Playwright、nightly、截图工作流和互通入口分别归档。每次记录实际选中的 job、套件与原生平台；互通依赖 `E2E_INTEROP`，构建与截图产物只能证明相应构建和截图场景。发布文档只保留合成标记和脱敏工件索引。
