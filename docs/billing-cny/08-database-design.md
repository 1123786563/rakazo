# 08 · 数据库设计草案

[总览](README.md) · [现有 Schema](../../packages/db/prisma/schema.prisma) · [迁移次序](11-migration.md)

以下是建议的逻辑模型与 Prisma 形状。**没有修改 Schema 或执行项目迁移**。实验库使用选取的原迁移及临时原型，详见[验证记录](experiments/money-ledger.md)。新增表使用 Billing 前缀，避免与站外代付 `Payment`、`PaymentWallet` 混淆。

```mermaid
erDiagram
  Organization ||--o| BillingAccount : current
  Organization ||--o| ModelCreditAccount : wallet
  Organization ||--o{ BillingOrder : owns
  BillingProductVersion ||--o{ BillingOrder : priced
  BillingOrder ||--o{ BillingAttempt : initiates
  BillingAttempt ||--o{ BillingTransaction : confirms
  BillingTransaction ||--o{ BillingRefund : reverses
  BillingOrder ||--o{ BillingPeriod : grants
  BillingAgreement o|--o{ BillingOrder : authorizes
  ModelCreditAccount ||--o{ ModelCreditLot : funds
  ModelCreditAccount ||--o{ ModelCreditEntry : projects
  ModelCreditEntry }o--o{ ModelCreditLot : allocations
  ModelCreditEntry ||--o{ BillingAuditEvent : journals
  ModelCreditEntry ||--o| UsageRecord : settles
  ModelCreditEntry ||--o{ GatewayExecution : attempts
  GatewayExecution ||--o{ ProcurementObservation : costs
  ExchangeRateVersion o|--o{ ProcurementObservation : converts
```

关联线表示业务追溯。审计事件、已收款历史与可删除的生命周期对象不能用级联删除绑定。原始 `UsageRecord` 也可能是 BYOK 或运营费用，没有钱包分录，图只画受管模型路径。

## 为确认决策增加的最小数据

| 行为         | 建议存放位置                                                                                                                 | 并发约束                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| D01 成员授权 | 原成员行附预算授权状态，区分单人所有者、新成员待授权、已配置限额                                                             | 缺预算值不再普遍解释为无限额。撤权后新预占失败                                                                                         |
| D03 日累计   | 充值意图记录限额占用状态、业务日期，支付流水记录渠道付款时刻。按组织与业务日建索引                                           | 同组织锁内合并两渠道、去重同一意图。首笔检查、创建占位和金额限制同事务，明确关单才释放                                                 |
| D06 任务预算 | 以组织和根任务 ID 唯一关联预算版本、授权人、上限、到期和暂停状态；分录按根任务索引。若复用 Goal 预算需校验币种和相同业务范围 | 不用一次请求的 runId 替代整项任务。先锁任务授权，再锁组织钱包。已实扣与有效预占从分录去重求和，调额做版本比较                          |
| D07 恢复时钟 | 分录持久化首次需核查时间、人工接手时间、最终处置类型和终态版本                                                               | 到时转人工或平台承担；24 小时释放与真实回执只能有一个结算者，终态后禁止追扣                                                            |
| D12 退款尾差 | 退款行分开保存渠道退款分、钱包冲减微元、平台补差微元                                                                         | 已履约无优惠本金单满足 `渠道退款分 × 10000 = 钱包冲减微元 + 平台补差微元`。尾差小于 1 分，仅退清允许。未履约重复实收单独核销，不套此式 |

## 复用及扩展

