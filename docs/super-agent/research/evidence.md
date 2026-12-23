# 调研记录与复用清单

基线 Rakazo 7e57098ed0。下述路径以仓库根为准。A 为本机操作或执行，B 为源码或官方资料，C 为设计推断。Mira 的内部服务实现未知。私有窗口包含账户、文件和历史内容，故仅记录脱敏控件树，不保存截图。

## Mira 三端证据

- A，桌面 macOS 0.0.915。Mira → 本机 → 会话。可访问性树中导航节点 13–21 为消息、会话、资料库、成员、事项、工作区、自动化、更多。分隔条可调宽。节点 25–51 有全部会话筛选、新会话、收起、搜索会话和工作区、最近、按目录分组、折叠、添加工作区。目录下有新建会话、Worktrees、工作区操作，能看到分支对话、嵌套子会话、归档、目录不存在和无会话状态。未点击任何历史任务。
- A，正文可展开过程、按轮次跳转，限流状态提供重试及恢复后自动继续。输入区有附件、模型、推理强度、发送与上下文占用。右侧预览有标签、返回、前进、刷新和地址栏，另有浏览器、Git、文件入口。只证明控件与可见状态，未验证后台恢复结果。
- A，[Web 入口](https://mira.pro/spaces) 实际重定向登录，未持有可用的登录态。B，[官方三端说明](https://mira.pro/docs/surfaces) 将浏览器入口限定于协作空间，按设备显示桌面或手机界面。手机同账户可读会话、发送、回应问题与权限、接收通知，文件仍在执行电脑。不要据此推导手机本机运行 Agent。
- A，已启动的 iOS 模拟器应用列表未找到 Mira，Android SDK 默认路径无 adb。B，[快速上手](https://mira.pro/docs/quickstart) 描述初始建议可以直接发送或只填入编辑器，交付可落到事项、资料库、自动化、会话。移动端参考另有 OpenBot 5e8202786 的 apps/mobile/docs/MIRA_899.md，记录 Chats、Sessions、Items、Members、More 与可编辑底栏；这是旧版本的第三方实现，不能代替 Mira 真机。
- B，OpenBot 同一版本的 apps/server/src/workspaces/bot-run-ag-ui.ts 使用 EventEncoder，apps/web/src/features/channels/ui/chat-transcript.tsx 等使用 assistant-ui。可参考问题映射与测试夹具边界。未复制源码、资产或私有数据。

| 功能         | Web        | Desktop      | Mobile         | Rakazo 基础           | 目标与优先级                        |
| ------------ | ---------- | ------------ | -------------- | --------------------- | ----------------------------------- |
| 单入口交办   | B 协作空间 | A 会话输入   | B 发送         | Bot、Thread           | P0 默认一位助手，快速问答沿旧路径   |
| 任务进度     | 未核验详情 | A 事项与过程 | B 会话与通知   | Task、Run、Ticket     | P0 事项指向根任务，执行进度单独投影 |
| 本地工作区   | B 远程空间 | A 目录、分支 | B 文件留在电脑 | Space、Computer       | P0 授权绑定，P1 工作树显示          |
| 审批         | 未核验     | 未触发       | B 权限请求     | ExternalEffect、ask   | P0 一次决定，其他端刷新             |
| 资料库       | 未核验     | A 导航       | 未核验         | Artifact              | P0 结果引用和预览                   |
| 浏览器与文件 | 未核验     | A 侧窗       | 未核验         | RemoteDesktop         | P1 桌面接管、手机只读               |
| 自动化       | 未核验     | A 导航       | 未核验         | Routine               | P1 一次跟进与周期唤醒               |
| 连接器设置   | 未核验     | 未展开       | 未核验         | integration providers | P1 授权、撤销、动作目录             |

## Rakazo 运行地图

从根 package.json 的 dev 脚本查看实际启动组合。apps/web/src/main.tsx 进入 React/Vite；apps/desktop/src/main/main.ts 与 launch.ts 管理 Electron，预加载在 src/preload，复用 Web；apps/mobile/app/_layout.tsx 和 thread.tsx 使用 Expo。apps/api/src/index.ts 启动 HTTP，router.ts 注入存储、通知、凭据等端口。apps/worker/src/index.ts 加载环境和恢复执行。CLI、Chrome 保持原入口，Exact 为 alpha，不扩大范围。浏览器与 Expo 复用 contracts、core、chat-ui；不在客户端引入 adapters 或 Prisma。Web UI 复用 ui-web 和 ui-tokens。

1. apps/api/src/threads/thread-send.ts:33 sendAsUser → thread-dispatch.ts:199 sendThreadMessage。在共享空间，发送命中的运行可能属于别人，读取本人任务应使用 ownSentTask，不能仅凭返回的 runId 推算所有权。
2. thread-dispatch.ts:906–976 汇总 runs、处理接管释放、继续请求与空间通知。packages/db/prisma/schema.prisma 的 Thread 1597、Event 1721、Task 1740、Run 1791、Attempt 1892。Event 唯一键为 threadId + seq，Run 有 spaceId + clientNonce、delegatedFromRunId、checkpoint、retryOfRunId、wakeAt 和 leaseFence。
3. packages/adapters/src/runs/executor/executor.ts:101–127 取得运行并调用 turn/run-model-turn.ts 的 runModelTurn；runtime/pi 维护 Pi 模型交互，依赖 pi-agent-core 1.7.0。ExternalEffect 2084 保存请求、决定、结果与全局唯一幂等键。ComputerExecutionLease 2749 约束计算机占用。
4. tasks/background-helpers.ts:59、109、198–279 约束触发来源，验证父运行租约，创建隐藏线程、Task 与带 delegatedFromRunId 的 Run，复制来源附件，提交后 notify 和 wakeRun。returnHelperOutcome 将结果带回父会话。bots/group-handoff.ts 的 handoffToGroupBot 面向组内显式交接，不能充当多子任务汇总屏障。
5. runs/wakeups/wake-run.ts 的 wakeRun 捕获唤醒异常，数据库仍保存工作。runs/lifecycle/run-recovery.ts 的 findRunRecoveryBlockers 处理接管和资源等待。routines/routine-coalescing.ts 使用 routineId 与 scheduledFor 区分周期。Artifact 2839、MemoryDocument 2464、Routine 2113、Ticket 3747 各有模型。
6. thread-send.ts:118 列出了问答、接管和终态事件。apps/web/src/pages/shell/chat/chat-column.tsx 与 apps/mobile/components/thread/thread-message-list.tsx 是现有呈现位置。快照从 apps/api/src/threads/thread-snapshot.ts 追踪。新增 AG-UI 是客户端投影，持久事件仍按原线程顺序消费。

## 复用决定

工时为卡片主责组预算，按组只计算一次，非各技术的独立报价。详见 [负载](../planning/load.md)。

| 资产与定位                                          | 决定及目标                            | 主责与预算 h | 依赖、风险与退路                                   |
| --------------------------------------------------- | ------------------------------------- | ------------ | -------------------------------------------------- |
| contracts/src/threads 与 core/src/threads           | ADAPT 追加计划命令和可见水位          | D01 61.2     | 旧端忽略新字段，关闭新路由                         |
| db/prisma、runs/lifecycle                           | KEEP 现有主记录，NEW 计划、收件与交付 | D02 60.3     | 迁移只增，停新写、保留表                           |
| runtime/pi、runs/turn                               | ADAPT 可选 Mastra 计划                | D03 60.3     | 能力缺失回原 Pi；禁止双写历史                      |
| tasks/background-helpers                            | REFACTOR 抽出可复用的事务内创建逻辑   | D04 61.2     | 现有入口仍调用原适配层，失败停新计划               |
| api/src/threads                                     | ADAPT 投影与恢复                      | D05 61.2     | 投影错误回快照                                     |
| providers/computer/e2b、computers/sandbox           | NEW Cube 描述符复用远程桌面接口       | D06 60.3     | 能力不匹配禁用，原实例原路释放                     |
| providers/integration、auth、secret-store           | ADAPT 新集成适配器，复用凭据与审批    | D07 61.2     | 默认关闭，撤销不再派发                             |
| chat-ui、chat-column                                | ADAPT 保留历史块与旧渲染              | D08 61.2     | 按会话切换，禁用回旧列                             |
| app-rail、desktop/main/ipc                          | ADAPT 工作台、NEW 目录授权            | D09 60.3     | 主题与目录权限隔离，撤销句柄                       |
| mobile/app 与 components/thread                     | KEEP 原生导航，ADAPT 审批与进度       | D10 60.3     | 旧版只读摘要                                       |
| auth、memory、Skills、object-storage、billing、i18n | KEEP 既有服务，按能力读取             | 相应组内     | 不得绕过成员、计费与存储配置；无存储不承诺跨端文件 |

没有证据支持直接 REMOVE 或全量 REPLACE。现有功能盘点以源码为准，未对所有供应商进行线上可用性认证。
