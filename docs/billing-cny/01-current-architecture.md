# 01 · 现状与改造入口

[总览](README.md) · 代码基线 `27b867fdb1691b2fffa8e71cfcd0d85a8368d05f`。下文 `路径:行号` 均相对仓库根目录，按符号定位，行号只针对该提交。详见[逐文件复查表](experiments/source-map.md)。

## 现有系统如何工作

```mermaid
flowchart TB
  App[app.ts 启动] --> Registry[configuredBillingProviders]
  Registry --> Web[单个 Web provider]
  Registry --> Stores[商店 providers]
  Web --> BS[createBillingService]
  BS --> Flag[deploymentSettings.modelCreditsEnabled]
  Actor[组织管理员] --> RPC[account.ts]
  RPC --> BS
  BS --> Lease[组织结账租约]
  Lease --> Checkout[Stripe Checkout]
  Checkout --> WH[Webhook / 返回页]
  WH --> Pull[按 customerId 回读购买与订阅]
  Stores --> StoreSync[按购买凭证同步]
  Pull --> Account[BillingAccount]
  StoreSync --> Account
  Pull --> Lots[购买分录与额度批次]
  Catalog[部署 JSON 与受管连接] --> Resolve[角色与资金来源校验]
  Flag --> Resolve
  Resolve --> Hold[预占额度]
  Lots --> Hold
  Hold --> Run[模型调用]
  Run --> Receipt[持久化用量回执]
  Receipt --> Usage[recordUsage 与结算]
  Receipt --> Backfill[异常补查和审计]
  Backfill --> Usage
```

### 收款与权益

