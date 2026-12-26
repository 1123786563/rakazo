# 企业 Agent 与工作流平台接口

[ADR-021](../08-decisions/ADR-021.md) 已确定首版使用 Pi 与 Rakazo。以下是**后端可选契约**，独立于 [十四个基础服务](interfaces.md) 和客户端 RPC。现阶段只提交[可执行类型、Zod 校验与调用原型](enterprise.ts)及[兼容实验](../07-experiments/pi-first/README.md)。未启用时不解析厂商包，不创建实例，不访问企业平台。

## 什么时候调用

| 用户目标                               | 选择者                                 | 执行路径                                                         |
| -------------------------------------- | -------------------------------------- | ---------------------------------------------------------------- |
| 个人调研、员工整理已授权文件           | 主助手提出目标，Rakazo 校验            | Pi 加原生依赖图。普通企业账号沿用同一路径                        |
| 使用组织发布的采购分析助手             | 管理员绑定能力，后端确认成员和版本有效 | 一个只读步骤交给 `EnterpriseAgentProvider.propose`，返回候选引用 |
| 继续组织已发布的报销流程               | 服务端解析已授权流程和固定版本         | 一个业务步骤绑定一个远端实例，暂停后经本地审批继续               |
| 明确要求企业能力但该组织未配置或已撤权 | 后端拒绝                               | 说明缺失的能力。保留已完成结果，禁止静默切换提供方或重发         |

```mermaid
flowchart LR
  A[统一助手] --> P[Pi 提案]
  P --> R[Rakazo 校验与调度]
  R --> N[原生步骤或 Pi 子运行]
  R -.组织显式授权.-> G[能力绑定和版本检查]
  G -.只读委派.-> E[EnterpriseAgentProvider]
  G -.托管一个步骤.-> W[EnterpriseWorkflowProvider]
  W -.等待.-> H[原 Run 审批与重新鉴权]
  H -.同一实例.-> W
  E -.候选.-> V[本地证据核验]
  W -.状态与候选.-> V
  N --> V
  V --> S[本地工具闸门与交付收据]
  S --> D[AG-UI 授权投影与三端展示]
```

## 接口归属与消息

- **本地控制信息**　`Authority` 固定组织、空间、发起人、目标、任务、步骤、Run、Attempt、generation、grantEpoch、planRevision、fence、动作号、绑定与 bindingRevision、定义版本、实例和输入摘要。它由受信服务拼装，永远不采信客户端或模型提供的同名字段。审批人可以和发起人不同，当前审批身份由 `approvalService.answer` 及角色目录重查。
- **供应商输入**　`Assignment` 只含协议版本、已映射定义和实例标识、命令号、截止时间、目标引用、授权材料引用、结果槽与费用上限。实际读取经过服务端代理，按引用逐次重验权限。禁止把连接密钥、完整消息历史、可执行闭包、任意路径或 URL 发给模型。`AbortSignal` 在进程内传递。
- **供应商输出**　`Candidate` 必须指向原实例和预分配结果槽，来源只能取自本次分派。读取结果后后端另验摘要、覆盖、时效和事实。只有经 `taskService.commitPlan` 接收的提案可执行，只有本地证据与收据满足要求才置完成。平台不能写 Goal 或发布业务终态。
- **装配**　首版不创建产品注册项。将来把类型放入 `packages/adapter-kit/src/super-agent/enterprise.ts`，调用和授权装配放入 `packages/adapters/src/super-agent/`。Mastra 的描述符、动态导入和协议翻译仅在 `packages/adapters/src/providers/agent/mastra/` 与 `packages/adapters/src/providers/workflow/mastra/`。共享连接设置指定已认证绑定。连接、凭证或实现改变时递增 bindingRevision。相同版本在不同进程重新加载后仍可识别，正在执行的写请求如遇版本变更则先查单。厂商类型不进入公共契约、数据库或前端。无需新增 workspace package。

| 命令      | 输入与输出                 | Mastra 兼容映射及约束                                                                                                               |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `propose` | Assignment → Candidate     | 单次 `Agent.generate`，无真实写工具和持久调度，超时后丢弃晚到结果                                                                   |
| `start`   | Assignment → Observation   | `createRun({runId: instanceRef}).start`。先记实例再发出。相同业务动作不可创建第二个实例                                             |
| `inspect` | Target → Observation       | `getWorkflowRunById`。适用于恢复、回执丢失和取消后核对，无权查单则继续待核对                                                        |
| `resume`  | Continuation → Observation | `resume` 指明原 step。必须匹配本地保存的 checkpoint、审批版本、预览摘要、决定和已提交收据。显式注入当前审批身份，禁用快照里的旧身份 |
| `cancel`  | Target → Observation       | `cancel` 后仍查状态。取消请求和已生效结果分别保留，不能承诺外部回滚                                                                 |

`Observation` 仅含 running、waiting、candidate、failed、cancelled、uncertain。waiting 在 v1 限审批。其他长等待继续由本地步骤处理。`DISABLED`、`NOT_VISIBLE`、`STALE_REVISION` 与 `INVALID_INPUT` 停止派发。`EVIDENCE_INVALID` 隔离结果，`CANCELLED`、`TIMEOUT`、`UNAVAILABLE` 由现有预算与只读策略处理。发送变更命令后丢失回执、撤权或收到错误结果槽时均进入 `UNCERTAIN`，先查原实例。任何响应都不能自动触发第二次有副作用的操作。

## 正式接入时的持久化顺序

1. **认领**。在 PostgreSQL 同一事务锁定现有步骤、AO 动作与授权。按 `(organizationId, spaceId, bindingRef, actionId)` 唯一绑定输入摘要、definitionRef、definitionVersion 与随机 instanceRef。另约束 `(bindingRef, instanceRef)` 唯一。变化后的意图冲突，重领 Attempt 更新本地 fence 并继续核对旧实例。提供方不持有父任务租约。
2. **派发**。先记 `commandRef`、请求摘要和 keyed 后备，再提交并立即调用。每个命令只允许一次从 prepared 变到 sending。相同命令重放只返回已知结果或进入查单。`instanceRef` 在 start、resume、inspect、cancel 间固定，新的授权动作使用新的 commandRef。流程定义升级只影响新实例。
3. **等待**。保存 checkpointRef 和本地审批消息，释放运行资源。等待期间零模型调用。外部回调由适配器验签，按绑定、实例、事件 ID 去重，重读权威状态后再处理。回调只唤醒，客户端接收无正文通知后授权重读。
4. **恢复**。审批事务只接受一次当前版本决定。新 Attempt 必须由受信后端重建绑定并重新鉴权。拒绝只结束该请求，远端技术成功不代表业务批准。撤权后禁止继续执行，按专门控制权限核对或取消旧实例。若无控制权限，保持待核对并升级人工处置。
5. **接收**。回传时再次核对租户、代数、审批和租约，验证结果槽和实际内容。原子写本地证据、步骤与投影通知。发现未知效果时只准对账。按租户保留策略删除临时字节与不再需要的外部句柄，保留最小审计摘要和幂等凭据。

**范围边界**　上述数据库约束属于企业接入条件，首版四表迁移不变。实验中的 `Permit` 模拟事务重读，`invoke` 校验请求和返回值。它没有实现生产租户目录、跨进程事务或正式远端认证。没有签收前，业务不得将企业适配装入默认路由。
