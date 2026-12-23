# 系统设计与决策记录

第一条交付线是“交给一个助手三份材料，分头提取，核验并交付一份对照表”。直接问答沿旧路径。用户看到同一个助手，打开过程才看到步骤、来源和需要自己决定的操作。

## ADR 01–06

| 决定                                                                    | 理由与替代条件                                                                                                                                                                   | 回退                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 01 保留 Rakazo 执行权；Mastra 1.91.0 可选、按连接加载，仅输出结构化计划 | [三种原型](../research/experiments.md)均能完成合成任务。A 要重建 Pi 工具与恢复行为，B 引入两套执行游标。若生产对照证明 Workflow 有不可替代的长流程能力，先把它限定为单步内部计算 | 禁用新规划，已提交计划按原版本消化   |
| 02 一位监督者，确定性 DAG 调度，子助手默认一层                          | 单助手处理顺序工作。需要独立上下文或可以并行时才派发；显式群聊交接保留。Workflow 用于已知固定过程。不要让模型自己判定权限、锁与最终成功                                          | 拒绝无效图，一次修复后追问           |
| 03 Postgres 保存权威历史，AG-UI 是输出协议                              | 既有事件按线程排序，官方转换器可合并工具结果，不能反向还原所有业务语义                                                                                                           | 快照加旧聊天列                       |
| 04 Cube 通过 computer 描述符进入，Open Connector 通过 integration 进入  | E2B 兼容不保证桌面能力。优先复用 RemoteDesktopSdk；逐项探测，未满足的不声明。连接网关独立部署                                                                                    | 禁用新入口，旧资源按原 provider 收尾 |
| 05 Web 与 Electron 共享工作台，Expo 用原生控件                          | Astryx 的模板和聊天库可共同打包，体积需拆分。聊天消息由一个 Runtime 管理，Astryx 只做框架、面板和设置                                                                            | 按路由回现有 ui-web，保持 Token 对应 |
| 06 工作区引用不等于组织空间                                             | 同一 Space 可含多台设备和多个目录。路径只留在授予访问的设备，跨端看到授权别名和显式发布的成果                                                                                    | 撤销绑定即停止本地步骤，保留云端任务 |

## 调度规则

1. API 根据会话身份派生 space、actor、thread，验证成员、bot 可见性和消息 nonce。已有消息回执优先返回。普通问答允许在原模型回合内直接结束，避免每条消息增加路由模型请求。
2. 对需要委派的回合，模型提交目标、步骤、有序依赖、所需能力与交付要求。按 [contracts.ts](../poc/contracts.ts) 验证拓扑、唯一键与形状，再检查附件归属、允许工具、深度、预算和必填成果。12 步仅为原型上限，生产值由策略配置。避免硬编码用户措辞。
3. 根任务的协调事务锁住计划头，检查版本和租约。取未派发且全部前置成功的步骤，按稳定键创建 helper 和绑定。复用 startBackgroundHelper 的检查和附件复制，抽出接受同一 tx 的内部操作，禁止外层事务套独立提交。只有受限计算机等具体资源互斥，既有 helper 数量约束仍适用。提交后就地启动，Graphile 只兜底。
4. 每个子任务仅获目标、允许的来源引用、最小工具交集和剩余预算。子任务不能扩权或再派发。父进程退出后，子结果由 returnHelperOutcome 归并。只让最后一个满足条件的事务从等待转为汇总；以 root、revision、summary 为键防重。父消息只展示摘要，禁止把隐藏线程历史原样返回。
5. 失败分为瞬时、永久、需人工、结果未知。瞬时读按现有退避与预算重试。重规划创建新版本，仅复用输入摘要与授权都未变的成果。已完成副作用不能因换计划重做。无法验证的外部写停下对账。必要步骤失败时，明确缺口并追问或失败；可选缺失才可 partial。
6. 交付前由代码核验成果存在、引用可见、摘要、必要步骤、来源完整性。模型检查内容一致性并总结。二者都通过才进入完成。按运行记录 token、工具数、耗时和沙箱秒数；预算不足先停止新增委派，展示已完成部分，请求用户选择继续或结束。

## 状态所有权

