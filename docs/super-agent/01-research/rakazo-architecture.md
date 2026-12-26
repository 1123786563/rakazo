# Rakazo 的应用、依赖和事务边界

统一助手可以沿用现有聊天入口。客户端提交带收据的意图，API 在 PostgreSQL 中落单，持有工作的进程直接启动 Run。长期目标需要另接在研的批次和授权协议。最容易误接的两处是成员私聊的可见范围和 `run.continue` 的提交时机。

本次按上海时间 2026-12-25 的磁盘复核。[首轮说明](../baseline.md)引用 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`，本次基准为 `884741e882d84edc8deecb49c66a3de045816034`。两个提交在 `apps`、`packages`、`infra`、根清单、工作区、锁文件及 Turbo 配置上无差异。ADR-021 复核时使用提交 `1c4d81f95db2c92e5f5f59e557d1828a6ede8afd`。相对原基准，仅有既有 CLI 文件 `apps/api/src/cli/bot-email-policy.ts` 调整导入路径和时机。重建器严格核对这一个差异和当前产品目录与复核提交的一致性。两提交之间 `scripts/checks` 有差异。图索引冻结后，以下定位均直接核过磁盘。[输入指纹](evidence/inputs.tsv)区分基准 Git 对象和实际文件 SHA-256。首轮总览、[原调用链](rakazo-codebase.md)、[任务源](../09-tasks/tasks.json)及交付、答复记录有未提交内容。不能仅检出基准复现这部分。

统一编排复核以 `1d0e1e05cf` 为本轮起点。[原研究后更新的 33 个路径](evidence/research-delta.tsv)列出前后 Git 对象。四个 Pi 依赖在本轮工作区均锁定为 1.11.0，内部包之间的依赖关系未变。原始试验仍按各自运行时的依赖版本解释。旧排期输入通过归档对象复核。

## 全工作区清单与依赖图

[工作区选择器](../../../pnpm-workspace.yaml#L1)匹配 8 个应用、14 个共享包及 3 个基础设施项目，另计根项目。以 `pnpm -r list --depth -1 --json` 列举项目，再逐个读取其 `package.json`。按声明包、字段、目标名计一次，共 491 条直接声明。以目标名匹配本工作区，得到 90 条 `dependencies`、9 条 `devDependencies`，内部 `peerDependencies` 和 `optionalDependencies` 均为零。内部图含开发依赖也无环。392 条外部声明包含不同包对同一名称的多次依赖。未展开[锁文件](../../../pnpm-lock.yaml)的传递安装树。

![工作区直接依赖，实心圆表示常规声明，空心方块表示开发声明](evidence/workspace.svg)

[26 份清单及版本和指纹](evidence/workspace.tsv) · [491 条逐边记录及原版本约束](evidence/dependencies.tsv) · [完整 Mermaid 图源](evidence/workspace.mmd) · [重建器](evidence/collect.py)

下表是同一张有向图的邻接表。每行从声明者指向右侧，略去 `@rakazo/` 前缀。清单边不能证明模块进入某个客户端 bundle。例如桌面打包脚本先建 Web，桌面清单却没有声明对 Web 的依赖。`web` 列出的 `db` 和 `adapters` 也不代表浏览器持有数据库连接。

| 声明者                                                                       | dependencies 中的工作区目标                                                            | devDependencies 中的工作区目标                | 主要职责                   |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------- |
| [api](../../../apps/api/package.json)                                        | adapter-kit、adapters、auth、contracts、core、db、logging、memory、page-kit、ui-tokens | 无                                            | HTTP 入口和服务装配        |
| [cli](../../../apps/cli/package.json)                                        | contracts、core                                                                        | 无                                            | 命令行调用                 |
| [desktop](../../../apps/desktop/package.json)                                | 无                                                                                     | adapters、contracts、core、logging、ui-tokens | Electron 宿主和系统能力    |
| [exact](../../../apps/exact/package.json)                                    | contracts、core、i18n、logging、ui-tokens                                              | 无                                            | 实验客户端                 |
| [mobile](../../../apps/mobile/package.json)                                  | chat-ui、contracts、core、i18n、logging、ui-tokens                                     | 无                                            | Expo 原生客户端            |
| [web](../../../apps/web/package.json)                                        | adapters、chat-ui、contracts、core、db、i18n、logging、page-kit、ui-tokens、ui-web     | api                                           | 日常工作界面               |
| [worker](../../../apps/worker/package.json)                                  | adapter-kit、adapters、auth、contracts、core、db、logging、memory                      | 无                                            | 后台执行与故障恢复         |
| [www](../../../apps/www/package.json)                                        | contracts、core、ui-web                                                                | 无                                            | 产品站和文档               |
| [protected-browser](../../../infra/sandboxes/protected-browser/package.json) | 无                                                                                     | 无                                            | 隔离浏览器运行依赖         |
| [sandbox-supervisor](../../../infra/sandboxes/supervisor/package.json)       | core、logging                                                                          | 无                                            | 沙箱管理服务               |
| [updater](../../../infra/updater/package.json)                               | contracts、core、logging                                                               | 无                                            | 自托管更新服务             |
| [rakazo](../../../package.json)                                              | 无                                                                                     | 无                                            | 根脚本与工具链             |
| [adapter-kit](../../../packages/adapter-kit/package.json)                    | contracts                                                                              | 无                                            | 服务端适配接口             |
| [adapters](../../../packages/adapters/package.json)                          | adapter-kit、contracts、core、db、logging、page-kit                                    | 无                                            | 执行器、模型、工具和提供方 |
| [auth](../../../packages/auth/package.json)                                  | adapter-kit、contracts、core、db、logging、ui-tokens                                   | 无                                            | 认证和会话                 |
| [chat-ui](../../../packages/chat-ui/package.json)                            | contracts、core、logging、ui-tokens、ui-web                                            | 无                                            | 共享聊天呈现               |
| [contracts](../../../packages/contracts/package.json)                        | 无                                                                                     | 无                                            | 数据与 RPC 契约            |
| [core](../../../packages/core/package.json)                                  | contracts、ui-tokens                                                                   | 无                                            | 领域规则和产品目录         |
| [db](../../../packages/db/package.json)                                      | adapter-kit、contracts、core、logging                                                  | 无                                            | 持久化、事务与租户过滤     |
| [i18n](../../../packages/i18n/package.json)                                  | contracts、core                                                                        | 无                                            | 多语言资源                 |
| [logging](../../../packages/logging/package.json)                            | 无                                                                                     | 无                                            | 日志                       |
| [memory](../../../packages/memory/package.json)                              | adapter-kit、db                                                                        | core                                          | 记忆索引和检索             |
| [page-kit](../../../packages/page-kit/package.json)                          | contracts、core、ui-tokens                                                             | 无                                            | 应用页协议与工具           |
| [testkit](../../../packages/testkit/package.json)                            | adapter-kit、adapters、contracts、core、db、logging、page-kit                          | api、sandbox-supervisor                       | 测试夹具和评测             |
| [ui-tokens](../../../packages/ui-tokens/package.json)                        | 无                                                                                     | 无                                            | 共享设计变量               |
| [ui-web](../../../packages/ui-web/package.json)                              | contracts、core、ui-tokens                                                             | 无                                            | Web 组件                   |

`apps/chrome` 是第九个应用目录。它由 [Manifest V3](../../../apps/chrome/manifest.json#L15)加载 `worker.js`，通过 [browser-sync](../../../apps/chrome/worker.js#L115)交换浏览器同步状态，没有工作区清单。它不增加第九个 pnpm 应用，也不等同于电脑提供方。

## 八个应用怎样运行

下表的命令来自每行的清单，在对应目录执行。它们说明启动与发布路径，本次没有启动产品、迁移数据库、签名或部署。

| 应用                                              | 启动和构建入口                                                                                                                                     | 通信与信任边界                                                                                                                                                                                                          | 部署落点                                                                                                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [api](../../../apps/api/package.json)             | `pnpm dev` 监看 [index.ts](../../../apps/api/src/index.ts#L24)，`pnpm build` 后 `pnpm start` 运行 `dist/index.js`                                  | [createApp](../../../apps/api/src/app.ts#L193) 装配 Hono、[路由](../../../apps/api/src/app.ts#L750)和 [RPCHandler](../../../apps/api/src/http/rpc-route.ts#L47)。HTTP、订阅与升级请求在服务端处理。入口另可建入站监听器 | [迁移](../../../infra/compose/docker-compose.prod.yml#L550)后以 [API 服务](../../../infra/compose/docker-compose.prod.yml#L579)运行。与 Worker 共用持久状态                         |
| [worker](../../../apps/worker/package.json)       | `pnpm dev` 监看 [index.ts](../../../apps/worker/src/index.ts#L115)，`pnpm build` 后 `pnpm start`                                                   | [RunStarter](../../../apps/worker/src/index.ts#L150) 与 [RunWorkerHost 和 Graphile](../../../apps/worker/src/index.ts#L275)处理运行和后台作业。通过 PostgreSQL、实时信号与服务端协调，客户端不直接调用                  | [单独进程及健康检查](../../../infra/compose/docker-compose.prod.yml#L714)，[启动后](../../../apps/worker/src/index.ts#L392)开恢复扫描                                               |
| [web](../../../apps/web/package.json)             | `pnpm dev` 启 Vite，[index.html](../../../apps/web/index.html#L32)加载 [React 根](../../../apps/web/src/main.tsx#L69)。`pnpm build` 先提取语言模板 | [RPCLink](../../../apps/web/src/lib/query/rpc.ts#L86)使用同源 `/rpc`，[apiProxy](../../../apps/web/server/api-proxy.ts#L48)将应用请求交给 API                                                                           | [生产 Compose](../../../infra/compose/docker-compose.prod.yml#L767)用 Vite preview 提供构建物，保留旧散列资源。[Caddy](../../../infra/compose/docker-compose.prod.yml#L923)负责入口 |
| [desktop](../../../apps/desktop/package.json#L12) | `pnpm dev` 先构建再启动 Electron，[launch](../../../apps/desktop/src/main/launch.ts#L16)区分页应用与主程序                                         | [应用窗口](../../../apps/desktop/src/main/windows/app-window.ts#L856)加载服务地址，沿用 Web 的 RPC。[preload](../../../apps/desktop/src/preload/preload.cjs#L42)只把声明的方法交给网页                                  | `pnpm release` 的清单先构建 Web 和主进程，再交给 electron-builder，配置禁止自动发布。关闭窗口不构成停止命令                                                                         |
| [mobile](../../../apps/mobile/package.json)       | `pnpm start` 运行 Expo，[index.ts](../../../apps/mobile/index.ts#L11)进入 Expo Router，`pnpm ios` 和 `pnpm android` 为本地原生运行脚本             | [请求](../../../apps/mobile/lib/api/api.ts#L734)使用所选服务器，另有[线程订阅](../../../apps/mobile/lib/api/api-live.ts#L47)。原生导航、通知权限和文件交互在客户端                                                      | [EAS 配置](../../../apps/mobile/eas.json)和[原生应用配置](../../../apps/mobile/app.config.ts)决定构建。服务端更新不等于手机版本升级                                                 |
| [cli](../../../apps/cli/package.json)             | `pnpm build` 把 [main.ts](../../../apps/cli/src/main.ts#L85)打包成 `dist/rakazo.js`，命令名 `rakazo`                                               | [createClient](../../../apps/cli/src/client.ts#L26)用已配置密钥访问 `/api/v1`，支持聊天流和任务命令。它有自己的 [waitFor 路径](../../../apps/cli/src/main.ts#L116)                                                      | [打包脚本](../../../apps/cli/scripts/package-bundle.mjs)生成可分发命令，独立于常驻 Worker。没有由此推导出目标 API                                                                   |
| [exact](../../../apps/exact/package.json#L6)      | `pnpm build:web` 由 Bun 调 `exact.mjs web-build`，`pnpm start` 提供 `dist`                                                                         | [client](../../../apps/exact/logic/api/client.ts#L146)向所选服务 POST `/rpc/<path>`，使用 JSON 信封。另有[流式入口](../../../apps/exact/logic/api/client.ts#L259)                                                       | [Alpha 客户端](../../../apps/exact/README.md#L3)保留自己的运行环境。本轮只盘点，没有把它纳入三端交付                                                                                |
| [www](../../../apps/www/package.json)             | `pnpm dev` 运行 Astro。`pnpm build` 生成站点并交给 Pagefind                                                                                        | [静态输出](../../../apps/www/astro.config.mjs#L17)、[站点 API](../../../apps/www/api)和[中间件](../../../apps/www/middleware.ts)处理公开站请求，不持有会话执行权                                                        | [Vercel 路由](../../../apps/www/vercel.json)与站点构建物独立部署，应用 Web 另有服务                                                                                                 |

## 运行拓扑

实线表示当前源码中的主路径。虚线为可选能力或恢复路径。客户端与服务端之间的订阅和任务执行分开，断开前者不会自行撤销后者。

```mermaid
flowchart LR
  D[Electron 窗口] --> W[Web]
  W -->|同源 RPC| A[API]
  M[Expo] -->|RPC 与订阅| A
  X[Exact alpha] -->|RPC| A
  C[CLI] -->|HTTP API v1| A
  A -->|消息和收据| P[(PostgreSQL)]
  A -->|本进程启动| R[共享 RunExecutor]
  J[Worker] -->|认领和恢复| P
  P -. 后备作业 .-> J
  J --> R
  R -->|租约和事件| P
  R --> T[Pi 与工具门禁]
  T -. 已配置 .-> I[模型和外部能力]
  T --> F[文件存储]
  P -->|变更与有序事件| A
  A -->|授权重读| W
  A -->|授权重读| M
