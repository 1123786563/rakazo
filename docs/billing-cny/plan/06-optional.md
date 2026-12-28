# 年付、代扣与分发扩展 · R49–R56

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [上一组](05-membership.md)

**交付边界。** 按渠道能力拆开验收，未批准的产品保持关闭。下列轮次可离线验证，不能代替正式合同、真实商户授权或商店审核。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

## 只部署部分能力时怎么选

完整排班为 40 张选做卡。只做一项时，在 CSV 筛选“能力范围”，按原轮次执行，保留必需前置。“条件前置”只取本次启用的渠道或同一文件已执行的前序修改。没有批准的渠道不导入凭据，不创建真实协议，不阻塞其他渠道的离线验收。

| 目标 | 要选的能力范围 | 选卡说明 |
|---|---|---|
| 年付 | 年付 | 4 张，沿用已付月卡能力，不要求代扣 |
| 微信或支付宝连续包月 | 代扣共用 + 获批的微信代扣或支付宝代扣 | 共用 14 张，每个渠道另 7 张。只开一个渠道时 R52-D 与 R53-D 只接该渠道，另一个关闭。双方开通时共用卡只算一次 |
| 手机网页 | 微信手机网页或支付宝手机网页 + 分发复核 | 微信 3 张，支付宝 2 张。R50-E 用已定义的动作样本验证，真实 H5 或 JSAPI 资格分别核对。只开支付宝时直接复用 M1 结账页 |
| 原生商店 | App Store 或 Google Play + 分发复核 | 各 1 张聚焦已有商品映射。商店上架、实单验收或新增支付流程另估。分发复核 R56-E 在所有已选分发端合计一次 |

代扣共用卡覆盖两渠道共同的业务动作。提醒、扣款与终态仍按渠道分别记录。未取得任何代扣资格时跳过整组。公开销售仍须通过[完整验收](../12-test-and-acceptance.md)，本表只计算本轮可派给开发人员的工作。

