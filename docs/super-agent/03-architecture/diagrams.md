# 十七张架构图

以下是目标架构。灰度接入的前提是[现有调用链](../01-research/rakazo-codebase.md)、[AO 在研协议](../always-on/interfaces.md)和[新增类型](../06-contracts/types.ts)。图中 AO 表示 Always-on 在研能力，PG 表示 PostgreSQL。User、Bot、Space、Thread、Task、Run、Attempt、Event 和 Artifact 沿用现有模型。可选提供方默认关闭。

## 01 系统上下文

```mermaid
flowchart LR
  User[成员] -->|一条指令或答复| R[Rakazo 主助手]
  Admin[空间管理员] -->|连接与政策| R
  R -->|最少必要的输入| Model[本地或授权模型]
  R -->|限定能力| Provider[连接服务与受控电脑]
  Provider -->|来源和回执| R
  R -->|进度与待办| User
  R -->|文件与来源| User
  R -->|可选提醒| Push[设备推送通道]
  Push --> User
```

## 02 C4 容器视图

```mermaid
flowchart LR
  Person([成员])
  subgraph Clients[客户端]
    W[Web React]
    E[Electron 宿主与受限桥]
    M[Expo 原生客户端]
    E --> W
  end
  Person --> Clients
  subgraph Server[Rakazo 部署边界]
    API[Node API 与即时执行]
    Worker[Node Worker 后备执行]
    PG[(PostgreSQL 业务表和 Graphile)]
    Store[(文件存储)]
    API <-->|事务及信号| PG
    Worker <-->|认领与修复| PG
    API --> Store
    Worker --> Store
  end
  W <-->|认证 RPC 与订阅| API
  M <-->|认证 RPC 与订阅| API
  API --> Ports[模型 电脑 连接器]
  Worker --> Ports
```

## 03 核心组件

```mermaid
flowchart TD
  Command[命令与成员鉴权] --> AO[Goal 和单一开放 Batch]
  AO --> Agent[主助手]
  Agent --> Intent[意图与完成条件]
  Intent -->|短回答| Run[现有 Run 执行器]
  Intent -->|需拆分| Planner[Pi 生成受限候选]
  Planner --> Gate[Rakazo 校验来源与计划版本]
  Gate --> Graph[Rakazo 计划 步骤 依赖]
  Graph --> Run
  Run --> Caps[权限 资源 预算]
  Caps -->|只读| Tools[工具注册与适配器]
  Caps -.企业版按需接入.-> Enterprise[专业 Agent 或工作流端口]
  Enterprise -.候选与状态.-> Verify
  Caps -->|需确认| Approval[原 Run 等待卡]
  Approval -->|同版本答复| AO
  Caps -->|已批准| Effect[AO Action 与 ExternalEffect]
  Effect --> Tools
  Tools --> Verify[证据核验]
  Verify -->|补缺项| Graph
  Verify --> Artifact[可读 Artifact]
  Artifact --> Outbox[AO 唯一投递]
  Outbox --> View[本人投影]
```

## 04 模块依赖

箭头指向被依赖模块。核心策略不引用 UI 或供应商 SDK。

```mermaid
flowchart BT
  Web[apps/web 与 desktop] --> UI[chat-ui 与 ui-web]
  Expo[apps/mobile] --> Shared[core 纯投影]
  UI --> Shared
  Shared --> Contracts[contracts]
  API[apps/api] --> Impl[adapters 运行服务]
  Worker[apps/worker] --> Impl
  API --> Contracts
  Impl --> DB[db 事务层]
  Impl --> Shared
  Impl --> Kit[adapter-kit 端口]
  Provider[providers 按配置加载] --> Kit
  Provider --> Vendor[外部 SDK]
  DB --> Contracts
```

## 05 数据库关系

```mermaid
erDiagram
  User ||--o{ SpaceMember : joins
  Space ||--o{ SpaceMember : contains
  Space ||--o{ Thread : hosts
  Thread ||--o{ Message : shows
  Thread ||--o{ Event : orders
  Bot ||--o{ Goal : owns
  SpaceMember ||--o{ Goal : authorizes
  Thread ||--o{ Goal : anchors
  Goal ||--o{ Source : binds
  Source ||--o{ Inbox : emits
  Goal ||--o{ Batch : advances
  Batch o|--o{ Inbox : consumes
  Batch o|--o| Run : coordinates
  Task ||--o{ Run : executes
  Run ||--o{ Attempt : leases
  Task ||--o{ AgentPlan : versions
  Batch ||--o{ AgentPlan : scopes
  AgentPlan ||--|{ AgentStep : groups
  AgentStep ||--o{ Dependency : downstream
  AgentStep ||--o{ Dependency : prerequisite
  AgentStep o|--o| Run : delegates
  AgentStep ||--o{ Evidence : proves
  Artifact o|--o{ Evidence : supports
  Batch ||--o{ Checkpoint : records
  Batch ||--o{ Action : governs
  Action o|--o| ExternalEffect : tracks
  Goal ||--o{ Outbox : schedules
  Action o|--o{ Outbox : permits
  Goal ||--o{ Journal : audits
  Goal ||--o{ BudgetWindow : caps
  BudgetWindow ||--o{ Reservation : reserves
```

