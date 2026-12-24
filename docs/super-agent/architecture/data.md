# 数据库、部署与切换

持续委托的执行语义以 [Always-on 生产设计](../always-on/README.md)为准。见[状态机和时序](../always-on/state-machines.md)、[数据库边界](../always-on/database.md)与[实测结果](../always-on/experiments.md)。

现有 Prisma schema 是权威来源。下列为拟追加的独立模型片段，先不向旧模型添加必需字段。ID 由服务端生成。计划层的 version 是命令乐观锁，revision 是不可变的计划代数。Task、Run 和 Thread 的身份在写入时由后端查出，忽略客户端传来的租户。

```prisma
model AgentPlan {
  taskId String @id
  spaceId String
  version Int @default(1)
  revision Int @default(1)
  phase String
  budget Json
  updatedAt DateTime @updatedAt
  steps AgentStep[]
  @@index([spaceId,phase,updatedAt])
}
model AgentStep {
  taskId String
  revision Int
  key String
  plan AgentPlan @relation(fields:[taskId],references:[taskId],onDelete:Cascade)
  requires String[]
  objective String
  childRunId String? @unique
  state String
  sourceDigest String
  outputRefs String[]
  @@id([taskId,revision,key])
  @@index([taskId,revision,state])
}
```

单次计划仍按 Task 管理。持久委托通过独立 Goal 和批次关联 Run。原 AgentInbox 与 AgentDelivery 草图分别对应 [inbox](../always-on/lab/schema.sql#L64) 与 [outbox](../always-on/lab/schema.sql#L147)，只建一套。正式迁移补齐计划至 Task 和步骤至 Run 的关系。子 Run 置空保留已完成事实，不能据此重做外部动作。所有查询都要按空间、成员关系和资源权限重新鉴权。

## 事务与竞争测试

- 先取根任务和版本，再按步骤键排序锁定；写入要求匹配 leaseFence 和 version。更新零行则回读。禁止事务持锁跨模型调用。历史计划只读，缺失计划的旧任务继续沿旧执行链。
- 批准流程读取原始 ExternalEffect，校验规范化动作、目标连接、输入摘要、有效期与成员。条件写入一次决定并提高版本。动作真正提交前重新授权。对账以逻辑操作键为准，不能按 attempt 重新生成。
- 收件去重、任务变化、事件追加和备份同事务。交付认领按 fence 加一；结果未知时不能简单把过期认领等价为可重发。保留回执的时间至少覆盖来源重放窗口，实际期限由数据政策决定。
- 必测双连接竞争派发、审批、取消与最后一个子结果、旧进程写入、旧代码读新库、清理成员后断开订阅。SQLite 样例不能替代这些 PostgreSQL 事务测试。

## 发布顺序与回滚

1. 在隔离数据库做只增迁移；旧 API 和 worker 跑原有测试。无历史计划强制回填。
2. 先部署能识别新事件的读取方与恢复端，入口保持关闭。新类型的工作只发给支持该版本的执行方。混合版本期间沿用旧命令。
3. 仅测试空间开启，先读新投影，再启用计划，最后分别开放外部连接、计算与主动通知。新旧执行路径不可同时操作同一目标。
4. 出现越权、重复外部操作、丢任务或恢复循环立即停止新分派，保留回执和资源清理。旧端继续读取原记录，新计划排空或暂停。回滚应用不删表；未来删除按仓库 deferred 流程执行。
5. 自托管最小部署使用现有 API、Postgres、Worker 与已配置模型。无外部提供方时保留问答和已授权的内部工具。跨端文件需可持续存储。Cube 使用独立 KVM 主机，连接网关分开部署。配置通过描述符与共享连接设置管理。
