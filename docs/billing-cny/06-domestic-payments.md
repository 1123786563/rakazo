# 06 · 微信支付与支付宝直连

[总览](README.md) · [离线 SDK 结果](experiments/payments.md) · [订阅签约](07-subscriptions.md)

## 渠道边界

建议首版按普通直连商户设计。服务商、子商户、分账和代收属于另一合同关系，本次没有验证。用户通过微信或支付宝向签约商户付款。平台余额只供组织在产品内使用，不支持转账、提现或外部支付。产品、预付费与资质仍须在实际商户环境确认。

在 `packages/adapter-kit` 追加国内收单所需的中立能力，适配器建议放在 `packages/adapters/src/providers/billing/{wechat-pay,alipay}/`。现有 `BillingProvider` 带 customer、发票、席位、portal 等语义，不为微信伪造 Stripe Customer。国内使用小接口 `createOrder / queryOrder / closeOrder / verifyNotice / refund / queryRefund / fetchBill`，签约和扣款为可选能力。统一输入为可信商户引用、商户订单号、分值、币种、商品摘要、期限、由服务端生成的通知地址；输出为渠道流水、标准状态和下一步动作。渠道特有字段只在适配器出现。

### 充值约束 D01、D03、D11

只接受已发布的 ¥10、¥50、¥100、¥200 充值商品，默认 ¥50。首笔最高 ¥100，单笔 ¥200，每组织每日充值实付上限 ¥500。首笔资格以已核实且实际履约的充值为准，测试赠额与买会员不应解锁 ¥200。渠道共享额度，持锁查已支付和仍有效的支付意图，避免两个未付款订单并发越过上限。对同一意图切换渠道不重复占用额度。

实施口径为上海自然日，日累计按付款成功日每个有效意图的充值商品面额计一次，退款不回补当日限额。未支付跨日单在重新发起前查证，迟到实付必须入交易事实，超额隔离后退款核查。禁止只看创建日期或把本地超时当渠道已关单。营业日边界和退款不回补属于本方案的风控细化，交上线前复核。

### 接入矩阵

