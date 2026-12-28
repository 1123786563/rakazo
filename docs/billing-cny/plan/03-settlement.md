# 模型实扣与退款 · R21–R30

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [上一组](02-authorization.md) · [下一组](04-pilot.md)

**交付边界。** 对原价、跨期释放和退款重放做定向验证。原支付与唯一获胜交易保持可追溯，模型预占和退款冻结不得混用。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

[R21](#r21) · [R22](#r22) · [R23](#r23) · [R24](#r24) · [R25](#r25) · [R26](#r26) · [R27](#r27) · [R28](#r28) · [R29](#r29) · [R30](#r30)

## R21

**钱包重入、备用路线和账单范围** · M1 按量付费 · 本轮合计最多 10 人时

### R21-A

**给账单导入和异常核查补唯一键，给支付和退款事实补商户及组织作用域限制** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R09-A](01-foundation.md#r09-a)、[R13-A](02-authorization.md#r13-a)、[R20-A](02-authorization.md#r20-a)。交给 [R23-A](#r23-a)、[R27-D](#r27-d)、[R31-A](04-pilot.md#r31-a) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_21/migration.sql`
- 操作　在账单主键与未结案件上各放一个冲突样本，按组织和商户范围验证隔离。
- 通过条件　同一原单的不同原因分别留档。
- 反例或限制　同一未结异常重复到达不得建第二个待办。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R21-B

**对新发布的报价和已授权版本做兼容判定** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D04](../14-product-decisions.md)、[D05](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R08-B](01-foundation.md#r08-b)、[R16-B](02-authorization.md#r16-b)、[R20-B](02-authorization.md#r20-b)。交给 [R24-B](#r24-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/catalog.ts`
- 操作　给旧报价和新目录各一份版本，区分继续已授权任务与重新确认新任务。
- 通过条件　旧调用保留快照，用户确认后新任务读新价。
- 反例或限制　同版本内容变更、未批准涨价或缺成本授权的路由拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/catalog.test.ts`

### R21-C

**跨日到账时以付款成功日复核额度，处理与关单交叉的消息** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R05-C](01-foundation.md#r05-c)、[R15-C](02-authorization.md#r15-c)、[R16-C](02-authorization.md#r16-c)、[R20-C](02-authorization.md#r20-c)。交给 [R23-C](#r23-c)、[R31-C](04-pilot.md#r31-c)、[R34-C](04-pilot.md#r34-c)。
- 规划落点 `apps/api/src/billing/order-attempt.ts`、`apps/api/src/billing/apply-payment.ts`
- 操作　在付款入账事务调用既有限额函数。将关单与付款证据交换到达顺序，超限走待核分支。
- 通过条件　23:59 创建次日付款按次日累计。
- 反例或限制　超限实收留证转核查，不能漏单或越限发放。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/order-attempt.postgres.test.ts`

### R21-D

**为公钥引用轮换添加新旧可信窗口回归用例** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R08-D](01-foundation.md#r08-d)、[R14-D](02-authorization.md#r14-d)。交给 [R37-C](04-pilot.md#r37-c)、[R54-B](06-optional.md#r54-b)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/notice.ts`
- 操作　使用上轮已核准的验证库与两组离线公钥指纹，只改变有效期或编号。
- 通过条件　轮换期内两份授权证明都能识别。
- 反例或限制　未知编号或过期旧密钥不得降低校验标准。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/notice.test.ts`

### R21-E

**在通知类型中定义订单、任务变动信号，沿用现有窄主题和权限校验** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R11-E](02-authorization.md#r11-e)、[R20-E](02-authorization.md#r20-e)。交给 [R27-E](#r27-e)、[R34-C](04-pilot.md#r34-c)。
- 已有入口 `packages/contracts/src/spaces/space.ts`
- 操作　受限主题只携带重读范围，区分订单和任务，复用既有订阅失效规则。
- 通过条件　合法订阅可按订单或任务重读状态。
- 反例或限制　不得传余额、收款人或其他组织的信息。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R22

**批次分配、销售计量和任务调额** · M1 按量付费 · 本轮合计最多 10 人时

### R22-A

**只调整 CNY 批次分配优先级并保留每批来源** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D02](../14-product-decisions.md)、[D08](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R19-A](02-authorization.md#r19-a)。交给 [R23-A](#r23-a)、[R25-C](#r25-c)、[R33-A](04-pilot.md#r33-a) 等后续卡。
- 已有入口 `packages/db/src/billing/model-credit-lots.ts`
- 操作　为已授权和未授权本金各准备一组混合批次，保持现有每次读取批次大小。
- 通过条件　先用即将到期的会员额度，再用其他限时赠额，最后仅在授权时使用本金。
- 反例或限制　未授权续扣本金在权益用尽时暂停。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-lots.postgres.test.ts`

### R22-B

**用定标运算求四桶点积，按组织上笔余数返回实扣和新余数** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R03-B](01-foundation.md#r03-b)、[R19-B](02-authorization.md#r19-b)、[R19-E](02-authorization.md#r19-e)、[R20-B](02-authorization.md#r20-b)。交给 [R23-A](#r23-a)、[R24-B](#r24-b)、[R36-A](04-pilot.md#r36-a)。
- 规划落点 `packages/core/src/billing/model-charge.ts`、`packages/core/src/index.ts`
- 操作　旧向量用 1000 输入与 200 输出，缓存例拆成 600 和 400。新向量用 10000 与 2000。
- 通过条件　旧样本 R3 普通 37440、缓存读 31824 微元。D04 新价样本为 403200 微元。
- 反例或限制　不得采用网关日志价格，重复执行不自行修改传入快照。
- 验证　`pnpm exec vitest run packages/core/src/billing/model-charge.test.ts`

### R22-C

**实现预算查询和调额版本比较，保留已用金额，不在这里重新派发** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R10-C](01-foundation.md#r10-c)、[R16-A](02-authorization.md#r16-a)、[R18-A](02-authorization.md#r18-a)、[R20-E](02-authorization.md#r20-e)。交给 [R23-E](#r23-e)、[R27-E](#r27-e)、[R28-C](#r28-c)。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　按原任务与预期版本提交新上限，校验新额覆盖已用与有效预占，只改授权。
- 通过条件　有权用户可将暂停任务从 ¥5 提到 ¥8。
- 反例或限制　过期版本、跨组织或无权用户被拒，不重新派发。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/account.postgres.test.ts`

### R22-D

**转换支付宝退款请求，使用本地稳定申请号确保重试同号** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D12](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R19-D](02-authorization.md#r19-d)、[R19-E](02-authorization.md#r19-e)。交给 [R24-D](#r24-d)、[R25-D](#r25-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/refund.ts`
- 操作　使用同一原交易和本地申请号重复构造部分退款请求，只变更金额文本边界。
- 通过条件　1234 分准确提交为 12.34 元，重试同号。
- 反例或限制　受理不明不创建新退款号。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/refund.test.ts`

### R22-E

**用服务端状态显示任务上限和剩余额度，提供初始额度输入** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D06](../14-product-decisions.md) · Web · 常规复核
- 前置　[R20-E](02-authorization.md#r20-e)。交给 [R23-E](#r23-e)、[R30-E](#r30-e)。
- 规划落点 `apps/web/src/components/billing/TaskBudget.tsx`
- 操作　先用已冻结的样本验证显示，再只对新任务开放编辑，输入不得改写钱包。
- 通过条件　2.80 加 1.50 后显示可用 0.70 元。
- 反例或限制　不得将任务上限显示为钱包余额。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/TaskBudget.test.tsx`

## R23

**结算差额、流式用量与订单续查** · M1 按量付费 · 本轮合计最多 10 人时

### R23-A

**在已有结算事务里应用 CNY 实扣与差额，同锁保存舍入余数及结算序号** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R19-A](02-authorization.md#r19-a)、[R20-A](02-authorization.md#r20-a)、[R21-A](#r21-a)、[R22-A](#r22-a)、[R22-B](#r22-b)。交给 [R24-A](#r24-a)、[R25-A](#r25-a)、[R25-C](#r25-c) 等后续卡。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　用一条预占重放同一回执两次，核对只应用一次差额与组织余数。
- 通过条件　冻结 70200 后实扣 37440，只返 32760。
- 反例或限制　同回执重入不再应用余数，超预占转核查。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R23-B

**在现有流式计量入口识别最终用量和交付状态** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D07](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R19-B](02-authorization.md#r19-b)。交给 [R24-A](#r24-a)、[R31-B](04-pilot.md#r31-b)。
- 已有入口 `packages/adapters/src/runtime/pi/usage/pi-usage.ts`
- 操作　向现有流处理器依次输入中间累计帧、最终帧和断流样本，只取完整终态。
- 通过条件　完整 SSE 末桶与非流相同，主动停止且有可用结果时只取已核实用量。
- 反例或限制　确证平台故障无交付标记免费。仅总数 0、断流 200 不能判定免费或重复计量。
- 验证　`pnpm exec vitest run packages/adapters/src/runtime/pi/usage/pi-usage.test.ts`

### R23-C

**让订单备份任务先查原渠道，付款成功回同一入账函数** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R16-C](02-authorization.md#r16-c)、[R16-D](02-authorization.md#r16-d)、[R17-D](02-authorization.md#r17-d)、[R18-C](02-authorization.md#r18-c)、[R20-C](02-authorization.md#r20-c)、[R21-C](#r21-c)。交给 [R30-C](#r30-c)、[R31-C](04-pilot.md#r31-c)。
- 规划落点 `apps/api/src/billing/order-recovery.ts`
- 操作　从现有生产入口创建尝试，丢弃成功通知后触发已登记的备份任务，用原单查证。
- 通过条件　模拟通知丢失后查单补入一次。
- 反例或限制　已获胜的订单重查不会再加本金，旧租约不提交。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/order-recovery.postgres.test.ts`

### R23-D

**按原退款号查询并校验微信退款通知的终态** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D12](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R20-D](02-authorization.md#r20-d)。交给 [R25-D](#r25-d)、[R28-C](#r28-c)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/refund.ts`
- 操作　把查证和已验证通知都转成同一退款事实，核对原交易、原退款号与金额。
- 通过条件　成功通知与查询归一为同一退款结果。
- 反例或限制　仅受理或金额冲突不解冻，重复通知保留同号。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/refund.test.ts`

### R23-E

**接入提额确认与取消，只在明确确认后提交旧版本** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D06](../14-product-decisions.md) · Web · 常规复核
- 前置　[R22-C](#r22-c)、[R22-E](#r22-e)。交给 [R27-E](#r27-e)。
- 规划落点 `apps/web/src/components/billing/TaskBudget.tsx`
- 操作　确认时传当前任务版本和用户选择，取消保留暂停，不在客户端恢复派发。
- 通过条件　确认后原任务重读增加的上限。
- 反例或限制　取消和重复点击都不重复授权或产生新任务。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/TaskBudget.test.tsx`

## R24

**客户回执、报价绑定和退款资格** · M1 按量付费 · 本轮合计最多 10 人时

### R24-A

**按出资方和交付状态记录用量，在原事务复用报价结算** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R11-A](02-authorization.md#r11-a)、[R12-A](02-authorization.md#r12-a)、[R23-A](#r23-a)、[R23-B](#r23-b)。交给 [R25-A](#r25-a)、[R28-E](#r28-e)、[R29-A](#r29-a) 等后续卡。
- 已有入口 `packages/db/src/billing/usage.ts`
- 操作　对同一调用分别输入正常交付、确证故障无交付和用户停止。按可核实事实计费，证据不足留待核。
- 通过条件　有效交付或主动停止按原价只扣一次，平台故障无交付释放该次预占，原采购另记。
- 反例或限制　运营审核与 BYOK 不能扣组织余额。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R24-B

**预占时持久化受管价格及身份，回执阶段一律读旧快照** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R18-B](02-authorization.md#r18-b)、[R19-A](02-authorization.md#r19-a)、[R20-B](02-authorization.md#r20-b)、[R21-B](#r21-b)、[R22-B](#r22-b)。交给 [R25-A](#r25-a)、[R25-B](#r25-b)、[R32-B](04-pilot.md#r32-b) 等后续卡。
- 已有入口 `packages/adapters/src/models/credits/model-credit-observer.ts`
- 操作　用一次预占模拟执行中变价，结算读取原分录快照，受管凭证仍须有效。
- 通过条件　R1 在执行中变为 R2 仍按 R1 存档。
- 反例或限制　已下架或绑定版本变更时不发新调用。
- 验证　`pnpm exec vitest run packages/adapters/src/models/credits/model-credit-observer.test.ts`

### R24-C

**在原订单锁内计算本金可退范围并关联原批次** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R09-A](01-foundation.md#r09-a)、[R16-A](02-authorization.md#r16-a)、[R16-C](02-authorization.md#r16-c)、[R19-E](02-authorization.md#r19-e)。交给 [R25-C](#r25-c)、[R25-E](#r25-e)、[R30-D](#r30-d)。
- 规划落点 `packages/db/src/billing/billing-refunds.ts`、`packages/db/src/index.ts`
- 操作　用一笔已经消费和部分退款的订单验证可退上限，只查询不冻结。
- 通过条件　从原实付减已消费、已退、有效冻结，核对原批次剩余本金，不重复扣减。
- 反例或限制　赠额、他人订单、累计超额及已耗本金不得申请。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-refunds.postgres.test.ts`

### R24-D

**按 out_request_no 查询支付宝部分退款终态** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D12](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R22-D](#r22-d)。交给 [R25-D](#r25-d)、[R27-C](#r27-c)、[R28-C](#r28-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/refund.ts`
- 操作　对原交易的两个申请号先后查证，单独判定每一笔，不按订单总额推断。
- 通过条件　同单两次部分退款按号区分。
- 反例或限制　无明确成功证据时保留未决，不释放资金。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/refund.test.ts`

### R24-E

**只显示服务端给出的本金可退范围和尾差说明** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D03](../14-product-decisions.md)、[D12](../14-product-decisions.md) · Web · 常规复核
- 前置　[R19-E](02-authorization.md#r19-e)。交给 [R25-E](#r25-e)、[R26-E](#r26-e)。
- 规划落点 `apps/web/src/components/billing/RefundRequest.tsx`
- 操作　读取只读可退投影，分别呈现部分退、最后退清与在途，界面不自行计算可退额。
- 通过条件　允许合法的部分退或退清选项。
- 反例或限制　纯赠额、无管理权和全额在途时不开放。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/RefundRequest.test.tsx`

## R25

**派发所有权与退款冻结** · M1 按量付费 · 本轮合计最多 10 人时

### R25-A

**在现有预占行条件领取一次派发权，复核成员与当前租约** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R23-A](#r23-a)、[R24-A](#r24-a)、[R24-B](#r24-b)。交给 [R26-A](#r26-a)、[R27-A](#r27-a)、[R27-B](#r27-b) 等后续卡。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　在一个预占上用两代租约竞争条件更新，只允许当前成员代次的持有者取到派发权。
- 通过条件　同一调用的两次恢复只允许一方派发。
- 反例或限制　失去成员授权或租约后不得执行，已派发未知先查证。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R25-B

**把主模型调用参数接到原报价预占入口，实际发出前的租约校验在后续接线** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R14-B](02-authorization.md#r14-b)、[R18-B](02-authorization.md#r18-b)、[R24-B](#r24-b)。交给 [R26-B](#r26-b)、[R27-B](#r27-b)、[R28-B](#r28-b) 等后续卡。
- 已有入口 `packages/adapters/src/runs/turn/run-model.ts`
- 操作　先在主模型这一个入口传根授权、报价及出资人，辅助入口下一轮接。
- 通过条件　平台调用触发一次预占，个人连接仍带自己的凭证。
- 反例或限制　个人密钥撤回不能自动改为钱包扣费。
- 验证　`pnpm exec vitest run packages/adapters/src/runs/turn/run-model.test.ts`

### R25-C

**锁原交易与批次，建立唯一退款冻结分录和申请** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R22-A](#r22-a)、[R23-A](#r23-a)、[R24-C](#r24-c)。交给 [R26-C](#r26-c)、[R28-A](#r28-a)。
- 规划落点 `packages/db/src/billing/billing-refunds.ts`
- 操作　在同一原单上并发两次申请，复用原交易和批次锁只冻结获准部分，暂不发退款。
- 通过条件　同一申请重试只冻结一次，冻结额不能再消费。
- 反例或限制　并发两次超剩余本金不得都成功。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-refunds.postgres.test.ts`

### R25-D

**补齐收单接口上的原单退款与结果查询声明，与连续代扣分开** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R02-D](01-foundation.md#r02-d)、[R19-D](02-authorization.md#r19-d)、[R22-D](#r22-d)、[R23-D](#r23-d)、[R24-D](#r24-d)。交给 [R26-C](#r26-c)、[R49-B](06-optional.md#r49-b)。
- 已有入口 `packages/adapter-kit/src/billing.ts`
- 操作　只补申请与查结果两项能力和结果类型，复用两渠道已完成的适配函数。
- 通过条件　两个国内渠道可各自声明退款能力。
- 反例或限制　未开协议的渠道不暴露代扣或解约。
- 验证　`pnpm --filter @rakazo/adapter-kit check`，另附调用方的兼容检查结果。

### R25-E

**定义受限退款申请和结果字段，区分部分退与最终退清** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D12](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R20-E](02-authorization.md#r20-e)、[R24-C](#r24-c)、[R24-E](#r24-e)。交给 [R26-E](#r26-e)、[R28-C](#r28-c)、[R49-E](06-optional.md#r49-e)。
- 已有入口 `packages/contracts/src/billing/billing-rpc.ts`
- 操作　只接收原单引用、申请键与允许的金额选择，受益组织和平台补差由服务器算。
- 通过条件　可返回在途、原币种、已退和平台补差。
- 反例或限制　客户端不能指定交易归属或自行增加补差。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R26

**任务继承、辅助模型和退款执行** · M1 按量付费 · 本轮合计最多 10 人时

### R26-A

**让任务恢复沿用根授权，定时新执行实例使用独立授权键** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R18-A](02-authorization.md#r18-a)、[R25-A](#r25-a)。交给 [R27-A](#r27-a)、[R28-B](#r28-b)、[R30-A](#r30-a)。
- 规划落点 `packages/db/src/billing/task-budget.ts`
- 操作　分别用断线重启和新定时实例取授权，前者继承旧值，后者只读自己的限额。
- 通过条件　多次恢复同一根任务已用值保持不变。
- 反例或限制　续跑不能获得第二份 ¥5 预算，未授权定时任务停发。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/task-budget.postgres.test.ts`

### R26-B

**只为辅助角色和备选注入已建的同根授权，不重做选模** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R25-B](#r25-b)。交给 [R29-B](#r29-b)。
- 已有入口 `packages/adapters/src/runs/assembly/run-assembly-capabilities.ts`
- 操作　给当前获准的辅助调用及备选传相同根授权，不创建新钱包或切换出资方。
- 通过条件　辅助模型用量累加到原任务。
- 反例或限制　未批准更贵的备选不得静默改价或跨资金来源。
- 验证　`pnpm exec vitest run packages/adapters/src/runs/assembly/run-assembly-capabilities.test.ts`

### R26-C

**沿用退款冻结事务登记恢复任务，提交后立即调用原支付渠道** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R25-C](#r25-c)、[R25-D](#r25-d)。交给 [R27-C](#r27-c)、[R28-A](#r28-a)、[R28-C](#r28-c) 等后续卡。
- 规划落点 `apps/api/src/billing/refund-service.ts`
- 操作　沿用同一退款号和冻结事务登记备份。只对已批准的退款在提交后发起一次模拟渠道请求。
- 通过条件　同一退款意图重试查询同一退款号。
- 反例或限制　仅受理不能标成功，超时不能再发一笔。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/refund-service.postgres.test.ts`

### R26-D

**按指定账日读取微信交易账单，先核文件摘要和日期** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R14-D](02-authorization.md#r14-d)。交给 [R29-D](#r29-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/bill.ts`
- 操作　使用一份已核对摘要的离线交易账单，验证商户、日期、大小，再读取支付与退款行。
- 通过条件　匹配商户和日期的离线文件转成分值行。
- 反例或限制　摘要错误或超限文件不得产生对账行。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/bill.test.ts`

### R26-E

**提交已选金额和申请键，明确受理反馈与退款到账的区别** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D12](../14-product-decisions.md) · Web · 交叉复核
- 前置　[R24-E](#r24-e)、[R25-E](#r25-e)。交给 [R38-E](04-pilot.md#r38-e)。
- 规划落点 `apps/web/src/components/billing/RefundRequest.tsx`
- 操作　确认页复用原申请键，在途时显示受理进度，只有服务端终态可更新金额。
- 通过条件　待处理时显示在途，提交后刷新原单。
- 反例或限制　不能对同一申请连发新键或提前恢复额度。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/RefundRequest.test.tsx`

## R27

**回执顺序、派发复核和退款验证** · M1 按量付费 · 本轮合计最多 10 人时

### R27-A

**对迟到回执应用来源与状态约束，保护首次报价和选定绑定** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R25-A](#r25-a)、[R26-A](#r26-a)。交给 [R32-A](04-pilot.md#r32-a)、[R33-A](04-pilot.md#r33-a)。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　在原分录已完成后重放更早的回执，验证报价、终态与原调用身份不变。
- 通过条件　相同回执重复投递仍只结算一次。
- 反例或限制　晚到旧调用不得覆盖新终态或改已有网关根 ID。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R27-B

**在出网前检查派发权、成员版本和已批准模型，区分明确未发送** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D06](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R25-A](#r25-a)、[R25-B](#r25-b)。交给 [R28-B](#r28-b)、[R29-B](#r29-b)、[R33-B](04-pilot.md#r33-b) 等后续卡。
- 已有入口 `packages/adapters/src/runs/turn/run-model.ts`
- 操作　让取消发生在真正发送前和发送后各一次，核对两者释放与待核状态不同。
- 通过条件　取消于派发前形成零回执并释放原预占。
- 反例或限制　已发但丢响应必须保留待核，不得盲目再发。
- 验证　`pnpm exec vitest run packages/adapters/src/runs/turn/run-model.test.ts`

### R27-C

**将退款单号与申请原价、商户、已退额固化，检查首次成功前后状态** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R24-D](#r24-d)、[R26-C](#r26-c)。交给 [R28-A](#r28-a)、[R28-C](#r28-c)、[R29-C](#r29-c)。
- 规划落点 `apps/api/src/billing/refund-service.ts`
- 操作　固定同号退款申请，依次给出正确金额和金额冲突的渠道证据，只核实归属。
- 通过条件　同一退款确认能回查原订单与冻结。
- 反例或限制　退款号相同但金额不同转审核，不能冲其他批次。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/refund-service.postgres.test.ts`

### R27-D

**实现最小异常案件持久化入口，按未结原因去重并验证处置代次** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D07](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R21-A](#r21-a)。交给 [R30-D](#r30-d)、[R32-A](04-pilot.md#r32-a)。
- 规划落点 `packages/db/src/billing/billing-reconciliation.ts`
- 操作　用同一原因两次创建待办，关闭后再来一条旧版本结果，核处置代次。
- 通过条件　相同对象与原因只保留一个未结案件。
- 反例或限制　已关闭的旧案件不得自动覆盖新的处置结论。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-reconciliation.postgres.test.ts`

### R27-E

**把已有提额控件接到暂停状态，定时任务显示独立上限与当前暂停原因** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D06](../14-product-decisions.md) · Web · 常规复核
- 前置　[R21-E](#r21-e)、[R22-C](#r22-c)、[R23-E](#r23-e)。交给 [R38-E](04-pilot.md#r38-e)。
- 规划落点 `apps/web/src/components/billing/TaskBudget.tsx`
- 操作　把暂停原因和当前授权带回原任务，确认后从原进度读取，取消保持暂停。
- 通过条件　确认增额恢复原任务且已用额度保留。
- 反例或限制　撤销后不派发，旧任务授权不能挪给新任务。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/TaskBudget.test.tsx`

## R28

**退款终态和模型执行接线** · M1 按量付费 · 本轮合计最多 10 人时

### R28-A

**成功时解除原冻结并冲原购买净额，确认失败只解冻** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R25-C](#r25-c)、[R26-C](#r26-c)、[R27-C](#r27-c)。交给 [R29-C](#r29-c)、[R31-A](04-pilot.md#r31-a)、[R33-C](04-pilot.md#r33-c) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-refunds.ts`
- 操作　只调用既有申请和冻结入口，分别确认成功与失败，核对原批次、冲减和平台补差。
- 通过条件　100 次同号退款只冲一次，尾差单列平台费用。
- 反例或限制　旧处理中通知不得回退终态，确认失败只解冻一次。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-refunds.postgres.test.ts`

### R28-B

**让明确用平台模型的团队判断走相同预算与观察器** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R25-B](#r25-b)、[R26-A](#r26-a)、[R27-B](#r27-b)。交给 [R37-B](04-pilot.md#r37-b)。
- 已有入口 `packages/adapters/src/messaging/team-chat/team-chat-judge.ts`
- 操作　只接团队判断的一个调用点，先判是否由平台承担，再决定是否需要钱包预占。
- 通过条件　同任务判断费用计入根上限。
- 反例或限制　包含式平台审核不扣客户，个人配置不回退托管。
- 验证　`pnpm exec vitest run packages/adapters/src/messaging/team-chat/team-chat-judge.test.ts`

### R28-C

**发布原订单退款申请与进度读取，复用组织管理权限和既有冻结入口** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R22-C](#r22-c)、[R23-D](#r23-d)、[R24-D](#r24-d)、[R25-E](#r25-e)、[R26-C](#r26-c)、[R27-C](#r27-c)。交给 [R32-C](04-pilot.md#r32-c)、[R38-E](04-pilot.md#r38-e)。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　用两个组织的管理员分别读取与提交同一退款，验证申请权和结果可见范围。
- 通过条件　本人组织管理员可查看受理结果。
- 反例或限制　他人订单号或已撤销角色无退款权，普通申请不能绕过审批执行退款。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/account.postgres.test.ts`

### R28-D

**将指定账日支付宝账单的元文本和流水号规范化** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R15-D](02-authorization.md#r15-d)。交给 [R29-D](#r29-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/bill.ts`
- 操作　只处理已核准账单格式，元转分复用已有解析器，费用与退款分别保留。
- 通过条件　部分退款行精确映射为分与原交易。
- 反例或限制　商户、日期、精度不符或未知类型不得自动入账。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/bill.test.ts`

### R28-E

**将客户扣款与上游费用拆开表达，标记待确认用量** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R24-A](#r24-a)。交给 [R29-E](#r29-e)、[R32-E](04-pilot.md#r32-e)。
- 已有入口 `packages/contracts/src/billing/usage.ts`
- 操作　用同一调用分别构造已结算和证据不足的响应，普通成员只获得可见字段。
- 通过条件　同一调用可显示 CNY 实扣或未知状态。
- 反例或限制　普通成员响应里无采购成本、路由或密钥引用。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R29

**审计重放、摘要与退款补偿** · M1 按量付费 · 本轮合计最多 10 人时

### R29-A

**为检查点、全量合计和修复查询加相同的组织及币种条件** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R05-A](01-foundation.md#r05-a)、[R24-A](#r24-a)。交给 [R32-B](04-pilot.md#r32-b)、[R39-A](04-pilot.md#r39-a)、[R39-B](04-pilot.md#r39-b) 等后续卡。
- 已有入口 `packages/adapters/src/models/credits/model-credit-reconciler.ts`
- 操作　在同一组织下混入旧 USD 流水，核对期初检查点、区间差额和期末 CNY 投影。
- 通过条件　不同组织按币种独立重放，检查点与全量核对得到相同余额。
- 反例或限制　同组织的旧 USD 样本不能改变 CNY 余额或检查点。
- 验证　`pnpm test:integration --spec=packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts`

### R29-B

**让摘要沿用授权解析器及根任务预算** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R26-B](#r26-b)、[R27-B](#r27-b)。交给 [R37-B](04-pilot.md#r37-b)。
- 已有入口 `packages/adapters/src/runtime/context/history-compaction.ts`
- 操作　只给一次摘要注入原任务引用，验证独立调用号能回归原任务限额。
- 通过条件　受管摘要有单独调用 ID 并累计到任务。
- 反例或限制　缺受管解析器直接拒绝，不回退免费部署凭证。
- 验证　`pnpm exec vitest run packages/adapters/src/runtime/context/history-compaction.test.ts`

### R29-C

**统一已验退款通知和查退款结果，校验版本后应用一次** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R26-C](#r26-c)、[R27-C](#r27-c)、[R28-A](#r28-a)。交给 [R30-C](#r30-c)、[R33-C](04-pilot.md#r33-c)、[R35-D](04-pilot.md#r35-d)。
- 规划落点 `apps/api/src/billing/refund-service.ts`
- 操作　用退款先到与付款先到两种顺序重放一组事实，只有归属完整才提交冲回。
- 通过条件　退款先到时留证待核，补齐付款后只计净额。
- 反例或限制　未关联原单或累计实退异常不冲其他组织。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/refund-service.postgres.test.ts`

### R29-D

**按商户账日和交易号对齐两种标准行，算支付、退款和手续费差异** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R26-D](#r26-d)、[R28-D](#r28-d)。交给 [R30-D](#r30-d)。
- 规划落点 `apps/api/src/billing/bill-match.ts`
- 操作　复用两种归一化的账单行按商户和流水匹配，只返回差异分类，不改余额。
- 通过条件　10000 分付款减 1234 分退款得 8766 分，手续费另列。
- 反例或限制　同文件重放不重复，退款不能减两次。
- 验证　`pnpm exec vitest run apps/api/src/billing/bill-match.test.ts`

### R29-E

**客户统计按实际扣费微元和资金来源聚合，单列缺数** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R24-A](#r24-a)、[R28-E](#r28-e)。交给 [R30-E](#r30-e)、[R31-E](04-pilot.md#r31-e)。
- 已有入口 `packages/db/src/billing/usage-breakdown.ts`
- 操作　按客户资金来源聚合一组含平台自费的用量，以已过账微元为准并保留未知项。
- 通过条件　按量和 BYOK 同时存在时只累计客户分录。
- 反例或限制　costUsd 缺失不可变成免费或拼入人民币。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/usage-breakdown.postgres.test.ts`

## R30

**授权边界与通知回放验收** · M1 按量付费 · 本轮合计最多 10 人时

### R30-A

**覆盖成员预算、用户累计限制和任务上限同时生效** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R17-A](02-authorization.md#r17-a)、[R25-A](#r25-a)、[R26-A](#r26-a)。交给 [R39-A](04-pilot.md#r39-a)。
- 已有入口 `packages/db/src/billing/model-credit-cap.postgres.test.ts`
- 操作　只扩展现有集成用例，依次收紧成员、个人和任务三个限额，观察拒绝发生位置。
- 通过条件　三项都允许时仅一份客户分录。
- 反例或限制　逐一撤销授权，均须在外部派发前失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-cap.postgres.test.ts`

### R30-B

**隔离旧服务工具的 USD 上限与 CNY 钱包，缺正式报价时禁用该扣费** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D02](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R24-A](#r24-a)、[R25-B](#r25-b)。交给 [R39-B](04-pilot.md#r39-b)。
- 已有入口 `packages/adapters/src/payments/paid-service-tools.ts`
- 操作　给尚无人民币报价的旧工具一组 USD 和 CNY 样本，按部署和资金来源分开决定。
- 通过条件　旧 USD 部署行为仍在，已授权 BYOK 不变。
- 反例或限制　原美元服务报价不得原数扣人民币。
- 验证　`pnpm exec vitest run packages/adapters/src/payments/paid-service-tools.test.ts`

### R30-C

**注册独立退款通知和恢复入口，查询与回调共用确认函数** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R17-C](02-authorization.md#r17-c)、[R23-C](#r23-c)、[R29-C](#r29-c)。交给 [R34-C](04-pilot.md#r34-c)、[R35-C](04-pilot.md#r35-c)、[R35-D](04-pilot.md#r35-d) 等后续卡。
- 已有入口 `apps/api/src/billing/billing-webhook.ts`
- 操作　模拟退款通知丢失后走真实注册的备份任务，移除注册接线时断言冲回缺失。
- 通过条件　回调丢失后查证成功自动恢复一次。
- 反例或限制　移除恢复注册项后，断言缺失的冲回可被检测。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing-webhook.postgres.test.ts`

### R30-D

**按账单版本写入对账差异，复用上一轮的匹配结果及现有未结案件** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R15-C](02-authorization.md#r15-c)、[R24-C](#r24-c)、[R27-D](#r27-d)、[R29-D](#r29-d)。交给 [R31-D](04-pilot.md#r31-d)、[R32-A](04-pilot.md#r32-a)、[R33-C](04-pilot.md#r33-c) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-reconciliation.ts`、`packages/db/src/index.ts`
- 操作　以同一商户和账日重复导入原文件再导入修订版，复用未结案件去重入口。
- 通过条件　同一已核实账单再次导入保持一份案件。
- 反例或限制　外部有本地无和两次实付不能直接造新本金。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-reconciliation.postgres.test.ts`

### R30-E

**在用量明细中按任务汇总各步调用并单列冻结** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D06](../14-product-decisions.md)、[D07](../14-product-decisions.md) · Web · 常规复核
- 前置　[R08-E](01-foundation.md#r08-e)、[R22-E](#r22-e)、[R29-E](#r29-e)。交给 [R39-E](04-pilot.md#r39-e)。
- 已有入口 `apps/web/src/components/billing/PlanUsage.tsx`
- 操作　将两次独立调用和一次网关内部重试放在同一任务下展示，核对实扣与冻结分列。
- 通过条件　两次有效调用与单次网关重试显示准确总额。
- 反例或限制　无用量证据显示待核，不把冻结再算消费。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanUsage.test.tsx`
