# 总体架构

```mermaid
flowchart LR
  U[Web / Electron / Expo] -->|commands| API[API + Authorization]
  U -->|AG-UI SSE| EVT[Event Mapper]
  API --> DB[(PostgreSQL)]
  API --> ORCH[Goal Orchestrator]
  ORCH --> PLAN[Plan Parser]
  ORCH --> RUN[Rakazo Run Executor]
  RUN --> ATT[Attempt + Lease]
  RUN --> MAS[Mastra Bridge]
  RUN --> ACT[Action Dispatcher]
  ACT --> CONN[Open Connector Adapter]
  ACT --> CUBE[CubeSandbox Adapter]
  DB --> OUT[Outbox]
  OUT --> EVT
  EVT --> U
```

## 权威边界

- **Rakazo** 拥有 Goal、Task、Run、Attempt、Action、审批、取消、恢复、预算和投影。
- **Mastra 1.91** 只生成一次 Run 内的候选步骤和工具调用。候选必须经过结构化校验。
- **AG-UI 1.0.7** 负责事件传输格式。它不决定权限，不持久化任务。
- **assistant-ui 0.15.46** 负责 Web 对话渲染和交互状态，不拥有服务端事实。
- **CubeSandbox 0.9.1** 只提供受限电脑执行环境。它不决定 Rakazo 权限。
- **Open Connector 1.3.0** 只在 provider-neutral adapter 后提供连接能力，默认关闭。

## 真实代码入口

- Run 认领和 fence　`packages/adapters/src/runs/lifecycle/run-attempt.ts::claimRunAttempt`
- Run 执行　`packages/adapters/src/runs/executor/executor.ts::execute`
- 电脑工具　`packages/adapters/src/runs/tools/run-tools-user-computer.ts::userComputerAct`
- 通知　`packages/adapter-kit/src/notifications.ts`
- 共享错误　`packages/contracts/src/runs/runs.ts`
- Web　`apps/web/src/App.tsx`
- Electron 本机栈　`apps/desktop/src/main/this-computer/native-stack.ts`
- Expo 路由　`apps/mobile/app/_layout.tsx`


## Mira-derived state and layout contract

Mira 的实测界面补充了三条边界。它们已经纳入 Rakazo 的实现约束。

1. **Coordinator front door**。消息页把协调者作为统一联系人。`GoalOrchestrator` 接收用户意图，创建 Goal 和首个 Run，再把工作委派给 Agent Runtime。客户端不直接创建多个平行模型会话。
2. **Execution context before effects**。新会话先选择 workspace、checkout 和可选 worktree。服务端将其固化为 `ExecutionContext`，后续 CubeSandbox、文件和代码动作都引用该上下文。
3. **Persistent run record**。Mira 将运行中、停止、命令卡片、统计和重试入口保留在同一条会话记录里。Rakazo 采用 append-only event log 加 projection，重试创建新 attempt，旧 receipt 不被覆盖。

### 新增领域对象

- `ExecutionContext` 绑定 workspace、checkout、isolation mode 和 capability snapshot
- `DelegationGraph` 描述 coordinator 到成员助手的调用边和 handoff budget
- `RunProjection` 聚合状态、进度、统计、等待原因、失败原因和最新 receipt
- `AutomationDefinition` 保存 cron、agent、model、workspace、delivery policy、session policy 和版本
- `ConnectorDescriptor` 提供领域分类、capabilities、授权状态、安装状态和风险级别

### UI 投影关系

```mermaid
flowchart LR
  Goal --> RunProjection
  RunProjection --> Chat[assistant-ui chat]
  RunProjection --> Detail[可收起详情区]
  RunProjection --> Inbox[收件箱]
  RunProjection --> Panorama[会话与助手全景]
  AutomationDefinition --> Schedule[调度器]
  ConnectorDescriptor --> Catalog[连接器目录]
```

内部实现仍以 Rakazo 的数据库、权限、恢复和 receipt 为准。Mira 的 UI 观察只定义用户可见契约，不证明其内部调度方式。
