# 谁能宣告完成

| 对象                | 语义与基数                                                                                          | 终态所有者                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Conversation        | 映射一个 Thread 和历史代数。有零至多个 Goal。Message 为对话证据                                     | Thread 拥有显示与可见性。清空历史不证明目标已停止                                                              |
| Goal                | 一份可延续的委托，绑定所有者、成员关系实例、锚点、授权和预算。有零至多个串行协调 Batch              | AO Goal 行拥有 phase 与 revision。单次成果记录为 latestResult，持续委托完成一批后回 idle，显式 stop 才不可恢复 |
| Batch               | 一次连续收件的协调单位。有一个根 Run，允许在创建前或清理后引用为空                                  | 每 Goal 只有一个 open。结算必须交代已消费的输入与剩余唤醒                                                      |
| Task                | 既有单轮工作单位。根 Task 可有多个历史计划修订。子工作只有独立执行权、预算或工具范围时才独立建 Task | 既有任务结算逻辑拥有其状态。根任务的业务成果另以验证记录判定                                                   |
| Plan / Step         | 一份有界计划和若干执行点，依赖以同版边表示                                                          | 当前计划由数据库唯一约束和事务维护。步骤成功只代表本步承诺兑现                                                 |
| Run / Attempt       | 一次被调度的执行和每次实际认领。Run 可因等待释放执行权                                              | 现有 RunExecutor 和生命周期函数。Attempt 的 fence 保护持久写，无法回滚在途外部请求                             |
| Grant / Effect      | 用户允许做什么，与外部已发生什么，两类事实                                                          | 有效授权看成员、政策与当前代数，效果看原动作与可信回执。撤权后允许记录已发生的事实                             |
| Artifact / Delivery | 报告内容与向某人交付特定版本                                                                        | 文件由 ArtifactStore 与元数据共同确认，通知由 Outbox 负责。已读位置不推导外部送达                              |

## 版本不能混用

- `historyCompactionGeneration` 隔离被清除的对话。`Event.seq` 是该线程的显示顺序。
- `goal.revision` 是授权投影修订。命令带 expectedRevision，返回非零十进制字符串。journal 和命令收据一起提交。
- `generation` 截断旧执行，`grantEpoch` 截断授权，连接换绑时还需独立的 connectionVersion 与 source.epoch。以上任一过时均不能得到新写权。
- `AgentPlan.revision` 是根 Task 下的整数图版本。`version` 是可见变更的乐观锁。`attempt.fence` 防旧执行者提交。`controlEpoch` 只管理电脑输入。
- `actionId` 代表稳定业务意图，跨重排不变。`resultVersion` 绑定报告字节和来源清单。不同内容不会沿用旧预览或键。事件游标不透明且不能作时间比较。

## 判定函数

`verified = allRequiredStepsSucceeded && evidenceFresh && claimChecksPass && requiredArtifactReadable`。无文件要求时最后一项为空真。`delivered = verified && allRequiredRecipientsSatisfied`，站内收件以可见的唯一收件记录判定，外部按渠道支持的 accepted 或 confirmed 明确标注。单独“已通知”不能宣告对方已读。缺证据为 partial 或 failed，未知写入进入 review，暂停和停止仍保留旧回执。机器可读的实体约束与保留见[数据库](../06-contracts/database.md)。
