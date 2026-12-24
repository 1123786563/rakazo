# 事件契约

事件包含 `eventId`、`scope`、`seq`、`kind`、`createdAt` 和用户可见 payload。kind 至少包括 `text.delta`、`tool.started`、`tool.completed`、`approval.pending`、`approval.resolved`、`goal.changed`、`error`、`done`。

`goal.changed` 是无内容 signal。客户端收到后重新授权读取 projection。重复 eventId 去重，发现 seq gap 时触发重读，客户端不能自行猜测乱序语义。
