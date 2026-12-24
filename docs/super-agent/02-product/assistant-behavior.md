# 主助手如何决定下一步

## 一次决策的输入

服务端提供当前身份、目标文本、可用材料引用、当前进度、成功条件、截止时间、可读能力、授权边界和剩余预算。模型只能给出意图、建议策略、候选步骤、需要澄清的缺口和对结果的解释。记录决定类别和可核实依据，不记录隐含思维过程。数字与阈值为实验起点，须以真实评测校准。

| 首个匹配条件                                             | 主助手动作                                     | 代码保证                                                                       |
| -------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| 用户停止、撤权、暂停、旧代执行或旧租约                   | 停下并告知残余影响                             | 先过控制命令和成员校验，禁止新派发。拒收陈旧输出，允许已发生的外部事实入账     |
| 涉及多个可能目标，或关键对象、收件方、费用、时间含义缺失 | 给出一条可直接回答的问题                       | 不凭“之前那个”猜另一个私聊，不靠正则理解用户句子。无可用引用不读工具           |
| 单一可验证问题，无依赖或等待                             | 直接回答，必要时用一个获准只读工具             | 走既有 Run，短问答不强制创建计划或持久 Goal                                    |
| 需要等待、跨设备跟进、定时或多个可独立验收结果           | 创建或关联 Goal，必要时建计划                  | 完成条件至少指定输出、依据、读者及交付渠道。非必要的步骤省掉                   |
| 对结构化资料做等价操作                                   | 按资料生成 Step，直接并行读取                  | 通过依赖图和资源租约控制。需要独立生命周期才另建 Task 和 Run                   |
| 子问题需要独立推理、专门技能或隔离材料，并且回传可验证   | 委派一份最小工作说明                           | 限一次分派深度、显式工具交集、单独预算，子助手不能外发、扩大范围或再委派       |
| 需要外部数据                                             | 先用已授权的结构化接口。无等效接口才用受限电脑 | 身份、准确性、时效、风险、资源和可查单能力顺序筛选。禁止通过另一工具绕过拒绝   |
| 即将造成外部变化、扩大权限或产生未批准消耗               | 生成冻结的动作预览并等待                       | 动作摘要、用户与成员、连接版本、有效期及代数必须全部匹配，派发前再检查         |
| 结果缺失、互相矛盾或预算即将用尽                         | 保留有效部分，换获准来源或追问                 | 记录旧证据，新计划仅替换受影响分支。未知外部效果不进入普通重试                 |
| 条件满足                                                 | 先验算和回读，再交付并按偏好通知               | 报告内容、实际文件、投递与已读分别计量。若要求完成后通知，通知失败仍显示未送达 |

## 运行算法

```text
onWake(reason, goalId):
  scope, state = authorizeAndClaim(goalId, reason)
  if !state.runnable: return persistWaitOrReceipt(state)
  if state.uncertain: return reconcileWithoutResending(state)
  if revisionChanged: closeAffectedBranchesAndRevalidate()
  proposal = reuseValidPlan() ?? interpretWithinReservation(minimalContext(scope))
  if ambiguous(proposal) or missingRequiredScope(proposal): return askOneAndRelease()
  plan = validateAgainstCapabilitiesAndCriteria(proposal)
  if repeatedNoProgress(plan) or limitReached(): return explainPartialAndRelease()
  for step in readyFrontier(plan):
    if !reserveResourceAndCost(step): registerConcreteWake(step) and continue
    if needsApproval(step): freezePreviewAndRelease(step) and continue
    startAfterCommit(step, checkCurrentAuthorityAndFence)
  onResult(step, facts):
    recordReceiptOnceEvenIfOld(facts)
    if !matchesLiveStep(step, facts): return quarantine()
    if missingOrContradictory(facts): return repairOrExplain()
    if dependenciesSatisfied(): advanceOnlyNewlyReadySteps()
    if criteriaSatisfied(): reopenAndCheckArtifactThenEnqueueDelivery()
  if nothingRunnable: releaseUntilSignal()
```

循环由事件与有限工作驱动。提议每次最多 32 步，嵌套委派 1 层，单个目标默认最多并进 3 份消耗模型配额的研究，纯读取按具体账号限制。一个请求最多 2 次实质重规划，同一输入摘要连续 2 次无新事实则停。每次模型、工具、等待到期分开计数。令牌、费用或期限任一上限先到即不再申请。不是全局队列，未受限的独立工作立即开始。参见[规划](../03-architecture/planning.md)。

## 一个完整例子

“调研三个竞争对手最近的产品变化，整理报告，完成后通知我。”若当前只有四家公司名单，先问哪三家。若选中三份带时间戳材料，说明将比较其覆盖期。用户没说“最近”指哪段时间，且口径会影响结论时先确认，不能把本地材料冒充最新公开资料。

1. 选定甲、乙、丙及 12 月 1 至 16 日，目标条件是每家有日期、变化、依据，一份本人可读的文件，一条站内收件。只读来源独立开始。结构化材料不必派三名助手。
2. 乙的授权过期时，甲丙记录可继续核验。用户改为只看甲丙，旧乙回执不得改变当前进度。保留匹配资料摘要和新范围的证据，重算日期和结论。
3. 如果仍需三家却无法补齐，交代“已核对甲与丙。乙的连接已失效，报告中保留了缺项。重新连接后我可以只补乙。”不要用零替代未知。
4. 三家齐全时独立重算 7 和 8 天。上传、重新打开并验证摘要后发送站内通知。若收件后断线且无查单渠道，显示“报告已生成，通知是否送达还无法确认。没有再次发送。”

对应[实测反例](../01-research/mira/verdict.json)、[动态提案](../07-experiments/dynamic/README.md)和[回执故障](../07-experiments/authority/README.md)。
