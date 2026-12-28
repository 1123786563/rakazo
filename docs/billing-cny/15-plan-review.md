# 15 · 人民币计费方案复审

[方案总览](README.md) · [已确认决策](14-product-decisions.md) · [全部独立任务](08-tasks/index.md) · [按批派工](plan/schedule.md) · [联合验收](plan/acceptance.md)

**可以安排隔离开发，暂不具备对外收款条件。** 本轮共识别 17 项对应能力开放前需解决的 P0 和 1 项 P1。 保留组织单币种钱包、Bifrost 统一维护受管报价、按量先行和手动会员。原 280 张卡主要描述了局部行为，缺少部分真实入口、跨进程接管和拒绝路径。此次加入 70 张增补卡，原计划轮次及编号可以反查。以下问题均已补入设计或派工，**各项仍需在实现后验收**。

## 审查范围和证据

核对 `main@27b867fdb1` 下的账本、订单、会员、运行时、前端与测试入口。`always-on/integration@5c1e95e300` 相对前次 `5a65618498` 仅变更参考项目的 checkout 测试。带 Goal 的部署仍须复查变动中的集成分支。Bifrost 采用[本次已验证的 v2.4.0 参考环境](experiments/README.md)。本次主要做源码比对、规则反例、金额重算和任务图检查，没有重新运行网关或真实支付。推荐方案中的产品数值沿用 D01–D12。

优先级按开通相应功能时的后果划分。P0 涉及误扣、丢款、错误授权、数据丢失或不能恢复，对应功能不得开放。P1 影响理解、排查和操作，进入相应能力的验收。各项只要求启用它的范围具备证据。

## P0 · 人民币按量试点

