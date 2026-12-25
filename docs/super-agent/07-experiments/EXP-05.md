# EXP-05　并行汇总是否丢失来源

假设固定来源集合和摘要后，完成顺序可以变化，但结果必须相同。比较 `serial` 顺序读取、`parallel` 同进程 Promise 和 `workers` 每来源一个 Worker。每路一次，Node 26.15.1，macOS arm64，内置 SQLite、worker_threads。三路使用[同一材料](assistant/sources.json)、同一个模型分类结果。源码为[父进程](assistant/run.mjs)、[执行器](assistant/execute.mjs)与[分支](assistant/branch.mjs)。

```sh
node docs/super-agent/07-experiments/assistant/run.mjs --report
```

从[本轮逐事件记录](study/replay.json)取 `cut=none` 的三项，比较[原记录](assistant/results.json)。成功要求三个来源都被读一次、摘要一致、报告可重开、站内收件箱一条。若重复读、遗漏引用、分支报错后显示完整、越权读取成功或收件箱数不等于 1，判失败。

顺序模式最多一个未结束读取，另两路各出现三个未结束分支。Worker 侧记录的是派发前全部 ready 到父进程收齐结果这一段，不能证明三个 CPU 同时运行。完成顺序与旧记录不同，按来源归并后的文件摘要完全一致。移除 B 得到 partial，篡改 C 得到 review，二者收件箱均为零。用 A 的授权读 B 触发 forbidden。保留以来源为键的汇总，验证所有必需来源后才发一次收尾命令。重试只补缺项。未测高负载吞吐、网络乱序导致的跨进程租约争抢或远端子模型质量。

## 第二组真实模型实验

首组固定执行图的限制由[动态分支对照](dynamic/README.md)部分补充。新增 24 次实际提案和 12 次隔离材料抽取。允许集合来自测试空间，模型选择的分支、报告和通知经校验后执行。两种方法的样本与评分不同，不能合并报告命中率。