| 对象       | 权威记录与写入者                              | 读取、恢复与约束                                                     |
| ---------- | --------------------------------------------- | -------------------------------------------------------------------- |
| 身份、连接 | auth 与已有成员、凭据服务                     | 每次读取或唤醒重新鉴权，模型只拿不透明引用                           |
| 会话       | Thread、Message，发送事务                     | 会话可产生多次目标；历史从快照恢复                                   |
| 目标       | 根 Task 加计划头，协调器                      | Task.status 仍遵循旧语义，细分阶段仅在计划头；由同一事务投影兼容状态 |
| 执行       | Run、Attempt、checkpoint，executor            | 重试尝试与重规划区分，旧 leaseFence 不可写                           |
| 步骤       | 计划版本与步骤绑定，协调器                    | 一个步骤对应一个逻辑委派，可含多次执行。子任务有自己的 Task 和 Run   |
| 工具与审批 | ExternalEffect 和既有问答记录，策略服务       | 绑定动作摘要、版本、对象和决定者；批准不等于成功                     |
| 设备       | ComputerExecutionLease 与本机授权表           | 重启校验原设备和授权；不跨设备转移句柄                               |
| 成果与记忆 | Artifact、MemoryDocument 与修订记录，受权服务 | 结果可单独撤销；记忆带来源、成员、期限，不能恢复授权                 |
| 可见事件   | Event(threadId,seq)，领域事务                 | API 按可见性投影，客户端只缓存                                       |
| 界面       | 每端草稿、选中标签与折叠偏好                  | 不推断执行成功，不在本地持有授权真相                                 |

## 计划状态与异常

```mermaid
stateDiagram-v2
 [*] --> planning
 planning --> running: 计划通过
 planning --> input: 缺条件
 running --> approval: 等待决定
 running --> resource: 设备不可用
 running --> input: 需要补充
 running --> paused: 用户暂停
 running --> planning: 替代计划
 input --> planning: 回答
 approval --> running: 批准且仍有权
 approval --> planning: 拒绝并改道
 resource --> running: 资源就绪
 paused --> running: 重新校验
 running --> completed: 必需项齐备
 running --> partial: 可选缺失
 running --> failed: 无法修复
 running --> cancelled: 取消
```

全局规则优先于图中示例。任意非终态可因用户取消或不可恢复错误进入 cancelled 或 failed。四个终态禁止转出；再次执行创建新目标或显式重试运行。retrying 由 Attempt 与 wakeAt 派生。暂停只在安全点释放资源。取消先提高版本、标记父项、阻断新分派，再通知孩子中断，已发生的外部效果保留审计。拒绝后没有合法替代时明确失败。资源恢复时原等待原因仍存在则保持等待。

## API 与兼容

在现有 API router 增加下列操作，名称为提案。普通发送复用 sendAsUser，前端只表达意图。领域拒绝使用 @rakazo/core ClientError 子类。

| 操作     | 输入                                 | 成功结果                                            | 拒绝与恢复                               |
| -------- | ------------------------------------ | --------------------------------------------------- | ---------------------------------------- |
| 任务快照 | thread、task                         | phase、revision、version、steps、artifacts、through | 无权不可见，已归档只读                   |
| 读事件   | thread、after、limit                 | rows、through、hasMore                              | 游标过旧回快照；分页到当前水位即停       |
| 提交命令 | task、nonce、version、action、effect | 最新版本与回执                                      | 同键异参冲突，旧版本回读，拒绝不重复提交 |
| 订阅     | 已有 notifications.subscribe 窄主题  | 只有失效信号                                        | 订阅就绪后补读，重连、聚焦、前台补读     |
| 交付读取 | artifact 引用                        | 授权后的内容或短时读取句柄                          | 撤权停止，链接失效重新鉴权               |

```json
{
  "task": "demo",
  "nonce": "decision-1",
  "version": 3,
  "action": "approve",
  "effect": "effect-demo"
}
```

[类型草案](../poc/contracts.ts) 的 Ctx 由后端创建，所有端口传 deadline 与 AbortSignal。取消只表示停止等待；外部写一旦发出，超时返回 unknownEffect。相同 nonce 必须绑定同一成员、动作和规范化参数摘要。投影映射 run.started → RUN_STARTED，正文 start/content/end，工具 start/args/end/result，进度使用 STATE_SNAPSHOT，终态 RUN_FINISHED 或 RUN_ERROR。等待时结束当前流并保存检查点，恢复开启新流。每个领域事件可投影多个帧，按 (thread,seq,frameIndex) 去重，完整提交一组才推进游标。过滤后以服务端 through 为准，客户端不能把不可见行误判为丢包。

## 模块边界

沿用现有 package，不新建公共运行时。contracts/src/threads 放线格式，core/src/threads 放跨端纯逻辑；adapters/src/tasks、runs/turn、runs/lifecycle 执行编排；adapters/src/providers/{computer/cube,integration/open-connector} 隔离供应商。API 负责授权和投影。可复用的浏览器容器归 ui-web，消息语义归 chat-ui，apps 只做装配和平台交互。任务卡中 super-agent 子目录是建议新增的落点，若同能力已存在优先扩展原函数，由负责人同步改卡。生产模型指令只能放 *.prompt.ts 或 *.tool-definition.ts。不得由 clients 依赖 db/adapters，不在启动路径静态引入未配置的模型和供应商。