[R49](#r49) · [R50](#r50) · [R51](#r51) · [R52](#r52) · [R53](#r53) · [R54](#r54) · [R55](#r55) · [R56](#r56)

## R49

**扩展阶段前提和协议字段** · M3 条件扩展 · 本轮合计最多 10 人时

### R49-A

**增加协议引用密文、授权范围、状态、代次和同周期意图唯一键** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R41-A](05-membership.md#r41-a)、[R48-A](05-membership.md#r48-a)。交给 [R50-A](#r50-a)、[R50-B](#r50-b)、[R50-C](#r50-c)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_49/migration.sql`
- 操作　只建协议引用与周期意图约束，沿用既有加密存储，协议生效和支付分别记录。
- 通过条件　同组织合法协议可按版本读取。
- 反例或限制　不同协议不能冒用对方的商户引用，重复周期意图失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R49-B

**增加独立签约、查询、预通知、申请扣款、解约能力** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R25-D](03-settlement.md#r25-d)、[R48-B](05-membership.md#r48-b)、[R48-C](05-membership.md#r48-c)。交给 [R50-B](#r50-b)、[R50-C](#r50-c)。
- 已有入口 `packages/adapter-kit/src/billing.ts`
- 操作　在既有支付接口旁声明可选签约能力，申请扣款与确认收款分开。
- 通过条件　只有验过签约能力的渠道能提供动作。
- 反例或限制　普通一次性收款实现无需伪造协议功能。
- 验证　`pnpm --filter @rakazo/adapter-kit check`，另附调用方的兼容检查结果。

### R49-C

**给已审批的年付版本增加商品校验和 12 个按月权益槽** · 120 分钟 · 年付

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R41-C](05-membership.md#r41-c)、[R48-C](05-membership.md#r48-c)。交给 [R52-A](#r52-a)、[R55-A](#r55-a)。
- 规划落点 `apps/api/src/billing/cny-products.ts`
- 操作　只校验有批准版本的年度商品及发放节奏，验证无年价时普通月价不能代替。
- 通过条件　使用虚构测试年价时只建立一次收款意图。
- 反例或限制　无已批准人民币年价时列表严格为空。
- 验证　`pnpm exec vitest run apps/api/src/billing/cny-products.test.ts`

### R49-D

**按已核准的 JSAPI 场景构造下单和客户端调起参数，不增加用户授权流程** · 120 分钟 · 微信手机网页

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-D](02-authorization.md#r11-d)、[R18-D](02-authorization.md#r18-d)、[R48-E](05-membership.md#r48-e)。交给 [R50-D](#r50-d)、[R50-E](#r50-e)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/mobile.ts`
- 操作　用同应用的测试身份构造一组离线调起参数，身份来源缺失时停在不可用。
- 通过条件　同应用的测试 openid 可产生参数。
- 反例或限制　无同应用绑定或不允许的域名不返回调起参数。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/mobile.test.ts`

### R49-E

**定义显式同意签约、确认协议及取消续约动作的版本参数** · 120 分钟 · 代扣共用

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D11](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R25-E](03-settlement.md#r25-e)、[R48-E](05-membership.md#r48-e)。交给 [R51-E](#r51-e)、[R54-A](#r54-a)。
- 已有入口 `packages/contracts/src/billing/billing-rpc.ts`
- 操作　在共享协议动作上带入用户同意版本和当前协议代次，不允许客户端声明已付款。
- 通过条件　区分已签、已扣和已生效。
- 反例或限制　不把签约状态当付款凭证或直接开会员。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R50

**首笔签约与移动网页** · M3 条件扩展 · 本轮合计最多 10 人时

### R50-A

**按渠道和协议引用应用签约确认，持久化授权边界** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R43-A](05-membership.md#r43-a)、[R49-A](#r49-a)。交给 [R51-A](#r51-a)、[R52-D](#r52-d)。
- 规划落点 `packages/db/src/billing/billing-agreements.ts`、`packages/db/src/index.ts`
- 操作　用已验签约结果写授权范围、周期和当前代次，只改变协议状态不发放会员。
- 通过条件　同一通知重放协议代次保持不变。
- 反例或限制　不同商户、未批准周期或已失效协议不能激活。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-agreements.postgres.test.ts`

### R50-B

**按获准产品接入微信签约请求与协议查询的离线适配** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R49-A](#r49-a)、[R49-B](#r49-b)。交给 [R51-B](#r51-b)、[R53-B](#r53-b)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/agreement.ts`
- 操作　复用批准的微信产品样本生成签约动作，原协议查询验证商户与模板。
- 通过条件　已核准的测试合同能绑定正确商户。
- 反例或限制　无模板资格或查询不明仅显示待确认。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/agreement.test.ts`

### R50-C

**按批准产品构造支付宝签约动作，校验协议查询归属** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R49-A](#r49-a)、[R49-B](#r49-b)。交给 [R51-C](#r51-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/agreement.ts`
- 操作　从获准的支付宝产品样本取签约参数，核协议查询返回的应用与商户归属。
- 通过条件　正确协议号映射到签约意图。
- 反例或限制　错应用、错商户或未签约不能开放扣款。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/agreement.test.ts`

### R50-D

**增加外部浏览器 H5 动作及受控回跳** · 120 分钟 · 微信手机网页

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-D](02-authorization.md#r11-d)、[R18-D](02-authorization.md#r18-d)、[R49-D](#r49-d)。交给 [R56-E](#r56-e)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/mobile.ts`
- 操作　仅接外部浏览器的 H5 动作与受控回跳，原单号由业务层提供。
- 通过条件　获准浏览器得到渠道跳转地址。
- 反例或限制　微信内未满足 JSAPI 条件不能假造授权。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/mobile.test.ts`

### R50-E

**按后端动作能力选择 JSAPI 或 H5，返回后补读原订单** · 120 分钟 · 微信手机网页

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R06-E](01-foundation.md#r06-e)、[R49-D](#r49-d)。交给 [R52-E](#r52-e)、[R56-E](#r56-e)。
- 规划落点 `apps/web/src/components/billing/CheckoutAction.tsx`
- 操作　用服务端给定的手机网页动作渲染原订单，在返回后重读，不能把回跳当确认。
- 通过条件　回跳对应原组织商品并恢复未决状态。
- 反例或限制　错误环境、其他账号、商店包不展示受限动作。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/CheckoutAction.test.tsx`

## R51

**周期意图与扣款前通知** · M3 条件扩展 · 本轮合计最多 10 人时

### R51-A

**锁协议和目标服务期，创建唯一扣款意图并保存授权版本** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R50-A](#r50-a)。交给 [R52-B](#r52-b)、[R52-C](#r52-c)、[R52-D](#r52-d) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-agreements.ts`
- 操作　同一协议同一服务月并发两次创建意图，取回唯一业务号及原同意版本。
- 通过条件　同一周期任务重复执行只建一笔意图。
- 反例或限制　解约、金额超界或代次变化阻断新扣款。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-agreements.postgres.test.ts`

### R51-B

**按商户获准的微信提醒模式记录发送窗口与响应** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R50-B](#r50-b)。交给 [R52-B](#r52-b)、[R52-D](#r52-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/pre-notice.ts`
- 操作　使用已核准的提醒窗口样本，分别映射成功、未送达和逾期状态。
- 通过条件　已确认预通知才产生合法扣款时段。
- 反例或限制　未完成通知或超窗时不允许派发。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/pre-notice.test.ts`

### R51-C

**从产品协议读取并校验允许金额、扣款日和提醒约束** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R50-C](#r50-c)。交给 [R52-C](#r52-c)、[R52-D](#r52-d)、[R53-C](#r53-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/agreement.ts`
- 操作　在有效授权内给定一次允许的金额、日期与提醒记录，逐项改变一个条件验证拒绝。
- 通过条件　符合授权范围的当前周期可进入申请。
- 反例或限制　缺失提醒证据或金额变化须新授权。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/agreement.test.ts`

### R51-D

**支持已开通的手机网站支付动作** · 120 分钟 · 支付宝手机网页

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R13-D](02-authorization.md#r13-d)、[R19-D](02-authorization.md#r19-d)。交给 [R52-E](#r52-e)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/checkout.ts`
- 操作　从同一电脑网站支付适配器按能力另选 WAP，回跳与通知分离。
- 通过条件　已核准的外部手机浏览器走 WAP。
- 反例或限制　未开通时不退回违规或无效入口。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/checkout.test.ts`

### R51-E

**加入独立的周期、金额、日期和解约说明及同意操作** · 120 分钟 · 代扣共用

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R47-E](05-membership.md#r47-e)、[R49-E](#r49-e)。交给 [R55-E](#r55-e)。
- 已有入口 `apps/web/src/components/billing/PlanControls.tsx`
- 操作　把金额、周期、扣款日和解约方式放进独立同意步骤，未同意时不提交。
- 通过条件　明确同意后才发起签约。
- 反例或限制　默认不勾选，签约成功仍不显示已付款。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanControls.test.tsx`

## R52

**续费派发与年付分配** · M3 条件扩展 · 本轮合计最多 10 人时

### R52-A

**将全年一次付款按合同锚点拆为最多 12 个服务月** · 120 分钟 · 年付

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R45-A](05-membership.md#r45-a)、[R49-C](#r49-c)。交给 [R55-A](#r55-a)。
- 规划落点 `packages/db/src/billing/billing-periods.ts`
- 操作　复用月度边界函数和当期发放入口，年付只登记未来计划，逐月核可用额度。
- 通过条件　闰日和月末样本得到连续 12 个区间。
- 反例或限制　不得一次性发满 12 份可用额度。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-periods.postgres.test.ts`

### R52-B

**按核准扣费窗口及同一个商户单号申请微信代扣** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R51-A](#r51-a)、[R51-B](#r51-b)。交给 [R53-B](#r53-b)、[R53-D](#r53-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/debit.ts`
- 操作　只对有提醒证据的同周期意图生成一次微信扣款请求，未知结果查询原单。
- 通过条件　受理后保留原单号用于查证。
- 反例或限制　仅受理不发权益，超时不能换号再扣。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/debit.test.ts`

### R52-C

**仅按有效协议引用和唯一周期意图构造支付宝扣款及原单查询动作** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R51-A](#r51-a)、[R51-C](#r51-c)。交给 [R53-C](#r53-c)、[R53-D](#r53-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/debit.ts`
- 操作　用原协议、原周期订单号与批准上限生成扣款动作，不直接添加权益。
- 通过条件　同一周期沿用订单，成功事实可核对。
- 反例或限制　签约成功本身不入账，不得按任意金额扣。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/debit.test.ts`

### R52-D

**登记唯一提醒任务并记录发送证据，按获准渠道应用授权时窗** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R50-A](#r50-a)、[R51-A](#r51-a)。条件前置 [R51-B](#r51-b)、[R51-C](#r51-c)。交给 [R53-D](#r53-d)。
- 规划落点 `apps/api/src/billing/renewal.ts`
- 操作　按获准产品选取提醒证据，复用同一周期键登记提醒任务，缺证明一律停发。
- 通过条件　相同提醒意图重试可复用已确认记录。
- 反例或限制　无同意版本或缺提醒证据不进入扣款阶段。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/renewal.postgres.test.ts`

### R52-E

**受控页支持支付宝手机网站动作并在返回时补读订单，复用已有 WAP 适配能力** · 120 分钟 · 支付宝手机网页

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 交叉复核
- 前置　[R51-D](#r51-d)。条件前置 [R50-E](#r50-e)。交给 [R56-E](#r56-e)。
- 规划落点 `apps/web/src/components/billing/CheckoutAction.tsx`
- 操作　只在已开通的移动网页动作下承接 WAP 返回，使用原组织的订单重读。
- 通过条件　由服务端状态更新合同。
- 反例或限制　用户直接返回或关闭移动页面不能视为付款。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/CheckoutAction.test.tsx`

## R53

**解约、扣款结果与商店映射** · M3 条件扩展 · 本轮合计最多 10 人时

### R53-A

**停扣立即提升代次，保存渠道解约待确认状态** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R51-A](#r51-a)。交给 [R54-A](#r54-a)、[R54-D](#r54-d)。
- 规划落点 `packages/db/src/billing/billing-agreements.ts`
- 操作　在现有协议行原子停扣并抬高代次，解约结果未到时仍禁止新扣款。
- 通过条件　重复取消只产生一次有效停扣。
- 反例或限制　旧任务不能在用户取消后派新扣款。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-agreements.postgres.test.ts`

### R53-B

**调用微信解约并查证最终状态，保存安全状态码** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R50-B](#r50-b)、[R52-B](#r52-b)。交给 [R54-B](#r54-b)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/agreement.ts`
- 操作　用离线微信协议号构造解约并核原协议状态，超时保留停扣。
- 通过条件　确认停用后合并重复通知。
- 反例或限制　超时不把协议重新启用。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/agreement.test.ts`

### R53-C

**按协议号执行支付宝解约并核对商户与返回状态** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R51-C](#r51-c)、[R52-C](#r52-c)。交给 [R54-C](#r54-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/agreement.ts`
- 操作　核对支付宝解约响应的协议和商户，保留未知状态供原协议重查。
- 通过条件　解约成功转终态，原已付期间保留。
- 反例或限制　查证失败保持停扣，不恢复自动续费。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/agreement.test.ts`

### R53-D

**在出网前复查协议，按付款终态交由原会员入账函数** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R45-A](05-membership.md#r45-a)、[R52-D](#r52-d)。条件前置 [R52-B](#r52-b)、[R52-C](#r52-c)。交给 [R54-A](#r54-a)、[R54-B](#r54-b)、[R54-C](#r54-c) 等后续卡。
- 规划落点 `apps/api/src/billing/renewal.ts`
- 操作　对本次获批渠道复用意图、提醒和扣款接口。发出前重验授权，已核实实收走会员履约。
- 通过条件　有效实付延长一次，处理中原单补查。
- 反例或限制　旧租约、过期协议或失败回调不得延长。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/renewal.postgres.test.ts`

### R53-E

**把已核实 App Store SKU 映射为对应权益，保留商店原价** · 120 分钟 · App Store

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 离线 · 常规复核
- 前置　[R48-E](05-membership.md#r48-e)。交给 [R56-E](#r56-e)。
- 已有入口 `packages/adapters/src/providers/billing/app-store/app-store-billing.ts`
- 操作　用一个已核 SKU 和一个未知 SKU 测试原生商品映射，保留原价及不可过期属性。
- 通过条件　已购商品恢复原权益及正确币种。
- 反例或限制　不能把 Web 价或当期过期规则套给不可过期的商店购买。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/app-store/app-store-billing.test.ts`

## R54

**取消与回调交叉** · M3 条件扩展 · 本轮合计最多 10 人时

### R54-A

**接入独立停扣动作，在事务内保存解约请求并登记恢复任务** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R38-C](04-pilot.md#r38-c)、[R49-E](#r49-e)、[R53-A](#r53-a)、[R53-D](#r53-d)。交给 [R55-B](#r55-b)、[R55-C](#r55-c)、[R55-D](#r55-d) 等后续卡。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　原子记录停扣与解约备份，提交后立即调用已有解约接口，只返回原授权状态。
- 通过条件　操作后立即拒绝后续扣费，新查询显示解约进度。
- 反例或限制　其他组织、旧版本和无权成员不能操作。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/account.postgres.test.ts`

### R54-B

**将签约、扣款和解约通知按已开通产品版本分流** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R21-D](03-settlement.md#r21-d)、[R53-B](#r53-b)、[R53-D](#r53-d)。交给 [R55-B](#r55-b)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/notice.ts`
- 操作　选择一条已签约的微信离线消息，按事件类型走对应处理，拒绝混入普通支付通知。
- 通过条件　扣款成功才产生标准付款事实。
- 反例或限制　无效事件不能被普通 Native 支付解析器接收。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/notice.test.ts`

### R54-C

**分离支付宝协议通知和支付通知，绑定同一合同和代次** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R10-D](01-foundation.md#r10-d)、[R53-C](#r53-c)、[R53-D](#r53-d)。交给 [R55-C](#r55-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/notice.ts`
- 操作　对同一合同重放签约、实付、解约三类离线通知，只有实付进入会员履约。
- 通过条件　续费通知重放只得到同一目标周期。
- 反例或限制　解约事件或签约消息不能走成功付款路径。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/notice.test.ts`

### R54-D

**对取消与已发出支付交叉的结果保存实收并隔离处理** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R53-A](#r53-a)、[R53-D](#r53-d)。交给 [R55-B](#r55-b)、[R55-C](#r55-c)、[R55-D](#r55-d)。
- 规划落点 `apps/api/src/billing/renewal.ts`
- 操作　在已发请求与取消之间插入核实付款，保持停扣并单列实收事实，依条款待处理。
- 通过条件　先取消后到达的实付仍有可追溯流水。
- 反例或限制　不得重新启用协议或无授权再扣一笔。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/renewal.postgres.test.ts`

### R54-E

**按 Play 商品与 base plan 验证权益及本地化价格** · 120 分钟 · Google Play

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 离线 · 常规复核
- 前置　[R46-C](05-membership.md#r46-c)、[R48-E](05-membership.md#r48-e)。交给 [R56-E](#r56-e)。
- 已有入口 `packages/adapters/src/providers/billing/google-play/google-play-billing.ts`
- 操作　只将已核准商品与基础方案映射为权益，未知版本保持只读。
- 通过条件　恢复购买与取消通知保留原商店来源。
- 反例或限制　不支持的 SKU 不能映射为国内 Pro。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/google-play/google-play-billing.test.ts`

## R55

**扩展能力回归** · M3 条件扩展 · 本轮合计最多 10 人时

### R55-A

**在年卡期初重放补发与重启，核实原始锚点和服务月边界** · 120 分钟 · 年付

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R47-A](05-membership.md#r47-a)、[R49-C](#r49-c)、[R52-A](#r52-a)。交给 [R56-A](#r56-a)。
- 已有入口 `packages/db/src/billing/billing.postgres.test.ts`
- 操作　按原预研从 1 月 31 日推进至 5 月 2 日，重复补查两次核对仅四个已开始月期。
- 通过条件　2024-01-31 至 05-02 重放两次仍只有 4 个已开始时段。
- 反例或限制　未来 8 个月不可用，月份不得漂移。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing.postgres.test.ts`

### R55-B

**从已注册的微信协议路径走提醒、申请、成功和重试** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R54-A](#r54-a)、[R54-B](#r54-b)、[R54-D](#r54-d)。交给 [R56-B](#r56-b)。
- 规划落点 `apps/api/src/billing/wechat-renewal.postgres.test.ts`
- 操作　从实际注册的微信适配入口送入一笔获准的离线周期扣费，去掉提醒再试。
- 通过条件　同一付款只延一期。
- 反例或限制　撤权限或移除提醒后不得派发。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/wechat-renewal.postgres.test.ts`

### R55-C

**从支付宝协议路径模拟通知乱序和扣款查询** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R54-A](#r54-a)、[R54-C](#r54-c)、[R54-D](#r54-d)。交给 [R56-C](#r56-c)。
- 规划落点 `apps/api/src/billing/alipay-renewal.postgres.test.ts`
- 操作　按已确认的支付宝协议先收到实付再重放查单，用同一周期核权益只延长一次。
- 通过条件　查单补到的成功只延一期。
- 反例或限制　签约未付款和错协议都不能发会员。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/alipay-renewal.postgres.test.ts`

### R55-D

**同时触发解约与恢复任务，断言代次生效** · 120 分钟 · 代扣共用

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R54-A](#r54-a)、[R54-D](#r54-d)。交给 [R56-D](#r56-d)。
- 规划落点 `apps/api/src/billing/renewal.postgres.test.ts`
- 操作　在同一协议的派发与停扣间切换租约，比较已发次数和最终协议状态。
- 通过条件　在途付款可核查，取消后不发新请求。
- 反例或限制　撤去租约校验时测试应在派发次数上失败。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/renewal.postgres.test.ts`

### R55-E

**连接解约按钮、停扣进度和原期末展示** · 120 分钟 · 代扣共用

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R51-E](#r51-e)、[R54-A](#r54-a)。交给 [R56-D](#r56-d)。
- 已有入口 `apps/web/src/components/billing/PlanControls.tsx`
- 操作　把用户取消动作接回原合同状态，区分停止新扣款、等待渠道解约与本期到期。
- 通过条件　取消后显示原已付到期日。
- 反例或限制　重复取消不产生新签约，手动月卡没有解约动作。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanControls.test.tsx`

## R56

**后续渠道按能力验收** · M3 条件扩展 · 本轮合计最多 10 人时

### R56-A

**核对月度账单与年付商品批准证据，单列未开放年度价格** · 120 分钟 · 年付

- 依据　[W11 会员与资源](../07-subscriptions.md) · [D08](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R55-A](#r55-a)。交本轮验收。
- 核对范围 `docs/billing-cny/07-subscriptions.md`
- 操作　逐笔匹配一份完整月度核对记录与获准的年付方案，缺项保留闭售状态。
- 通过条件　服务月与付款、发放、退款均可追溯。
- 反例或限制　无完整月度复核或未定年价时年付保持关闭。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R56-B

**按商户授权范围复核微信签约、通知、解约与扣费凭据** · 120 分钟 · 微信代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R40-C](04-pilot.md#r40-c)、[R55-B](#r55-b)。交本轮验收。
- 核对范围 `docs/billing-cny/experiments/payments.md`
- 操作　按签约、提醒、扣费、查询和解约五步列出版本、授权范围与实证状态。
- 通过条件　测试与真实商户证据分栏，注明版本。
- 反例或限制　缺准入或实单验收不标通过，不发真实请求。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R56-C

**复核支付宝协议、在途扣款、用户取消及退款验收记录** · 120 分钟 · 支付宝代扣

- 依据　[W12 签约与扣费](../07-subscriptions.md) · [D11](../14-product-decisions.md) · 复核 · 交叉复核
- 前置　[R40-D](04-pilot.md#r40-d)、[R55-C](#r55-c)。交本轮验收。
- 核对范围 `docs/billing-cny/06-domestic-payments.md`
- 操作　核对一次合法续费与一次取消交叉实例，保留未完成的退款查证和缺口。
- 通过条件　每种动作能关联授权与外部交易。
- 反例或限制　未开产品或证据不足保持关闭。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R56-D

**根据隔离演练记录复核停开新扣款后原单恢复与告警路径** · 120 分钟 · 代扣共用

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R37-D](04-pilot.md#r37-d)、[R55-D](#r55-d)、[R55-E](#r55-e)。交本轮验收。
- 核对范围 `docs/billing-cny/10-reconciliation.md`
- 操作　从隔离演练记录抽取停开前后各一个原单，核对旧通知、退款、告警仍有效。
- 通过条件　恢复器能继续完成旧单及退款核对。
- 反例或限制　关闭渠道后漏旧通知或重复扣款必须阻断发布。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R56-E

**按本轮开放范围汇总 Web、Electron、移动浏览器与商店的验收和 CI 证据** · 120 分钟 · 分发复核

- 依据　[W13 分发与扩展](../09-api-contracts.md) · [D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　按已选分发范围收齐证据。条件前置 [R50-D](#r50-d)、[R50-E](#r50-e)、[R52-E](#r52-e)、[R53-E](#r53-e)、[R54-E](#r54-e)。交本轮验收。
- 核对范围 `docs/billing-cny/09-api-contracts.md`
- 操作　按桌面、手机网页、App Store、Play 四组分别列可售动作、已验版本与拒售原因。
- 通过条件　能力与客户端交互一致，补上实际 CI 证据。
- 反例或限制　未批准的外链或商店销售方式保持隐藏。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。
