# 恢复

恢复顺序是读取 lease、确认 fence、查找现有 Attempt、查 Action receipt、再决定重试或 uncertain。对方可能已受理而回执丢失时，先查单，不能盲目重发。每个副作用都需要稳定 actionId 和接收端计数证据。