| 入口 | 微信支付 | 支付宝 | 首版选择 |
|---|---|---|---|
| Web 桌面 | [Native](https://pay.wechatpay.cn/doc/v3/merchant/4012791877)，`POST /v3/pay/transactions/native`，`code_url` 生成二维码 | [电脑网站](https://aipay.alipay.com/article/3461)，`alipay.trade.page.pay`，服务端输出签名表单 | 两者优先。支付宝扫码 `alipay.trade.precreate` 需另核当面付能力 |
| Electron | 同一订单页展示 Native 或打开系统浏览器 | 系统浏览器中使用受控结账页 | 桌面持有原订单读权限，不能信任回跳浏览器的账号 |
| 微信内网页 | [JSAPI](https://pay.wechatpay.cn/doc/v3/merchant/4012791856)，`/v3/pay/transactions/jsapi`，同 AppID 下的 payer.openid 与支付参数 | 依环境和签约能力决定展示 | 单独核公众号、授权目录和身份绑定。没有 openid 不假造 |
| 外部手机浏览器 | [H5](https://pay.wechatpay.cn/doc/v3/merchant/4012791834)，`/v3/pay/transactions/h5`，使用 h5_url | `alipay.trade.wap.pay` | 按产品开通、有效域名、来源和设备条件提供 |
| iOS 与 Google Play 包 | 依法与分发政策审核后的许可入口 | 同左 | 默认保留已验证商店能力或只展示现有权益，不通过 WebView、深链规避商店规则。其他 Android 渠道独立评估 |

### 商户准备

| 配置 | 微信 | 支付宝 |
|---|---|---|
| 身份 | 已绑定 AppID 和商户号、签约产品、域名 | 应用 AppID、已签产品、预期 seller_id、网关环境 |
| 签名和验签 | 商户签名私钥及证书序列号、API v3 密钥、微信支付公钥及 ID 或平台证书 | 应用签名私钥、支付宝公钥或整套证书模式、RSA2、UTF-8 |
| 业务配置 | 公开 HTTPS 回调、退款通知、交易账单权限、前端域名 | 公开通知地址、受控返回地址、账单和退款权限 |
| 生命周期 | 非密商户别名和密钥版本分开保存，支持轮换窗口 | 应用、公钥、seller、环境强绑定，沙箱和生产数据域分开 |

使用受控服务端连接及密钥存储，按需加载 SDK。禁止凭证进 Git、目录元数据、客户端和订单 JSON。Node 可评估[支付宝官方 SDK](https://github.com/alipay/alipay-sdk-nodejs-all)。微信本次用[官方 Go SDK](https://github.com/wechatpay-apiv3/wechatpay-go)作互操作性参考，不据此强加一套 Go 微服务。正式选定 TS 适配实现后要通过相同向量及官方联调。

## 下单和入账

```mermaid
sequenceDiagram
  participant U as 客户端
  participant S as 订单服务
  participant D as 数据库
  participant P as 支付渠道
  U->>S: 选择商品版本和渠道，附幂等键
  S->>D: 复核权限并写订单、价格和恢复任务
  S->>P: 提交后立即以固定商户单号下单
  P-->>S: 二维码、跳转或调起参数
  S-->>U: 订单状态及支付动作
  U->>P: 用户付款
  P->>S: 异步通知
  S->>S: 验签、解密或解析、核对商户及金额
  S->>D: 锁订单，登记交易、入账、更新权益和审计
  D-->>S: 提交成功
  S-->>P: 渠道规定的成功应答
  S-->>U: 仅发布订单变化信号
  U->>S: 按权限重读订单与余额
```

1. 由服务端确定组织、操作者、商品、金额、币种、权益和渠道商户。客户端只提交业务意图。商户订单号建议采用 26 位大写字母数字随机标识，内部订单 ID 另存，生成后禁止复用。组织与意图键定位一张业务订单，重入比较商品、版本、动作和权益目标。渠道、环境和商户在支付尝试层单独核对。
2. 事务先创建订单、下单尝试和唯一恢复任务，再出网。下单超时用原商户单号查证。返回结果不得把先到的成功通知覆盖成待付款。明确切换渠道时复用原订单和限额占位，创建独立支付尝试，对旧尝试先查再关。两笔都实付要保留两条交易，只有最先通过核实且取得订单履约权的一笔履约，另一笔进入例外退款。
3. 所有外部成功证据走同一个 `applyPayment`。通知和主动查询共同核对环境、商户、应用、订单号、渠道流水、订单总价、币种、状态与权益版本。优惠场景核对订单总额，不能把买家实付或净结算额误当商品标价。付款人不自动获得组织权限。异常金额或主体只记脱敏事件并隔离。
4. 同一事务锁订单和钱包，插入渠道唯一交易，选择唯一履约交易，生成本金/赠送批次或会员周期，记录审计和恢复任务。组织已注销、商品冲突或无有效受益人时保存已收款事实并转待处理，不丢款，不向其他账户发放。提交后更新订阅信号，成功应答。若回调处理需额外出网，可先验签并持久化可恢复通知，提交后立即查单，未确证前禁止入账。
5. 查单与关单的竞态以渠道终态为准。前端跳转、关窗、扫码和本地超时都不能视为交易成功或确定未支付。验签、归属、通知摘要与已接受事实一致时快速返回渠道成功应答，不再次发放。同号不同内容必须保留并隔离。

### 换渠道验收

组织已有 ¥400 当日充值，意图 I 购买 ¥100。微信尝试 W 超时，查询仍未确认。用户明确改用支付宝时，沿用订单 O 并创建尝试 A，当日占位总额仍是 ¥500。同一意图若改成 ¥50，必须拒绝并要求重新选择。若 A 先确认成功、W 后到实付，交易事实保留两条，只有一笔 ¥100 本金批次。W 不再履约，进入原路退款核查。重复 W 通知不产生第二笔待退。见 [R04-C](08-tasks/backend/TASK-0018.md)、[R09-C](08-tasks/backend/TASK-0043.md)、[R15-C](08-tasks/database/TASK-0073.md) 和 [R35-D](08-tasks/integration/TASK-0174.md)。

### 通知处理差异

**微信。** [支付结果通知](https://pay.wechatpay.cn/doc/v3/merchant/4012791836)保留原始请求字节，使用所选商户配置和可信证书或公钥校验签名、时间及标识，验签后通过 SDK 解密 resource。仅处理匹配的事件和交易状态，核对 `appid / mchid / out_trade_no / transaction_id / amount.total / currency`。成功按接口返回 200 或 204，失败按渠道规范应答。未知密钥标识不得降级放行。重复通知和符合策略的延迟通知走查证。

**支付宝。** 接受限定大小的表单，以约定字符集解码一次，冲突的重复键直接拒绝。强制签名算法符合配置，使用 SDK 验签，核对 `app_id / seller_id / out_trade_no / trade_no / total_amount`。按已签产品核定 `TRADE_SUCCESS` 或 `TRADE_FINISHED` 等成功语义，关单或退款语义需单独核对。固定境内人民币产品没有币种字段时由签约通道与本地订单约束，不接受任意币种猜测。提交后返回纯文本 `success`。相关[支付接入说明](https://aipay.alipay.com/article/3461)。

### 主动响应与支付动作

下单响应只能完成本次“发起支付”步骤。先核对本请求可验证的签名、商户上下文和环境，再保存尝试动作。若接口本身没有返回完整交易字段，不能把缺失值自行补成已核实的付款。查询、关单、退款同样校验原请求和响应的可用关联字段。申请返回时必须复核当前尝试版本，迟到的二维码不能把已付订单改回待付。[X0309](08-tasks/extensions/X0309/TASK-0309.md) [X0310](08-tasks/extensions/X0310/TASK-0310.md)

受控结账页以服务端签发的短期、不透明引用定位原订单和尝试，重新核对身份、组织、有效期与跳转目标。Electron 打开外部浏览器时不得透传登录凭据。若浏览器无相应会话，先完成独立认证或使用仅限该次支付动作的短期交接授权。交接不得授予账单读取权，切换账号或组织后不继续旧动作。客户端返回只重读原单。[X0313](08-tasks/extensions/X0313/TASK-0313.md) [X0350](08-tasks/extensions/X0350/TASK-0350.md)

## 订单与退款状态

```mermaid
stateDiagram-v2
  [*] --> Created
  Created --> Awaiting
  Created --> Paid: 通知先到
  Awaiting --> Paid: 验证付款
  Awaiting --> Closing: 本地到期
  Closing --> Closed: 确证未付且已关
  Closing --> Paid: 支付先完成
  Closed --> Review: 迟到成功证据
  Paid --> Fulfilled: 唯一履约
  Paid --> Review: 受益或金额异常
  Review --> Fulfilled: 已核实且未履约
  Review --> RefundPending: 不能履约
  Fulfilled --> RefundPending
  RefundPending --> PartiallyRefunded
  RefundPending --> Refunded
  RefundPending --> Review: 结果冲突
  PartiallyRefunded --> RefundPending
```

此图是业务读模型。落库时支付、履约、退款分别记录，例如部分退款不抹去原始付款。退款确认失败只解除对应冻结，保留原履约和之前已退金额。

| 操作 | 微信支付 | 支付宝 |
|---|---|---|
| 查单、关单 | [商户单号查](https://pay.wechatpay.cn/doc/v3/merchant/4012791859) `GET /v3/pay/transactions/out-trade-no/{no}`，按商户号查。关单在该路径加 `/close` 并 POST | [查单与关单](https://aipay.alipay.com/article/2986) `alipay.trade.query / alipay.trade.close` |
| 退款 | [申请](https://pay.wechatpay.cn/doc/v3/merchant/4013071036) `POST /v3/refund/domestic/refunds`，受理后等通知或[查退款](https://pay.wechatpay.cn/doc/v3/merchant/4012791884) | `alipay.trade.refund`，各次退款分配唯一 `out_request_no`。超时或不明确用[退款查询](https://aipay.alipay.com/article/3342) `alipay.trade.fastpay.refund.query` |
| 对账 | [交易账单](https://pay.wechatpay.cn/doc/v3/merchant/4013071227) `/v3/bill/tradebill`，校验摘要和文件范围 | [下载地址](https://aipay.alipay.com/article/4144) `alipay.data.dataservice.bill.downloadurl.query`，按已授权账单类型解析 |

单次退款号一旦生成，重试不得换号。先锁定可退本金和在途额度，按原交易退款。退款通知先于本地成功时先记渠道事实，查原单及累计退款，按净额原子补记，防止中间可用余额被花掉。1 个工作日内反馈退款受理结果，最后一笔退清按 D12 处理不足一分的尾差。退款资金处理见 [05](05-credit-ledger.md)。

## 退款审批、异常与原路限制

申请人可提交原单引用和申请键，部分退款增加整数分，全部退清由服务端算尾差。受限操作人通过已登记管理入口核对原申请、金额、可退版本与冻结，留下审批人、依据及原因。待审批不得出网，明确拒绝只解除这一笔。批准与备份同事务提交，提交后立即执行。申请、渠道受理、用户到账各有独立状态。1 个工作日内反馈受理情况，不能承诺同时到账。见 [X0318](08-tasks/extensions/X0318/TASK-0318.md) 和[退款守恒](05-credit-ledger.md#退款冻结的守恒检查)。

| 事实 | 执行动作 | 钱包结果 |
|---|---|---|
| 正常本金，原路允许 | 按本次申请号发起。状态未知先查同号 | 成功一次才核销，确认未退才解冻，其他情况继续保留 |
| 第二笔已实付但未履约 | 关联该笔多余交易按原路处理，同一退款义务只登记一次 | 没有对应本金，不占用或冲减获胜交易 |
| 已退款事实先到 | 先记事实，补查原支付及退款累计，锁内按净额发布 | 不能先让全部本金可用再异步扣回 |
| 逾期、次数用尽、账户异常 | 保留申请及证据，停止自动发起，交人工给出受理结果及获准方案 | 不能清零本金或假报成功。确认没有待发、已发或在途义务后才按裁决解冻 |
| 折扣、代金券或优惠组成不明 | 分开核对原单面额、买家现金、优惠来源、退回现金及优惠，缺明细暂不自动处理 | 不把名义优惠直接承诺成现金。无法闭合时先不开放该优惠组合 |

按[微信退款申请](https://pay.wechatpay.cn/doc/v3/merchant/4013071036)，普通直连示例从支付成功起计算 365 天，单笔订单最多 50 次部分退款，不同部分退款申请相隔至少一分钟，重试同一申请沿用原商户退款号。按[微信退款查询](https://pay.wechatpay.cn/doc/v3/merchant/4012791884)，处理中及异常不能标为已成功或确定失败。临界时间、上一笔尚未查清或无法核实次数时先查原交易，不能改号绕过。[X0319](08-tasks/extensions/X0319/TASK-0319.md)

按[支付宝退款查询说明](https://aipay.alipay.com/docs/vibe-pay/ai-web-app-payment-qianyi/api-list/alipay-trade-fastpay-refund-query.html)，查询成功码不能单独确认已退，应核对原交易、申请、金额和 `refund_status=REFUND_SUCCESS`。刚申请即查可能暂时缺结果，保留待核并按获准产品要求安排服务端再查。禁止套用另一渠道的时间窗。[X0320](08-tasks/extensions/X0320/TASK-0320.md)

上述限制按实际签约版本复核。**长期有效本金不等于渠道永久可退。** 在试点收款前，运营和财务须核准超窗、原账户异常、优惠和未履约实收的处置规则、告知与处理时限。未确认时不得承诺其他退回路径，不能自动改退至其他账户或提供提现。

**证据限制。** 本次只验证了离线签名消息、解密、字段核对和数据库原型。渠道账户申请、真实页面、商户权限、手续费、到账、账单、退款及代扣均需按 [12](12-test-and-acceptance.md) 联调。
