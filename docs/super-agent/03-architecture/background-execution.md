# 后台执行

工作在拥有它的进程立即开始。Graphile Worker 只作为同事务登记的 durable backup job。成功后删除 job，干净失败时将 run-at 调整到现在。对具体资源限流，不能用全局队列阻塞所有工作。