| 对象                 | 现有键                                       | 建议增量和约束                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BillingAccount`     | `organizationId` 主键，`customerId` 必填唯一 | 增 `billingSource、activePeriodId、entitlementVersion、nextChange`。国内独立用户不创建伪 Stripe customer。先让旧读取者支持空 ID，再以兼容迁移允许 null 或在仅国内场景完全从 BillingPeriod 投影。旧 provider 只更新匹配来源 |
| `ModelCreditAccount` | `organizationId` 主键                        | 增 `currency、roundingUnits、settlementSeq`。有余额或任一历史分录后禁止原地改币种。单组织一个 CNY 钱包，检查点按币种隔离                                                                                                   |
| `ModelCreditEntry`   | `id` 主键，`source` 唯一，`callId` 可空唯一  | 增 `kind、currency、orderId?、quoteVersion?、quoteSnapshot?、dispatchState?、revisionKey?`。保留 `usage` 作可更新回执，报价独立不可变。`pending` 推进须带原状态和租约条件                                                  |
| `ModelCreditLot`     | `id` 主键、组织 FK                           | 增 `fundKind、originEntryId、orderId?、periodId?`。原分配 JSON 中的数字仍用字符串。按组织、到期与 ID 的可用批次局部索引。币种可继承钱包                                                                                    |
| `BillingAuditEvent`  | `id、source`，无生命周期 FK                  | 触发器显式写币种，保留净差额、价格版本、修正及操作者。不可更新删除。按组织、币种、时间检索，按用户累计上限的查询也加币种条件                                                                                               |
| `UsageRecord`        | `callId` 可空唯一                            | 增 `chargeMicros?、chargeCurrency?、costCompleteness、quoteDigest?`。保留上游 `costUsd` 原义和原始用量，不再作为人民币扣款参数。区分客户、运营及个人资金来源                                                               |
| `Member / User`      | 组织成员、用户                               | 月度预算改用明确单位，个人累计 cap 以微元，兼容读旧字段时按币种分开。`MediaCharge.amountMicros` 目前为 Int，先查业务上限，必要时扩 BigInt                                                                                  |
| 现有连接和密钥存储   | 连接 ID、密文引用                            | 复用加密原语。组织到网关 VK 的绑定若缺专属位置，加 `GatewayBinding(org, gateway, generation, vkRef, secretRef, state)`。同组织同网关仅一条当前代次                                                                         |

## 新增实体与合并选择

所有新业务表默认带 `createdAt、updatedAt` 或追加时间，时间用 `timestamptz`。权益取左闭右开区间，合同民事时区另存；表中 `?` 表示可空。下述标识均为不透明引用。支付凭证、协议原文、日志正文不进入通用 JSON。

| 建议实体               | 核心字段                                                                                                                                                                                                                               | 唯一性、索引、生命周期                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BillingProductVersion  | id、sku、revision、kind、priceFen、currency、interval?、terms、activeFrom/Until                                                                                                                                                        | 唯一 (sku,revision)，索引 (kind,activeFrom)。同币种只有一个有效价格时合并商品和商品价表。已售版本停用不删除                                                            |
| BillingOrder           | id、organizationId、actorRef、productVersionId、intentKey、requestDigest、amountFen、currency、termsSnapshot、state、winningTxnId?、expiresAt、version                                                                                 | 组织+意图键唯一。requestDigest 绑定商品、版本、动作与目标，切换渠道不改变订单身份。获胜交易唯一且属于该订单。索引 (组织,创建时间)、(状态,到期)。订单状态不替代退款历史 |
| BillingAttempt         | id、orderId、environment、channel、merchantRef、attemptDigest、outTradeNo、state、generation、expiresAt、nextCheckAt                                                                                                                   | 尝试摘要绑定原订单、环境、渠道、商户与当前代次。环境+渠道+商户+商户单号唯一，重试复用同号。按订单查全部尝试。切换渠道产生新尝试                                        |
| BillingTransaction     | id、attemptId、environment、channel、merchantRef、externalTradeId、amountFen、payerCashFen?、promotionFen?、currency、paidAt、verificationRef、disposition                                                                             | 环境+渠道+商户+外部交易唯一。交易保留原始金额，按渠道和账日查。第二笔实收也存档                                                                                        |
| BillingNotice          | id、environment、channel、merchantRef、noticeKey、bodyDigest、type、subjectRef、verifiedAt、state、errorCode?                                                                                                                          | (环境,渠道,商户,通知键) 唯一；通知号不稳定时用规范化事件键。不能取代交易唯一性。仅保存最少已验字段，原文按需加密限期保留                                               |
| BillingRefund          | id、transactionId、environment、merchantRef、channel、refundNo、externalRefundId?、amountFen、cashRefundFen?、lotId?、reservedMicros、appliedMicros、platformDifferenceMicros、kind、approvalVersion、state、confirmedAt?、nextCheckAt | 环境+渠道+商户+退款号唯一，非空外部退款 ID 在同一作用域唯一。锁原交易核对渠道累计已退与在途。履约批次暂扣与未履约收款分支互斥                                          |
| BillingPeriod          | id、orgRef、contractRef、serviceFamily、orderId、startAt、endAt、anchor、slot、planSnapshot、status、generation                                                                                                                        | 唯一 (contractRef,startAt,slot)，履约键另按订单和权益种类唯一。单组织同服务族生效段不得重叠，可用范围排除约束。年卡可一份合同分 12 月槽位                              |
| BillingAgreement       | id、orgRef、channel、merchantRef、externalRefHash、encryptedRef、scope、state、generation、nextDebitAt、noticeEvidence                                                                                                                 | 按商户+协议摘要唯一，状态+下次扣款索引。手动会员无需此表。扣款意图唯一 (协议,合同周期)，通知与扣费都核代次                                                             |
| GatewayExecution       | id、callId、gatewayRef、bindingVersion、gatewayRequestId、parentId?、upstreamId?、route、retryCount、observedAt、state                                                                                                                 | (gatewayRef,gatewayRequestId) 唯一，索引 callId、parentId。多次重试若只有摘要只存摘要，不编造流水                                                                      |
| ProcurementObservation | id、executionId、source、version、originalAmount?、originalCurrency?、rateRef?、costCny?、evidenceDigest、observedAt                                                                                                                   | 唯一 (executionId,source,version)。账单替换估计时追加事实，读时只选一个版本；初版也可嵌入执行表加追加审计                                                              |
| ExchangeRateVersion    | id、base、quote、decimalRate、source、startsAt、endsAt?、approvedBy                                                                                                                                                                    | 币对、来源和生效点唯一。汇率必须正，同来源有效窗口不能重叠。固定报价可先采用版本化配置快照                                                                             |
| ReconciliationCase     | id、domain、subjectRef、reason、state、version、ownerRef?、nextRunAt、resolutionRef?                                                                                                                                                   | 每对象每原因最多一个未关闭案件，按状态和重试时间建局部索引。普通等待复用现有重试字段和 Graphile Worker，不为每次成功建案件                                             |

不新增重复的 `CreditAccount/Entry/Lot`、第二张本地可编辑模型价表或每笔调用的利润余额表。`BillingPeriod + BillingAccount` 已能表达首版订阅历史和当前投影。账期、费率和支付凭证必须能还原当时事实。

### Prisma 形状示意

仅展示关键键，关系反向字段、枚举和迁移脚本留待实施。完整约束以上表为准。

```prisma
model BillingOrder {
  id               String   @id
  organizationId   String
  productVersionId String
  intentKey        String
  requestDigest    String
  currency         String
  amountFen        BigInt
  termsSnapshot    Json
  state            String
  winningTxnId     String?  @unique
  version          Int      @default(0)
  expiresAt        DateTime @db.Timestamptz(3)
  createdAt        DateTime @default(now()) @db.Timestamptz(3)
  @@unique([organizationId, intentKey])
  @@index([organizationId, createdAt])
  @@index([state, expiresAt])
  @@map("billing_orders")
}