```

[本机 Compose](../../../infra/compose/docker-compose.yml#L422)还列出 PostgreSQL、supervisor、数据初始化、迁移和可选入口。[拆分部署](../../self-host-split.md)与 [Kubernetes](../../self-host-kubernetes.md)需要把数据库、文件和后台资源从单机假设中分开。`updater` 与 `protected-browser` 的清单存在不代表每种部署都启用了它们。此图没有测吞吐、跨区域复制、真机推送或停机恢复时间。

## 一次发送的事务和返回值

以下追踪有新 `clientNonce` 的单 Bot 文本。没有待答问题、可接收插话的活跃运行或附件拒绝。不同分支详见[功能清单](rakazo-feature-inventory.md)。

1. **定位主体和线程。** [useComposerActions](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L90)的[发送分支](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L782)经 [threads.send](../../../apps/api/src/routes/threads.ts#L405)调用 [sendAsUser](../../../apps/api/src/threads/thread-send.ts#L33)。[RPC 会话](../../../apps/api/src/http/rpc-route.ts#L73)提供 actor，[signedIn](../../../apps/api/src/routes/context.ts#L703)检查身份与空间状态。[resolveThreadTarget](../../../apps/api/src/threads/thread-target.ts#L199)分别加载 Bot 或群。支线对话还要求原线程、同一空间和 `memberUserId` 匹配。发件内容不能指定操作者。
2. **查询收据。** [replayExistingSend](../../../apps/api/src/threads/send-receipt.ts#L33)用 `threadId + clientNonce` 查 Message、关联运行及创建事件。没有 nonce 时跳过这条去重路径。有 nonce 时，[sendRunClientNonce](../../../apps/api/src/threads/send-receipt.ts#L8)以消息 ID 派生运行键，群发另带 Bot ID。[消息唯一约束](../../../packages/db/prisma/schema.prisma#L1702)和[运行唯一约束](../../../packages/db/prisma/schema.prisma#L1853)各自生效。并发创建失败会[再查赢家](../../../apps/api/src/threads/thread-dispatch.ts#L954)，查不到才抛出原错。
3. **在同一发送事务内写入。** [sendThreadMessage](../../../apps/api/src/threads/thread-dispatch.ts#L204)的[事务](../../../apps/api/src/threads/thread-dispatch.ts#L268)先保护空间，再按分支锁定成员和线程。确认收件人、回复目标和材料后，经 [createThreadMessageInTransaction](../../../packages/db/src/threads/messages.ts#L399)写消息。新执行分支建 [Task 与 Run](../../../apps/api/src/threads/thread-dispatch.ts#L603)，以 `sourceMessageId` 回指原消息。[appendEventInTransaction](../../../packages/db/src/threads/events.ts#L1001)将可见变化和事件序号一并持久化。只通知人、回答待答问题、转为 [SteeringMessage](../../../apps/api/src/threads/thread-dispatch.ts#L571)等分支不会一律新建 Run。
4. **提交后启动。** [notify 与 wake](../../../apps/api/src/threads/thread-dispatch.ts#L977)一起发出。[enqueueRunsNeedingContinue](../../../apps/api/src/threads/send-receipt.ts#L17)仅推进 `queued` 和 `waiting_takeover`。生产装配中 [RunJobPublisher.enqueue](../../../packages/adapters/src/runs/wakeups/run-wakeup.ts#L202)拦截 `run.continue`，更新 `Run.wakeAt` 并调用本进程 [RunStarter](../../../packages/adapters/src/runs/wakeups/run-wakeup.ts#L86)。[RunWorkerHost](../../../packages/adapters/src/runs/wakeups/run-wakeup.ts#L264)处理遗失唤醒等恢复。普通后台作业另交 Graphile。[GraphileJobPublisher.enqueueIn](../../../packages/adapters/src/runs/wakeups/wakeup.ts#L135)明确拒绝事务内的 `run.continue`。未来计划的事务后备使用独立的有键工作，不能把此命令直接搬进发送事务。
5. **持租约执行。** [execute](../../../packages/adapters/src/runs/executor/executor.ts#L101)先查是否可继续，再由 [claimRunAttempt](../../../packages/adapters/src/runs/lifecycle/run-attempt.ts#L138)认领。运行的 [leaseOwner、leaseFence、leaseExpiresAt](../../../packages/db/prisma/schema.prisma#L1817)标识本次执行权，[Attempt](../../../packages/db/prisma/schema.prisma#L1896)记录单次尝试。认领失败直接结束本次调度。组装好上下文才进入 [runModelTurn](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L59)，最后释放资源。按需取电脑租约，不能拿聊天权限替代电脑控制权。
6. **模型提出，服务器执行。** [modelTurnRequest](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L179)经运行时接口进入 [PiAgentRuntime.run](../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L138)。[工具回调](../../../packages/adapters/src/runs/turn/run-model-turn.ts#L452)交给 [applyTool](../../../packages/adapters/src/runs/tools/run-tools.ts#L157)和 [gateToolCall](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L149)。[效果键](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L554)优先沿用已批准的键，常规派生含 runId。需要问人时，[showApprovalCard](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L936)进入 [pauseRunForInput](../../../packages/db/src/threads/thread-ask.ts#L877) 的事务。另一请求通过 [answerRunInput](../../../packages/db/src/threads/thread-ask.ts#L622)事务答复。等待期间没有一个跨设备长事务。
7. **外部操作和本地写入分开判定。** [recordEffect](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L201)记录意图，[claimEffect](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L378)和 [completeEffect](../../../packages/adapters/src/runs/lifecycle/run-effects.ts#L402)在运行租约下管理效果。`ExternalEffect.idempotencyKey` [唯一](../../../packages/db/prisma/schema.prisma#L2110)。网络可能已受理却没有本地回执。此时先核对，下一个 Run 的新键不能证明上次未生效。上游跨运行 `actionId` 仍属[目标协议](../always-on/interfaces.md)。
8. **结束和重读。** [completeRun](../../../packages/adapters/src/runs/lifecycle/run-complete.ts#L128)处理回答、静默或未投递，[finishRunAttempt](../../../packages/adapters/src/runs/lifecycle/run-lifecycle.ts#L751)结束本次尝试。客户端通过 [eventsAfter 和 observeThreadChanges](../../../packages/db/src/threads/event-stream.ts#L60)补有序事件，Web [useThreadSync](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts#L73)与手机[前台刷新](../../../apps/mobile/lib/thread/thread-sync.ts#L162)各自恢复视图。已有 [notifications.subscribe](../../../apps/api/src/routes/account.ts#L534)的聊天提醒可含预览。拟新增的目标变更只送窄范围无正文信号，按权限重读目标修订。线程序号、目标修订和已读游标不能混用。

## 三个会改变接法的实证

| 问题                                 | 已保留的实际结果                                                                                                                                       | 仍需补验                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 两次发送和两个登录会话会产生几份结果 | [首轮产品入口](../07-experiments/product/delivery.json)的两次请求命中同一 Run。完成提醒缺 runId，第二会话按线程授权重读才对上 210 字节附件，异账号被拒 | 未复现物理设备、跨区域推送或所有消息种类。客户端应先重读再宣布可开                                      |
| 批准与拒绝同时到达                   | [首轮答复](../07-experiments/product/approval.json)里两次竞争各一个 200 和一个 409，拒绝先到写入 0 条，批准先到写入 1 条                               | 测试接收端与真实外部系统分开验收。审批版本不能取代实时授权                                              |
| 生成文件代表成功吗                   | [Mira 原件](mira/AXLAB27.md.txt)能打开，第二个日期差算错。[首轮模型对照](../07-experiments/product/README.md)还出现了明确禁止保存却返回 SAVE 的样本    | 工具授权、文件字节、事实校验和通知投递各自留证。计划和证据表暂见[目标设计](../06-contracts/database.md) |

## 复现与边界

从仓库根执行。Node 26.15.1、pnpm 12.18.0、Python 3.14.10、tsx 4.23.16，依赖使用已安装的工作区。生成器默认只比对，`--emit` 要求新的输出目录。以两次独立枚举的产物逐字节相同、输入指纹匹配、内部目标全部解析且图无环为通过条件。本轮两次一致。检出状态改变时请看差异，不要更新旧证据来掩盖变化。

```sh
set -eu
e=docs/super-agent/01-research/evidence
mkdir -p .tmp/sa-audit/phase2/research
work=$(mktemp -d .tmp/sa-audit/phase2/research/rebuild.XXXXXXXX)
python3 -B "$e/collect.py"
python3 -B "$e/collect.py" --emit "$work/a"
python3 -B "$e/collect.py" --emit "$work/b"
diff -ru "$work/a" "$work/b"
git diff --stat 16b0fdafb452cc99d1d1a88a6212f21c837873c0 884741e882d84edc8deecb49c66a3de045816034 -- apps packages infra package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json scripts/checks
```

[15 组行为输入与结果](rakazo-feature-inventory.md)和[逐项工时](rakazo-reuse-matrix.md)另列。这里验证的是声明、直接函数和已有记录。没有以静态源码代替生产环境实测。

### 一次离线复查七份报告

[verify.py](evidence/verify.py)读取这七份报告，重算依赖图和工时，核对表内编号、首轮对应行、相对链接和行号，复跑[路由和权限探针](evidence/routing.mjs)及 Mira 原件验算。它还对比[双会话附件](../07-experiments/product/delivery.json)与[留存文件](../07-experiments/live/report.md)的字节、[两次答复竞争](../07-experiments/product/approval.json)、公开路径的两份脱敏记录和[单测摘要](evidence/unit-results.tsv)。这部分是历史记录复核。重新执行六个测试文件见[功能清单](rakazo-feature-inventory.md)，重新联网见[匿名入口验证](mira-web.md)。

```sh
export PATH=/opt/homebrew/bin:$PATH
python3 -B docs/super-agent/01-research/evidence/verify.py
```

[功能矩阵](feature-comparison.md)列出三端差异。[桌面](mira-desktop.md)保留实测错误，[移动端](mira-mobile.md)区分商店身份和设备行为。这里用生成器保证每条声明可重算，用独立输入复核权限、结果和失败，交付优先级按用户能否安全取回正确成果排列。
