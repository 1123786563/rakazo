# 09 · API、权限与多端契约

[总览](README.md) · [支付流程](06-domestic-payments.md) · [数据模型](08-database-design.md)

沿用 `packages/contracts/src/billing/billing-rpc.ts`、`apps/api/src/routes/account.ts` 和现有模型目录 RPC。下表为建议的业务契约，命名供实施时与现有作用域合并。身份、组织及权限由认证上下文导出，不接受前端声明的收费主体。组织切换后旧页面的订单、目录和缓存不可继承。

| 业务操作 | 输入 | 返回最小字段 | 权限与条件 |
|---|---|---|---|
| 现有模型目录扩展 | 当前 Space、角色、资金选择 | publicOfferingId、label、能力、四项售价、单位、报价版本 | 参与者按组织和成员资格过滤，隐藏成本、连接、VK、上游路由 |
| `billing.status` | 当前组织上下文 | currency、availableMicros、modelHeldMicros、refundHeldMicros、过期摘要、plan、access、actions、version | 区分成员可见权益与管理者余额。无权限不返回财务字段 |
| `billing.products` | 客户端、期望类型 | sku、version、priceFen、周期、权益、可用渠道、条款版本 | 结合部署、地区、客户端、首购和已持有权益，不信任前端自行选择渠道能力 |
| `billing.createOrder` | sku、version、渠道、intentKey、客户端、可选报价或续费意图 | orderRef、state、action、expiresAt、amountFen、currency | 组织所有者或授权管理员。意图键绑定业务摘要。同键换商品拒绝，明确换渠道只新建支付尝试。变价须重新确认 |
| `billing.order` | orderRef | 已核实付款、履约状态、可执行操作、退款汇总 | 组织及订单归属复核。返回本地投影，不能每次读取都触发渠道查询 |
| 任务预算读取及确认 | 任务引用、授权版本、申请的新上限 | limitMicros、spentMicros、heldMicros、所需额、状态、版本 | 默认 ¥5。只可调整本人有权管理的任务，不能覆盖组织或成员上限。重复确认不重复派发 |
| `billing.ledger` | 时间范围、游标、类型 | 生效时刻、分类、有符号微元、待确认标记、余额变化、可解释来源 | 管理员或自己的用量视图。分页按稳定排序，不返回原始渠道通知 |
| `billing.quoteChange` / `confirmChange` | 目标套餐、原权益版本 / quoteRef、intentKey | 差价、时段、权益变化 / 订单或预约结果 | 报价限时并绑定组织、旧订阅和发放版本；确认时再验证 |
| `billing.startAgreement` / `stopRenewal` | 产品、同意版本 / agreementRef、expectedVersion | 签约动作或停止新扣款状态、当前权益到期日 | 仅已准入渠道。撤销立即阻止后续意图，单独显示渠道解约进度 |
| `billing.requestRefund` | orderRef、部分退款的 amountFen 或明确退清模式、reasonCode、intentKey | refundRef、可退额、已冻结额、平台补差、处理状态 | 组织按权限申请，服务端算尾差。拒绝赠额、越权和重复新号。审批和执行分开 |
| `billing.refund` | refundRef、原单作用域 | 申请、审批、渠道确认、退回现金与例外进度 | 限原组织可读对象。查询只读投影，不重新提交退款 |
| 任务出资选择 | 任务引用、是否允许使用本金、预期授权版本 | 当前选择、作用域、限额、同意版本 | 只能管理本人获准的范围。每次派发核对版本，撤销后不可新增扣款 |
| 运营退款审批 | 申请引用、决定、预期版本、操作键、原因 | 冻结、待执行或需复核 | 只在受限管理入口，申请权限不包含审批。外部已退以渠道事实为准 |
| 运营受限查询 | 账日、渠道、异常类型、游标 | 实收、实退、未核成本、已核成本、待处理差异、证据引用 | 仅系统/财务角色。不能以组织管理员身份查询采购价 |

### 试运营行为 D01–D12

商品列表以 ¥50 为默认充值项，首笔不开放 ¥200。隐藏未签约渠道。平台模型按量、BYOK、电脑时长和 Pro 当期模型权益分别返回，客户端按服务端能力渲染。任务预算剩余额与组织可用余额分开，调额前显示已用、冻结和本次需要的新增金额。未授权动用本金时权益耗尽须暂停。争议显示“待确认”和核查期限，退款显示受理进度、原单可退本金和实际退款。不得把会计尾差表示成用户负债。

### 请求和响应示例

```json
{
  "sku": "fixture-topup-100",
  "version": 3,
  "channel": "wechat-pay",
  "client": "desktop",
  "intentKey": "intent-example-001"
}
```

```json
{
  "orderRef": "order-example",
  "currency": "CNY",
  "amountFen": "10000",
  "state": "awaiting_payment",
  "action": { "kind": "qr", "payload": "<opaque-channel-value>" },
  "expiresAt": "2027-01-01T00:15:00Z"
}
```

