# 固定期限会员与资源 · R41–R48

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [上一组](04-pilot.md) · [下一组](06-optional.md)

**交付边界。** 验证标准会员、组合会员、一次试用和月底额度处理。没有机器成本证据时不对外承诺时长。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

[R41](#r41) · [R42](#r42) · [R43](#r43) · [R44](#r44) · [R45](#r45) · [R46](#r46) · [R47](#r47) · [R48](#r48)

## R41

**会员合同和权益起点** · M2 固定会员 · 本轮合计最多 10 人时

### R41-A

**新增固定期限权益段、成交版本与组织期间唯一约束，不依赖 Stripe customerId** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R35-A](04-pilot.md#r35-a)、[R40-A](04-pilot.md#r40-a)。交给 [R42-A](#r42-a)、[R43-A](#r43-a)、[R49-A](06-optional.md#r49-a)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_41/migration.sql`
- 操作　创建两个相邻的已付服务期，再重复写入第一期，验证版本绑定和唯一性。
- 通过条件　同一合同相邻时段可分别写入。
- 反例或限制　同一服务期重复履约和倒置区间被拒绝。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R41-B

**从合同原始本地日期计算第 k 个月度边界，缺日截月末** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R03-E](01-foundation.md#r03-e)、[R40-B](04-pilot.md#r40-b)。交给 [R42-B](#r42-b)、[R42-C](#r42-c)。
- 已有入口 `packages/core/src/billing/subscription.ts`
- 操作　固定上海合同时间的 1 月 31 日，从初始日期分别计算第 1、2 个月末。
- 通过条件　1 月 31 日两个月后回到 3 月 31 日，闰年 2 月有 29 日。
- 反例或限制　不得按上月截断日递推导致永久提前。
- 验证　`pnpm exec vitest run packages/core/src/billing/subscription.test.ts`

### R41-C

**增加 Standard、Pro 固定月卡的版本和权益字段** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R02-C](01-foundation.md#r02-c)、[R40-C](04-pilot.md#r40-c)。交给 [R42-C](#r42-c)、[R42-E](#r42-e)、[R44-C](#r44-c) 等后续卡。
- 规划落点 `apps/api/src/billing/cny-products.ts`
- 操作　只增加两个月度 SKU，用 2900 与 6900 分核对权益清单，不发放资金。
- 通过条件　2900 分无模型赠额，6900 分有 50000000 微元。
- 反例或限制　不能把 6900 分整笔记入钱包，未批准年卡不出现。
- 验证　`pnpm exec vitest run apps/api/src/billing/cny-products.test.ts`

### R41-D

**将有效运行时长折算为标准机时，以半个标准机秒为最小计量单位** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R36-A](04-pilot.md#r36-a)、[R40-D](04-pilot.md#r40-d)。交给 [R42-D](#r42-d)。
- 规划落点 `packages/core/src/billing/computer-time.ts`、`packages/core/src/index.ts`
- 操作　用实际运行秒数乘机型系数，保留半秒单位累计，休眠段从输入中排除。
- 通过条件　2 小时 Large 消耗 4 标准机时，Small 两秒折一秒。
- 反例或限制　休眠不计运行，短段累计不能每次舍成零。
- 验证　`pnpm exec vitest run packages/core/src/billing/computer-time.test.ts`

### R41-E

**扩展会员当前档、到期时间、BYOK 资格和当期模型余量投影** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D10](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R02-E](01-foundation.md#r02-e)、[R40-E](04-pilot.md#r40-e)。交给 [R42-B](#r42-b)、[R42-E](#r42-e)。
- 已有入口 `packages/contracts/src/billing/billing.ts`
- 操作　沿用旧权益响应，增加已付区间、试用结束及余额来源，不混用商店价格。
- 通过条件　手动到期可与连续续费明确区分。
- 反例或限制　旧商店状态不伪造国内商品价格。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R42

**试用资格、到期访问与手动续费报价** · M2 固定会员 · 本轮合计最多 10 人时

### R42-A

**锁所有者复用试用历史，国内仅发一次 7 天 BYOK，取消邀请延长** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D10](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R41-A](#r41-a)。交给 [R43-A](#r43-a)、[R43-C](#r43-c)、[R46-A](#r46-a)。
- 已有入口 `packages/db/src/billing/billing.ts`
- 操作　锁所有者领取历史，首次写满 7 天，按相同所有者重放一次邀请与新组织。
- 通过条件　同一所有者首次领取有效，7 天后同一时刻失效。
- 反例或限制　另建组织或受邀不再给 14 天或第二次试用。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing.postgres.test.ts`

### R42-B

**按生效区间判断有无会员与可用权益，单列本金资格** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D02](../14-product-decisions.md)、[D08](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R41-B](#r41-b)、[R41-E](#r41-e)。交给 [R43-B](#r43-b)、[R43-C](#r43-c)、[R43-E](#r43-e)。
- 已有入口 `packages/core/src/billing/subscription.ts`
- 操作　把读取时刻分别放在开始、结束前和恰好结束，判断时间区间和本金资格。
- 通过条件　到期边界前 BYOK 可用，边界后按量本金仍可用。
- 反例或限制　过时 active 标记不能延续会员。
- 验证　`pnpm exec vitest run packages/core/src/billing/subscription.test.ts`

### R42-C

**固定期限新购和手动续费生成目标区间及权益版本** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R41-B](#r41-b)、[R41-C](#r41-c)。交给 [R43-A](#r43-a)、[R44-C](#r44-c)、[R45-C](#r45-c)。
- 已有入口 `apps/api/src/billing/byok-terms.ts`
- 操作　以当前合同结束点和实际付款时刻生成新购或顺延的目标期，标记条款版本。
- 通过条件　提前续费从原期末顺延，过期从新付款时点开始。
- 反例或限制　旧报价或冲突订阅不能覆盖当前合同。
- 验证　`pnpm exec vitest run apps/api/src/billing/byok-terms.test.ts`

### R42-D

**为人民币会员计算标准机秒池，按月界重置** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R41-D](#r41-d)。交给 [R43-D](#r43-d)、[R44-D](#r44-d)。
- 已有入口 `packages/db/src/billing/sandbox-allowance.ts`
- 操作　仅用已批准机时计算当月秒池，未批准时不返回可售时长，测试按 36000 标准机秒验证。
- 通过条件　两档测试额 36000 秒，月界恢复下一期额度。
- 反例或限制　充值本金和试用不能产生免费机时。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/sandbox-allowance.postgres.test.ts`

### R42-E

**按服务端可售列表提供两档手动月卡选择** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md) · Web · 常规复核
- 前置　[R12-E](02-authorization.md#r12-e)、[R41-C](#r41-c)、[R41-E](#r41-e)。交给 [R43-E](#r43-e)、[R47-E](#r47-e)。
- 已有入口 `apps/web/src/components/billing/PlanControls.tsx`
- 操作　用两档商品样例切换手动购买选项，保留试点不可售状态，不硬编码价格。
- 通过条件　Standard ¥29、Pro ¥69 且显示 Pro 权益。
- 反例或限制　未开年卡、自动扣款及旧高档均不展示。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanControls.test.tsx`

## R43

**月卡履约与七天试用** · M2 固定会员 · 本轮合计最多 10 人时

### R43-A

**在订单事务写入唯一服务期并更新当前权益版本** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R37-A](04-pilot.md#r37-a)、[R41-A](#r41-a)、[R42-A](#r42-a)、[R42-C](#r42-c)。交给 [R44-A](#r44-a)、[R44-C](#r44-c)、[R45-A](#r45-a) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-periods.ts`、`packages/db/src/index.ts`
- 操作　复用已验付款和服务期约束，给已付订单写一次当前期，额度发放在后续卡。
- 通过条件　同一续费意图交付一次，下一期可生效。
- 反例或限制　同一周期第二笔实付转核查，不能多延一月。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-periods.postgres.test.ts`

### R43-B

**受管和个人选模分别应用会员、试用及本金资格** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D02](../14-product-decisions.md)、[D08](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R14-B](02-authorization.md#r14-b)、[R36-C](04-pilot.md#r36-c)、[R42-B](#r42-b)。交给 [R44-B](#r44-b)、[R47-B](#r47-b)。
- 已有入口 `packages/adapters/src/models/model-selection.ts`
- 操作　同一角色分别切换个人和平台连接，检查当前试用、已付区间和本金可用性。
- 通过条件　试用结束仍可通过本金选平台模型。
- 反例或限制　无会员不能用托管版 BYOK 继续派发，独立自托管开关保留。
- 验证　`pnpm exec vitest run packages/adapters/src/models/model-selection.test.ts`

### R43-C

**将国内领取试用接到组织所有者入口，不生成代扣** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D10](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R36-C](04-pilot.md#r36-c)、[R42-A](#r42-a)、[R42-B](#r42-b)。交给 [R45-B](#r45-b)、[R48-C](#r48-c)。
- 已有入口 `apps/api/src/billing/billing.ts`
- 操作　只接现有领取入口，用相同所有者重复发两个意图，核对一条试用记录。
- 通过条件　领取后有 7 天自带密钥访问。
- 反例或限制　邀请、并发领取不重复，未关联实付订单。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing.postgres.test.ts`

### R43-D

**汇总后台实际运行时间与标准机时余额，复用已有闲置策略** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R42-D](#r42-d)。交给 [R44-D](#r44-d)、[R44-E](#r44-e)、[R47-D](#r47-d)。
- 已有入口 `apps/api/src/billing/computer-usage.ts`
- 操作　消费计算只读运行起止和机型，分开后台运行和已休眠区间，不改调度器。
- 通过条件　后台实际运行消耗额度，休眠停止累计。
- 反例或限制　不得用美元小时成本重新计算人民币时长。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/computer-usage.postgres.test.ts`

### R43-E

**呈现按量、BYOK 试用和月卡的不同可用操作** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D10](../14-product-decisions.md) · Web · 常规复核
- 前置　[R38-E](04-pilot.md#r38-e)、[R42-B](#r42-b)、[R42-E](#r42-e)。交给 [R45-E](#r45-e)。
- 已有入口 `apps/web/src/components/billing/ModelCredits.tsx`
- 操作　用试用前、试用中、手动到期三个投影检查可用动作，复用上轮选择器。
- 通过条件　试用显示实际结束日，Pro 显示 ¥50 当期权益。
- 反例或限制　无权试用或确认的会员不再出现重复领取。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/ModelCredits.test.tsx`

## R44

**当期额度、超额保护与资源耗尽** · M2 固定会员 · 本轮合计最多 10 人时

### R44-A

**为单一 Pro 月槽发放有期限的 ¥50 批次，使用来源唯一键** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R22-A](03-settlement.md#r22-a)、[R33-A](04-pilot.md#r33-a)、[R43-A](#r43-a)。交给 [R45-A](#r45-a)。
- 已有入口 `packages/db/src/billing/model-credit-lots.ts`
- 操作　用已付 Pro 的合同、期初和权益类型生成唯一键，只发当前一期限时批次。
- 通过条件　重放同槽 100 次只有一个权益批次。
- 反例或限制　Standard、未来时段和未付订单不生成余额。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-lots.postgres.test.ts`

### R44-B

**从服务端资金选择带入是否允许用本金补足** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D02](../14-product-decisions.md)、[D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R22-A](03-settlement.md#r22-a)、[R24-B](03-settlement.md#r24-b)、[R43-B](#r43-b)。交给 [R48-B](#r48-b)。
- 已有入口 `packages/adapters/src/models/credits/model-credit-observer.ts`
- 操作　给同一笔不足额预占传入两种本金授权状态，验证只在允许时继续扣本金。
- 通过条件　已授权时先月度后本金，月度不足可达目标。
- 反例或限制　未授权用本金时先暂停，不能静默跨资金。
- 验证　`pnpm test:integration --spec=packages/adapters/src/models/credits/model-credit-observer.postgres.test.ts`

### R44-C

**获胜订单按商品类别选择会员服务期或充值，传递已购权益计划** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R34-C](04-pilot.md#r34-c)、[R41-C](#r41-c)、[R42-C](#r42-c)、[R43-A](#r43-a)。交给 [R45-A](#r45-a)、[R45-C](#r45-c)。
- 规划落点 `apps/api/src/billing/apply-payment.ts`
- 操作　只把获胜订单路由到已实现的服务期入口。测试权益计划数据，发放由 R45-A 串联。
- 通过条件　¥29 和 ¥69 都只建会员期，只有后者带月度模型权益计划。
- 反例或限制　重复或失效报价转核查，不叠加充值本金。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/apply-payment.postgres.test.ts`

### R44-D

**为电脑启动和恢复复用同一时长资格检查，沿用现有闲置休眠策略** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R42-D](#r42-d)、[R43-D](#r43-d)。交给 [R45-D](#r45-d)、[R46-D](#r46-d)、[R47-D](#r47-d)。
- 已有入口 `packages/db/src/billing/sandbox-allowance.ts`
- 操作　在既有启动和恢复检查中共用一份权限结果，模拟只剩最后一分钟的运行。
- 通过条件　有额度才启动，耗尽时拒绝新增运行。
- 反例或限制　不能自动改扣模型本金或绕过机型限制。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/sandbox-allowance.postgres.test.ts`

### R44-E

**按标准机时展示当期用量与可用机型，区分待开放状态** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D09](../14-product-decisions.md) · Web · 常规复核
- 前置　[R43-D](#r43-d)。交给 [R45-E](#r45-e)。
- 已有入口 `apps/web/src/components/billing/ComputerUsage.tsx`
- 操作　只读服务端时长和可用机型，分别显示已核价、成本未批和当月耗尽。
- 通过条件　Large 2 小时显示消耗 4 标准机时。
- 反例或限制　无机时权益和成本未批准时不承诺 10 小时。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/ComputerUsage.test.tsx`

## R45

**按月发放补偿与资源边界** · M2 固定会员 · 本轮合计最多 10 人时

### R45-A

**为当期发放绑定同事务权益键和补发任务，按原锚点判有效** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-A](#r43-a)、[R44-A](#r44-a)、[R44-C](#r44-c)。交给 [R46-A](#r46-a)、[R47-A](#r47-a)、[R47-C](#r47-c) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-periods.ts`
- 操作　将当期批次和同键补发任务接入已有会员事务，重启后复读当前生效期。
- 通过条件　两次补读同一期只发一次，当前余额可立即使用。
- 反例或限制　历史已失效槽位不得补成可用永久余额。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-periods.postgres.test.ts`

### R45-B

**在现有赠额入口原子检查定向活动总额和单人次数，写带期限的一个批次** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D10](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-C](#r43-c)。交给 [R46-B](#r46-b)。
- 已有入口 `packages/db/src/billing/model-credit-grant.ts`
- 操作　用定向活动、领取人和剩余额度三个输入验证原子领取，限时批次绑定活动来源。
- 通过条件　批准范围内 ¥1 至 ¥3 生成一条限期赠额。
- 反例或限制　无活动配置、重复、超上限或过期一律拒绝。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-grant.postgres.test.ts`

### R45-C

**只允许创建期末换档预约并校验当前权益版本** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R42-C](#r42-c)、[R44-C](#r44-c)。交给 [R46-C](#r46-c)、[R46-E](#r46-e)、[R48-C](#r48-c)。
- 已有入口 `apps/api/src/billing/byok-plan-changes.ts`
- 操作　写一条绑定原合同的期末换档预约，只能在边界时执行，提前读仍是原套餐。
- 通过条件　Pro 转 Standard 本期已付权益保持，续期按新档。
- 反例或限制　旧预约重放不得立即清空用量或重复生效。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/byok-plan-changes.postgres.test.ts`

### R45-D

**核对国内模型账与独立媒体权益来源，默认无额外付费媒体预算** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R44-D](#r44-d)。交给 [R46-D](#r46-d)。
- 已有入口 `packages/db/src/billing/media-charges.ts`
- 操作　对同一组织输入有独立媒体权益和无权益两种场景，核实模型账本不受影响。
- 通过条件　已授权媒体只在原媒体账本计一次。
- 反例或限制　模型钱包与会员不被再次冲减。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/media-charges.postgres.test.ts`

### R45-E

**移动端读取月卡权益、用量、到期日，按分发能力展示** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D09](../14-product-decisions.md) · 移动 · 常规复核
- 前置　[R17-E](02-authorization.md#r17-e)、[R35-E](04-pilot.md#r35-e)、[R43-E](#r43-e)、[R44-E](#r44-e)。交给 [R47-E](#r47-e)、[R48-E](#r48-e)。
- 已有入口 `apps/mobile/app/(settings)/billing.tsx`
- 操作　从原生计费页读取当月权益、剩余标准机时与到期日，只呈现获准入口。
- 通过条件　原生商店显示自己的本地化价格并可恢复。
- 反例或限制　国内手动会员不出现虚假的商店续费提示。
- 验证　`pnpm exec vitest run apps/mobile/lib/billing/billing-screen.test.tsx`

## R46

**合同有效期、赠送和会员冲突** · M2 固定会员 · 本轮合计最多 10 人时

### R46-A

**读取合同时按已付区间判访问，调用已建好的月槽补发入口** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R42-A](#r42-a)、[R45-A](#r45-a)。交给 [R47-A](#r47-a)。
- 已有入口 `packages/db/src/billing/billing.ts`
- 操作　在原权益读取入口推进时间跨过月界，核对到期访问和唯一补发，不能等任务扫描。
- 通过条件　无调度器时到期仍失效，新有效期读一次恢复。
- 反例或限制　过期 active 或未来续费不能提前解锁。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing.postgres.test.ts`

### R46-B

**接入命名活动的定向发放并复用领取历史** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D10](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R36-D](04-pilot.md#r36-d)、[R45-B](#r45-b)。交给 [R47-B](#r47-b)。
- 已有入口 `apps/api/src/auth/access-grants.ts`
- 操作　只把明确命名的内测活动接入现有领取入口，注册与充值路径保持无默认赠额。
- 通过条件　符合资格者按版本只得一次限期额度。
- 反例或限制　注册、充值、无活动或旧美元兑换码不能自动赠送。
- 验证　`pnpm test:integration --spec=apps/api/src/auth/access-grants.postgres.test.ts`

### R46-C

**国内开单前检查活动商店订阅，按原渠道限制操作** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-A](#r43-a)、[R45-C](#r45-c)。交给 [R47-C](#r47-c)、[R48-C](#r48-c)、[R54-E](06-optional.md#r54-e)。
- 已有入口 `apps/api/src/billing/store-billing.ts`
- 操作　使用一条已生效商店订阅阻止同类国内订单，商店失效后再试一次。
- 通过条件　商店期满后才接受国内续期。
- 反例或限制　空 Stripe 快照不能撤回国内计划，双端不能并行收会员费。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/store-billing.postgres.test.ts`

### R46-D

**从国内资源档移除语音、媒体的旧比例推导，按独立授权处理** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R44-D](#r44-d)、[R45-D](#r45-d)。交给 [R47-D](#r47-d)。
- 已有入口 `packages/db/src/billing/sandbox-allowance.ts`
- 操作　把是否有独立媒体授权作为判断条件，检查旧套餐字段不会换算出新权益。
- 通过条件　有效的独立资源保留自身上限。
- 反例或限制　旧美元的 20% 等比例不生成新人民币资源。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/sandbox-allowance.postgres.test.ts`

### R46-E

**根据合同来源选择已有提醒键和格式化日期金额占位符** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R45-C](#r45-c)。交给 [R47-E](#r47-e)。
- 已有入口 `apps/api/src/billing/plan-start-emails.ts`
- 操作　只选择授权的既有邮件键及占位值，不在仓库内增加生命周期邮件文案。
- 通过条件　手动到期提醒标正确时间和币种。
- 反例或限制　无自动协议不发送即将自动扣款提醒。
- 验证　`pnpm exec vitest run apps/api/src/billing/plan-start-emails.test.ts`

## R47

**续期、会员退款和试用回归** · M2 固定会员 · 本轮合计最多 10 人时

### R47-A

**重放月末、闰日、提前续费和过期再购的完整读取路径** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R45-A](#r45-a)、[R46-A](#r46-a)。交给 [R48-A](#r48-a)、[R55-A](06-optional.md#r55-a)。
- 已有入口 `packages/db/src/billing/billing.postgres.test.ts`
- 操作　表驱动复用一条真实续费路径，覆盖 1 月 31 日、闰日和提前续费不漂移。
- 通过条件　锚点不漂移且生效区间不重叠。
- 反例或限制　删去唯一履约条件时重复期测试应失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing.postgres.test.ts`

### R47-B

**从公开试用入口验证所有者换组织、邀请和取消** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D02](../14-product-decisions.md)、[D10](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-B](#r43-b)、[R46-B](#r46-b)。交给 [R48-B](#r48-b)。
- 已有入口 `apps/api/src/billing/byok-trial-owner.postgres.test.ts`
- 操作　在同一所有者的两个组织经领取入口重复操作，推进到试用结束点读取权限。
- 通过条件　首领 7 天，当前已有本金仍独立可用。
- 反例或限制　第二次试用、无活动普赠、邀请 14 天不得通过。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/byok-trial-owner.postgres.test.ts`

### R47-C

**区分会员订单与充值本金退款，会员权益争议转人工** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R28-A](03-settlement.md#r28-a)、[R33-C](04-pilot.md#r33-c)、[R45-A](#r45-a)、[R46-C](#r46-c)。交给 [R48-A](#r48-a)、[R48-C](#r48-c)。
- 规划落点 `apps/api/src/billing/refund-service.ts`
- 操作　只增加会员商品类别分支，将退款申请交审批，保留使用证据与原订单。
- 通过条件　未消费会员订单交审批，已用权益或渠道强退差额进入人工核查。
- 反例或限制　不得把 Pro ¥50 权益或 ¥69 整单当本金自动退。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/refund-service.postgres.test.ts`

### R47-D

**复核四机型、后台运行、休眠和耗尽的真实额度读取** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D09](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-D](#r43-d)、[R44-D](#r44-d)、[R46-D](#r46-d)。交给 [R48-D](#r48-d)。
- 已有入口 `packages/db/src/billing/sandbox-allowance.postgres.test.ts`
- 操作　用同一运行样本切换四种机型和休眠，核对标准机秒及耗尽后的启动拒绝。
- 通过条件　1 小时 XLarge 等于 4 标准机时，休眠不新增。
- 反例或限制　无额度仍运行或转扣模型余额时用例失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/sandbox-allowance.postgres.test.ts`

### R47-E

**接期末换档操作，手动续费用当前合同确认，复用现有下单入口** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R42-E](#r42-e)、[R45-E](#r45-e)、[R46-E](#r46-e)。交给 [R48-E](#r48-e)、[R51-E](06-optional.md#r51-e)。
- 已有入口 `apps/web/src/components/billing/PlanControls.tsx`
- 操作　把期末预约和原合同版本传给服务端，确认只有读回的新周期才能更新到期日。
- 通过条件　当前档与下一期区分，确认重读原服务期。
- 反例或限制　不得以跳转直接延长服务或提前扣差价。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanControls.test.tsx`

## R48

**固定会员阶段验收** · M2 固定会员 · 本轮合计最多 10 人时

### R48-A

**验证 Standard、Pro 支付、退款转核与到期读链路** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R47-A](#r47-a)、[R47-C](#r47-c)。交给 [R49-A](06-optional.md#r49-a)。
- 已有入口 `apps/api/src/billing/byok-plan.postgres.test.ts`
- 操作　沿用同一注册支付路径切换两档 SKU，核对服务期、平台额度和本金三列。
- 通过条件　先付 ¥69 仅有一份 ¥50 权益，本金独立。
- 反例或限制　两次相同意图或同周期双渠道不得发双份。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/byok-plan.postgres.test.ts`

### R48-B

**验证批次消耗顺序与释放不复活过期额度，分开复用现有调用样例** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D02](../14-product-decisions.md)、[D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R39-B](04-pilot.md#r39-b)、[R44-B](#r44-b)、[R45-A](#r45-a)、[R47-B](#r47-b)。交给 [R49-B](06-optional.md#r49-b)。
- 已有入口 `packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts`
- 操作　对一笔跨月预占按原批次释放，分别测试同意和未同意动用本金。
- 通过条件　先月度再赠额，确认后用本金。
- 反例或限制　撤授权或月度已过期时不允许隐式扣本金。
- 验证　`pnpm test:integration --spec=packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts`

### R48-C

**模拟商店并存、到期换档与续费回调交叉** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-C](#r43-c)、[R45-C](#r45-c)、[R46-C](#r46-c)、[R47-C](#r47-c)。交给 [R49-B](06-optional.md#r49-b)、[R49-C](06-optional.md#r49-c)。
- 已有入口 `apps/api/src/billing/billing.postgres.test.ts`
- 操作　复用商店凭证和手动月卡两个既有场景，只改变到达顺序，检查生效期唯一。
- 通过条件　仅一段权益有效，期末切换一次。
- 反例或限制　旧快照晚到不撤已付权益，已使用会员退款不得自动放行。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing.postgres.test.ts`

### R48-D

**按试算数据核两档可用成本并列明实际报价证据缺口，不能自行发布时长** · 120 分钟

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D04](../14-product-decisions.md)、[D09](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R36-A](04-pilot.md#r36-a)、[R47-D](#r47-d)。交本轮验收。
- 核对范围 `docs/billing-cny/14-product-decisions.md`
- 操作　按第 14 章用满额模型消费复算两档可变成本，注明试算与实际机器成本缺口。
- 通过条件　试算预算分别为 ¥23.20 和约 ¥19.49。
- 反例或限制　Pro 每小时 ¥2 且 10 小时应提示不达目标，不能承诺上线。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R48-E

**复核多端会员、授权恢复、7 天试用和手动续期验收证据** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D10](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R40-E](04-pilot.md#r40-e)、[R45-E](#r45-e)、[R47-E](#r47-e)。交给 [R49-D](06-optional.md#r49-d)、[R49-E](06-optional.md#r49-e)、[R53-E](06-optional.md#r53-e) 等后续卡。
- 核对范围 `docs/billing-cny/12-test-and-acceptance.md`
- 操作　逐项核对购买、试用、到期、换档与资源证据，单列未开放渠道及原因。
- 通过条件　各端资格与合同一致，保存未完成项。
- 反例或限制　未通过的商店能力继续关闭，手动会员不能显示自动扣款。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。