连线表示业务关联。AO 部分实验表把授权锚点作为受保护引用。新表复合键见 [DDL](../06-contracts/plan.sql)。Artifact 通过 result_ref 引用，子 Run 对 Step 是可选的一对一映射。

## 06 Agent 生命周期

此图描述一次调用的逻辑活动。持久状态采用既有 RunStatus，等待时不要求进程常驻。

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> leased: claimRunAttempt
  leased --> running: 获得执行权
  running --> waiting_input: 澄清或批准
  running --> waiting_takeover: 用户接管
  waiting_input --> queued: 答复与重新认领
  waiting_takeover --> queued: 归还后复核
  running --> queued: 租约失效且可恢复
  running --> completed: 本轮结算
  running --> failed: 不可恢复
  running --> cancelled: 取消生效
  queued --> cancelled
  waiting_input --> cancelled
  waiting_takeover --> cancelled
  completed --> [*]
  failed --> [*]
  cancelled --> [*]
```

## 07 Goal 与 Task 生命周期

上半部是 AO 委托。下半部是本批根 Task 的逻辑结果视图，结果从 Run、Plan 和证据派生，不修改已有 Task 枚举。暂停、停止与撤销可从任一可操作状态进入。图中省略重复边。

```mermaid
stateDiagram-v2
  state "Goal.phase" as Goal {
    [*] --> idle
    idle --> ready: 新输入或到期
    ready --> running: 打开唯一批次
    running --> waiting_input: 缺必需信息
    running --> waiting_resource: 无有效资源
    running --> budget: 无可预留额度
    running --> review: 效果未知
    waiting_input --> ready: 有效答复
    waiting_resource --> ready: 资源可用
    budget --> ready: 获得明确额度
    review --> ready: 查证后续做
    running --> idle: 批次结算
    running --> paused: 暂停
    paused --> ready: 恢复且已核对
    running --> stopped: 停止
    paused --> stopped
    stopped --> [*]
  }
  state "根 Task 的结果视图" as Task {
    [*] --> executing
    executing --> verifying: 必要分支返回
    verifying --> verified: 证据齐备
    verifying --> partial: 缺少必要来源
    executing --> failed: 无可用结果
    executing --> cancelled: 已终止
    executing --> uncertain: 旧写入待核实
    uncertain --> verifying: 回执匹配
  }
```

## 08 消息和事件流

```mermaid
flowchart LR
  Intent[threads.send 或 goals 命令] --> Tx[授权与幂等事务]
  Tx --> Message[Message 和 Event.seq]
  Tx --> Commit[Goal.revision 和 Journal]
  Commit -->|提交后| Signal[无正文的窄主题]
  Signal --> Read[重新授权读 goals.get]
  Message --> Transcript[线程增量与快照]
  Read --> Store[当前身份的外部状态]
  Transcript --> Store
  Message -->|可选授权流| Encode[AG-UI 编码器]
  Encode -->|仅暂态增量| Store
  Store --> View[assistant-ui 或原生组件]
```

## 09 单 Agent 执行

```mermaid
sequenceDiagram
  actor U as 用户
  participant API
  participant DB as PostgreSQL
  participant R as Run 执行器
  participant P as Pi
  participant T as 授权只读工具
  U->>API: threads.send 与 clientNonce
  API->>DB: Message Task Run Event 同事务
  DB-->>API: 返回原收据或新收据
  API->>R: 提交后立即 wakeRun
  R->>DB: 认领 Attempt 并获取 fence
  R->>P: 组装最小请求
  P->>R: 工具请求
  R->>T: applyTool 和 gateToolCall 通过
  T-->>R: 来源与结果
  R-->>P: 受控结果
  P-->>R: 摘要候选
  R->>DB: 验收并结束本轮
  API-->>U: 重读已提交消息
```

## 10 多 Agent 并行

```mermaid
sequenceDiagram
  participant Root as 主助手
  participant DB
  participant X as 子运行甲
  participant Y as 子运行乙
  Root->>DB: 保存当前计划与互不依赖的步骤
  par 独立证据甲
    Root->>X: 甲范围和预算
    X->>DB: 提交甲证据和子 Run
  and 独立证据乙
    Root->>Y: 乙范围和预算
    Y->>DB: 提交乙证据和子 Run
  end
  DB-->>Root: 唤醒后读当前修订
  alt 两项均匹配且有效
    Root->>DB: 限一次激活汇总步骤
  else 缺项或过时代数
    Root->>DB: 隔离迟到结果或只补缺项
  end
