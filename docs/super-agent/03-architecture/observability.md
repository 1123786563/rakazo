# 诊断、成本与配置

## 追踪路径

现有 [OTel 出口](../../../packages/adapters/src/runtime/pi/usage/pi-telemetry-otel.ts#L161) 和 [Logging](../../../packages/logging) 继续负责遥测。单次提交产生 trace，跨排期、子运行和重投使用关联链接，不保留数天不结束的 span。建议 span 为 `goal.accept`、`plan.validate`、`run.claim`、`step.dispatch`、`tool.apply`、`artifact.verify`、`receipt.reconcile`。每个阶段记录开始、持续时间、有限结果码和资源类别。

```json
{
  "event": "receipt.reconcile",
  "traceRef": "sample",
  "goalRef": "pseudonym",
  "generation": "3",
  "planRevision": 2,
  "operation": "notify",
  "decision": "hold",
  "reason": "EFFECT_UNKNOWN",
  "attempt": 2,
  "durationMs": 31
}
```

关联号只在受限日志和审计中使用。指标不带用户、Goal、邮箱、URL 或供应商原文。日志不能用于重建整个对话。授权决定、变更、查证和费用的权威记录在数据库，即使遥测不可用也不能丢失。

| 指标                                    | 口径                                                    | 试点响应                                                   |
| --------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| verified_ratio                          | 可核验输出数 / 有效请求数，同时按拒绝、缺材料和失败分组 | 与冻结样本逐任务比较，不能靠跳过难题抬高                   |
| unauthorized_effects、duplicate_effects | 接收方按原键统计的越权请求和重复生效                    | 任一大于零，关对应写能力，停止扩量                         |
| waiting_model_calls                     | 无新输入或到期的纯等待期间模型请求                      | 任一大于零检查唤醒原因和重复键                             |
| stale_apply、late_quarantined           | 陈旧执行成功提交与被隔离次数                            | 前者必须为零，后者上升时查租约和网络                       |
| oldest_pending、unknown_age             | 到期未激活时长与未知回执时长                            | 超过对应操作 SLO 进入核对队列，不盲发                      |
| launch、tool、resume、snapshot 时延     | 分别采集 p50、p95、p99，区分模型、连接、冷启动和服务器  | 首周建真实容量基线。门槛由压测结果确定，不把原型时延当承诺 |
| held、spent、unknown                    | 按窗口与单位统计预留、结算和未知成本                    | 关联 UsageRecord 逐项核对，不重复计费                      |

## 配置管理

主逻辑不添加厂商专用环境变量。模型和连接走既有连接设置，凭据只存引用。provider descriptor 声明能力、限制、默认值、自托管端点和是否允许刷新。可选依赖仅在已配置时动态导入。策略有版本和生效范围，修改权限立即提升授权代，旧预览失效。未配置时工具发现返回空能力并显示可行降级路径。

建议策略字段为 `maxSteps=32`、`maxReplans=2`、`maxDepth=1`、`maxNoProgress=2`，超时和成本按资源配置。先做无效果影子比较，再按空间逐步启用。凡做 A/B 测试，在 [experiments.ts](../../../packages/contracts/src/experiments.ts) 注册，首变体为对照，沿用 experiments.variant 与 tags。未启用实验时不得改变用户流程。
