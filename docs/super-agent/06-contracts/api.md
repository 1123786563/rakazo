# 公开接口与内部命令

主入口沿用 [threads.send](../../../apps/api/src/routes/threads.ts#L405) 和 [threads.stop](../../../apps/api/src/routes/threads.ts#L534) 的聊天语义。输入框永远只提交一个意图。服务端从同一次 Message 收据派生创建目标的命令键，客户端不得同时另发 goals.create。短答仍为普通消息。已知要长期跟进的显式入口可直接使用在研 goals.create 并关联原私聊。用户控制 Goal 时不能只停聊天线程。

## 九个在研 RPC

以 [AO 原协议](../always-on/interfaces.md)为上游，复用登录和组织、Space、成员实例、Bot 及私聊解析。以下是新增消费方式。标识为不透明字符串，示例省略上游必填域时明确标为片段。目标协议尚非可访问的生产 API。

| 命令           | 输入边界                                                                                                | 返回与并发语义                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| goals.create   | commandId、botId、私聊锚点、instruction、sourceSelections、policySelection、budgetSelection、schedule   | GoalView。相同创建键和相同意图返回原目标，不同意图冲突。客户端不得指定 ownerId                                      |
| goals.get      | goalId、已知 revision 可选                                                                              | 登录重验后返回最新视图或未变化。可选扩展 detail 包含 [PlanView](types.ts)、outcome 与有权限的证据摘要。旧端省略扩展 |
| goals.list     | filter、after、limit                                                                                    | items 和 nextCursor。优先待处理、需核对、运行中，再按近期与稳定 ID。首屏重新读取时按 ID 去重                        |
| goals.command  | [GoalCommand](types.ts) 的 pause、resume、stop                                                          | 首次 applied 或重放原收据。expectedRevision 过时要求回读。stop 不可通过 resume 撤销                                 |
| goals.revise   | commandId、goalId、expectedRevision 与明确修改项                                                        | 返回新投影。缺省保持，清空显式表达。更改执行范围提升 generation，撤权还提升 grantEpoch                              |
| goals.answer   | commandId、goalId、runId、messageId、actionId、approvalVersion、previewDigest、决定。澄清用独立 answers | 只答当前待办，原 Run 恢复。不同终端竞争以数据库第一次有效答复为准。旧预览不可提交                                   |
| goals.review   | commandId、goalId、expectedRevision、actionId、resolution、evidenceRef                                  | 请求独立查单或提交证据。用户取消提醒不能把未知改成成功。新发送是新意图                                              |
| goals.history  | goalId、after、limit                                                                                    | 可见 journal 与计划变化摘要，nextCursor 不透明。大文件单独申请读取权                                                |
| goals.markRead | goalId、commandId、resultVersion                                                                        | 本人已读水位只增不减。不批准，不把外部 accepted 改为 confirmed                                                      |

控制写入示例，读写都使用认证的现有 RPC transport。

```json
{
  "goalId": "41d65634-4d33-40d6-882b-e658beac56ec",
  "commandId": "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  "expectedRevision": "1",
  "op": "pause"
}
```

```json
{ "code": "applied", "revision": "2", "phase": "paused" }
```

重放先核验当前身份范围，再按命令号和规范化摘要取原收据，最后才比较新请求的 expectedRevision。原收据可能比当前状态旧，UI 不回退。改变参数必须用新命令且明确重新确认。服务端按 signed 64 位正整数解析修订，拒绝 0、前导零、浮点和越界，禁止 Number 比较。分页建议 30 项，上限 100，排序游标绑定请求范围和当前身份。

## 内部接口

| 入口                    | 入参与前置条件                                              | 提交或失败                                                                             |
| ----------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `Planner.propose`       | 脱敏 Intent、AbortSignal。只有当前 Attempt 可以发起         | unknown，经严格解析和 DAG 检查后成为 PlanDraft。失败不自动派发                         |
| `commitPlan`            | taskId、goalId、batchId、generation、expectedVersion、draft | 持目标锁，确认 Run 归属，旧图终结、写新步和边、更新目标修订与备份，同事务返回 PlanView |
| `startStep`             | taskId、planRevision、stepKey、sourceDigest、fence          | CAS 领取，直接工具或创建子 Run，提交后立即执行。重复取同一身份                         |
| `acceptChild`           | [ChildResult](types.ts) 与经认证的回传方                    | 校验 childRunId、代数、输入摘要和授权，幂等追加 Evidence。过期回传仅记账               |
| `ConnectorPort.execute` | 服务端 AuthorizedCall 与信号                                | 返回 EffectResult 或域错误。只有经过独立查单权限校验才调用 lookup                      |
| `ComputerPort.transfer` | 有效 ComputerTicket 与接管方                                | 原子替换持有者与 controlEpoch。旧票输入被拒绝。view 只给短时可撤销句柄                 |

不存在开放的“直接跑任意工具”接口。浏览器永远不能提交授权范围、原始密钥、数据库状态或第三方凭证。
