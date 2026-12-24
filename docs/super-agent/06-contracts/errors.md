# 错误契约

- `GOAL_REVOKED`　Goal 或成员权限已撤销，不能重试。
- `ACTION_APPROVAL_REQUIRED`　需要用户确认。
- `ACTION_UNCERTAIN`　外部是否生效无法查证，禁止盲重发。
- `CONNECTOR_DISABLED`　连接器或能力默认关闭。
- `SANDBOX_UNAVAILABLE`　电脑环境不可用或尚未通过验收。
- `RUN_RETRYABLE`　短暂 provider 或网络失败，可按预算重试。

由 `ClientError` 派生的调用者拒绝直接传播，API 只做稳定映射。
