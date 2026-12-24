# 领域模型

```mermaid
stateDiagram-v2
  [*] --> GoalActive
  GoalActive --> GoalPaused
  GoalPaused --> GoalActive
  GoalActive --> GoalCancelled
  GoalActive --> GoalCompleted

  [*] --> TaskPlanned
  TaskPlanned --> TaskReady
  TaskReady --> TaskRunning
  TaskRunning --> TaskWaiting
  TaskRunning --> TaskSucceeded
  TaskRunning --> TaskFailed
  TaskWaiting --> TaskReady
  TaskRunning --> TaskCancelled
```

- **Goal**　长期委托的根，保存 owner、Space、policy version、budget 和生命周期。
- **Batch**　一次用户输入或追加要求，保留原始摘要和版本。
- **Task**　计划中的可执行节点，拥有依赖和能力白名单。
- **Run**　一次短执行，复用 Rakazo 现有 Run。
- **Attempt**　Run 的一次租约和 fence，负责接管和心跳。
- **Action**　可能产生外部效果的稳定意图，关联 requestHash、approval、receipt 和状态。
- **Outbox**　提交后事件和 backup job 的耐久出箱。
