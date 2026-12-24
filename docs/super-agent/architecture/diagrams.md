# 架构与关键路径

持续委托的执行语义以 [Always-on 生产设计](../always-on/README.md)为准。见[状态机和时序](../always-on/state-machines.md)、[数据库边界](../always-on/database.md)与[实测结果](../always-on/experiments.md)。

## 1 上下文

```mermaid
flowchart LR
 U[用户] --> S[统一助手]
 S --> H[本机工作区]
 S --> C[隔离桌面]
 S --> O[授权应用]
 S --> M[模型连接]
 S --> U
```
## 2 容器

```mermaid
flowchart TB
 Web & Electron & Expo --> API
 API --> Coordinator --> Executor
 Executor --> Pi
 Coordinator --> Mastra
 API & Coordinator & Executor --> Postgres
 Worker --> Postgres
 Worker --> Executor
 Executor --> Providers
```
## 3 包依赖

```mermaid
flowchart LR
 web & desktop --> ui-web
 web & mobile --> chat-ui
 ui-web & chat-ui --> contracts
 api & worker --> adapters
 adapters --> db & core & adapter-kit
 core --> contracts
```
## 4 编排

```mermaid
flowchart LR
 Goal --> Route
 Route -->|简单| Answer
 Route -->|复杂| Plan --> Validate
 Validate --> A & B
 A & B --> Join --> Verify
 Verify -->|通过| Deliver
 Verify -->|剩余预算允许| Plan
 Verify -->|无法继续| Ask
```
## 5 发送

```mermaid
sequenceDiagram
 Client->>API: send + nonce
 API->>DB: 事务写消息、运行、备份
 DB-->>API: commit
 API->>Executor: 立即启动
 Executor->>DB: 追加领域事件
 Executor-->>Client: 失效信号
 Client->>API: 从水位读取可见投影
```
## 6 委派

```mermaid
sequenceDiagram
 Parent->>DB: 计划版本与步骤绑定
 par 独立读取
 Parent->>A: 目标与授权引用
 A-->>DB: 结果 A
 and 独立读取
 Parent->>B: 目标与授权引用
 B-->>DB: 结果 B
 end
 DB-->>Parent: 屏障满足，唯一汇总
```
## 7 计算机

```mermaid
sequenceDiagram
 Run->>Lease: 获取输入租约
 Lease->>Cube: create 或 connect
 Run->>Cube: 在有效代数内操作
 User->>Lease: 请求接管
 Lease-->>Run: 暂停并撤销旧写权
 User->>Lease: 释放
 Lease-->>Run: 重验后恢复
```
## 8 连接器

```mermaid
sequenceDiagram
 Agent->>Policy: action + connectionRef
 Policy->>DB: 范围与效果记录
 Policy->>Gateway: 经批准的 input
 Gateway-->>Policy: 结果或未知
 Policy->>DB: 回执或待对账
```
## 9 人工决定

```mermaid
sequenceDiagram
 Run->>DB: 存检查点并挂起
 Mobile->>API: effect + version + nonce
 API->>DB: 条件更新与 inbox
 DB-->>API: 仅一个写入成功
 API->>Run: 重新授权并继续
 Web->>API: 冲突后回读
```
## 10 重连

```mermaid
sequenceDiagram
 Client->>API: 恢复窄主题订阅
 Client->>API: after + thread
 alt 历史仍可用
 API-->>Client: rows + through
 else 历史过期
 API-->>Client: snapshot + through
 end
```
## 11 状态机

见 [状态、异常与恢复时序](../always-on/state-machines.md)。

## 12 实体关系

```mermaid
erDiagram
 Space ||--o{ Thread : contains
 Thread ||--o{ Event : orders
 Thread ||--o{ Task : holds
 Task ||--o{ Run : executes
 Run ||--o{ Attempt : retries
 Run ||--o{ ExternalEffect : records
 Task ||--o| AgentPlan : owns
 AgentPlan ||--o{ AgentStep : versions
 AgentStep o|--o| Run : delegates
 Goal ||--o{ GoalBatch : owns
 GoalBatch ||--o| Run : starts
 Goal ||--o{ AgentInbox : receives
 Goal ||--o{ AgentDelivery : delivers
```
## 13 三端同步

```mermaid
flowchart TB
 Desktop -->|交办| API
 API --> DB
 DB -->|提交后| Signal
 Signal --> Web & Phone & Desktop
 Phone -->|审批| API
 Web -->|回读成果| API
```
## 14 部署

```mermaid
flowchart LR
 Client --> Ingress --> API
 API & BackupWorker --> PostgreSQL
 API & BackupWorker --> Executor
 Executor --> ObjectStore
 Executor --> Gateway --> SaaS
 Executor --> KVM --> Sandbox
 Desktop -->|设备在线信号| API
```
