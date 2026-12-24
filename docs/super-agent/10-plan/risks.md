# 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| Mastra 只在单次 Run 内可恢复 | 进程级恢复误重放 | Rakazo Attempt、Action receipt 和 outbox 作为权威，保留跨进程待验证项。 |
| CubeSandbox 真实 KVM 未验证 | 电脑能力无法上线 | G 线先做预检，M7 需要真实微虚拟机证据。 |
| Open Connector 默认 SDK 重试可能重复写 | 外部重复副作用 | H 线首发只读，写入走固定 HTTP、稳定幂等键和查单。 |
| 小模型路由准确率不足 | 错误自主分支 | 必填字段、权限和审批在代码中裁决，澄清优先。 |
| 三端状态漂移 | 误显示或重复操作 | content-free signal 后授权重读，不轮询。 |
