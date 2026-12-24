# API 契约

命令接口包括 `submitGoal`、`amendGoal`、`approveAction`、`pauseGoal`、`resumeGoal`、`cancelGoal`。读取接口包括 `readGoalProjection`、`readActionReceipt` 和 `subscribeGoalEvents`。

所有接口接收服务端解析的 actor scope。失败返回 `ErrorEnvelope`，包含 user-safe code、retryability、userAction 和 correlation id，不返回堆栈、凭据或原始 provider 响应。
