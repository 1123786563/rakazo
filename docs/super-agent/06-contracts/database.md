# 数据库契约

Goal、Batch、Task、Attempt、Action、Outbox 使用 PostgreSQL 事务和稳定业务键。迁移遵守旧版本并行运行规则。删除和重命名采用 add、backfill、switch、deferred drop。

最小约束包括：Goal 属于 Space，Batch 属于 Goal，Task 属于 Batch，Attempt 由 Run 和 fence 唯一标识，Action 由 Goal 与稳定 actionId 唯一标识，Outbox 由 eventKey 去重。授权和连接撤销必须在写入事务内检查。
