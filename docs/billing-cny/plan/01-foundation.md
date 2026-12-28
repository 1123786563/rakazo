# 基础契约与账户 · R01–R10

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [第一轮详解](first-round.md) · [下一组](02-authorization.md)

**交付边界。** 第一轮的五个行为可以单独演示。第 10 轮结束时能验证模型目录筛选与组织权限，保存充值意图，尚未开放收款。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

[R01](#r01) · [R02](#r02) · [R03](#r03) · [R04](#r04) · [R05](#r05) · [R06](#r06) · [R07](#r07) · [R08](#r08) · [R09](#r09) · [R10](#r10)

## R01

**五个独立行为** · M1 按量付费 · 本轮合计最多 10 人时

### R01-A

**将整数分精确转换为微元并校验上限** · 120 分钟

- 依据　[W01 金额与公开契约](../03-money-and-currency.md) · [D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　仅需首轮共同环境及已确认的试运营规则。交给 [R02-A](#r02-a)、[R03-B](#r03-b)、[R14-A](02-authorization.md#r14-a) 等后续卡。
- 规划落点 `packages/core/src/billing/money.ts`
- 操作　用最大分数 922337203685477 与再加一分的输入验证边界，保持纯整数换算。
- 通过条件　10000 分得到 100000000 微元。
- 反例或限制　负数、小数分和超过 922337203685477 分的值均拒绝。
- 验证　`pnpm exec vitest run packages/core/src/billing/money.test.ts`

### R01-B

**从 R3 属性提取四桶人民币售价并保留十进制精度** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D04](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　仅需首轮共同环境及已确认的试运营规则。交给 [R02-B](#r02-b)、[R03-B](#r03-b)、[R19-B](02-authorization.md#r19-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/price.ts`
- 操作　复制第 02 章的 R3 属性对象，逐个删除单价字段验证拒售，直接返回十进制文本。
- 通过条件　完整样本输入价 18.72 原样返回。
- 反例或限制　写价缺失、币种错误或输入负价均无可售结果。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/price.test.ts`

### R01-C

**生成国内充值档位及默认选择** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　仅需首轮共同环境及已确认的试运营规则。交给 [R02-C](#r02-c)。
- 规划落点 `apps/api/src/billing/cny-products.ts`
- 操作　以是否有首笔成功充值为唯一开关，返回商品分值和默认项，先不查询数据库。
- 通过条件　成功充值后四档齐全，默认 5000 分。
- 反例或限制　首充看不到 20000 分，3000 分不合法。
- 验证　`pnpm exec vitest run apps/api/src/billing/cny-products.test.ts`

### R01-D

**将已验签收款事实与预期订单逐字段核对** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　仅需首轮共同环境及已确认的试运营规则。交给 [R02-D](#r02-d)、[R15-C](02-authorization.md#r15-c)。
- 规划落点 `apps/api/src/billing/payment-match.ts`
- 操作　从固定假商户与订单构造已验签事实，每次只修改一个字段，不验签也不入账。
- 通过条件　商户 M、订单 O、10000 分 CNY 完全一致可受理。
- 反例或限制　差一分、错商户或未付均不能履约。
- 验证　`pnpm exec vitest run apps/api/src/billing/payment-match.test.ts`

### R01-E

**增加按显式币种格式化微元字符串的入口** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md) · 单元 · 常规复核
- 前置　仅需首轮共同环境及已确认的试运营规则。交给 [R02-E](#r02-e)、[R07-E](#r07-e)、[R08-E](#r08-e) 等后续卡。
- 已有入口 `packages/i18n/src/billing.ts`
- 操作　沿用现有金额格式化函数的语言参数，将整元和小数部分分开验证，不新建页面。
- 通过条件　余额 100000000 显示 100.00 元，明细保留 6 位。
- 反例或限制　1 微元不可显示免费，旧美元格式不变。
- 验证　`pnpm exec vitest run packages/i18n/src/billing.test.ts`

## R02

**钱包字段、身份与产品版本** · M1 按量付费 · 本轮合计最多 10 人时

### R02-A

**只加钱包币种、组织舍入余数和结算序号，附增量迁移** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R01-A](#r01-a)。交给 [R03-A](#r03-a)、[R04-A](#r04-a)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_02/migration.sql`
- 操作　旧钱包保留美元，新增列能兼容旧进程。用同一升级脚本读一旧一新两组值。
- 通过条件　旧行保持 usd，新测试钱包可显式写 cny。
- 反例或限制　不得重标历史余额或产生非零余数。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R02-B

**从已授权列表提取启用的稳定 SKU、标签和版本** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D04](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R01-B](#r01-b)。交给 [R04-B](#r04-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/catalog.ts`
- 操作　从已按虚拟密钥过滤的响应取 id 与 rk_id，复用 R01-B，不访问管理目录。
- 通过条件　R3 两个可见条目对应两个 SKU。
- 反例或限制　未标记和停用项均不展示。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/catalog.test.ts`

### R02-C

**按商品版本锁定本金和有效期，校验请求 SKU** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R01-C](#r01-c)。交给 [R04-C](#r04-c)、[R41-C](05-membership.md#r41-c)。
- 规划落点 `apps/api/src/billing/cny-products.ts`
- 操作　按 SKU 和商品版本选出整数分、等值本金与期限，返回只读快照。
- 通过条件　选择 ¥50 后快照本金为 50000000 微元。
- 反例或限制　伪造 3,000 分和缺失的 SKU 版本均被拒绝。
- 验证　`pnpm exec vitest run apps/api/src/billing/cny-products.test.ts`

### R02-D

**在共用支付类型中表达订单、二维码或跳转动作、已验签事实及渠道能力** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R01-D](#r01-d)。交给 [R03-D](#r03-d)、[R04-D](#r04-d)、[R04-E](#r04-e) 等后续卡。
- 已有入口 `packages/adapter-kit/src/billing.ts`
- 操作　只声明渠道能做的动作和已验证字段，回调原文与已验签结果分开。
- 通过条件　测试类型样例可表达二维码和同源跳转两种动作。
- 反例或限制　无法将未验签请求当作可信支付事实。
- 验证　`pnpm --filter @rakazo/adapter-kit check`，另附调用方的兼容检查结果。

### R02-E

**扩展状态类型，显式返回 CNY 余额、冻结、权限及版本，旧端字段可选** · 120 分钟

- 依据　[W01 金额与公开契约](../03-money-and-currency.md) · [D02](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R01-E](#r01-e)。交给 [R03-C](#r03-c)、[R03-E](#r03-e)、[R04-E](#r04-e) 等后续卡。
- 已有入口 `packages/contracts/src/billing/billing.ts`
- 操作　扩展可选字段，把无权限、余额为零和仍在冻结做成三个不同样本。
- 通过条件　新状态能表达字符串微元，旧响应仍可读取。
- 反例或限制　CNY 不能映射进 balanceUsd。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R03

**共享金额边界与渠道前置** · M1 按量付费 · 本轮合计最多 10 人时

### R03-A

**新增成员授权状态，明确未授权与主动授权的区别，保留旧预算值** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R02-A](#r02-a)。交给 [R04-A](#r04-a)、[R06-A](#r06-a)、[R12-C](02-authorization.md#r12-c) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_03/migration.sql`
- 操作　同一组织准备一名普通成员和一名所有者，只加授权状态与旧值兼容规则。
- 通过条件　新 CNY 普通成员为未授权，原 USD 行可继续读。
- 反例或限制　空值不会自动让普通成员无限消费。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R03-B

**增加带小数位的销售价解析与定标乘法，公开必要金额工具** · 120 分钟

- 依据　[W01 金额与公开契约](../03-money-and-currency.md) · [D04](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R01-A](#r01-a)、[R01-B](#r01-b)。交给 [R05-C](#r05-c)、[R14-A](02-authorization.md#r14-a)、[R20-B](02-authorization.md#r20-b) 等后续卡。
- 规划落点 `packages/core/src/billing/money.ts`、`packages/core/src/index.ts`
- 操作　将十进制单价转为带固定小数位的整数，乘一个计量桶，暂不做最终舍入。
- 通过条件　18.72 元每百万乘 1000 输入得 18720 微元。
- 反例或限制　超出约定小数位、指数和非法数不能装为合法单价。
- 验证　`pnpm exec vitest run packages/core/src/billing/money.test.ts`

### R03-C

**区分成员预算未授权、显式零与主动解除，金额按分输入并精确转为微元** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-E](#r02-e)。交给 [R07-E](#r07-e)、[R12-C](02-authorization.md#r12-c)。
- 已有入口 `packages/contracts/src/spaces/organization.ts`
- 操作　沿用原预算输入路径，区分未授权、零、合法限额和明确解除，拒绝模糊空串。
- 通过条件　0 是零额度，CNY 未授权不等于无限。
- 反例或限制　错误文本不得被当作清空限制。
- 验证　`pnpm exec vitest run packages/contracts/src/spaces/organization.test.ts`

### R03-D

**复核两家 SDK 参考向量和 TypeScript 依赖可用性，交付确认的库接口与阻塞列表** · 120 分钟

- 依据　[W00 基线与放行](../11-migration.md) · [D11](../14-product-decisions.md) · 复核 · 常规复核
- 前置　[R02-D](#r02-d)。交给 [R06-D](#r06-d)、[R07-D](#r07-d)、[R08-D](#r08-d) 等后续卡。
- 核对范围 `docs/billing-cny/experiments/payments.md`
- 操作　以两个离线样本各列一行，填写参考版本、现成库入口、许可证与缺口，不引入依赖。
- 通过条件　两渠道均给出验签入口、测试向量和锁定版本来源。
- 反例或限制　没有被批准的实现时不得让初级人员自写签名算法。
- 验证　逐项核对证据，记录已验证范围与未验证事项，附脱敏结果与缺口。

### R03-E

**从成员及钱包权限推导按量、会员和试用的展示能力，不用套餐价猜权限** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R02-E](#r02-e)。交给 [R05-E](#r05-e)、[R06-C](#r06-c)、[R09-E](#r09-e) 等后续卡。
- 已有入口 `packages/core/src/billing/subscription.ts`
- 操作　给同一组织分别传有本金、仅 BYOK、两者皆无的资格，只返回可用动作。
- 通过条件　无会员有本金可见按量入口。
- 反例或限制　仅本金不得显示电脑或会员已开通。
- 验证　`pnpm exec vitest run packages/core/src/billing/subscription.test.ts`

## R04

**审计、目录完整性和下单身份** · M1 按量付费 · 本轮合计最多 10 人时

### R04-A

**基于最后版本更新信用审计触发器，保留 grant 分类及搜索路径** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D03](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R02-A](#r02-a)、[R03-A](#r03-a)。交给 [R05-A](#r05-a)。
- 增量迁移 `packages/db/prisma/migrations/<序号>_credit_currency/migration.sql`
- 操作　从最终迁移中的信用触发器复制必要逻辑到新迁移，只调整币种取值。
- 通过条件　同金额赠额在两币种分别写 cny 和 usd。
- 反例或限制　还原旧函数时 CNY 审计样例必须失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R04-B

**按限定 ID 解析别名，唯一化后再选默认项** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D04](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-B](#r02-b)。交给 [R05-B](#r05-b)、[R08-B](#r08-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/catalog.ts`
- 操作　给同一商品构造一主一别名，先验指向和属性一致，再校验默认项唯一。
- 通过条件　主项加同属性别名只生成一个商品。
- 反例或限制　孤立别名、属性冲突、双默认或混版拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/catalog.test.ts`

### R04-C

**从可信组织、商品、购买动作生成稳定意图摘要** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-C](#r02-c)。交给 [R05-C](#r05-c)、[R06-A](#r06-a)。
- 规划落点 `apps/api/src/billing/order-intent.ts`
- 操作　固定可信组织、SKU、版本和业务动作计算意图摘要，渠道与商户另作尝试维度。
- 通过条件　同一意图重试或切换渠道时复用同一个订单摘要。
- 反例或限制　换组织或商品版本无法复用旧意图。
- 验证　`pnpm exec vitest run apps/api/src/billing/order-intent.test.ts`

### R04-D

**对支付宝元字符串做严格两位以内分值转换** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-D](#r02-d)。交给 [R07-D](#r07-d)、[R09-D](#r09-d)、[R10-D](#r10-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/amount.ts`
- 操作　按点拆分元与角分，补足两位再按整数处理，不经过浮点乘法。
- 通过条件　100、100.0、100.00 都得 10000 分。
- 反例或限制　指数、负数、三位小数和超限输入拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/amount.test.ts`

### R04-E

**给商品查询、创建与读取订单定义最小公开契约** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R02-D](#r02-d)、[R02-E](#r02-e)。交给 [R05-E](#r05-e)、[R06-E](#r06-e)、[R10-C](#r10-c) 等后续卡。
- 已有入口 `packages/contracts/src/billing/billing-rpc.ts`
- 操作　只补订单列表、创建和结果读取的输入输出，服务器自行决定金额及归属。
- 通过条件　订单输入仅含商品、版本、渠道、意图键和允许的客户端标记。
- 反例或限制　请求中金额或组织声明不能成为业务依据。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。

## R05

**审计来源、访问凭证和充值配额** · M1 按量付费 · 本轮合计最多 10 人时

### R05-A

**让批次及关户审计使用钱包原币种，用量审计兼容未新增实扣字段的旧记录** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R04-A](#r04-a)。交给 [R06-A](#r06-a)、[R29-A](03-settlement.md#r29-a)。
- 增量迁移 `packages/db/prisma/migrations/<序号>_aux_currency/migration.sql`
- 操作　在两批次样本中逐一触发到期和关户，核对审计保留的原始币种。
- 通过条件　关闭测试钱包后原币种审计仍存在。
- 反例或限制　不能把个人 USD 用量写为组织 CNY 扣款。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R05-B

**定义受管目录只读接口，授权上下文携带组织和非密凭证代次** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R04-B](#r04-b)。交给 [R06-B](#r06-b)、[R09-B](#r09-b)、[R10-A](#r10-a) 等后续卡。
- 规划落点 `packages/adapter-kit/src/model-gateway.ts`、`packages/adapter-kit/src/index.ts`
- 操作　分别定义服务端带授权的加载请求和可给消费者的只读结果，导出最小接口。
- 通过条件　两组织同模型返回各自视图。
- 反例或限制　普通商品返回类型不含 VK、端点或上游密钥。
- 验证　`pnpm --filter @rakazo/adapter-kit check`，另附调用方的兼容检查结果。

### R05-C

**用充值事实和未决意图算剩余额度，按上海日期分桶** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R03-B](#r03-b)、[R04-C](#r04-c)。交给 [R07-C](#r07-c)、[R08-C](#r08-c)、[R19-E](02-authorization.md#r19-e) 等后续卡。
- 规划落点 `packages/core/src/billing/topup-limit.ts`、`packages/core/src/index.ts`
- 操作　按成功日和仍有效意图去重，预占与已付按商品分值统计，渠道优惠不额外释放限额。
- 通过条件　已付 300 元再选 200 元恰好通过。
- 反例或限制　已付 400 加待付 100 时拒新单，同一意图不重复占位，已退不回补当日限额。
- 验证　`pnpm exec vitest run packages/core/src/billing/topup-limit.test.ts`

### R05-D

**核对微信原通知总额与币种，优惠后的实付不能替代订单总额** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-D](#r02-d)。交给 [R06-D](#r06-d)、[R08-D](#r08-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/amount.ts`
- 操作　构造总额与优惠实付不同的样本，只按原订单总额和币种判断匹配。
- 通过条件　订单 10000 分、实付 9500 分仍按订单总额核对。
- 反例或限制　无总额、USD、分值非整数均拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/amount.test.ts`

### R05-E

**依据服务端可选档与默认档渲染和提交 SKU** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D03](../14-product-decisions.md) · Web · 常规复核
- 前置　[R03-E](#r03-e)、[R04-E](#r04-e)。交给 [R14-E](02-authorization.md#r14-e)。
- 已有入口 `apps/web/src/components/billing/CreditChoice.tsx`
- 操作　使用上轮商品列表样本，仅实现选中及默认行为，点击先交给已有回调。
- 通过条件　首购三项，默认 ¥50，改选提交目标 SKU。
- 反例或限制　无权档不显示，切组织不保留旧选择。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/CreditChoice.test.tsx`

## R06

**持久化订单与网关目录读取** · M1 按量付费 · 本轮合计最多 10 人时

### R06-A

**增加商品版本和订单主行，限定组织意图键、金额与商品快照** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R03-A](#r03-a)、[R04-C](#r04-c)、[R05-A](#r05-a)。交给 [R07-A](#r07-a)、[R07-C](#r07-c)、[R08-A](#r08-a) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_06/migration.sql`
- 操作　本轮只创建商品版本和订单主记录及约束，支付尝试和回调留给后续迁移。
- 通过条件　同名幂等键在不同组织可各有一单。
- 反例或限制　同组织重复键被约束，意图键不因切换渠道产生第二份订单。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R06-B

**通过指定受管连接带 VK 读限定的模型列表，限制响应和跳转** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R05-B](#r05-b)。交给 [R07-B](#r07-b)、[R08-B](#r08-b)、[R09-B](#r09-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/client.ts`
- 操作　注入离线响应，使用已授权连接读模型列表，复用已有网络边界和响应大小限制。
- 通过条件　离线端点接收正确作用域并返回限定 ID。
- 反例或限制　401、重定向、超大或无效响应均无可用新目录。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/client.test.ts`

### R06-C

**拆出组织可购买、可调用及可用 BYOK 三个资格** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md)、[D02](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R02-E](#r02-e)、[R03-E](#r03-e)。交给 [R07-C](#r07-c)、[R09-E](#r09-e)、[R10-C](#r10-c) 等后续卡。
- 已有入口 `apps/api/src/billing/billing.ts`
- 操作　按已认证角色、模型来源和权益投影返回三项权限，不创建支付订单。
- 通过条件　有本金非会员可用平台模型，无本金会员仍可用自带密钥。
- 反例或限制　只有本金不能解锁会员，非管理成员不能下单。
- 验证　`pnpm exec vitest run apps/api/src/billing/billing.test.ts`

### R06-D

**用经核准的微信库加载受信公钥，接入原文验签与解密，独占本轮锁文件** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R03-D](#r03-d)、[R05-D](#r05-d)。交给 [R07-D](#r07-d)、[R08-D](#r08-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/notice.ts`、`packages/adapters/package.json`、`pnpm-lock.yaml`
- 操作　调用已批准库的一次通知验证与解密入口，只验证官方样本，缺库先交阻塞记录。
- 通过条件　合法离线消息得到已验签明文。
- 反例或限制　改一空格或未知公钥编号拒绝，不记录明文。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/notice.test.ts`

### R06-E

**按动作类型显示二维码或受控跳转，复用现有组件** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R04-E](#r04-e)。交给 [R09-E](#r09-e)、[R10-E](#r10-e)、[R50-E](06-optional.md#r50-e)。
- 规划落点 `apps/web/src/components/billing/CheckoutAction.tsx`
- 操作　从两种允许的动作中选择二维码或站内受控跳转，不执行服务端透传的任意表单。
- 通过条件　有效微信动作可扫码，支付宝动作可进入受控页。
- 反例或限制　过期动作、未知协议及外部任意 HTML 均不执行。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/CheckoutAction.test.tsx`

## R07

**数据库约束、网关权限与支付库接线** · M1 按量付费 · 本轮合计最多 10 人时

### R07-A

**为订单及商品新增组织范围和租户读取约束，后续新表随各自迁移继承同一原则** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R06-A](#r06-a)。交给 [R08-A](#r08-a)、[R08-C](#r08-c)。
- 增量迁移 `packages/db/prisma/migrations/<序号>_cny_scope/migration.sql`
- 操作　给两组织各建一笔测试单，先按应用角色验证可见范围，再试共享单号。
- 通过条件　当前组织管理员可读取本组织订单摘要。
- 反例或限制　另一组织或来宾用同一引用也读不到记录。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R07-B

**实现受管连接的授权引用与停用判定，复用已有加密存储接口** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R06-B](#r06-b)。交给 [R09-B](#r09-b)、[R11-B](02-authorization.md#r11-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/binding.ts`
- 操作　只将受信连接及当前代次转成服务端可用的引用，不解密或复制凭据。
- 通过条件　组织和连接一致才生成最小授权引用。
- 反例或限制　个人连接和客户端传入 URL 不属于受管绑定。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/binding.test.ts`

### R07-C

**在已锁组织内读取充值事实和未决意图，返回给纯限额规则的最小输入** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R05-C](#r05-c)、[R06-A](#r06-a)、[R06-C](#r06-c)。交给 [R08-C](#r08-c)。
- 规划落点 `packages/db/src/billing/billing-orders.ts`
- 操作　在组织锁内各取一组有效充值记录和未决意图，筛掉赠送、会员和失败事实。
- 通过条件　已完成一笔充值才开放 ¥200。
- 反例或限制　会员实付、赠送及支付失败不能解锁。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-orders.postgres.test.ts`

### R07-D

**在适配器包引入获准的支付宝 SDK，核对现有依赖加载入口与锁文件变化** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 契约 · 交叉复核
- 前置　[R03-D](#r03-d)、[R04-D](#r04-d)、[R06-D](#r06-d)。交给 [R09-D](#r09-d)。
- 已有入口 `packages/adapters/package.json`、`pnpm-lock.yaml`
- 操作　只动适配器依赖声明和锁文件，验证现有加载路径可解析库，业务验签在下一卡做。
- 通过条件　离线通知校验函数可加载，未配置时无需加载。
- 反例或限制　无密钥或错误配置不启用，禁止提交样本私钥。
- 验证　`pnpm --filter @rakazo/adapters check`，另附调用方的兼容检查结果。

### R07-E

**从共享组织状态展示预算币种和未授权提示** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md) · 移动 · 交叉复核
- 前置　[R01-E](#r01-e)、[R03-C](#r03-c)。交给 [R33-E](04-pilot.md#r33-e)、[R39-E](04-pilot.md#r39-e)。
- 已有入口 `apps/mobile/app/(settings)/organization/members.tsx`
- 操作　从共享状态取预算值和授权标记，复用原生成员行和已有金额格式。
- 通过条件　人民币账户预算显示元，零预算明确可见。
- 反例或限制　旧 USD 字段未转换前不能伪装成 CNY。
- 验证　`pnpm exec vitest run apps/mobile/lib/spaces/organization-members.test.tsx`

## R08

**渠道尝试、权限缓存与回调字段** · M1 按量付费 · 本轮合计最多 10 人时

### R08-A

**新增渠道尝试行与渠道流水行，保证商户作用域唯一** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R06-A](#r06-a)、[R07-A](#r07-a)。交给 [R09-A](#r09-a)、[R09-C](#r09-c)、[R15-C](02-authorization.md#r15-c)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_08/migration.sql`
- 操作　给同一个订单附两种渠道尝试，约束环境、渠道、商户及交易号组合唯一。
- 通过条件　一个意图可关联两渠道的不同交易。
- 反例或限制　同一商户流水不得用于第二订单。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R08-B

**展示缓存按网关、组织、VK 代次及版本隔离，执行重读** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R04-B](#r04-b)、[R06-B](#r06-b)。交给 [R10-B](#r10-b)、[R21-B](03-settlement.md#r21-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/catalog.ts`
- 操作　只缓存展示结果，命中键带权限范围和版本，发起付费仍须校验当前授权。
- 通过条件　同域同版本的展示可复用。
- 反例或限制　换组织、轮换或撤权不沿用旧授权。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/catalog.test.ts`

### R08-C

**在已有额度查询上添加同事务插入和重入比较。限额函数复用 core** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R05-C](#r05-c)、[R06-A](#r06-a)、[R07-A](#r07-a)、[R07-C](#r07-c)。交给 [R09-C](#r09-c)、[R10-C](#r10-c)、[R14-C](02-authorization.md#r14-c) 等后续卡。
- 规划落点 `packages/db/src/billing/billing-orders.ts`、`packages/db/src/index.ts`
- 操作　复用上轮查询在同一事务持锁检查，再按意图键写入或返回已存在订单。
- 通过条件　首次 ¥100、同键重入仅一条占位。
- 反例或限制　两个渠道并发争最后 ¥100 仅一单占到。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-orders.postgres.test.ts`

### R08-D

**把已解密成功通知转换为标准事实，要求事件和交易状态一致** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R03-D](#r03-d)、[R05-D](#r05-d)、[R06-D](#r06-d)。交给 [R11-D](02-authorization.md#r11-d)、[R17-C](02-authorization.md#r17-c)、[R21-D](03-settlement.md#r21-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/notice.ts`
- 操作　对已解密明文只接受付款成功事件，映射应用、商户、原单号、金额与流水。
- 通过条件　正常样例产出原订单号和外部流水。
- 反例或限制　NOTPAY、错误事件或金额缺失不产生付款事实。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/notice.test.ts`

### R08-E

**按服务端投影分开展示可用和待确认金额，保留旧币种显示** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D03](../14-product-decisions.md) · Web · 常规复核
- 前置　[R01-E](#r01-e)、[R02-E](#r02-e)。交给 [R10-E](#r10-e)、[R12-E](02-authorization.md#r12-e)、[R30-E](03-settlement.md#r30-e)。
- 已有入口 `apps/web/src/components/billing/PlanUsage.tsx`
- 操作　从服务端同时给出可用 80 和冻结 20 的状态，确认界面显示可用 80。
- 通过条件　余额已扣冻结时显示原可用金额及单独冻结额。
- 反例或限制　不能再减同一冻结或把无权限当 0 元。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/PlanUsage.test.tsx`

## R09

**通知存储、密钥引用和订单出网前准备** · M1 按量付费 · 本轮合计最多 10 人时

### R09-A

**建立通知去重键、退款行及原交易关联，保留渠道分值和平台补差微元** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md)、[D12](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R08-A](#r08-a)。交给 [R10-A](#r10-a)、[R13-C](02-authorization.md#r13-c)、[R14-C](02-authorization.md#r14-c) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_09/migration.sql`
- 操作　用不同商户的同号通知及退款各写两次，核对唯一范围和原交易关联。
- 通过条件　不同商户同退款号各自独立。
- 反例或限制　同商户同退款号重复写入失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R09-B

**把只读绑定传入受管路由，保留个人连接的私网限制。持久化读取在下一阶段接入** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R05-B](#r05-b)、[R06-B](#r06-b)、[R07-B](#r07-b)。交给 [R10-B](#r10-b)。
- 已有入口 `packages/adapters/src/model-credits/routing.ts`
- 操作　已有路由仅接收从服务端绑定得到的引用，拒绝由客户端替换目的连接。
- 通过条件　绑定与组织匹配时返回限权连接。
- 反例或限制　元数据伪造连接 ID、错组织或撤销凭据不能派发。
- 验证　`pnpm exec vitest run packages/adapters/src/model-credits/routing.test.ts`

### R09-C

**持锁生成或读回同一尝试的商户单号及代次** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R08-A](#r08-a)、[R08-C](#r08-c)。交给 [R10-C](#r10-c)、[R11-D](02-authorization.md#r11-d)、[R13-D](02-authorization.md#r13-d) 等后续卡。
- 规划落点 `apps/api/src/billing/order-attempt.ts`
- 操作　基于同一意图，按渠道和商户创建独立的尝试摘要。微信重试应复用，切到支付宝应分开。
- 通过条件　同一渠道超时重试保持商户单号。
- 反例或限制　新渠道必须建新尝试，不能沿用旧号。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/order-attempt.postgres.test.ts`

### R09-D

**单次解码表单、检查字段唯一性，调用配置的官方验签入口** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R02-D](#r02-d)、[R04-D](#r04-d)、[R07-D](#r07-d)。交给 [R10-D](#r10-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/notice.ts`
- 操作　保留表单原字节，拒绝重复业务键，用已批准库验证一次解码后的官方向量。
- 通过条件　含中文、空格和加号的测试签名通过。
- 反例或限制　篡改字段、重复金额或算法不符拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/notice.test.ts`

### R09-E

**按服务端资金资格分别控制充值和会员入口** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R03-E](#r03-e)、[R06-C](#r06-c)、[R06-E](#r06-e)。交给 [R15-E](02-authorization.md#r15-e)。
- 已有入口 `apps/web/src/components/billing/SubscriptionGate.tsx`
- 操作　用同一钱包的不同会员状态切换已有条件分支，保留按量入口。
- 通过条件　无会员有可用本金可进平台模型。
- 反例或限制　无 BYOK 权益不误开自带密钥，旧端不误售 CNY。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/SubscriptionGate.test.tsx`

## R10

**网关绑定、订单受理和客户端结果** · M1 按量付费 · 本轮合计最多 10 人时

### R10-A

**为组织网关绑定保存非密 ID、代次与密文引用，限制单活跃代次** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R05-B](#r05-b)、[R09-A](#r09-a)。交给 [R11-A](02-authorization.md#r11-a)、[R11-B](02-authorization.md#r11-b)、[R12-B](02-authorization.md#r12-b)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_10/migration.sql`
- 操作　同一网关准备已撤销和有效两代引用，限制同一组织同时最多一代有效。
- 通过条件　旧引用可供历史账单核对。
- 反例或限制　同一组织同网关重复活跃代次被拒。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R10-B

**把受限目录投影接到角色列表，使用绑定接口和离线授权样本** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R05-B](#r05-b)、[R08-B](#r08-b)、[R09-B](#r09-b)。交给 [R11-B](02-authorization.md#r11-b)。
- 已有入口 `apps/api/src/routes/context.ts`
- 操作　将通过授权的离线目录转换成现有角色选项，数据库接线留给下一轮。
- 通过条件　同模型个人与平台选项可分别选择。
- 反例或限制　撤回商品不显示，其他组织 SKU 和采购价不泄露。
- 验证　`pnpm exec vitest run apps/api/src/routes/context.test.ts`

### R10-C

**将下单意图路由接到权限、商品和持久化入口，仅返回本地订单状态** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R04-E](#r04-e)、[R06-C](#r06-c)、[R08-C](#r08-c)、[R09-C](#r09-c)。交给 [R11-C](02-authorization.md#r11-c)、[R14-E](02-authorization.md#r14-e)、[R22-C](03-settlement.md#r22-c) 等后续卡。
- 已有入口 `apps/api/src/routes/account.ts`
- 操作　只挂载组织内的购买意图，调用权限和订单函数，先不出网取二维码。
- 通过条件　管理员指定批准 SKU 可得订单引用。
- 反例或限制　成员、旧商品版本、跨组织读取被拒。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/cny-router.postgres.test.ts`

### R10-D

**从已验签表单生成应用、卖家、订单和交易状态事实** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R04-D](#r04-d)、[R09-D](#r09-d)。交给 [R13-D](02-authorization.md#r13-d)、[R17-C](02-authorization.md#r17-c)、[R54-C](06-optional.md#r54-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/notice.ts`
- 操作　从已验签参数映射卖家、应用、原订单和金额，拒绝非成功终态。
- 通过条件　TRADE_SUCCESS 的 100.00 得 10000 分。
- 反例或限制　等待付款、无流水或卖家缺失不能履约。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/notice.test.ts`

### R10-E

**按订单投影展示待付、已履约与待核查，暂用离线状态** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R06-E](#r06-e)、[R08-E](#r08-e)。交给 [R11-E](02-authorization.md#r11-e)、[R12-E](02-authorization.md#r12-e)、[R13-E](02-authorization.md#r13-e)。
- 规划落点 `apps/web/src/components/billing/OrderStatus.tsx`
- 操作　用本地投影按顺序输入待付、已核、已履约和异常状态，不主动向渠道查单。
- 通过条件　收到后端已履约才显示到账。
- 反例或限制　浏览器跳回、关闭、仅扫码均不能显示成功。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/OrderStatus.test.tsx`