| 编号 | 复审事实及反例 | 处置和主要交付 |
|---|---|---|
| F01 | [开户](../../packages/db/src/billing/model-credits.ts#L26)只按组织 upsert。[个人累计限额](../../packages/db/src/billing/model-credit-cap.ts#L9)没有币种条件。旧上限直接重用会给新钱包套用错误限额 | 先有部署代次、CNY 专用上限及显式开户，禁止旧同步覆盖。[X0281](08-tasks/extensions/X0281/TASK-0281.md) [X0286](08-tasks/extensions/X0286/TASK-0286.md) [X0291](08-tasks/extensions/X0291/TASK-0291.md) [X0296](08-tasks/extensions/X0296/TASK-0296.md) |
| F02 | [API 启动](../../apps/api/src/app.ts#L362)将 Web provider 与计费服务、部署开关绑定。[资源资格](../../packages/db/src/billing/sandbox-allowance.ts#L161)关闭时会返回空计划。停新售不能使模型或资源变成免费 | 分开强制计费、新购、派发、旧单恢复。兼容旧读者，禁止旧实例降代。[X0283](08-tasks/extensions/X0283/TASK-0283.md) [X0303](08-tasks/extensions/X0303/TASK-0303.md) [X0334](08-tasks/extensions/X0334/TASK-0334.md) [X0344](08-tasks/extensions/X0344/TASK-0344.md) |
| F03 | [新手清单](../../apps/api/src/account/onboarding-checklist.ts#L165)、[写入奖励](../../packages/db/src/billing/onboarding-reward.ts#L62)、[推荐](../../apps/api/src/billing/referrals.ts#L170)、[旧套餐激活](../../apps/api/src/billing/activate-byok-plan.ts#L48)和[邮件](../../packages/adapters/src/email/lifecycle-email.ts#L137)都未列入原任务写入范围。隐藏充值赠送不能阻止这些来源 | 逐入口检查资金来源，禁止把赠额当充值或首购，不触发未批准分佣。[X0288](08-tasks/extensions/X0288/TASK-0288.md) [X0293](08-tasks/extensions/X0293/TASK-0293.md) [X0294](08-tasks/extensions/X0294/TASK-0294.md) [X0295](08-tasks/extensions/X0295/TASK-0295.md) [X0298](08-tasks/extensions/X0298/TASK-0298.md) [X0299](08-tasks/extensions/X0299/TASK-0299.md) |
| F04 | [当前模型资格](../../apps/api/src/routes/context.ts#L216)与[角色保存](../../apps/api/src/routes/models.ts#L307)分开。仅替换列表会留下旧选择、同价别名及撤权后的动作 | 目录与受管连接按组织绑定，清除跨组织缓存，保存、派发前重读，核对单价、协议、路由组与代次。[X0285](08-tasks/extensions/X0285/TASK-0285.md) [X0287](08-tasks/extensions/X0287/TASK-0287.md) [X0292](08-tasks/extensions/X0292/TASK-0292.md) [X0297](08-tasks/extensions/X0297/TASK-0297.md) [X0302](08-tasks/extensions/X0302/TASK-0302.md) |
| F05 | [旧观察器](../../packages/adapters/src/models/credits/model-credit-observer.ts#L47)从内存选价。[实际传输](../../packages/adapters/src/runtime/pi/usage/pi-usage.ts#L440)会生成调用号，[入账](../../packages/db/src/billing/usage.ts#L126)仍取美元成本。进程重启后换号重放会重发推理 | 区分业务步骤、物理派发和网关父子记录。新建快照后才允许发出，恢复凭原号查，证据不足冻结，D07 终结后不追扣。[X0282](08-tasks/extensions/X0282/TASK-0282.md) [X0307](08-tasks/extensions/X0307/TASK-0307.md) [X0312](08-tasks/extensions/X0312/TASK-0312.md) [X0317](08-tasks/extensions/X0317/TASK-0317.md) [X0322](08-tasks/extensions/X0322/TASK-0322.md) [X0332](08-tasks/extensions/X0332/TASK-0332.md) |
| F06 | [旧批次兼容](../../packages/db/src/billing/model-credit-lots.ts#L38)会补购入批次。人民币漏批次若也自动补，可能重建已冻结或已到期的可用额。退款冻结再写消费负分录会与原单冲减重复 | 新账本缺来源先隔离。模型预占、退款不可用额、确认冲减、人工冲正分开。[X0301](08-tasks/extensions/X0301/TASK-0301.md) [X0311](08-tasks/extensions/X0311/TASK-0311.md) [X0321](08-tasks/extensions/X0321/TASK-0321.md) [X0326](08-tasks/extensions/X0326/TASK-0326.md) [X0331](08-tasks/extensions/X0331/TASK-0331.md) |
| F07 | 两渠道都实付时只有第一笔有本金批次。按普通本金退款处理另一笔会冲掉第一笔，或者因缺批次无法退款 | 支付意图、渠道尝试、外部流水分别唯一。第二笔按自己的交易退回，钱包变动为零。[X0308](08-tasks/extensions/X0308/TASK-0308.md) [X0316](08-tasks/extensions/X0316/TASK-0316.md) [X0318](08-tasks/extensions/X0318/TASK-0318.md) |
| F08 | 原校验偏重通知。主动下单应答、查证、退款和桌面浏览器回跳也可能与原商户或组织不符 | 主动响应归属复核，回跳只能请求重读。只执行同源受控结账动作，绑定当前身份和尝试版本。[X0284](08-tasks/extensions/X0284/TASK-0284.md) [X0309](08-tasks/extensions/X0309/TASK-0309.md) [X0310](08-tasks/extensions/X0310/TASK-0310.md) [X0313](08-tasks/extensions/X0313/TASK-0313.md) |
| F09 | [已有宿主](../../apps/api/src/billing/seat-count.ts#L131)只承接席位同步。[集成脚手架](../../packages/testkit/src/cli/harness.ts#L90)默认选择内存唤醒。仅验证函数可直接调用，不能证明业务提交后进程中断会自动恢复 | 支付凭据留在获准 API 宿主，模型待核走执行侧注册。由真实业务入口生成任务，撤掉处理注册应令最终状态断言失败。[X0304](08-tasks/extensions/X0304/TASK-0304.md) [X0306](08-tasks/extensions/X0306/TASK-0306.md) [X0314](08-tasks/extensions/X0314/TASK-0314.md) [X0324](08-tasks/extensions/X0324/TASK-0324.md) [X0327](08-tasks/extensions/X0327/TASK-0327.md) [X0329](08-tasks/extensions/X0329/TASK-0329.md) |
| F10 | [删除用户](../../apps/api/src/account/account-deletion.ts#L143)和[删除组织](../../apps/api/src/account/account-deletion.ts#L348)会处理旧订阅。[钱包子表](../../packages/db/prisma/schema.prisma#L3799)存在级联关系。待付、迟到实付和模型冻结不能随清理消失 | 先停止新授权，清查未清义务。保留受限的财务证据和恢复路径，区分离开团队与注销整个组织。[X0323](08-tasks/extensions/X0323/TASK-0323.md) [X0334](08-tasks/extensions/X0334/TASK-0334.md) |
| F11 | [测试入口](../../packages/testkit/src/cli/harness.ts#L134)先执行迁移再选测试。只在已迁完的库模拟旧行，不能证明真实升级。当前审计币种默认 USD | 旧迁移建旧库并填数据，再追加新迁移。另走空库，验证运行角色、旧读写者和新账户触发器。[X0289](08-tasks/extensions/X0289/TASK-0289.md) [X0331](08-tasks/extensions/X0331/TASK-0331.md) [X0334](08-tasks/extensions/X0334/TASK-0334.md) |
| F12 | 充值的运行时选择函数不等于不可变的已发布商品。原方案缺少实际发布入口与停售后回读证据 | 仅在 Rakazo 管理充值、会员 SKU 与条款。模型和报价仍由 Bifrost 唯一维护。[X0328](08-tasks/extensions/X0328/TASK-0328.md) [X0333](08-tasks/extensions/X0333/TASK-0333.md) [X0338](08-tasks/extensions/X0338/TASK-0338.md) |

## P0 · 退款承诺与渠道能力

**F13　长期有效的本金与有限的退款通道。** 用户可以提交退款申请，服务端还需判断原路能否自动执行。按[微信支付退款申请](https://pay.wechatpay.cn/doc/v3/merchant/4013071036)，自动通道有支付成功日起 365 天的时间窗，部分退款最多 50 次，连续两次不同部分退款需间隔至少一分钟。重试沿用原号。按[微信退款查询](https://pay.wechatpay.cn/doc/v3/merchant/4012791884)，异常与处理中均不能当作已退或确定失败。按[支付宝退款查询说明](https://aipay.alipay.com/docs/vibe-pay/ai-web-app-payment-qianyi/api-list/alipay-trade-fastpay-refund-query.html)，查询成功还需核业务退款状态。上述数值用于核对当前接口，实际上线以签约产品和渠道版本为准。[X0319](08-tasks/extensions/X0319/TASK-0319.md) [X0320](08-tasks/extensions/X0320/TASK-0320.md)

- 超期、次数不足、原账户异常或优惠拆分无法确定时保留申请，停自动外发，交有权限的人工处理。先提交申请不应让已受理的退款消失，也不能把长期本金按通道期限清零。结账条款、客服响应及替代处理路径在收款前由运营和财务复核。
- 支付订单总价、用户现金实付、渠道优惠、退款总额、用户收到的现金、服务费必须分列。先核原单总额再按渠道证据确定可退组成。渠道优惠无法还原时不承诺按面额退现金，试点可先关闭不支持的优惠场景。
- 全部退清才可补不足一分的差额。以一个已获准的无优惠订单为例，原 ¥10，已用 3,456 微元，渠道退 1,000 分，钱包冲减 9,996,544 微元，平台承担 3,456 微元。退款失败保留或释放应按确证终态执行，同号重放不再补。

## 会员、扩展开关与跨端缺口

| 编号 | 风险与复审判断 | 对应任务 |
|---|---|---|
| F14 · P0 | [月度用量](../../packages/db/src/billing/model-credits.ts#L78)按最晚过期批次推断当月计划。赠额比会员晚到期时会读错重置日。改按服务期与资金类别，试用和补发均使用唯一键 | [X0336](08-tasks/extensions/X0336/TASK-0336.md) [X0341](08-tasks/extensions/X0341/TASK-0341.md) [X0342](08-tasks/extensions/X0342/TASK-0342.md) |
| F15 · P0 | [电脑保留判断](../../apps/api/src/computers/home-retention.ts#L55)走旧权益投影。套餐有效但旧账户为空时可能误入清理候选。持有余额也不能直接授予运行时长 | [X0339](08-tasks/extensions/X0339/TASK-0339.md) [X0344](08-tasks/extensions/X0344/TASK-0344.md) |
| F16 · P0 | Pro 额度用完后要由用户明确选择本金。前台同意、后台记录和实际派发需要绑定同一范围与版本。会员路由必须与商店来源冲突检查联动 | [X0337](08-tasks/extensions/X0337/TASK-0337.md) [X0343](08-tasks/extensions/X0343/TASK-0343.md) [X0345](08-tasks/extensions/X0345/TASK-0345.md) |
| F17 · P0 | 签约、扣款和服务期是三种事实。仅增加渠道函数不会自动完成协议登记、提醒恢复和停扣阻断。独立配置每家渠道，先关新请求，再处理在途结果 | [X0346](08-tasks/extensions/X0346/TASK-0346.md) [X0347](08-tasks/extensions/X0347/TASK-0347.md) [X0348](08-tasks/extensions/X0348/TASK-0348.md) [X0349](08-tasks/extensions/X0349/TASK-0349.md) |
| F18 · P1 | [全局 RPC](../../packages/contracts/src/rpc/app-contract.ts#L27)直接合入 billingRpc。接口和处理器分属不同卡，过早挂载会产生半成品。流水分页、模型报价与移动场景也缺完整消费端 | [X0290](08-tasks/extensions/X0290/TASK-0290.md) [X0300](08-tasks/extensions/X0300/TASK-0300.md) [X0305](08-tasks/extensions/X0305/TASK-0305.md) [X0315](08-tasks/extensions/X0315/TASK-0315.md) [X0325](08-tasks/extensions/X0325/TASK-0325.md) [X0330](08-tasks/extensions/X0330/TASK-0330.md) [X0335](08-tasks/extensions/X0335/TASK-0335.md) [X0340](08-tasks/extensions/X0340/TASK-0340.md) [X0350](08-tasks/extensions/X0350/TASK-0350.md) |

## 建议的执行顺序

1. 先交付[五张独立卡](plan/first-round.md)并记录实际用时。R、S 是原卡和增补卡的定位符，开发必须按[新批次](plan/schedule.md)核对前置，不能把所有增补卡都放到最后。
2. 第一阶段只对内部白名单做双渠道离线贯通。真实商户、原路退款例外、开票、发票冲回、日账单、密钥轮换和真实模型调用证据未齐时，保留未开放状态。试点承诺的两家收款渠道都通过才可标记整体交付。
3. 基础月卡通过后再考虑年付和代扣。10 标准机时是试运营预算，Pro 的满额模型权益对应剩余可变成本约 ¥19.49。未有真实采购报价时不签发含时长承诺的产品。年付需要批准年价和完整月度核对。
4. 原 560 人时是 280 张原卡的容量。增补后按量和手动会员共 305 张，预留 610 人时。选做能力全部计入共 350 张，预留 700 人时。独立复核、外部审批、联调、返工和等待 CI 另计。每张尽量留出缓冲，第三轮后用真实记录校准。

[联合验收与退回](plan/acceptance.md)给出每条链的正反例。[计费任务索引](08-tasks/index.md)可按负责人和模块直达任务。以上只修订方案与任务范围。后续验收应同时保存实际提交、处理版本、真实入口、失败对照和结果摘要。


## 任务书核对结果

| 核对项 | 结果与边界 |
|---|---|
| 格式与交付 | 对照[指定参考任务书](../super-agent/always-on/08-tasks/backend/TASK-0001.md)，逐张核对基本信息、13 节标题、输入样例、测试与预算。原 280 个卡号及导航保留，另有 70 张增补卡和规格 |
| 五人排期 | 70 批，每批五个组各一张，单卡估计 95–115 分钟。139 个多卡写入文件按前置排队，同批无已知写入冲突，21 张增量迁移单列 |
| 选做组合 | 校验年付、两家代扣、两种手机网页与两个商店共 128 种组合。只做支付宝手机网页时仍直接接续首版结账组件，微信网页仅在选中时接续 |
| 业务验收 | 17 条场景列出成功、失败、恢复和证据。所有独立任务、CSV 与规格对应，合成输入可解析。检查本地链接、源码位置、命令对应的测试路径与 10 张 Mermaid 图语法 |
| 尚未验证 | 没有运行未来的产品测试，也未改变部署、Bifrost、商户、数据库或支付状态。两小时目标需用团队首批实耗校准 |

[先看第一张](08-tasks/backend/TASK-0001.md) · [按人分发](plan/roster.md) · [按模块查卡](08-tasks/index.md) · [任务与依赖数据](plan/tasks.csv)