model BillingTransaction {
  id              String   @id
  attemptId       String
  environment     String
  channel         String
  merchantRef     String
  externalTradeId String
  currency        String
  amountFen       BigInt
  paidAt          DateTime @db.Timestamptz(3)
  verificationRef String
  disposition     String
  @@unique([environment, channel, merchantRef, externalTradeId])
  @@index([attemptId])
  @@index([environment, channel, merchantRef, paidAt])
  @@map("billing_transactions")
}
```

## 本轮约束补充

1. **部署与开户**　持久化计费模式、强制状态和配置代次，明确 CNY 新钱包。个人累计限额新增人民币字段，空、零、已授权三个状态独立。旧 USD 上限和旧账户禁止转换数值后原地换标。[X0281](08-tasks/extensions/X0281/TASK-0281.md) [X0286](08-tasks/extensions/X0286/TASK-0286.md) [X0291](08-tasks/extensions/X0291/TASK-0291.md)
2. **交易归属**　业务意图固定组织、商品版本和动作。尝试与实收各带环境和商户，跨层核实同源。`winningTxnId` 的唯一性只防一笔交易重复使用，还需验证交易所属尝试确实属于该订单。账单行与审批动作同样带商户环境。[X0308](08-tasks/extensions/X0308/TASK-0308.md) [X0316](08-tasks/extensions/X0316/TASK-0316.md)
3. **退款预留**　`reservedMicros` 表示本申请原批次被限制的金额，仅有效预留状态计入不可用额。确认后记 `appliedMicros` 和 `platformDifferenceMicros`，旧预留不再参与计算。`kind` 区分本金、重复收款与其他核查项。重复实收退回无钱包批次，三项钱包相关值为零。[X0301](08-tasks/extensions/X0301/TASK-0301.md) [X0326](08-tasks/extensions/X0326/TASK-0326.md)
4. **身份和时钟**　授权、业务步骤和物理派发有不同的稳定键。补查按原绑定和当时代次查询。首次待核时间、转人工和释放截止均持久，租约轮换不重置时钟。[X0297](08-tasks/extensions/X0297/TASK-0297.md) [X0317](08-tasks/extensions/X0317/TASK-0317.md) [X0327](08-tasks/extensions/X0327/TASK-0327.md)
5. **删除边界**　先识别未清支付、退款、代扣、有效服务和模型预占。原组织或用户被清理后仍需按受限保留规则核账，不能以删除关联数据结案。[X0323](08-tasks/extensions/X0323/TASK-0323.md)

## 数据库验收条件

- 正金额、币种、时段、批次非负字段、有效状态和不可变身份由数据库约束。涉及多行的累计退款上限、唯一履约和授权代次在持锁事务中复核。关联交易与订单、批次与组织时须验证作用域，不能只靠独立外键存在。
- `billing_audit_events` 目前默认 `usd`。新触发器明确从可信行读取币种，使用量所属资金来源决定其币种，账户关闭时使用 OLD。无币种的新人民币事件拒绝写入。旧基线和旧分录保留。不得让审计修复器用跨币种求和覆盖余额。
- 更新信用身份保护函数时保留已设置的 `providerRequestId` 不可变约束。独立保存网关根 ID、子请求和上游 ID。`SECURITY DEFINER` 函数保留受限搜索路径和系统专属审计读取。RLS 仅授权所属组织或内部受限服务角色，出资成本与原始渠道数据不得直达普通成员。
- 支付和审计事实保留最少必要引用；账号删除采用去标识、受限保留与授权清理，不应级联抹去财务历史。存储期限、可访问角色和导出流程由实际合规要求确定。
