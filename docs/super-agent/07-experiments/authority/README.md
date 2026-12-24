# EXP-03 补充对照　撤权发生在重试之间

在[三库实验](../bridge/README.md)装好独立依赖后，于根目录运行 `node docs/super-agent/07-experiments/authority/compare.mjs "$scratch"`。Node 26.15.1，Mastra 1.91.0，真实 `createWorkflow`、`suspend`、`resume`、`InMemoryStore` 和 `createTool`。取主库 `toolEffectIdempotencyKey` 和 `approvalEffectStatusSources`。为避免依赖未合并分支，按[结果中的提交](result.json)冻结了在研 [B19 键函数](delivery-key.ts) 与 [E01 快照函数](revision.ts)，仅供实验，产品引用合入后的公共导出。两轮重放结果完全一致。

输入为相同收件人、相同报告版本，第一次已被接收，返回前断线，且执行权、Run 和授权在重试前都发生变化。以接收方实际请求数、生效数和撤权后请求数分别判定，任何第二次效果或撤权后请求都失败。

| 方案 | 请求 | 生效 | 撤权后请求 | 可核实结果 |
|---|---:|---:|---:|---|
| 工作流快照和 Run 键 | 2 | 2 | 1 | 发生重复 |
| 工作流快照和业务键 | 2 | 1 | 1 | 有越权请求 |
| 工作流附实时复核 | 1 | 1 | 0 | 返回 blocked，仍需查原动作 |
| 唯一派发方，直接或受限混合 | 1 | 1 | 0 | 有独立查单权时 accepted，无查单时 uncertain |

框架允许业务方加复核。反例来自直接重放写步骤，不是 SDK 必然丢失幂等性。单写方案减少两套授权和恢复的维护。三个独立候选均指出要区分批准与送达，额外对照表明仅依靠幂等键仍会越权。测试内存接收方、授权和客户端只是替身。网络发送与本地提交无法原子化，撤权时已在途的动作仍需核对。[数据库竞争](../postgres/README.md)单独检验本地决策顺序。