```

## 11 Computer Use

```mermaid
sequenceDiagram
  actor U as 用户
  participant R as 运行服务
  participant G as 电脑权限与租约
  participant S as 沙箱适配器
  participant A as ArtifactStore
  R->>G: 资格和资源检查
  G->>S: acquire 绑定运行
  S-->>G: 会话句柄和时限
  U->>G: 请求只读视图
  G-->>U: 短期查看票
  U->>G: 接管并增加 controlEpoch
  G->>S: 取消旧输入权
  R->>G: 使用旧票
  G-->>R: 拒绝
  U->>G: 归还并复核页面及范围
  G->>S: 新票完成允许的操作
  S-->>R: 文件句柄
  R->>A: 校验并回读
  R->>G: release 并安排清理
```

## 12 Connector 调用

```mermaid
sequenceDiagram
  participant R as Run
  participant G as 服务端策略
  participant P as Integration Provider
  participant C as 外部测试服务
  R->>G: 发现能力
  G->>P: 限身份和连接
  P-->>G: 工具与权限范围
  R->>G: 请求执行候选动作
  G->>G: 校验批准 绑定版本 租约和幂等键
  G->>P: AuthorizedCall
  P->>C: 单次 HTTP 请求
  alt 收到可信回执
    C-->>P: 回执
    P-->>G: accepted
  else 传输超时
    P-->>G: uncertain
    opt 有独立查单权
      G->>P: lookup 原动作
    end
  end
```

## 13 用户审批

```mermaid
sequenceDiagram
  participant R as 原运行
  participant DB
  participant W as Web
  participant M as 手机
  R->>DB: 冻结摘要与版本并释放运行租约
  DB-->>W: 变更信号
  DB-->>M: 变更信号
  M->>DB: 经 API 回读可见预览
  M->>DB: goals.answer 与批准版本
  DB-->>M: 已接受决定
  W->>DB: 经 API 提交另一决定
  DB-->>W: 已处理或过时
  R->>DB: 原 Run 重新认领并复核当前授权
  alt 仍有效
    R->>DB: 领取稳定动作
  else 已撤权
    R->>DB: 禁止派发并更新待办
  end
```

图中访问 DB 均经过受认证 API，信号由提交后的发布器发送。

## 14 故障恢复

```mermaid
sequenceDiagram
  participant API
  participant DB
  participant Dest as 接收端
  participant B as 备份执行器
  API->>DB: 事务登记动作和超时加余量的备份
  API->>Dest: 提交后立即派发
  Dest->>Dest: 唯一键受理
  Note over API,Dest: 返回前连接断开
  B->>DB: 到时检查租约和代数
  B->>DB: 过期发送进入 uncertain
  alt 存在独立合法查询
    B->>Dest: 原键查单
    Dest-->>B: 同摘要回执
    B->>DB: 补原事实并撤销备份
  else 不可核对
    B->>DB: 保持 review 等证据
  end
```

## 15 跨端同步

```mermaid
sequenceDiagram
  participant W as Web
  participant API
  participant E as Electron
  participant M as Mobile
  W->>API: 创建委托
  E->>API: 订阅并首次授权读取
  M->>API: 手机前台恢复与重订阅
  API-->>M: 当前待办与 revision 9
  M->>API: 批准指定摘要
  API-->>E: 无正文信号
  E->>API: 重读得到 revision 10
  API-->>E: 迟到的 revision 9
  E->>E: 丢弃旧投影
  W->>API: 聚焦重读
  API-->>W: 最新报告及授权引用
```

## 16 自托管部署

```mermaid
flowchart TB
  Clients[三端] --> TLS[TLS 入口]
  TLS --> API1[API 副本一]
  TLS --> API2[API 副本二]
  API1 <--> PG[(PG 主库 Graphile 和通知)]
  API2 <--> PG
  Worker[备份 Worker] <--> PG
  PG --> Backup[备份与恢复演练]
  API1 --> Shared[共享执行装配]
  API2 --> Shared
  Worker --> Shared
  Shared --> Obj[(对象存储)]
  Shared --> Model[自托管模型]
  Shared --> Opt[按需连接器与沙箱网关]
  Shared --> OTel[可选 OTel 出口]
```

## 17 安全边界

```mermaid
flowchart LR
  subgraph Outside[不可信输入]
    C[客户端]
    M[模型提案]
    T[网页与文件]
  end
  subgraph Trusted[受信服务]
    Auth[身份与能力校验] --> Judge[冻结审批和派发复核]
    Judge --> DB[(RLS 与效果记录)]
    Judge --> Adapter[服务端适配器]
    Keys[凭据服务] --> Adapter
    Filter[大小 摘要 权限校验] --> DB
  end
  subgraph Isolated[隔离执行区]
    Box[短期电脑]
    Gateway[受限出站代理]
    Box --> Gateway
  end
  C --> Auth
  M --> Auth
  T --> Filter
  Adapter --> Box
  Adapter --> Gateway
  Gateway --> Remote[获准目标]
  Box --> Filter
```
