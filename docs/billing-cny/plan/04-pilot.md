# 恢复、对账与按量验收 · R31–R40

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [上一组](03-settlement.md) · [下一组](05-membership.md)

**交付边界。** 复现两笔完整的离线试单。分别列出本地结果与尚缺的商户或真实模型证据，按渠道决定能否对外开放。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

[R31](#r31) · [R32](#r32) · [R33](#r33) · [R34](#r34) · [R35](#r35) · [R36](#r36) · [R37](#r37) · [R38](#r38) · [R39](#r39) · [R40](#r40)

## R31

**订单授权、成本证据和异常查询** · M1 按量付费 · 本轮合计最多 10 人时

### R31-A

**新增网关执行根子关系、调用索引与网关请求唯一约束，保留历史代次** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D07](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R11-A](02-authorization.md#r11-a)、[R21-A](03-settlement.md#r21-a)、[R28-A](03-settlement.md#r28-a)。交给 [R32-A](#r32-a)、[R32-B](#r32-b)、[R35-A](#r35-a)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_31/migration.sql`
- 操作　同一根请求写入两条不同子尝试，再以不同组织重放原请求约束，确认证据不能串用。
- 通过条件　同一调用可有多条不同尝试。
- 反例或限制　同网关同请求不能跨组织复用。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R31-B

**按授权范围分页读取网关父子记录，保留明确的证据缺口** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R17-B](02-authorization.md#r17-b)、[R23-B](03-settlement.md#r23-b)。交给 [R32-B](#r32-b)、[R33-B](#r33-b)、[R36-B](#r36-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/logs.ts`
- 操作　读取离线两页日志，只追同一网关绑定的父子记录，不写钱包，不依赖同轮新表。
- 通过条件　父失败、子成功能找到同组唯一计量。
- 反例或限制　404 视为待查，两个冲突成功不得任选。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/logs.test.ts`

### R31-C

**返回当前可买商品和余下日额度，只读取已获准的入口** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R06-C](01-foundation.md#r06-c)、[R19-C](02-authorization.md#r19-c)、[R20-C](02-authorization.md#r20-c)、[R21-C](03-settlement.md#r21-c)、[R23-C](03-settlement.md#r23-c)。交给 [R32-C](#r32-c)、[R36-C](#r36-c)。
- 已有入口 `apps/api/src/billing/billing.ts`
- 操作　调用现有充值资格与限额函数，过滤服务端商品和动作，保留原单恢复资格。
- 通过条件　跨日已确认付款计入实际支付日，默认档 ¥50。
- 反例或限制　过时商品或旧美元入口不能绕过当日上限。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing.postgres.test.ts`

### R31-D

**从已有渠道能力按账日启动一次导入并留下恢复键** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R30-D](03-settlement.md#r30-d)。交给 [R32-D](#r32-d)、[R34-D](#r34-d)。
- 规划落点 `apps/api/src/billing/bill-import.ts`
- 操作　以一个账日为输入立即调用离线账单适配器并保存重试键，原文件重放不新建案件。
- 通过条件　文件重投命中已有版本，只产生一次差异。
- 反例或限制　换商户或修订文件不覆盖已核证据。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/bill-import.postgres.test.ts`

### R31-E

**把成员账单已有查询改为实扣和冻结分栏，按币种返回微元字符串** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R15-A](02-authorization.md#r15-a)、[R29-E](03-settlement.md#r29-e)。交给 [R32-E](#r32-e)、[R36-E](#r36-e)。
- 已有入口 `packages/db/src/billing/member-budget.ts`
- 操作　同一成员准备一笔已扣和一笔未决，按权限只返回其当前组织和预算窗口。
- 通过条件　成员本月已用和待确认可分别计算。
- 反例或限制　不得把另一组织与运营自费计进成员消费。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/member-budget.postgres.test.ts`

## R32

**模型待核时钟、用户消费查询和终端权限** · M1 按量付费 · 本轮合计最多 10 人时

### R32-A

**首次缺证据时固化待核起点，定时恢复只推进原版本** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R23-A](03-settlement.md#r23-a)、[R27-A](03-settlement.md#r27-a)、[R27-D](03-settlement.md#r27-d)、[R30-D](03-settlement.md#r30-d)、[R31-A](#r31-a)。交给 [R33-A](#r33-a)、[R34-A](#r34-a)、[R34-B](#r34-b)。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　用可控时钟从首次待核时间推进至 15 分钟，再重启一次，核案件数和终止时刻。
- 通过条件　第 15 分钟仅一条人工待处理事实。
- 反例或限制　重复调度或进程重启不推迟 24 小时截止。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R32-B

**通过原绑定、原价及完整用量恢复受管分录，禁用旧估算回退** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R24-B](03-settlement.md#r24-b)、[R29-A](03-settlement.md#r29-a)、[R31-A](#r31-a)、[R31-B](#r31-b)。交给 [R33-B](#r33-b)、[R34-A](#r34-a)、[R34-B](#r34-b)。
- 已有入口 `packages/adapters/src/models/credits/model-credit-reconciler.ts`
- 操作　用已经归属清楚的执行记录恢复一条原分录，读取旧快照，不按最新目录收费。
- 通过条件　R1 结算为 37440，更新为 R2 也不改变。
- 反例或限制　不匹配 VK、断流或只有总数 0 均不形成实扣。
- 验证　`pnpm test:integration --spec=packages/adapters/src/models/credits/model-credit-reconciler.postgres.test.ts`

### R32-C

**将商品、订单和余额读取映射到新 CNY 契约，按当前组织裁剪** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R10-C](01-foundation.md#r10-c)、[R28-C](03-settlement.md#r28-c)、[R31-C](#r31-c)。交给 [R33-E](#r33-e)、[R34-C](#r34-c)、[R34-E](#r34-e) 等后续卡。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　将上轮查询结果投影为已定义的 CNY 接口，先对比管理员与普通成员的返回差异。
- 通过条件　管理员能读可退与在途额，成员只见许可字段。
- 反例或限制　账号切换或失去权限无法继续读取旧单。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/account.postgres.test.ts`

### R32-D

**增加只读人民币对账差异与原单追溯输出** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R31-D](#r31-d)。交给 [R33-D](#r33-d)、[R34-D](#r34-d)、[R34-E](#r34-e)。
- 已有入口 `apps/api/src/cli/admin/billing-commands.ts`
- 操作　沿用已有管理命令权限，只读输出一条未匹配流水的原因、分值和非密引用。
- 通过条件　显示渠道、币种、金额和处理状态而无凭证。
- 反例或限制　未授权操作者或非当前商户不能查成本明细。
- 验证　`pnpm exec vitest run apps/api/src/cli/admin/billing-commands.test.ts`

### R32-E

**人民币累计上限命令带单位解析与精确显示** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R28-E](03-settlement.md#r28-e)、[R31-E](#r31-e)。交给 [R38-A](#r38-a)。
- 已有入口 `apps/api/src/cli/model-credit-cap.ts`
- 操作　用一个精确到微元的金额读写试点上限，旧命令保持原币种，禁止隐式换算。
- 通过条件　以微元读取并显示 6 位人民币值。
- 反例或限制　原美元命令不能隐式写人民币组织。
- 验证　`pnpm exec vitest run apps/api/src/cli/model-credit-cap.test.ts`

## R33

**隔离商店、待核超时和账单修复** · M1 按量付费 · 本轮合计最多 10 人时

### R33-A

**为超时释放核对原分配并按到期状态反向归还** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R22-A](03-settlement.md#r22-a)、[R27-A](03-settlement.md#r27-a)、[R32-A](#r32-a)。交给 [R34-A](#r34-a)、[R44-A](05-membership.md#r44-a)。
- 已有入口 `packages/db/src/billing/model-credit-lots.ts`
- 操作　在跨期预占中分别还回已过期赠额和永久本金，检查过期批次仍不可用。
- 通过条件　有效本金恢复，已到期权益直接失效。
- 反例或限制　不得把过期权益重建成永久本金。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-lots.postgres.test.ts`

### R33-B

**补查时按网关 ID、虚拟凭证、路由组、时窗核对所有成功候选** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 离线 · 常规复核
- 前置　[R27-B](03-settlement.md#r27-b)、[R31-B](#r31-b)、[R32-B](#r32-b)。交给 [R34-B](#r34-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/logs.ts`
- 操作　先给出唯一合法的成功子请求，再加一条冲突成功记录，必须从可恢复变为待核。
- 通过条件　唯一匹配子请求可恢复原调用。
- 反例或限制　跨 VK、错误模型和多条矛盾成功只能转核查。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/logs.test.ts`

### R33-C

**处理渠道已退但可用本金不足或退款早到的例外** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R28-A](03-settlement.md#r28-a)、[R29-C](03-settlement.md#r29-c)、[R30-D](03-settlement.md#r30-d)。交给 [R35-D](#r35-d)、[R47-C](05-membership.md#r47-c)。
- 规划落点 `apps/api/src/billing/refund-service.ts`
- 操作　给渠道实退大于可回收本金的原单留存一次异常，只列欠缺的原单部分。
- 通过条件　保留渠道实退与未冲减差额，创建一次受限人工核查。
- 反例或限制　不向其他组织或无关批次冲账。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/refund-service.postgres.test.ts`

### R33-D

**为人工重查增加权限、原因、版本和审计记录** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D01](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R30-D](03-settlement.md#r30-d)、[R32-D](#r32-d)。交给 [R34-D](#r34-d)、[R40-D](#r40-d)。
- 已有入口 `apps/api/src/cli/admin/model-credit-requeue.ts`
- 操作　通过原管理入口登记一次带理由的重查，重复提交同一动作键，不能越过平台承担终态。
- 通过条件　有权限的新修订可以重查一笔未知调用。
- 反例或限制　平台已承担或操作版本过期时不追扣。
- 验证　`pnpm test:integration --spec=apps/api/src/cli/admin/model-credit-requeue.postgres.test.ts`

### R33-E

**检查人民币组织下商店 SKU 或不可购买降级，保留恢复购买** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R07-E](01-foundation.md#r07-e)、[R17-E](02-authorization.md#r17-e)、[R32-C](#r32-c)。交给 [R37-E](#r37-e)。
- 已有入口 `apps/mobile/lib/billing/store-billing.ts`
- 操作　为受限商店包返回仅查看或恢复购买的状态，沿用已验证的原生购买路径。
- 通过条件　商店管理状态来自已验证凭据。
- 反例或限制　旧美元套餐不得作为人民币支付动作返回。
- 验证　`pnpm exec vitest run apps/mobile/lib/billing/store-billing.test.ts`

## R34

**到期释放、网关恢复注册和通知失效** · M1 按量付费 · 本轮合计最多 10 人时

### R34-A

**24 小时缺证据时锁原分录，追加平台承担原因，按原批次只释放一次** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R32-A](#r32-a)、[R32-B](#r32-b)、[R33-A](#r33-a)。交给 [R35-B](#r35-b)、[R38-A](#r38-a)、[R39-A](#r39-a)。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　让明确回执与 24 小时释放竞争同一行，只有一个事务获得终态，晚到证据只补成本。
- 通过条件　待核 23 小时 59 分仍冻结，满 24 小时释放，晚到证据只记成本。
- 反例或限制　与确证回执竞争不允许既扣款又释放。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R34-B

**在运行时装配中注入受管调用的恢复读取器，验证实际补查** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R32-A](#r32-a)、[R32-B](#r32-b)、[R33-B](#r33-b)。交给 [R35-B](#r35-b)、[R38-B](#r38-b)。
- 已有入口 `packages/adapters/src/runs/assembly/run-runtime.ts`
- 操作　将已验证的读取器注入一个真实运行时入口，模拟中断后读取原分录恢复。
- 通过条件　停止网关后保留冻结，恢复后按原调用补查。
- 反例或限制　移除注入后能检测未恢复调用，禁止重发模型。
- 验证　`pnpm test:integration --spec=packages/adapters/src/runs/assembly/run-runtime.postgres.test.ts`

### R34-C

**在确认入账提交后发送空变更通知，重复读取按版本恢复** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R11-E](02-authorization.md#r11-e)、[R16-C](02-authorization.md#r16-c)、[R17-C](02-authorization.md#r17-c)、[R21-C](03-settlement.md#r21-c)、[R21-E](03-settlement.md#r21-e)、[R30-C](03-settlement.md#r30-c)、[R32-C](#r32-c)。交给 [R35-C](#r35-c)、[R37-C](#r37-c)、[R38-E](#r38-e) 等后续卡。
- 规划落点 `apps/api/src/billing/apply-payment.ts`
- 操作　只在事务成功提交后发布空信号，复用已有主题，回滚和未授权接收者作对照。
- 通过条件　到账后同组织有权限用户重读到新余额。
- 反例或限制　回滚、重复通知或来宾不泄露订单数据。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/apply-payment.postgres.test.ts`

### R34-D

**注册到期账日与异常重查任务，核对任务代次** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R31-D](#r31-d)、[R32-D](#r32-d)、[R33-D](#r33-d)。交给 [R37-D](#r37-d)、[R40-C](#r40-c)、[R40-D](#r40-d)。
- 规划落点 `apps/api/src/billing/bill-import.ts`
- 操作　从现有定时入口触发一次隔离账日核查，重放旧版本后检查新案件不被关闭。
- 通过条件　账单修订生成新核查记录，失败可重试。
- 反例或限制　旧代次晚到不能重发权益或关闭新案件。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/bill-import.postgres.test.ts`

### R34-E

**将账本、退款和查询的旧美元输出改成带币种的只读投影** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R32-C](#r32-c)、[R32-D](#r32-d)。交给 [R39-E](#r39-e)。
- 已有入口 `apps/api/src/cli/admin/billing-commands.ts`
- 操作　将一组 CNY 和 USD 项并排列出，保持原币种显示，阻止旧指令写入新钱包。
- 通过条件　1000000 微元与 1 元一致，旧 USD 另列。
- 反例或限制　未标单位的原退款命令不能改 CNY 余额。
- 验证　`pnpm exec vitest run apps/api/src/cli/admin/billing-commands.test.ts`

## R35

**采购观察、异常时钟与账户开关** · M1 按量付费 · 本轮合计最多 10 人时

### R35-A

**添加采购来源、原币、汇率引用与修订约束，报价与供应商成本分开** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R31-A](#r31-a)。交给 [R36-A](#r36-a)、[R36-B](#r36-b)、[R41-A](05-membership.md#r41-a)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_35/migration.sql`
- 操作　给单次执行分别保存估计与实单修订，固定原币、报价及来源索引，禁改历史值。
- 通过条件　一个执行可以先有估计再有已核实版本。
- 反例或限制　原币未知保持未知，同版本不能重复写成本。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R35-B

**挂接两项待核时钟并核对真实调度入口，慢扫描只兜底** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R34-A](#r34-a)、[R34-B](#r34-b)。交给 [R39-B](#r39-b)、[R39-C](#r39-c)、[R39-D](#r39-d)。
- 已有入口 `packages/adapters/src/runs/wakeups/job-reconciler.ts`
- 操作　接入两个已完成的时点处理函数。以注册入口推进模拟时钟，再移除所需接线核负例。
- 通过条件　模拟时钟推进 15 分钟接手、24 小时终结。
- 反例或限制　取消注册时到期负例必须失败，未到期支付冻结不动。
- 验证　`pnpm test:integration --spec=packages/adapters/src/runs/wakeups/job-reconciler.postgres.test.ts`

### R35-C

**分离收款开关与模型计费强制状态，拒绝旧 API 覆盖部署代次** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R19-C](02-authorization.md#r19-c)、[R19-D](02-authorization.md#r19-d)、[R30-C](03-settlement.md#r30-c)、[R34-C](#r34-c)。交给 [R36-C](#r36-c)、[R37-C](#r37-c)、[R38-C](#r38-c) 等后续卡。
- 已有入口 `apps/api/src/app.ts`
- 操作　单独关闭新收款并保留模型计费强制、旧通知与退款，模拟旧启动逻辑写回。
- 通过条件　仅关新购仍能消费已有余额和处理通知。
- 反例或限制　无 Stripe 不放开免费模型或无限电脑。
- 验证　`pnpm test:integration --spec=apps/api/src/app.postgres.test.ts`

### R35-D

**在已有订单实库用例中覆盖退款先到和第二笔实付，断言净额与异常记录** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R29-C](03-settlement.md#r29-c)、[R30-C](03-settlement.md#r30-c)、[R33-C](#r33-c)。交给 [R37-D](#r37-d)。
- 已有入口 `apps/api/src/billing/billing-checkout.postgres.test.ts`
- 操作　用既有实库样本重放退款早到和同意图跨渠道实付，核对唯一履约、净额和待退次数。
- 通过条件　原单 10000 已退 1234 仅净入 8766 分。换渠道第二笔实付仅进入一次待退核查。
- 反例或限制　重复退款或另一渠道不能再发放。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing-checkout.postgres.test.ts`

### R35-E

**前台恢复时只读一次当前组织权益并响应内容为空的变更** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 移动 · 常规复核
- 前置　[R17-E](02-authorization.md#r17-e)、[R32-C](#r32-c)。交给 [R39-E](#r39-e)、[R45-E](05-membership.md#r45-e)。
- 已有入口 `apps/mobile/lib/billing/access-gate.tsx`
- 操作　前台恢复、账号切换各触发一次重读，验证旧组织的延迟响应不会覆盖新状态。
- 通过条件　切换账号后展示新组织状态。
- 反例或限制　断线期间不轮询，不显示旧用户订单。
- 验证　`pnpm exec vitest run apps/mobile/lib/billing/billing-screen.test.tsx`

## R36

**汇率复核、采购归属、旧端和团队权限** · M1 按量付费 · 本轮合计最多 10 人时

### R36-A

**以批准版本计算采购变动和贡献边界，用十进制定标运算** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R22-B](03-settlement.md#r22-b)、[R35-A](#r35-a)。交给 [R37-A](#r37-a)、[R41-D](05-membership.md#r41-d)、[R48-D](05-membership.md#r48-d)。
- 规划落点 `packages/core/src/billing/cost-review.ts`、`packages/core/src/index.ts`
- 操作　按批准基准用精确数算变化百分比和可变成本后贡献，只返回是否需要复核。
- 通过条件　100 到 105 或 95 触发复核，单价 1.4 不再重复乘。
- 反例或限制　变化 4.99% 不触发，成本未知不得显示为零利润。
- 验证　`pnpm exec vitest run packages/core/src/billing/cost-review.test.ts`

### R36-B

**按 gatewayRequestId 写执行及成本观察，供应商与估算版本分开，客户售价保持不变** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R31-B](#r31-b)、[R35-A](#r35-a)。交给 [R37-A](#r37-a)、[R38-D](#r38-d)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/cost.ts`
- 操作　把同一调用的三种费用分别标为估计、覆盖价和实报，检查仅选一项当前值。
- 通过条件　同请求 0.004、0.010、0.009 只选一份当前证据。
- 反例或限制　成本修订不得产生二次客户扣款。
- 验证　`pnpm test:integration --spec=packages/adapters/src/providers/model-gateway/bifrost/cost.postgres.test.ts`

### R36-C

**为旧客户端提供安全的只读状态，限制原美元购买入口** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md)、[D02](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R12-E](02-authorization.md#r12-e)、[R31-C](#r31-c)、[R35-C](#r35-c)。交给 [R37-E](#r37-e)、[R43-B](05-membership.md#r43-b)、[R43-C](05-membership.md#r43-c)。
- 已有入口 `apps/api/src/billing/billing.ts`
- 操作　给旧客户端版本一组人民币组织响应，核对可读状态和写入限制均来自服务端。
- 通过条件　旧版本能安全获知不可购买状态。
- 反例或限制　不得输出伪装成美元的人民币余额或旁路购买。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing.postgres.test.ts`

### R36-D

**隔离旧美元兑换码，给定向人民币试点保留独立入口** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R32-C](#r32-c)。交给 [R40-A](#r40-a)、[R46-B](05-membership.md#r46-b)。
- 已有入口 `apps/api/src/billing/credit-codes.ts`
- 操作　用一个旧美元兑换码分别访问旧部署和人民币部署，保持原有来源审计。
- 通过条件　旧部署原码仍按美元正常解析。
- 反例或限制　未配置 CNY 活动时旧码不能记人民币本金。
- 验证　`pnpm exec vitest run apps/api/src/billing/credit-codes.test.ts`

### R36-E

**在现有成员设置中显示币种与未授权状态，绑定所有者预算写入** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D06](../14-product-decisions.md) · Web · 交叉复核
- 前置　[R18-E](02-authorization.md#r18-e)、[R31-E](#r31-e)。交给 [R38-E](#r38-e)、[R39-E](#r39-e)。
- 已有入口 `apps/web/src/components/spaces/OrganizationMembersSettings.tsx`
- 操作　在现有成员列表切换所有者和普通成员，只给有权角色发送预算变更。
- 通过条件　所有者可从未授权改为指定预算。
- 反例或限制　普通成员不能给自己加额，0 不解释为无限。
- 验证　`pnpm exec vitest run apps/web/src/components/spaces/OrganizationMembersSettings.test.tsx`

## R37

**生产入口回归与成本预警** · M1 按量付费 · 本轮合计最多 10 人时

### R37-A

**持久化已批准汇率版本，按实际来源比较并聚合一次复核事件** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R30-D](03-settlement.md#r30-d)、[R36-A](#r36-a)、[R36-B](#r36-b)。交给 [R38-D](#r38-d)、[R39-A](#r39-a)、[R43-A](05-membership.md#r43-a)。
- 规划落点 `packages/db/src/billing/cost-review.ts`、`packages/db/src/index.ts`
- 操作　为同币对当前有效版本做一次日复核，重复运行核对不重复通知或修订销售价。
- 通过条件　每日重跑同一版本仅有一条 5% 变化记录。
- 反例或限制　缺失汇率不自动调售价或改钱包。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cost-review.postgres.test.ts`

### R37-B

**将 PI 模型过滤改为使用同一已批准视图，保留个人选择** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R15-B](02-authorization.md#r15-b)、[R28-B](03-settlement.md#r28-b)、[R29-B](03-settlement.md#r29-b)。交给 [R38-B](#r38-b)、[R39-B](#r39-b)。
- 已有入口 `packages/adapters/src/runtime/pi/models/pi-models.ts`
- 操作　把最终选模过滤接到组织可见列表，测试缺旧变量以及共享目录停用时的行为。
- 通过条件　受批准商品能正常恢复。
- 反例或限制　删除 MODEL_CREDIT_OFFERINGS 且受管目录不可用时不能回退。
- 验证　`pnpm exec vitest run packages/adapters/src/runtime/pi/models/pi-models.test.ts`

### R37-C

**通过挂载入口验证双渠道签名、错误应答及通知早到** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R13-C](02-authorization.md#r13-c)、[R21-D](03-settlement.md#r21-d)、[R34-C](#r34-c)、[R35-C](#r35-c)。交给 [R38-C](#r38-c)、[R39-C](#r39-c)、[R39-D](#r39-d)。
- 已有入口 `apps/api/src/billing/billing-webhook.test.ts`
- 操作　对已经挂载的两条回调路径复用离线验签样本，只改变签名、金额或提交结果。
- 通过条件　合法事件进入受理，重复通知得到稳定成功应答。
- 反例或限制　错误主体或签名不进入入账函数，数据库失败不报成功。
- 验证　`pnpm exec vitest run apps/api/src/billing/billing-webhook.test.ts`

### R37-D

**中断付款提交前连接并从原备份重试，重放提交后丢应答** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R34-D](#r34-d)、[R35-D](#r35-d)。交给 [R39-C](#r39-c)、[R39-D](#r39-d)、[R56-D](06-optional.md#r56-d)。
- 已有入口 `apps/api/src/billing/billing-checkout.postgres.test.ts`
- 操作　用测试连接模拟提交前断开和提交后应答丢失，经同一恢复键重放，核对余额。
- 通过条件　恢复后一本金批次且一笔审计净额。
- 反例或限制　将同流水用于他单被拒，未提交中间态不可见。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing-checkout.postgres.test.ts`

### R37-E

**只读复查 Exact 旧版的币种和购买限制，列出需隔离的入口和证据** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R33-E](#r33-e)、[R36-C](#r36-c)。交给 [R39-E](#r39-e)。
- 核对范围 `apps/exact/logic/billing/billing.ts`
- 操作　只读逐项比对旧版支持的币种、状态和购买动作，列出服务端需屏蔽范围。
- 通过条件　旧客户端无错误币种文案，其他部署保持可用。
- 反例或限制　不能让不懂 CNY 的版本提交旧美元档位。
- 验证　只读核对 Exact 旧客户端币种和入口，记录降级结果，附脱敏结果与缺口。

## R38

**旧路径收口与联调基线** · M1 按量付费 · 本轮合计最多 10 人时

### R38-A

**若目标分支含 Goal，将同次实扣与目标限额按同币种关联。无 Goal 时交兼容边界回归** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R21-A](03-settlement.md#r21-a)、[R23-A](03-settlement.md#r23-a)、[R24-A](03-settlement.md#r24-a)、[R32-E](#r32-e)、[R34-A](#r34-a)。交给 [R39-A](#r39-a)。
- 已有入口 `packages/db/src/billing/usage.ts`
- 操作　先查目标分支是否带 Goal。仅在存在时复用一笔用量更新目标占用，否则交无 Goal 回归。
- 通过条件　同一 callId 只扣钱包一次，目标预算只计占用。
- 反例或限制　美元目标不得消费人民币钱包，关闭 Goal 不影响常规流程。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/usage.postgres.test.ts`

### R38-B

**对照旧目录读取点复核受管模式，停用 JSON 时拒绝所有缺授权请求** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D02](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R34-B](#r34-b)、[R37-B](#r37-b)。交给 [R39-B](#r39-b)、[R39-C](#r39-c)、[R39-D](#r39-d) 等后续卡。
- 已有入口 `packages/adapters/src/model-credits/offerings.ts`
- 操作　按源码调查表复核受管目录最后一个旧读取点，删除模拟变量后再验证拒售。
- 通过条件　受管选模从 Bifrost 读，旧部署保留原行为。
- 反例或限制　空目录、变量缺失、撤回时不能隐式启用旧平台密钥。
- 验证　`pnpm exec vitest run packages/adapters/src/model-credits/offerings.test.ts`

### R38-C

**把已注册渠道下单动作接回订单创建响应，核对重入和晚到结果** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R20-C](02-authorization.md#r20-c)、[R32-C](#r32-c)、[R35-C](#r35-c)、[R37-C](#r37-c)。交给 [R39-C](#r39-c)、[R39-D](#r39-d)、[R54-A](06-optional.md#r54-a)。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　复用已有下单动作与原单读取，只在创建响应返回当前可执行动作，旧结果不能覆盖。
- 通过条件　一个有效意图得到一个可恢复动作。
- 反例或限制　失效动作或旧端无权创建新单，不以回跳作为到账依据。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/account.postgres.test.ts`

### R38-D

**按已有定时注册入口触发日成本检查，发布需要复核的通知** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R36-B](#r36-b)、[R37-A](#r37-a)。交给 [R40-B](#r40-b)。
- 规划落点 `apps/api/src/billing/cost-review.ts`
- 操作　复用已落库的成本检查，登记一次每日任务。告知记录与生效日期不满足条件时标记待审。
- 通过条件　变动 5% 只产生一项复核，涨价需核对告知时间和生效时间的 7 天间隔。
- 反例或限制　无批准不能改 Bifrost 客户价，不改已成交订单。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/cost-review.postgres.test.ts`

### R38-E

**从现有计费页链接已经实现的结账、恢复和原单退款动作** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D03](../14-product-decisions.md)、[D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · Web · 交叉复核
- 前置　[R13-E](02-authorization.md#r13-e)、[R14-E](02-authorization.md#r14-e)、[R26-E](03-settlement.md#r26-e)、[R27-E](03-settlement.md#r27-e)、[R28-C](03-settlement.md#r28-c)、[R32-C](#r32-c)、[R34-C](#r34-c)、[R36-E](#r36-e)。交给 [R39-E](#r39-e)、[R43-E](05-membership.md#r43-e)。
- 已有入口 `apps/web/src/components/billing/ModelCredits.tsx`
- 操作　使用已定义的接口样本连通现有页面入口，不依赖同轮后端结果，下一轮核联调。
- 通过条件　已售商品能到达受限结账页并查原单。
- 反例或限制　断开购买能力时原订单仍可读，未开代扣不露入口。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/ModelCredits.test.tsx`

## R39

**按量业务的完整离线验收** · M1 按量付费 · 本轮合计最多 10 人时

### R39-A

**从已生成分录重放审计，对比余额、批次和在途冻结** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D03](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R28-A](03-settlement.md#r28-a)、[R29-A](03-settlement.md#r29-a)、[R30-A](03-settlement.md#r30-a)、[R34-A](#r34-a)、[R37-A](#r37-a)、[R38-A](#r38-a)。交给 [R40-A](#r40-a)。
- 已有入口 `packages/db/src/billing/model-credits.postgres.test.ts`
- 操作　重放真实入口生成的分录和批次，验期初加审计差额等于期末，不手工构造余额。
- 通过条件　限期权益 4 元全部预占，跨月实扣 2 元并失效余下 2 元，独立本金仍为 20 元。
- 反例或限制　去掉币种条件或把过期释放转本金时测试失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R39-B

**从运行入口验证价格变化、流式中断与超额停止** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D06](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R27-B](03-settlement.md#r27-b)、[R29-A](03-settlement.md#r29-a)、[R30-B](03-settlement.md#r30-b)、[R35-B](#r35-b)、[R35-C](#r35-c)、[R37-B](#r37-b)、[R38-B](#r38-b)。交给 [R40-B](#r40-b)、[R48-B](05-membership.md#r48-b)。
- 已有入口 `packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts`
- 操作　复用离线网关夹具跑一个受管任务，注入先失败后成功的重试并恢复原任务，只计一次交付。
- 通过条件　已批准的 R1 扣 37440 微元，任务恢复后仍受 ¥5 上限约束。
- 反例或限制　去掉受管观察器应失败，断流不按日志零价结算。
- 验证　`pnpm test:integration --spec=packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts`

### R39-C

**用微信离线通知跑充值到正常调用及部分退款的公开入口** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R29-A](03-settlement.md#r29-a)、[R30-C](03-settlement.md#r30-c)、[R35-B](#r35-b)、[R37-C](#r37-c)、[R37-D](#r37-d)、[R38-B](#r38-b)、[R38-C](#r38-c)。交给 [R40-C](#r40-c)。
- 已有入口 `apps/api/src/billing/model-credits.postgres.test.ts`
- 操作　用已签名微信样本走本地订单、普通文本调用和部分退款，逐步记录可用微元。
- 通过条件　100 元减 37440 微元再退 12.34 元，余 87.622560 元。
- 反例或限制　同付款、回执和退款重放后总额不变。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/model-credits.postgres.test.ts`

### R39-D

**用支付宝样本跑 400 缓存读的同一流程** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R29-A](03-settlement.md#r29-a)、[R30-C](03-settlement.md#r30-c)、[R35-B](#r35-b)、[R37-C](#r37-c)、[R37-D](#r37-d)、[R38-B](#r38-b)、[R38-C](#r38-c)。交给 [R40-D](#r40-d)。
- 已有入口 `apps/api/src/billing/billing-checkout.postgres.test.ts`
- 操作　复用同一金额样本但改为支付宝及 400 个缓存读取，逐步核对扣费与退款。
- 通过条件　100 元减 31824 微元再退 12.34 元，余 87.628176 元。
- 反例或限制　去掉缓存分桶或重复退款检测时余额断言失败。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing-checkout.postgres.test.ts`

### R39-E

**验证入口授权、订单返回、任务预算与剩余本金状态的切换** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 交叉复核
- 前置　[R07-E](01-foundation.md#r07-e)、[R12-E](02-authorization.md#r12-e)、[R15-E](02-authorization.md#r15-e)、[R30-E](03-settlement.md#r30-e)、[R34-E](#r34-e)、[R35-E](#r35-e)、[R36-E](#r36-e)、[R37-E](#r37-e)、[R38-E](#r38-e)。交给 [R40-E](#r40-e)。
- 已有入口 `apps/web/src/components/billing/SubscriptionGate.test.tsx`
- 操作　从组织切换前后的两个状态核入口和余额，回跳只触发重读，任务暂停不能丢进度。
- 通过条件　无会员有本金可选平台模型，无云电脑权限。
- 反例或限制　切换账号不展示旧余额，过期订单不标已付。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/SubscriptionGate.test.tsx`

## R40

**按量版本放行检查** · M1 按量付费 · 本轮合计最多 10 人时

### R40-A

**依据上一轮隔离库结果复核升级与检查点，给出按量版本回滚边界** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R36-D](#r36-d)、[R39-A](#r39-a)。交给 [R41-A](05-membership.md#r41-a)。
- 核对范围 `docs/billing-cny/11-migration.md`
- 操作　对照升级、旧版读写、回滚边界及审计重放证据，每项注明版本和缺口。
- 通过条件　新旧币种分别重放，旧读取者在切换前可用。
- 反例或限制　存在未知美元分录时记录停切原因，不做数据清理。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R40-B

**按已有脱敏证据复核参考版与目标网关的拒绝、撤权、别名和恢复差异** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R38-B](#r38-b)、[R38-D](#r38-d)、[R39-B](#r39-b)。交给 [R41-B](05-membership.md#r41-b)。
- 核对范围 `docs/billing-cny/experiments/gateway.md`
- 操作　按网关版本分别核对可见商品、撤权、日志恢复、报价和涨价告知记录，缺目标实证单列。
- 通过条件　获准模型与默认项一致，撤 VK 后拒绝推理。
- 反例或限制　只有下架标记仍可直调的模型不能放行。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R40-C

**核对微信准入、离线通知、查关单与退款结果，逐项标明商户阻塞** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R34-D](#r34-d)、[R35-C](#r35-c)、[R39-C](#r39-c)。交给 [R41-C](05-membership.md#r41-c)、[R56-B](06-optional.md#r56-b)。
- 核对范围 `docs/billing-cny/06-domestic-payments.md`
- 操作　按下单、验签、查关单、退款、对账五项列出微信证据和缺口，补运营受理时限记录。
- 通过条件　区分 SDK、商户与运营证据，核对退款受理一工作日反馈流程。
- 反例或限制　只有 SDK 测试不能标生产渠道已验收。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R40-D

**核对支付宝产品、账日、退款号及账单差异留证** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R03-D](01-foundation.md#r03-d)、[R33-D](#r33-d)、[R34-D](#r34-d)、[R35-C](#r35-c)、[R39-D](#r39-d)。交给 [R41-D](05-membership.md#r41-d)、[R56-C](06-optional.md#r56-c)。
- 核对范围 `docs/billing-cny/experiments/payments.md`
- 操作　对照支付宝实际开通产品与离线证据，单列退款编号、商户账日及查证缺口。
- 通过条件　核对离线和授权商户两栏证据。
- 反例或限制　商户实测缺失须独立标记，不自行支付。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R40-E

**收齐多端回归、告警和停开演练证据，逐项标记通过或阻塞** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D01](../14-product-decisions.md)、[D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R39-E](#r39-e)。交给 [R41-E](05-membership.md#r41-e)、[R48-E](05-membership.md#r48-e)。
- 核对范围 `docs/billing-cny/12-test-and-acceptance.md`
- 操作　汇总客户端、告警、停开新购和开票受理证据，将每项标成已验或阻塞。
- 通过条件　关闭收款仍可查证和使用余额，人工开票入口与责任人明确。
- 反例或限制　客户端可绕过权限、误标币种或轮询则不通过。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。
