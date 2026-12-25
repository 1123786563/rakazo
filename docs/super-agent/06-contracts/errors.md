# 错误及处理

调用方可修正的拒绝使用继承 `@rakazo/core` 的 ClientError，经现有 RPC 框架映射。以下为建议稳定码。响应只含 code、可本地化键、是否允许重试、可选 retryAfter 或最新可见修订和 traceRef。不得暴露凭据、原始第三方响应、跨空间对象是否存在。内部系统错误不伪装为用户错误。

| 码 | 条件 | 服务端动作 | 用户可做 |
|---|---|---|---|
| INVALID_PLAN / MISSING_SCOPE | 非法图、未选材料或含越权来源 | 不创建运行，有限修复或澄清 | 补齐对象 |
| NOT_VISIBLE | 成员失效、私聊或空间不匹配 | 终止读取和信号，清理临时票 | 切回有权空间 |
| STALE_REVISION / ALREADY_ANSWERED | 命令、批准或控制票过期 | 同键同摘要先回放原决定，否则冲突 | 读最新预览后决定 |
| INTENT_CONFLICT | 同键内容不同 | 不覆盖原动作，审计冲突 | 新的明确意图 |
| REAUTH_REQUIRED | 连接过期或 scope 缩小 | 断开工具、冻结待办，禁止跨账号回退 | 重新授权 |
| RESOURCE_BUSY / BUDGET_EXHAUSTED | 指定资源无空闲或预留失败 | 保存具体唤醒条件并释放租约 | 等待或修改预算 |
| TRANSIENT_READ | 确定未产生效果的超时 | 有界退避并复核截止 | 查看部分结果 |
| EFFECT_UNKNOWN | 请求可能已被受理 | uncertain，只能查单或人工核对 | 补充可信证明 |
| EVIDENCE_INVALID | 哈希、来源、时效或计算不匹配 | 拒绝发布并存失败原因 | 查看缺项或纠正来源 |
| INTERNAL | 非预期服务故障 | 保留检查点与脱敏关联号，安排接管 | 通过关联号反馈 |

重试策略由[故障表](../03-architecture/recovery.md)统一决定。HTTP 200 只能证明一次传输成功，不能消除业务冲突。