动作是受限联合类型，包含展示二维码、受控 HTTPS 跳转、JSAPI 调起、原生商店购买或无需动作。支付宝签名表单在同源受控页面生成，客户端不直接执行后端透传的任意 HTML。JSAPI 参数限于对应订单和有效期。订单号只作定位，不是读取凭证。

### 服务接口和错误

- 渠道回调使用不同固定路由，建议 `POST /api/v1/billing/webhooks/wechat-pay` 和 `.../alipay`，退款与签约按产品拆分。旧 Stripe、商店路径仅处理所属渠道。以路由和服务端商户配置选择解析器。保留请求体限制，先保留原字节再交验签，拒绝内容类型和重复字段冲突。
- 模型报价请求不接受调用方传入价格或覆盖出资人。用户可见的报价摘要变化要刷新并按产品规则重确认。款项实际支付后，旧商品下架不能抹去原订单权益。
- 用户可纠正的拒绝沿用 `ClientError` 子类，如余额不足、报价过期、订单状态冲突、协议不可用；提供可本地化错误码。超时未知显示“处理中”，不得引导用户换新订单重复支付。返回鉴权、商户或网关错误时脱敏。
- 原 `purchaseCredits(amountCents, monthly) → url` 只能服务旧契约。先上兼容读取端，再上新 RPC，未支持 CNY 的旧客户端拒绝创建订单且不返回伪造 USD 值。账户、用量、额度图、预算、错误提示与导出同时更新。

## 通知与多端

订单首次读取后订阅按订单或组织收窄的 `notifications.subscribe` 信号，只推送“需重读”，没有金额、付款身份或订单内容。订阅建立时处理读订阅间的竞态，可在建立后补读一次版本。提交后发布信号，新旧序号乱序不回退。重连、获得焦点、移动端回前台时补读；客户端不轮询支付结果。现有 `packages/db/src/spaces/organization-changes.ts:20` 可用于组织权益失效，订单明细需专门授权。

| 表面 | 要改的入口 | 验收 |
|---|---|---|
| Web / Electron | `ModelCredits.tsx:87,157`、`PlanUsage.tsx:38,161`、`CreditChoice.tsx:187`、`SubscriptionGate.tsx:147` | 同一业务状态。展示元/分、过期批次与预占；桌面浏览器换账号不改变订单归属 |
| Expo | `apps/mobile/app/(settings)/billing.tsx:107,410`、`apps/mobile/lib/billing/billing.ts` | 原生商店状态与后端权益分开，恢复购买、回前台更新；没有可用支付方式时不暴露非法入口 |
| 共享契约 | `packages/contracts/src/billing/billing.ts:173,284`、`usage.ts:17`、`packages/i18n/src/billing.ts:47` | 收费货币来自服务器，locale 只影响格式，微元字符串避免精度损失。余额常规 2 位，可查看 6 位，非零极小扣费不能误显免费 |
| Exact alpha | `apps/exact/logic/billing/billing.ts:47,194` | 不扩展支付功能。旧客户端无法表达 CNY 时隐藏购买、禁止错误报价；确需兼容才做最小改动 |
| CLI、邮件、后台 | `apps/api/src/cli/admin/billing-commands.ts:200`、`model-credit-cap.ts:42`、`apps/api/src/billing/plan-start-emails.ts:26` | 明确单位与币种，旧美元参数停止写入 CNY。邮件仅传现有 key 和经过格式化的占位符，按渠道区分手动到期与自动扣款 |


## 接口交付和撤销顺序

1. 声明 DTO 时先保留独立导出。现有 [appContract](../../packages/contracts/src/rpc/app-contract.ts#L27)会直接组合计费契约，只有实际处理器准备好时才在同一次变更挂载相应方法。按创建订单、任务预算、退款、读取订单、流水、会员、协议分别接线。
2. 账单游标绑定已授权组织、查看者范围、查询过滤、时间与同秒稳定键。翻页重新检查权限；切换用户、组织、币种或权限版本后清空旧游标与未完成动作。普通成员的个人明细不包含其他人、完整商户信息或内部采购价。[X0315](08-tasks/extensions/X0315/TASK-0315.md) [X0325](08-tasks/extensions/X0325/TASK-0325.md) [X0330](08-tasks/extensions/X0330/TASK-0330.md) [X0335](08-tasks/extensions/X0335/TASK-0335.md)
3. 可用额、模型预占与退款冻结分栏。`availableMicros` 已是最终可用，不允许客户端再减被冻结金额。任务里的 `heldMicros` 专指该任务有效的模型预占，不能混入订单退款。无查看权省略金额，未知用量返回状态，已确认零用量才使用零值。
4. 公开动作由服务端执行能力过滤。签名表单只在获准同源页生成，扫码与网页动作绑定当前尝试。收到空信号或重新进入前台只重读原对象。暂停收款后隐藏新购，保留历史订单及获准退款和申诉入口。

详见[跨端验收](plan/acceptance.md#j12)。