| 现有证据                                                                                                | 观察                                                                  | 改造动作                                                                                     |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/adapters/src/providers/billing/configured.ts:11`、`apps/api/src/billing/provider.ts:14`       | 单个 Web 渠道和商店数组。本地模拟器只能在回环使用                     | 保留商店和模拟器隔离，国内渠道用独立能力表                                                   |
| `apps/api/src/app.ts:255,362,389,885`、`apps/api/src/billing/billing.ts:104,128`                        | 构造服务、模型计费开关及回调挂载依赖一个 provider。开关还会写入数据库 | 先拆服务可用性、收款可用性和模型可用性。关闭收款不能使模型免费、放开云电脑或阻断已付订单回调 |
| `packages/contracts/src/billing/billing-rpc.ts:34,70`、`apps/api/src/routes/account.ts:187,206,230,244` | 客户端传金额和周期，返回结账 URL                                      | 改传商品版本和渠道，返回持久化订单与动作。继续由服务端判定组织权限                           |
| `apps/api/src/billing/billing.ts:159,436,481,608`、`checkout-lease.ts:30`                               | 管理权限、结账租约、试用和冲突检查                                    | 复用授权、租约。独立存渠道订单号和支付流水，不能只在租约期间防重                             |
| `packages/adapters/src/providers/billing/stripe/stripe-billing.ts:247,264,326`                          | 卡支付限制、美元价格及特有风控                                        | 国内直连独立实现。人民币部署隐藏未适配 USD 收款                                              |
| `apps/api/src/billing/billing-webhook.ts:25,46,85`、`billing.ts:196,225,283`                            | 商店验证购买凭证，Stripe 回读 customer 购买、订阅、权益和推荐         | 国内按单查证。同一组织的国内会员不被 Stripe 空快照覆盖                                       |
| `packages/db/src/billing/model-credits.ts:109,138,414`                                                  | 购买按净额和争议金额换算，带读取序号                                  | 保留外部快照路径，国内使用订单事实增量，禁止同笔交易两路入账                                 |
| `packages/db/src/billing/billing.ts:9,19,421`、`apps/api/src/billing/billing.ts:575,669,690`            | 订阅、资金模式、可用余额和免费期分别参与访问判断                      | 保持 BYOK、月度额度、一次性额度的独立语义。到期后不能靠过时的 active 字段继续授权            |

### 模型选择与消费

1. **目录**。`packages/adapters/src/model-credits/offerings.ts:10,53,87` 按进程读取 JSON，配价是客户美元售价，省略价格时沿用上游费用。空目录撤下所有商品，缺少变量会恢复旧行为。运营说明见[原部署文档](../deployment/model-credit-offerings.md)。
2. **连接**。`model-credits/routing.ts:45,95,139,169,199` 的兼容价格缓存仅按 URL 缓存 15 分钟，失败可读旧值。受管连接需匹配 provider，系统作用域解密。兼容地址禁止私网，要求 HTTPS。恢复用量仅处理适配器提供 lookup 且密钥类型符合要求的连接。直接填内网 Bifrost 地址或复用跨组织 URL 缓存都不成立。
3. **选模**。`apps/api/src/routes/context.ts:216,446`、`apps/api/src/routes/models.ts:307,467` 和 `packages/adapters/src/models/model-roles.ts:77,185` 保存和复核 `creditOfferingId`、模型与个人连接的选择。`models/model-selection.ts:280,899,1326` 仍有同步全局读取。改为一次业务请求传入带组织的不可变视图，不能把所有组织共用一个可变全局对象。
4. **执行**。`packages/adapters/src/runs/turn/run-model.ts:207,252,548` 与 `messaging/team-chat/team-chat-judge.ts:331,354` 为受管调用绑定收费观察器。`runtime/context/history-compaction.ts:416`、`runs/assembly/run-assembly-capabilities.ts:145`、`runtime/pi/models/pi-models.ts:121` 也依赖目录。摘要、辅助角色、团队判断、备选与恢复执行都要覆盖。平台包含的审核和语音按运营支出单独记录。
5. **预占**。`models/credits/model-credit-observer.ts:32,47,89`、`runtime/pi/usage/pi-usage.ts:793` 用预计输入、输出上限和缓存保守价算预占。`packages/db/src/billing/model-credits.ts:227` 锁组织账户、检查调用归属、成员预算和全局上限，扣可用余额，保存负分录和分配记录。上限依赖输入估算，不能承诺一切协议都有严格上界。
6. **回执**。`runtime/pi/usage/pi-usage.ts:54,181,235,312` 区分未测量和零，捕获 `x-generation-id` 等标识。读取数字型 `usage.cost` 或 `cost.total`，实测 Bifrost 有 `usage.cost.total_cost`。必须增加专门的用量转换和网关关联，不将其覆盖为用户售价。
7. **结算**。`packages/db/src/billing/usage.ts:27,126` 在事务里写用量并调用 `settleModelCreditsTx`。`model-credits.ts:304,372` 对预占与实扣做差，缺失费用保留。`model-credit-lots.ts:270,306` 优先用即将到期额度，释放时逆序归还。`packages/adapters/src/models/credits/model-credit-reconciler.ts:64,243,305,373,415` 有旧非报价估算分支和审计修复，新报价版本必须显式排除估算回退。
8. **审计**。`packages/db/prisma/schema.prisma:3179,3799,3834,3866,3890` 有 UsageRecord、账户、可变分录、不可变审计和批次。`packages/db/prisma/migrations/20261023000300_billing_audit/migration.sql:18,35,54,64` 及后续 20270110000000_model_credit_grant 的默认币种与触发器必须一起处理，不能只改 TypeScript。

## 容易漏掉的美元依赖

| 环节                                     | 代码坐标                                                                                                                                                           | 要求                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 首购限制、保留档、兑换码、邀请和新手奖励 | `apps/api/src/billing/credit-amounts.ts:43`、`credit-codes.ts:12`、`referrals.ts:26`、`packages/db/src/billing/model-credit-grant.ts:7`、`onboarding-reward.ts:60` | 重新审批人民币权益，原 2,000,000 微美元不能自动变成两元。卡指纹不可用于无卡渠道              |
| 会员、电脑、媒体、语音                   | `packages/contracts/src/billing/billing.ts:5–105`、`packages/db/src/billing/sandbox-allowance.ts:44,184,218,378`、`media-charges.ts:28`                            | 分开套餐销售价与资源计量，避免金额改动悄悄放大时长                                           |
| 成员月预算与个人累计上限                 | `packages/db/src/billing/member-budget.ts:4,31,62`、`model-credit-cap.ts:9,33`                                                                                     | 当前 UTC 月和跨组织累计口径不同。新增币种过滤，旧美元上限须显式重设                          |
| 客户统计                                 | `packages/db/src/billing/usage-breakdown.ts:197,216`、`packages/contracts/src/billing/usage.ts:17,95`                                                              | 从求和 `costUsd` 转为客户实扣、估算采购、缺数分别列示                                        |
| 外部支付、推荐、邮件                     | `apps/api/src/billing/partner-sales.ts:20`、`plan-start-emails.ts:26`、`packages/adapters/src/email/lifecycle-email.ts:48`                                         | 明确可分佣产品、确认退款冲回，复用邮件 key 和可信占位符。未配置时关闭相关能力                |
| 管理入口及展示                           | `apps/api/src/cli/admin/billing-commands.ts:200,359`、`apps/api/src/cli/model-credit-cap.ts:17,42`、`packages/i18n/src/billing.ts:47`                              | 输出带币种和单位，禁止旧管理命令以美元参数写人民币账户。客户端详见 [09](09-api-contracts.md) |

## 实施前版本复核

本轮复核至 `always-on/integration@5c1e95e300`。相对上次 `5a65618498` 只变更参考项目的 checkout 测试。从早先调查点 `edb82de8e0` 到 `49cde12410`，Prisma Schema 差异是 Run 索引注释。随后到上次复核提交仅变更运行唤醒逻辑和相应测试，仍须保留下面的 Goal 预算检查。实施前再次核对目标提交；本文原始行号仍按 `main@27b867fdb1`。

## 范围隔离

- `packages/db/src/billing/spending.ts:22,102` 的站外代付是用户授权 Agent 向第三方付款。它的币种、预算和凭证不属于 Rakazo 收款。不要全仓替换 `usd`。
- `always-on/integration@edb82de8e0` 新增 GoalBudgetWindow、GoalReservation、`packages/db/src/billing/usage.ts:196` 的 `recordUsageIn`，只对 USD 填旧 `costUsd`。`packages/adapters/src/goals/owner-result.ts:239`、`packages/db/src/goals/approvals/owner-card.ts:170` 有 USD 展示。若实施基线包含这些变化，目标预算在同一调用上只限额，钱包只实扣一次。预算、报价、实际值同币种并同事务或有可重放证据。不得把每个 Goal 预算窗口再次作为充值账户。
- 旧 Stripe 和商店代码可继续服务其他部署。人民币部署未明确启用的支付方式保持关闭，仍允许处理已发起订单的合法通知。

## 本轮补查的入口

[复审 F01–F12](15-plan-review.md)给出实际源码位置和处理卡。特别需要验证以下旧行为。

- 组织首次开户必须明确部署币种。已有旧账户、成员月预算或用户累计上限不能按人民币重新解释。旧审计与新账户分开回放。
- 新手清单、推荐、分佣、兑换、生命周期邮件和旧 BYOK 激活都可能独立触发额度或外部动作。国内默认关闭未批准的奖励路径，清单可以完成，完成本身不代表已获赠额。
- 退款审批和重查从现有受限管理命令进入。旧 Stripe 退款与新人民币命令分别验证作用域。商品发布只接收充值和会员版本，不能编辑 Bifrost 模型价。
- 组织注销、成员离开和电脑清理是不同操作。失去访问权后停止新动作，保留未结支付、退款和待核执行的最小查证资料，不能让财务恢复依赖已注销成员在线。
