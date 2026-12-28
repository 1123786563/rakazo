# 订单与资金授权 · R11–R20

[排期与验证说明](../13-implementation-plan.md) · [决策](../14-product-decisions.md) · [验收](../12-test-and-acceptance.md) · [按人筛选](tasks.csv) · [上一组](01-foundation.md) · [下一组](03-settlement.md)

**交付边界。** 在隔离环境看见一个原单号、一笔本金和一个有预算的模型预占。网关密钥不可作为会员或组织授权。

每轮 A–E 各领一张，120 分钟内交一项可独立验收的结果。编号后的字母是负责人。下方命令供实施时使用，具体测试文件按相邻现有覆盖优先复用。规划路径和带序号的迁移名均未创建。每张卡的交接材料为实际路径、运行命令、正反结果与剩余风险。

[R11](#r11) · [R12](#r12) · [R13](#r13) · [R14](#r14) · [R15](#r15) · [R16](#r16) · [R17](#r17) · [R18](#r18) · [R19](#r19) · [R20](#r20)

## R11

**报价快照、支付适配和订单通知** · M1 按量付费 · 本轮合计最多 10 人时

### R11-A

**扩展分录及批次的币种或来源引用，保存报价快照、派发阶段和首次待核时间** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R10-A](01-foundation.md#r10-a)。交给 [R12-A](#r12-a)、[R13-A](#r13-a)、[R14-A](#r14-a) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_11/migration.sql`
- 操作　保留旧行可空值，在一条新分录上固定原价版本与来源，更新回执再读回。
- 通过条件　旧 USD 记录仍可读，新报价带版本与客户单价。
- 反例或限制　更新用量回执不能覆盖已保存的报价。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R11-B

**从现有数据库访问层读取组织的当前绑定，按组织和代次隔离** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R07-B](01-foundation.md#r07-b)、[R10-A](01-foundation.md#r10-a)、[R10-B](01-foundation.md#r10-b)。交给 [R12-B](#r12-b)、[R13-B](#r13-b)、[R16-B](#r16-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/binding.ts`
- 操作　替换上轮的授权样本，使用组织与网关联合条件取当前代次，不返回原始密钥。
- 通过条件　A、B 读同地址得到不同凭证引用。
- 反例或限制　失效或跨组织的凭证不得回退共享 VK。
- 验证　`pnpm test:integration --spec=packages/adapters/src/providers/model-gateway/bifrost/binding.postgres.test.ts`

### R11-C

**把单个 Web 渠道扩展为有能力声明的注册表，保留商店路径** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R02-D](01-foundation.md#r02-d)、[R10-C](01-foundation.md#r10-c)。交给 [R13-C](#r13-c)、[R19-C](#r19-c)。
- 已有入口 `apps/api/src/billing/provider.ts`
- 操作　把原来单个网页渠道拆成按能力查询的注册表，现有商店入口继续走旧分支。
- 通过条件　仅启用一个国内测试渠道可创建服务。
- 反例或限制　缺失 Stripe 不应阻断国内渠道，模拟器不可进生产。
- 验证　`pnpm exec vitest run apps/api/src/billing/provider.test.ts`

### R11-D

**构造 Native 下单并将 code_url 变成二维码动作** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R08-D](01-foundation.md#r08-d)、[R09-C](01-foundation.md#r09-c)。交给 [R12-D](#r12-d)、[R14-D](#r14-d)、[R49-D](06-optional.md#r49-d) 等后续卡。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/checkout.ts`
- 操作　从可信订单快照填充固定单号与分值，把测试渠道返回的 code_url 转为二维码动作。
- 通过条件　商户单号、币种、整数分与已锁定订单一致。
- 反例或限制　缺 code_url 或渠道超时只标未确定，不换单号。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/checkout.test.ts`

### R11-E

**在已提交的模拟订单上验证变更信号的授权范围，生产接线留到 R34-C** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R04-E](01-foundation.md#r04-e)、[R10-E](01-foundation.md#r10-e)。交给 [R13-E](#r13-e)、[R18-E](#r18-e)、[R21-E](03-settlement.md#r21-e) 等后续卡。
- 规划落点 `packages/db/src/billing/order-changes.ts`
- 操作　复用已有变动通知，在两个授权范围之间验证只有正确的订阅者收到空信号。
- 通过条件　付款提交后授权人可收到信号。
- 反例或限制　未提交、已移除用户和其他组织收不到金额或通知。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/order-changes.postgres.test.ts`

## R12

**客户用量列、组织绑定和旧客户端** · M1 按量付费 · 本轮合计最多 10 人时

### R12-A

**为 UsageRecord 补客户实扣微元、收费币种和成本完整性，兼容空值** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D04](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R11-A](#r11-a)。交给 [R13-A](#r13-a)、[R19-A](#r19-a)、[R24-A](03-settlement.md#r24-a)。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_12/migration.sql`
- 操作　给一条上游美元成本记录附加人民币实扣字段，检查旧读取者只读原字段。
- 通过条件　旧记录不改，新 CNY 实扣可单独存储。
- 反例或限制　旧 costUsd 不被回填成人民币。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R12-B

**在数据库实现按代次切换 VK 绑定，保留旧引用用于补查** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D01](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R10-A](01-foundation.md#r10-a)、[R11-B](#r11-b)。交给 [R13-B](#r13-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/binding.ts`
- 操作　切换前比较当前代次，在同一事务停用旧引用并启用新引用，旧值供查证。
- 通过条件　旧代授权切换后新请求只用新绑定。
- 反例或限制　重放旧切换命令不能覆盖较新代次。
- 验证　`pnpm test:integration --spec=packages/adapters/src/providers/model-gateway/bifrost/binding.postgres.test.ts`

### R12-C

**预算写入时验证所有者并更新成员授权状态与版本** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D01](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R03-A](01-foundation.md#r03-a)、[R03-C](01-foundation.md#r03-c)。交给 [R15-A](#r15-a)、[R18-E](#r18-e)。
- 已有入口 `packages/db/src/spaces/organization-members.ts`
- 操作　用所有者与普通成员分别写同一预算，更新时核对当前组织角色和预期版本。
- 通过条件　所有者设置合法额度后普通成员才可用。
- 反例或限制　撤权或过时组织角色不能继续改预算。
- 验证　`pnpm test:integration --spec=packages/db/src/spaces/organization-members.postgres.test.ts`

### R12-D

**处理二维码有效期和支付未确定的异常结果** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-D](#r11-d)。交给 [R19-D](#r19-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/checkout.ts`
- 操作　模拟二维码过期但支付结果未知，只让同一订单进入查证，禁止直接新开单。
- 通过条件　有效动作只绑定原尝试和原有效期。
- 反例或限制　超时后的迟到链接不恢复已关闭入口。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/checkout.test.ts`

### R12-E

**用服务器的金额与周期替换人民币展示中的固定 USD 月价格式** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D03](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R01-E](01-foundation.md#r01-e)、[R08-E](01-foundation.md#r08-e)、[R10-E](01-foundation.md#r10-e)。交给 [R36-C](04-pilot.md#r36-c)、[R39-E](04-pilot.md#r39-e)、[R42-E](05-membership.md#r42-e)。
- 已有入口 `packages/i18n/src/billing.ts`
- 操作　按商品金额与周期生成月价文案，复用 R01-E 的格式化入口。
- 通过条件　相同人民币月价在中英文都保留 CNY。
- 反例或限制　旧商店本地显示不受国内价格覆盖。
- 验证　`pnpm exec vitest run packages/i18n/src/billing.test.ts`

## R13

**任务授权上限、商品绑定、回调接收** · M1 按量付费 · 本轮合计最多 10 人时

### R13-A

**保存根任务的授权上限、版本、暂停状态和分录索引** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 迁移 · 交叉复核
- 前置　[R11-A](#r11-a)、[R12-A](#r12-a)。交给 [R15-A](#r15-a)、[R16-A](#r16-a)、[R18-A](#r18-a) 等后续卡。
- 增量迁移 `packages/db/prisma/schema.prisma`、`packages/db/prisma/migrations/<序号>_cny_13/migration.sql`
- 操作　先约束一个组织的根任务唯一，再关联调用分录。只新增授权数据和查询索引。
- 通过条件　同组织一个根任务只建一个预算。
- 反例或限制　负额度和同任务并行建第二条授权失败。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/cny-migration.postgres.test.ts`

### R13-B

**保存模型角色时同时固定 SKU、限定模型和资金来源** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D02](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-B](#r11-b)、[R12-B](#r12-b)。交给 [R14-B](#r14-b)。
- 已有入口 `packages/adapters/src/models/model-roles.ts`
- 操作　将服务端确认的商品和价格标识与资金来源一并保存，重读验证不混淆用户连接。
- 通过条件　读取后仍能区分个人与平台选项。
- 反例或限制　供应商相同但商品被替换时拒绝旧选择。
- 验证　`pnpm exec vitest run packages/adapters/src/models/model-roles.test.ts`

### R13-C

**增加按已注册渠道分发的通知入口，先限制请求体并保留原字节** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R09-A](01-foundation.md#r09-a)、[R11-C](#r11-c)。交给 [R14-C](#r14-c)、[R17-C](#r17-c)、[R37-C](04-pilot.md#r37-c)。
- 已有入口 `apps/api/src/billing/billing-webhook.ts`
- 操作　保留原始请求体及渠道上下文，先分发到验证接口，未验证前不写付款事实。
- 通过条件　正确路径交给对应渠道的解析器。
- 反例或限制　超长、未知路径或内容类型错误不进入业务。
- 验证　`pnpm exec vitest run apps/api/src/billing/billing-webhook.test.ts`

### R13-D

**用订单快照生成电脑网站支付动作，签名表单仅供受控页** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R09-C](01-foundation.md#r09-c)、[R10-D](01-foundation.md#r10-d)。交给 [R15-D](#r15-d)、[R51-D](06-optional.md#r51-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/checkout.ts`
- 操作　使用签约应用与服务端返回地址生成受控跳转动作，测试替换返回域名。
- 通过条件　5000 分作为 50.00 元，保持商户单号。
- 反例或限制　客户端指定任意回跳地址或金额不起作用。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/checkout.test.ts`

### R13-E

**订阅订单变化并重读，在已有通知封装上用离线样本验证恢复** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R04-E](01-foundation.md#r04-e)、[R10-E](01-foundation.md#r10-e)、[R11-E](#r11-e)。交给 [R14-E](#r14-e)、[R16-E](#r16-e)、[R38-E](04-pilot.md#r38-e)。
- 规划落点 `apps/web/src/components/billing/OrderStatus.tsx`
- 操作　复用现有订阅封装，一次初读后只在信号、重连和前台恢复时重读。
- 通过条件　旧通知晚到不回退已付状态。
- 反例或限制　无信号不定时查单，切换组织取消旧订阅。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/OrderStatus.test.tsx`

## R14

**充值到账原语与模型访问控制** · M1 按量付费 · 本轮合计最多 10 人时

### R14-A

**提供交易内的 CNY 本金正分录和永久批次写入入口** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D03](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R01-A](01-foundation.md#r01-a)、[R03-B](01-foundation.md#r03-b)、[R11-A](#r11-a)。交给 [R16-C](#r16-c)、[R19-A](#r19-a)。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　在已有事务中写来源唯一的本金分录与等值永久批次，不另开提交。
- 通过条件　100 元到账 100000000 微元且来源唯一。
- 反例或限制　同一来源重放不加余额，错币种回滚。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R14-B

**替换受管选模的一处全局目录读取，按组织范围传不可变视图** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D02](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R13-B](#r13-b)。交给 [R15-B](#r15-b)、[R25-B](03-settlement.md#r25-b)、[R43-B](05-membership.md#r43-b)。
- 已有入口 `packages/adapters/src/models/model-selection.ts`
- 操作　只替换运行选模的一处全局读取，传入已验商品和原资金选择。
- 通过条件　受管角色准确解析到选定的报价 ID。
- 反例或限制　显式个人凭证丢失时不能借用平台连接。
- 验证　`pnpm exec vitest run packages/adapters/src/models/model-selection.test.ts`

### R14-C

**保存最少已校验通知字段、通知键和摘要，按商户去重** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R08-C](01-foundation.md#r08-c)、[R09-A](01-foundation.md#r09-a)、[R13-C](#r13-c)。交给 [R15-C](#r15-c)、[R16-C](#r16-c)、[R17-C](#r17-c)。
- 规划落点 `packages/db/src/billing/billing-notices.ts`、`packages/db/src/index.ts`
- 操作　固定同商户重复通知与同号不同商户两组样本，只存核验所需字段与摘要。
- 通过条件　重复相同通知返回已有记录。
- 反例或限制　同键异内容转核查，禁止覆盖原证据。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/billing-notices.postgres.test.ts`

### R14-D

**按固定商户单号查 Native 结果，归一成功和未决** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-D](#r11-d)。交给 [R16-D](#r16-d)、[R21-D](03-settlement.md#r21-d)、[R26-D](03-settlement.md#r26-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/query.ts`
- 操作　以原尝试的商户单号查一笔，成功再核对商户、订单与总额，未知保持未决。
- 通过条件　真实金额格式的离线成功返回可复核事实。
- 反例或限制　未支付、超时或错误商户不得转为成功。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/query.test.ts`

### R14-E

**让充值选项提交同一个购买意图，复用结账动作和结果页** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R05-E](01-foundation.md#r05-e)、[R10-C](01-foundation.md#r10-c)、[R13-E](#r13-e)。交给 [R15-E](#r15-e)、[R38-E](04-pilot.md#r38-e)。
- 已有入口 `apps/web/src/components/billing/CreditChoice.tsx`
- 操作　将选中商品的同一意图键传给原有结账动作，只处理重复点击和超时重入。
- 通过条件　重复点按保持意图键，服务端返回可继续展示的订单。
- 反例或限制　网络重试不自动更换意图或再创建付款。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/CreditChoice.test.tsx`

## R15

**成员预算、任务开关和双渠道付款事实** · M1 按量付费 · 本轮合计最多 10 人时

### R15-A

**明确单人所有者与未授权新成员的预算判断，按币种汇总** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R03-A](01-foundation.md#r03-a)、[R12-C](#r12-c)、[R13-A](#r13-a)。交给 [R16-A](#r16-a)、[R31-E](04-pilot.md#r31-e)。
- 已有入口 `packages/db/src/billing/member-budget.ts`
- 操作　在同一窗口传入所有者、已授权与未授权三类成员，钱包和成员限额分别判断。
- 通过条件　已授权成员在月内限额内可预占。
- 反例或限制　未授权成员及已移除成员不得因空值获得无限额度。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/member-budget.postgres.test.ts`

### R15-B

**区分网关模式、明确停用和旧部署模式，移除隐式模型回退** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D02](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R14-B](#r14-b)。交给 [R16-B](#r16-b)、[R37-B](04-pilot.md#r37-b)。
- 已有入口 `packages/adapters/src/models/deployment-model.ts`
- 操作　只改受管模式选择条件，模拟未配置、停用和空目录，不删除旧部署入口。
- 通过条件　旧模式仍按原条件运行。
- 反例或限制　网关无目录或删除旧变量不会免费派发。
- 验证　`pnpm exec vitest run packages/adapters/src/models/deployment-model.test.ts`

### R15-C

**按商户流水记录付款，在订单锁内选出唯一获胜交易，保留第二笔事实** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R01-D](01-foundation.md#r01-d)、[R08-A](01-foundation.md#r08-a)、[R14-C](#r14-c)。交给 [R16-A](#r16-a)、[R16-C](#r16-c)、[R17-C](#r17-c) 等后续卡。
- 规划落点 `packages/db/src/billing/payment-facts.ts`、`packages/db/src/index.ts`
- 操作　锁原订单后保存唯一外部流水，用第二个实付样本验证仅第一笔能履约。
- 通过条件　先支付后返回下单结果时付款状态不回退。
- 反例或限制　同单跨渠道第二笔只记待退事实，不再履约。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/payment-facts.postgres.test.ts`

### R15-D

**按原商户单号执行支付宝查单和状态转换** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R13-D](#r13-d)。交给 [R17-D](#r17-d)、[R28-D](03-settlement.md#r28-d)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/query.ts`
- 操作　用应用和卖家锁定原交易，查询失败与尚未付款分别映射，不按跳回入账。
- 通过条件　成功结果保留原交易号、卖家和金额。
- 反例或限制　待付款和已关单不能发权益。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/query.test.ts`

### R15-E

**处理 Electron 外部结账返回及原账号补读** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · Web · 常规复核
- 前置　[R09-E](01-foundation.md#r09-e)、[R14-E](#r14-e)。交给 [R39-E](04-pilot.md#r39-e)。
- 已有入口 `apps/web/src/components/billing/SubscriptionGate.tsx`
- 操作　保留原组织及订单引用，模拟桌面端离开、浏览器换号和回前台。
- 通过条件　原账号回前台可恢复自己的待处理单。
- 反例或限制　浏览器换账号不能获得原组织订单。
- 验证　`pnpm exec vitest run apps/web/src/components/billing/SubscriptionGate.test.tsx`

## R16

**任务可用额、注册入口与渠道关单** · M1 按量付费 · 本轮合计最多 10 人时

### R16-A

**锁根授权行，按调用去重汇总已扣和预占，返回本次可用额** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R13-A](#r13-a)、[R15-A](#r15-a)、[R15-C](#r15-c)。交给 [R17-A](#r17-a)、[R18-A](#r18-a)、[R19-A](#r19-a) 等后续卡。
- 规划落点 `packages/db/src/billing/task-budget.ts`、`packages/db/src/index.ts`
- 操作　锁一条根授权，按业务调用身份区分已扣与仍在冻结两组，返回剩余微元。
- 通过条件　已用 2.80、冻结 1.50 时还可用 0.70 元。
- 反例或限制　再占 0.700001 元必须暂停，不产生派发。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/task-budget.postgres.test.ts`

### R16-B

**向 API 和执行端共用的配置读取函数传入已授权目录，校验默认项** · 120 分钟

- 依据　[W03 网关目录](../02-bifrost-integration.md) · [D02](../14-product-decisions.md)、[D04](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R11-B](#r11-b)、[R15-B](#r15-b)。交给 [R17-B](#r17-b)、[R21-B](03-settlement.md#r21-b)。
- 已有入口 `apps/api/src/models/deployment-model-settings.ts`
- 操作　只改共同配置读取函数，API 和执行端用同一份已批准样本校验默认选择。
- 通过条件　相同批准版本提供一致默认项。
- 反例或限制　旧目录过期时拒绝新选择，不读取 JSON 兜底。
- 验证　`pnpm exec vitest run apps/api/src/models/deployment-model-settings.test.ts`

### R16-C

**在同一事务组合付款核实、唯一获胜、充值发放和余额投影** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R08-C](01-foundation.md#r08-c)、[R14-A](#r14-a)、[R14-C](#r14-c)、[R15-C](#r15-c)。交给 [R17-C](#r17-c)、[R21-C](03-settlement.md#r21-c)、[R23-C](03-settlement.md#r23-c) 等后续卡。
- 规划落点 `apps/api/src/billing/apply-payment.ts`
- 操作　串起三项既有事务内函数，插入付款事实后制造回滚，检查没有孤立本金。
- 通过条件　100 次重复付款只记一笔本金和一个批次。
- 反例或限制　付款后注入异常，余额与获胜标记一起回滚。超限实收保留为待核款。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/apply-payment.postgres.test.ts`

### R16-D

**增加超时先查再关，复用尝试单号** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R14-D](#r14-d)。交给 [R18-D](#r18-d)、[R19-D](#r19-d)、[R23-C](03-settlement.md#r23-c)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/query.ts`
- 操作　只在查证仍可关闭时用原单号发关单，模拟已支付与关闭交叉。
- 通过条件　确认未付款可关单，已付走支付事实。
- 反例或限制　关单响应未确定不得释放额度或创建新号。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/query.test.ts`

### R16-E

**为移动端构建服务端权益与允许购买动作的显示模型** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md)、[D02](../14-product-decisions.md) · 单元 · 常规复核
- 前置　[R13-E](#r13-e)。交给 [R17-E](#r17-e)。
- 已有入口 `apps/mobile/lib/billing/billing.ts`
- 操作　从共享能力得到只读和可购两种投影，这一轮不接第三方购买 SDK。
- 通过条件　无国内购买能力仍能查看原有权益。
- 反例或限制　不得因缺少入口生成网页代付链接。
- 验证　`pnpm exec vitest run apps/mobile/lib/billing/billing.test.ts`

## R17

**账户保护、网关请求身份和真实回调路径** · M1 按量付费 · 本轮合计最多 10 人时

### R17-A

**给用户累计上限与审计聚合加币种范围，并保留跨组织约束** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D01](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R16-A](#r16-a)。交给 [R19-A](#r19-a)、[R30-A](03-settlement.md#r30-a)。
- 已有入口 `packages/db/src/billing/model-credit-cap.ts`
- 操作　沿用原累计查询，按币种约束用户的跨组织合计，核原检查点。
- 通过条件　相同用户的两家人民币组织共用累计上限。
- 反例或限制　旧 USD 审计不能计入 CNY 上限。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credit-cap.postgres.test.ts`

### R17-B

**由服务端从已持久化的调用标识构造请求头，捕获网关和上游 ID** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D06](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R16-B](#r16-b)。交给 [R18-B](#r18-b)、[R19-B](#r19-b)、[R31-B](04-pilot.md#r31-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/request.ts`
- 操作　从可信调用生成物理请求关联号，分开保存网关回显与上游响应标识。
- 通过条件　回显根 ID 与供应商响应 ID 分开保存。
- 反例或限制　客户端伪造的 VK、路由头和自报组织被丢弃。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/request.test.ts`

### R17-C

**接通两个已验签解析器、订单核对和统一付款入口** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R08-D](01-foundation.md#r08-d)、[R09-A](01-foundation.md#r09-a)、[R10-D](01-foundation.md#r10-d)、[R13-C](#r13-c)、[R14-C](#r14-c)、[R15-C](#r15-c)、[R16-C](#r16-c)。交给 [R18-C](#r18-c)、[R19-C](#r19-c)、[R30-C](03-settlement.md#r30-c) 等后续卡。
- 已有入口 `apps/api/src/billing/billing-webhook.ts`
- 操作　把两个验证适配器接到统一核对函数，成功提交才产生可重放的成功应答。
- 通过条件　合法通知提交后分别给出正确渠道应答。
- 反例或限制　金额不符不发放，数据库中断不发成功应答。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing-webhook.postgres.test.ts`

### R17-D

**按同一尝试执行支付宝关单及迟到成功处理** · 120 分钟

- 依据　[W07 支付宝](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R15-D](#r15-d)。交给 [R18-D](#r18-d)、[R19-D](#r19-d)、[R23-C](03-settlement.md#r23-c)。
- 规划落点 `packages/adapters/src/providers/billing/alipay/query.ts`
- 操作　沿用上轮查证结论，对可关闭原单提交关闭，不以本地超时释放实付记录。
- 通过条件　未付关单后状态确定。
- 反例或限制　已成功或无法确认时不得改成已关。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/alipay/query.test.ts`

### R17-E

**用共享格式展示 CNY 余额和权益到期，按后端能力隐藏购买** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D02](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 移动 · 常规复核
- 前置　[R16-E](#r16-e)。交给 [R33-E](04-pilot.md#r33-e)、[R35-E](04-pilot.md#r35-e)、[R45-E](05-membership.md#r45-e)。
- 已有入口 `apps/mobile/app/(settings)/billing.tsx`
- 操作　在原生计费页中仅替换余额与冻结来源，金额使用共享格式。
- 通过条件　人民币组织回前台显示新余额。
- 反例或限制　旧美元商品不套用人民币数值，商店价格不被覆盖。
- 验证　`pnpm exec vitest run apps/mobile/lib/billing/billing-screen.test.tsx`

## R18

**任务归属、通知凭据与支付恢复接口** · M1 按量付费 · 本轮合计最多 10 人时

### R18-A

**用已授权业务动作登记根任务，保存初始上限和版本** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R13-A](#r13-a)、[R16-A](#r16-a)。交给 [R19-A](#r19-a)、[R22-C](03-settlement.md#r22-c)、[R26-A](03-settlement.md#r26-a)。
- 规划落点 `packages/db/src/billing/task-budget.ts`
- 操作　从已授权根动作写入默认上限或主动选择的初始额度，按同一来源键重放。
- 通过条件　新任务默认 5000000 微元，显式初始额度与授权版本一致。
- 反例或限制　成员伪造根 ID 不能借另一组织上限。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/task-budget.postgres.test.ts`

### R18-B

**为根执行与子执行传递已有授权引用，不从模型输入推导** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D06](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R13-A](#r13-a)、[R17-B](#r17-b)。交给 [R24-B](03-settlement.md#r24-b)、[R25-B](03-settlement.md#r25-b)。
- 已有入口 `packages/adapters/src/runs/turn/run-model-start.ts`
- 操作　将根授权引用传入单个执行上下文，只继承引用，不复制金额或创建新额度。
- 通过条件　同一根下辅助执行共享引用。
- 反例或限制　新定时实例不沿用旧任务已批准的提额。
- 验证　`pnpm exec vitest run packages/adapters/src/runs/turn/run-model-start.test.ts`

### R18-C

**定义尝试恢复键和租约所有权检查，接入现有任务注册点** · 120 分钟

- 依据　[W09 对账与恢复](../10-reconciliation.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R09-C](01-foundation.md#r09-c)、[R17-C](#r17-c)。交给 [R19-C](#r19-c)、[R20-C](#r20-c)、[R23-C](03-settlement.md#r23-c)。
- 规划落点 `apps/api/src/billing/order-recovery.ts`
- 操作　沿用现有备份任务注册方式，给一个付款尝试分配恢复键与版本，先验证旧租约。
- 通过条件　每个尝试只有一个当前恢复键。
- 反例或限制　过期代次返回后不能写订单或发起新付款。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/order-recovery.postgres.test.ts`

### R18-D

**校验两种支付渠道的商户配置和可用动作，允许按渠道单独关新购** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R16-D](#r16-d)、[R17-D](#r17-d)。交给 [R19-C](#r19-c)、[R19-D](#r19-d)、[R20-C](#r20-c) 等后续卡。
- 已有入口 `packages/adapters/src/providers/billing/configured.ts`
- 操作　用全关、仅一渠道和缺必填项的离线配置表推导允许动作，无需真实凭据。
- 通过条件　只配置支付宝时仅开放支付宝。
- 反例或限制　未配验签能力或回调地址时不得启动新单。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/configured.test.ts`

### R18-E

**在保存团队预算时复核角色、组织和授权版本，提交后发变化信号** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D01](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R11-E](#r11-e)、[R12-C](#r12-c)。交给 [R36-E](04-pilot.md#r36-e)。
- 已有入口 `apps/api/src/routes/organizations.ts`
- 操作　把权限判断和上轮预算事务接到已有组织路由，返回写后结果。
- 通过条件　所有者变更后原成员重读最新状态。
- 反例或限制　越权成员不能把零预算改为未设限。
- 验证　`pnpm test:integration --spec=apps/api/src/routes/organizations.postgres.test.ts`

## R19

**锁定任务与钱包、渠道注册和退款金额** · M1 按量付费 · 本轮合计最多 10 人时

### R19-A

**接入 CNY 预占事务，按任务、钱包、个人上限锁序核对额度和报价** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R11-A](#r11-a)、[R12-A](#r12-a)、[R14-A](#r14-a)、[R16-A](#r16-a)、[R17-A](#r17-a)、[R18-A](#r18-a)。交给 [R20-A](#r20-a)、[R22-A](03-settlement.md#r22-a)、[R23-A](03-settlement.md#r23-a) 等后续卡。
- 已有入口 `packages/db/src/billing/model-credits.ts`
- 操作　复用现有预占入口和前置限额函数，仅加 CNY 事务分支，出网放在事务外。
- 通过条件　重复同一调用只预占一次并保留原价。
- 反例或限制　错报价或跨组织复用调用 ID 不能派发。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R19-B

**归一非流式输入、输出和缓存读写，标记未知用量** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D07](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R01-B](01-foundation.md#r01-b)、[R17-B](#r17-b)。交给 [R20-B](#r20-b)、[R22-B](03-settlement.md#r22-b)、[R23-B](03-settlement.md#r23-b)。
- 规划落点 `packages/adapters/src/providers/model-gateway/bifrost/usage.ts`
- 操作　只处理一个文本协议的非流式用量，先校验计量语义再把缓存读从输入扣掉。
- 通过条件　1000 含 400 缓存读时得到 600 普通输入。
- 反例或限制　两个缓存同义字段不能双计，缺写入数不补零。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/usage.test.ts`

### R19-C

**将渠道注册接口接到 API 装配及回调挂载，使用上一轮已固定的注册接口和测试渠道** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R11-C](#r11-c)、[R17-C](#r17-c)、[R18-C](#r18-c)、[R18-D](#r18-d)。交给 [R20-C](#r20-c)、[R31-C](04-pilot.md#r31-c)、[R35-C](04-pilot.md#r35-c)。
- 已有入口 `apps/api/src/app.ts`
- 操作　用上轮确定的配置接口和测试渠道接 API，实际渠道工厂由 D 负责。
- 通过条件　无 Stripe 的国内测试部署可接收已配置通知。
- 反例或限制　暂停新购期间旧通知仍能核验，未配置渠道返回不可用。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/billing.postgres.test.ts`

### R19-D

**挂接上一轮批准的两渠道动作，保持未配置渠道关闭** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D11](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R12-D](#r12-d)、[R16-D](#r16-d)、[R17-D](#r17-d)、[R18-D](#r18-d)。交给 [R20-C](#r20-c)、[R20-D](#r20-d)、[R22-D](03-settlement.md#r22-d) 等后续卡。
- 已有入口 `packages/adapters/src/providers/billing/configured.ts`
- 操作　只连接上轮配置到已完成的下单、查单、关单和通知函数，不改 API 装配。
- 通过条件　仅配置微信时只返回该渠道动作。
- 反例或限制　不完整配置不开放渠道，商店和旧渠道保持隔离。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/configured.test.ts`

### R19-E

**按订单剩余本金计算可退整分及最后退清的微元补差** · 120 分钟

- 依据　[W08 入账与退款](../05-credit-ledger.md) · [D12](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R01-A](01-foundation.md#r01-a)、[R05-C](01-foundation.md#r05-c)。交给 [R20-D](#r20-d)、[R22-B](03-settlement.md#r22-b)、[R22-D](03-settlement.md#r22-d) 等后续卡。
- 规划落点 `packages/core/src/billing/refund.ts`、`packages/core/src/index.ts`
- 操作　用可退微元、原实付和累计已退计算渠道分值，区分部分退和最后退清。
- 通过条件　剩余 9996544 微元退清为 1000 分，平台补 3456 微元。
- 反例或限制　普通部分退款不补尾差，累计不超原实付。
- 验证　`pnpm exec vitest run packages/core/src/billing/refund.test.ts`

## R20

**并发、安全上界和立即下单** · M1 按量付费 · 本轮合计最多 10 人时

### R20-A

**用现有入口并发预占，分别制造钱包和任务上限竞争** · 120 分钟

- 依据　[W02 钱包与审计](../05-credit-ledger.md) · [D06](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R19-A](#r19-a)。交给 [R21-A](03-settlement.md#r21-a)、[R23-A](03-settlement.md#r23-a)。
- 已有入口 `packages/db/src/billing/model-credits.postgres.test.ts`
- 操作　先放宽任务上限只竞争钱包，再放宽钱包只竞争同一任务，分别核成功次数。
- 通过条件　钱包 10 元且任务上限足够时，128 次各 1 元仅 10 次成功。
- 反例或限制　同一 ¥5 任务最多 5 次，恢复不能重置额度。
- 验证　`pnpm test:integration --spec=packages/db/src/billing/model-credits.postgres.test.ts`

### R20-B

**在预占前按实际协议上界取最高适用单价，向上取整** · 120 分钟

- 依据　[W04 模型调用和成本](../04-model-pricing.md) · [D04](../14-product-decisions.md)、[D06](../14-product-decisions.md) · 单元 · 交叉复核
- 前置　[R03-B](01-foundation.md#r03-b)、[R19-B](#r19-b)。交给 [R21-B](03-settlement.md#r21-b)、[R22-B](03-settlement.md#r22-b)、[R24-B](03-settlement.md#r24-b)。
- 已有入口 `packages/adapters/src/models/credits/model-credit-observer.ts`
- 操作　对一个已核准的文本协议取最高可能单价与输出上界，合计后向上取整。
- 通过条件　R3 样本输入上界 1000、输出 500 得 70200 微元。
- 反例或限制　无法限定有价输出、价格为空或单位未知拒绝。
- 验证　`pnpm exec vitest run packages/adapters/src/models/credits/model-credit-observer.test.ts`

### R20-C

**用已注册的尝试恢复键与订单一并提交，再立即发起下单并清理成功备份** · 120 分钟

- 依据　[W05 组织订单](../06-domestic-payments.md) · [D03](../14-product-decisions.md)、[D11](../14-product-decisions.md) · 实库 · 交叉复核
- 前置　[R09-C](01-foundation.md#r09-c)、[R18-C](#r18-c)、[R18-D](#r18-d)、[R19-C](#r19-c)、[R19-D](#r19-d)。交给 [R21-C](03-settlement.md#r21-c)、[R23-C](03-settlement.md#r23-c)、[R31-C](04-pilot.md#r31-c) 等后续卡。
- 规划落点 `apps/api/src/billing/order-attempt.ts`
- 操作　事务内登记同键备份并提交，提交后直接下单。用失去租约的样本验证拒写。
- 通过条件　正常指令只发一次，确认后删除原备份。
- 反例或限制　超时按原单查证，旧代次不能覆盖已付款结果。
- 验证　`pnpm test:integration --spec=apps/api/src/billing/order-attempt.postgres.test.ts`

### R20-D

**将获批退款转换为微信原单退款请求，复用退款号** · 120 分钟

- 依据　[W06 微信支付](../06-domestic-payments.md) · [D12](../14-product-decisions.md) · 离线 · 交叉复核
- 前置　[R19-D](#r19-d)、[R19-E](#r19-e)。交给 [R23-D](03-settlement.md#r23-d)。
- 规划落点 `packages/adapters/src/providers/billing/wechat-pay/refund.ts`
- 操作　只生成原交易退款请求并映射受理状态，最终退款结果由另一个查询入口确认。
- 通过条件　原价与部分退款金额均为分，重试号不变。
- 反例或限制　渠道仅受理时不能视为已退款。
- 验证　`pnpm exec vitest run packages/adapters/src/providers/billing/wechat-pay/refund.test.ts`

### R20-E

**补充任务预算查询与显式调额契约，支持首次设置和暂停后提额** · 120 分钟

- 依据　[W10 应用与展示](../09-api-contracts.md) · [D06](../14-product-decisions.md) · 契约 · 常规复核
- 前置　[R04-E](01-foundation.md#r04-e)、[R16-A](#r16-a)。交给 [R21-E](03-settlement.md#r21-e)、[R22-C](03-settlement.md#r22-c)、[R22-E](03-settlement.md#r22-e) 等后续卡。
- 已有入口 `packages/contracts/src/billing/billing-rpc.ts`
- 操作　定义任务引用、预期版本和新额度，返回已用、冻结、剩余与暂停原因。
- 通过条件　服务端响应能区分已用、冻结、所需金额和暂停。
- 反例或限制　提额输入不能改写已消费或所属组织。
- 验证　`pnpm --filter @rakazo/contracts check`，另附调用方的兼容检查结果。
