# 计划增量的四张表

[Prisma 草案](plan.prisma)只新增 AgentPlan、AgentStep、AgentStepDependency、AgentEvidence。**禁止直接将 Prisma 差异作为完整迁移。** 在真实 PostgreSQL 对照中，只执行差异能写入第二份活动计划。补齐[首轮 SQL](../06-contracts/plan.sql)的部分唯一索引后，同一条语句被 `23505` 拒绝。

沿用[首轮数据归属](../06-contracts/database.md)和[在研事务](../always-on/database.md)。现有 Task 保存工作，Run 与 Attempt 保存执行和租约。Goal、GoalBatch、GoalJournal、目标动作、检查点、用量与 Outbox 仍由 Always-on 负责。内容留在[文件与版本](../../../packages/db/prisma/schema.prisma#L2843)、[成员记忆](../../../packages/db/prisma/schema.prisma#L2503)及受控来源中。新表只存图、引用与核验事实。

## 关系与查询

| 模型及物理表                                                       | 标识和关系                                                                                                                                                                              | 供何处查询                                                                                                      | SQL 额外保障                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [AgentPlan](plan.prisma#L2) · `agent_plans`                        | 主键 taskId、revision。taskId 指向 [Task.id](../../../packages/db/prisma/schema.prisma#L1744)。goalId、batchId 同时指向 [GoalBatch 联合键](../always-on/08-tasks/database/TASK-0031.md) | `agent_plan_history` 按 goalId、batchId、revision 降序回读。generation 截断旧目标，version 保护当前图的可见修改 | revision、generation、version 均为正。phase 受限。仅 phase 为 active 时按 goalId 唯一 |
| [AgentStep](plan.prisma#L21) · `agent_steps`                       | 主键 taskId、revision、key。前两列指向图。key 映射 `step_key`。childRunId 可空唯一，指向 [Run.id](../../../packages/db/prisma/schema.prisma#L1795)                                      | `agent_step_ready` 仅索引 ready 的 taskId、revision、step_key。多个无子运行的步骤可同时存在                     | key 长度 1 至 96。mode、state 受限。attemptNo 从 0 起，无负值                         |
| [AgentStepDependency](plan.prisma#L41) · `agent_step_dependencies` | 主键 taskId、revision、stepKey、requiresKey。`DependentStep` 定位下游，`RequiredStep` 定位前置。两端共享同一任务和版本                                                                  | 主键查前置，`agent_dependents` 以 taskId、revision、requiresKey 查后继                                          | 禁止自指。多节点环由[提交前图校验](schemas.ts)拒绝                                    |
| [AgentEvidence](plan.prisma#L54) · `agent_evidence`                | 主键 taskId、revision、stepKey、evidenceKey。前三列指向同版步骤。sourceRef 和可空 resultRef 指向受控对象                                                                                | 按主键前缀读同一步的候选和判定。observedAt 映射带时区的时间戳                                                   | digest 为 64 位小写十六进制。verdict 只允许 candidate、verified、rejected             |

`step_key` 在步骤模型和服务接口中叫 `key`，在边与证据表中叫 `stepKey`。子结果的 `evidence[].key` 落到 `evidenceKey`。证据同键同内容取原收据，异载不得覆盖。核验结论只由核验器写入。`source_digest` 在首轮 SQL 只要求非空，首轮 PG 夹具使用 `source1`。本轮服务要求 64 位摘要。正式接入前要对真实来源算法与历史值做一次对照。

### 复用现有关系

[校验脚本](validate-prisma.mjs)复制完整工作区 schema，只在副本加入三个反向字段。Task 与 GoalBatch 各加 `agentPlans AgentPlan[]`，Run 加 `agentStep AgentStep?`。源文件保持不变。直接对片段单独执行 validate 会缺父模型。

本轮主仓尚无 GoalBatch。脚本按在研卡在前后两个副本里均放入只含 `goalId` 和 `batchId` 的候选键，临时映射为 `goal_batches`。这使差异只包含新四表。数据库实验将生成的这一条外键目标映射为[实验库的 ao.batches](../always-on/lab/schema.sql#L54)。没有新建第二份目标或批次。上游合入后使用实际模型，复核物理列名、引用动作、反向字段与 RLS。

## 事务边界

锁顺序沿用 [Always-on 事务表](../always-on/database.md)。先核对组织、空间、原成员、私聊和资源范围。涉及钱包、Routine 或 Thread 时先按各模块要求取锁，然后按 Goal、批次及 Run、计划、步骤、动作与当前授权的顺序锁定。多条记录按稳定键排序。持锁期间不调用模型或外部接口。

| 写入方           | 同一事务内核对与写入                                                                                                                                                                                                   | 提交之后                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `commitPlan`     | 锁 Goal 与当前批次，核对根 Run.taskId、空间、成员、线程、generation、expectedVersion。先按原请求摘要查收据，再对新请求比较版本。旧图改 superseded，写新图、步骤和边、journal、目标修订及带键后备作业。任一失败整体回滚 | 当前进程立即启动就绪步骤。只发布无正文的变更                                     |
| `startStep`      | 核对 active、四项执行版本、来源摘要、完整前置、预算与当前授权。条件更新 ready 到 running，返回行数必须为 1。记录尝试、必要的子 Run 与后备键                                                                            | 获得执行权的一方立即工作。零行回读或退出                                         |
| `acceptChild`    | 核对子运行、冻结输入、原授权、当前 fence 和图版。候选证据与步骤推进原子提交。只有全部前置成功的后继变为 ready                                                                                                          | 迟到结果不能推进新图。重复回传只读原收据                                         |
| 答复、动作与结算 | Approval Service 进入 T5。动作领取与回执分别进入 T3 和 T8。T6 写结果引用、检查点、输入确认、发件意图与下一次后备。未知效果保留原动作号                                                                                 | 授权重验后再外发。回包丢失时先查单。文件字节先暂存并回读，失败孤儿由文件模块回收 |

外键无法证明根 Task 与批次的 Run 属于同一空间，也无法证明旧租约仍有效。服务端写路径仍需事务内关联检查。RLS 按 `ao.goals` 的原成员与私聊可见性筛计划，三张子表再依赖同版计划。普通请求只能经授权读模型取得裁剪结果。真实迁移还须同步[行级策略注册](../../../packages/db/src/database/row-security.ts#L114)，用应用身份和服务写身份分别验证。

## 升级和降级

1. **先兼容清理。** 本草案按首轮 SQL 保留 `NO ACTION`。测试中删除无关的 Run 成功，删除仍被引用的子 Run 和根 Task 均被 `23503` 拒绝。先让清理代码识别这些引用。未决效果须保留可核对的最小凭据。旧清理器仍可能运行的部署窗口保持新写入关闭。
2. **仅加结构。** 在上游模型可用后新增迁移，依次建图、步、边和证据。补齐 11 条 CHECK、两个部分索引及行级策略。先以关闭写入的形式部署，验证上一版聊天、任务与清理路径。已有普通聊天不回填计划，旧 Run 不需要新字段。
3. **分段开放。** 先授权读取，再开放只读步骤，随后开放子运行和带效果的动作。每步核对孤立边、跨代写入、同目标活动数、重试收据与实际接收次数。发现双发或可见性错误先关闭对应入口。
4. **回退时先停新写。** 由兼容执行器排空已有批次，冻结未知外发并核对收据。保留四表和动作历史。未解决清理冲突时，不能把全量回退到旧二进制当成已验证可用的路径。后续如要移除列或表，另作首行 `-- deferred` 的迁移，待删列预先允许空值或设置默认值。

## 实验与结果

实验假设是四表关系可嵌入当前完整 Prisma 模型，且物理列与首轮 SQL 保持一致。比较对象为生成的迁移差异和原始 `plan.sql`。执行环境为[仓库锁定](../../../pnpm-lock.yaml)的 Prisma 7.10.1、pg 8.23.1 及已有共享 PostgreSQL 18.7。基准提交与设计文件版本见[依据](interfaces.md)。

```sh
p=docs/super-agent/05-contracts
node "$p/validate-prisma.mjs"
node docs/super-agent/07-experiments/postgres/shared.mjs A node "$p/verify-postgres.mjs"
```

第一条离线执行。脚本实跑 `prisma validate --schema` 和 `prisma migrate diff --from-schema ... --to-schema ... --script`，在 `.tmp/sa-audit/phase2/contracts/prisma-*/` 留下完整副本、日志和 migration.sql。该版引擎在缺少 datasource 时曾返回空差异且退出码为零。脚本使用未连接的回环占位配置，检查实际生成的表、外键和索引。

第二条只在已运行的本机共享实例上执行。它用现有包装器申请独立临时库，[PG 验证](verify-postgres.mjs)仅接受该格式的空库。加载[最小父表](../07-experiments/postgres/base.sql)、Always-on 实验 DDL 及[合成记录](../07-experiments/postgres/fixture.sql)。同一事务中先建生成版，再回滚到父表保存点，改建首轮 SQL 版。结束时回滚并确认 public 无表，外层释放测试库。没有启停容器。

| 必须通过的对照                                           | 两个干净回合的[实测记录](verification.json)                                                                                             |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 原基线、合并、恢复三次 validate 成功。破坏任一模型要失败 | 缺 Task 反向关系、childRunId 改为 Int、双向边缺名称、缺 Evidence 反向关系都返回 P1012                                                   |
| 增量不能创建父表或改既有表                               | 只创建四表。31 列的次序、类型、可空性与默认值，4 个主键、7 个外键、7 个完整索引一致                                                     |
| 明确标出 Prisma 未覆盖的限制                             | 仅差异版允许第二份 active。原 SQL 有 11 条 CHECK 及 `agent_plan_active`、`agent_step_ready` 两个部分索引                                |
| 普通读角色隔离                                           | 本人读到 1 图、2 步、1 边、1 证据。换用户、空间、成员实例三组均为全零                                                                   |
| 唯一性、检查条件、外键和事务                             | 重复子运行、重复活动图返回 23505。负尝试号、非法模式、坏摘要、自环返回 23514。悬空批次、边和证据返回 23503。跨版边失败后只有原版 active |

实测覆盖局部结构、权限与回滚。全量产品迁移、真实上游合并、旧版二进制混跑、持久任务交接及对象清理仍待产品验证。多连接争用另见[首轮数据库实验](../07-experiments/postgres/README.md)。
