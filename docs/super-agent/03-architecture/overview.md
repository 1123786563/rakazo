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
