# 12 · 实验证据和上线验收

[方案复审](15-plan-review.md) · [350 张独立任务书](08-tasks/index.md) · [首批分工](plan/first-round.md) · [批次与交接](plan/schedule.md) · [联合验收](plan/acceptance.md) · [任务 CSV](plan/tasks.csv)

[总览](README.md) · [实验索引](experiments/README.md)

**本轮结论是方案有原型依据，正式产品尚未验收。** “实测”指固定网关加模拟上游、数据库原型或离线 SDK。没有修改、启动或端到端验证改造后的 Rakazo。只通过片段、源码和原型的地方不得标记为生产通过。

## 试运营决策验收

按[联合验收](plan/acceptance.md)汇总 17 个场景。对照实际版本记录单卡、跨模块、对外开放三类结论。复审发现的 18 项缺口与 70 张增补卡逐项记录在[第 15 章](15-plan-review.md)。

以[已确认的 D01–D12](14-product-decisions.md)为准。下表列出每项决策的关键卡片和最终验证条件。完整分工见[五人排班](plan/roster.md)，同一决策的全部卡片可在[任务表](plan/tasks.csv)筛选。开票、告知、受理时限和真实商户资格须有对应运营或财务记录，代码测试只能证明系统行为。

| 决策 | 成功条件 | 拒绝或边界条件 | 对应任务 |
|---|---|---|---|
| D01 组织与权限 | 单人所有者可用。团队成员有预算才可预占，授权管理员能下单。人工开票有受理渠道 | 零预算或已撤权不得新增付款调用，切换组织后不能读取前一组织的账单 | [R06-C](08-tasks/backend/TASK-0028.md) · [R15-A](08-tasks/database/TASK-0071.md) · [R30-A](08-tasks/integration/TASK-0146.md) · [R40-E](08-tasks/integration/TASK-0200.md) |
| D02 按量与自带密钥 | 无会员有本金可单独使用平台模型。BYOK 在授权期内不消耗钱包 | 撤掉个人密钥不自动改扣钱包，会员到期后本金仍能独立使用 | [R06-C](08-tasks/backend/TASK-0028.md) · [R25-B](08-tasks/runtime/TASK-0122.md) · [R43-B](08-tasks/backend/TASK-0212.md) |
| D03 充值限制 | 首充显示 ¥10 / ¥50 / ¥100，默认 ¥50。成功充值后增加 ¥200。已付 ¥300 再付 ¥200 可受理 | 已付 ¥400 加有效待付 ¥100 时两渠道均不能另占限额。查证跨日付款，退款不回补当日额度 | [R01-C](08-tasks/backend/TASK-0003.md) · [R05-C](08-tasks/backend/TASK-0023.md) · [R08-C](08-tasks/database/TASK-0038.md) · [R21-C](08-tasks/recovery/TASK-0103.md) |
| D04 模型售价 | 用 [1.4 倍样例](03-money-and-currency.md)发布输入 ¥20.16、输出 ¥100.80 的每百万 Token 售价，输入 10,000、输出 2,000 精确扣 403,200 微元。旧实验商品继续按原快照回放 | 缺桶拒售，客户端传入价格无效，不能把已发布人民币售价再乘 1.4，贡献不足转复核 | [R01-B](08-tasks/runtime/TASK-0002.md) · [R22-B](08-tasks/runtime/TASK-0107.md) · [R23-A](08-tasks/database/TASK-0111.md) · [R36-A](08-tasks/runtime/TASK-0176.md) |
| D05 成本与变价 | 每日以批准成本 100 为基准。升到 105、降到 95 都触发复核。涨价前检查提前 7 天的告知记录和适用条款 | 104.99 不触发 5% 复核。触发也不能自动改售价、余额或原任务授权快照 | [R21-B](08-tasks/runtime/TASK-0102.md) · [R36-A](08-tasks/runtime/TASK-0176.md) · [R37-A](08-tasks/recovery/TASK-0181.md) · [R38-D](08-tasks/runtime/TASK-0189.md) |
| D06 每任务限额 | 默认 ¥5，已扣 ¥2.80、冻结 ¥1.50，最多再占 ¥0.70。主动调至 ¥8 时复用原任务，校验旧授权版本后更新版本 | 再占 ¥0.700001 必须暂停。子调用、重启、重试不能重获 ¥5。定时任务无预算不派发 | [R16-A](08-tasks/database/TASK-0076.md) · [R20-A](08-tasks/integration/TASK-0096.md) · [R22-C](08-tasks/backend/TASK-0108.md) · [R26-A](08-tasks/database/TASK-0126.md) |
| D07 无用量与失败 | 同一调用内部重试交付只收一次。用户主动停止按可核实用量计费。缺证据满 15 分钟转人工，满 24 小时释放一次 | 确证故障无交付不扣该次费用。迟到证据不追扣，重启不延时，渠道退款冻结不参与该释放 | [R23-B](08-tasks/runtime/TASK-0112.md) · [R32-A](08-tasks/recovery/TASK-0156.md) · [R34-A](08-tasks/recovery/TASK-0166.md) · [R35-B](08-tasks/recovery/TASK-0172.md) |
| D08 会员与本金 | Standard ¥29 不发模型额度，Pro ¥69 只发一份 ¥50 当期权益。先用当期权益，再用限期赠额，再按授权用本金 | 同一服务期重复付款不多发，过期权益不转本金。未经授权不自动续扣，月末锚点不漂移 | [R41-C](08-tasks/backend/TASK-0203.md) · [R44-A](08-tasks/database/TASK-0216.md) · [R48-A](08-tasks/integration/TASK-0236.md) · [R48-B](08-tasks/integration/TASK-0237.md) |
| D09 电脑时长 | 两档按 10 标准机时试算。Small、Standard、Large、XLarge 消耗倍率为 0.5、1、2、4。后台运行计时，休眠不计 | 耗尽不扣模型本金。Pro 每小时 ¥2 使用 10 小时已超过 ¥19.49 的预算，缺成本证明不得发布 | [R41-D](08-tasks/backend/TASK-0204.md) · [R44-D](08-tasks/database/TASK-0219.md) · [R47-D](08-tasks/integration/TASK-0234.md) · [R48-D](08-tasks/integration/TASK-0239.md) |
| D10 试用与内测 | 同一所有者仅一次 7 天 BYOK。有效内测活动可限量发 ¥1–¥3 的限时模型额度 | 换组织或邀请码不延长试用，不送电脑、注册普赠或默认扣款。超活动上限拒绝 | [R42-A](08-tasks/database/TASK-0206.md) · [R45-B](08-tasks/database/TASK-0222.md) · [R47-B](08-tasks/integration/TASK-0232.md) |
| D11 支付与分发 | Web 和 Electron 均支持微信 Native 与支付宝电脑网站。同笔付款通知重复 100 次只入账一次，第二笔实付单独留证并处理退款 | 回跳、错商户或差一分均不能入账。旧客户端、未开通的代扣、年卡和移动支付入口不可售 | [R15-C](08-tasks/database/TASK-0073.md) · [R37-C](08-tasks/integration/TASK-0183.md) · [R39-C](08-tasks/integration/TASK-0193.md) · [R39-D](08-tasks/integration/TASK-0194.md) |
| D12 退款与冲正 | 原单剩 9,996,544 微元且申请退清时，渠道退 1,000 分，平台补差 3,456 微元。受理结果在 1 个工作日内反馈 | 部分退款不补差，重放不多退，不超过原实付。不退赠额，不动用其他订单本金。已使用会员及强退差额转人工 | [R19-E](08-tasks/backend/TASK-0095.md) · [R25-C](08-tasks/database/TASK-0123.md) · [R28-A](08-tasks/database/TASK-0136.md) · [R47-C](08-tasks/backend/TASK-0233.md) |

**验收金额分两套。** [原始 SDK 串联样本](experiments/payments.md)用旧 R3 报价回放，¥100 充值后预占 70,200 微元，普通请求实扣 37,440，含缓存请求实扣 31,824。各退 ¥12.34 后分别余 ¥87.622560 与 ¥87.628176。D04 新样例使用新的已发布价，¥100 扣 403,200 微元后余 ¥99.596800。输入数量与费率版本不同，两组断言不可替换。

## 预研矩阵

| 编号 | 观察结果 | 实施阶段仍需验证 |
|---|---|---|
| [01](experiments/gateway.md) 目录和价格 | VK A 见两项、B 一项，管理目录三项，四桶基础价可读 | 多节点、真实模型、分页、大目录、受管连接与私网 HTTPS |
| [02](experiments/gateway.md) 替代部署 JSON | 模型扩展属性可写、读回和重启保留；别名继承，撤销标志单独不足 | 保存角色、辅助模型、备份、下架、旧 Worker 不回落 |
| [03](experiments/gateway.md) 普通费用 | 日志可能是 0.004、0.010 或 0.009，缓存例 0.0034 | 真实供应商折扣、原币、账单和特殊计价模型 |
| [04](experiments/gateway.md) 流式 | 正常 SSE 有用量；缺用量可能只返回总数 0；断流 HTTP 200 仍报 EOF | 客户端取消、代理断连、跨分片工具和实际供应商协议 |
| [05](experiments/gateway.md) 重试 | 两次尝试合成一条日志；跨模型三次请求分成父失败和子成功 | 独立 Provider 跨厂商切换、失败已计费和多成功冲突 |
| [06](experiments/gateway.md) 关联与隔离 | 调用头回显，根和子可查，VK 元数据优先；缺 VK 401、无权 403，低预算第二笔 402、超频 429 | 真正生产调度入口的 callId、租约、组织撤权及密钥轮换 |
| [07](experiments/gateway.md) 调用中变价 | R1 快照重放 37,440 微元，新价 46,800 | 进程重启后原分录重放，客户端旧报价策略 |
| [08](experiments/money-ledger.md) 精度 | 10 万笔双算法校验，余数聚合偏差小于半微元 | 实现语言、溢出、冲正、长周期及并发余数测试 |
| [09](experiments/money-ledger.md) 并发 | 128 笔争用 10 元，成功 10，余额不足 118，结算重放一次生效 | 真实 Prisma、RLS、成员与 Goal 预算、批次及事务重试 |
| [10](experiments/payments.md) 重复支付 | 100 次相同已验付款只入账一次。双渠道同时实付只生成一份权益 | 两渠道商户通知、完整验签→入账→应答和真实订单恢复 |
| [11](experiments/money-ledger.md) 故障 | 未提交连接被终止后回滚，重放一次成功，再试为重复 | 应用重启、支付成功响应丢失、备份任务注册及外部查单 |
| [12](experiments/money-ledger.md) 续费 | 100 次同单一次生效。同周期第二订单隔离，下一期可生效。月末锚点试验 | 真实合同、自动签约、跨渠道切换和年付补发 |
| [13](experiments/money-ledger.md) 退款 | 100 次同一退款生效一次，超额拒绝；跨月释放不增加永久本金 | 在途冻结、已用赠额、退款通知乱序及真实渠道退款 |
| [14](experiments/gateway.md) 网关离线 | 关停时无目录，旧调用待核，重启后从持久日志按旧价重算 | 多副本、日志丢失、保留期和异步恢复任务 |
| [15](experiments/money-ledger.md) 流水回放 | 六个 CNY 账户审计、分录、批次可用和余额相符，旧 USD 样本单列 | 真实全量迁移链、审计检查点、并发修复、账号删除 |

## 必须通过的产品测试

| 场景 | 正向断言 | 反例或故障注入 |
|---|---|---|
| 计费启用 | 未开 Stripe 的国内部署仍可读取钱包和受控目录 | 撤掉目录权限、关收款或删除 JSON，不得进入免费模型路径 |
| 成员授权 | 从真实执行入口创建预占和回执，实际结算只发生一次 | 派发前移除成员或撤销租约，必须无新外部请求；已发生调用仍须依法核账 |
| 资金来源 | BYOK、平台自费和用户额度各有记录 | 同模型三种来源并存，撤掉个人凭证时不能偷换平台资金 |
| 金额一致 | 分与微元精确换算，预占、退款、批次与审计相符 | 负数、零、过精度、溢出、跨币种、错归属、旧快照、乱序重复 |
| 回调 | 合法订单先验签、正确应答、提交后发布通知 | 伪造金额、调错商户、公钥轮换、重复键、通知先于下单响应、验签正确但业务错误 |
| 对账 | 订单、渠道交易、批次和回执能互相追溯 | 日志延迟、仅父失败、回执晚到、退款先到、代理断网、备份任务重放 |
| 订阅 | 支付一次发一次；月卡、年卡、到期手动续费符合合同 | 月末、闰年、取消与扣款交叉、试用重复领取、降级超额、两端订阅重叠 |
| 发布兼容 | 新读者能理解旧行，旧版在切换前可运行，停开后仍能退款 | 旧二进制尝试写新钱包、旧管理员命令、跨币种审计修复全部阻止 |
| 用户可见 | Web、Electron、移动端用同一金额和权益；刷新恢复准确 | 失焦、换账号、断线重连、旧客户端、商店能力缺失，无客户端轮询 |
| 资源额度 | 电脑时长在同权益版本下不受汇率变化影响 | 语音、媒体和模型费用不能重复扣；第三方代付保持原币种 |

优先扩展现有 `packages/db/src/billing/model-credits.postgres.test.ts`、`model-credit-cap.postgres.test.ts`、`sandbox-allowance.postgres.test.ts`，`packages/adapters/src/model-credits/{offerings,routing}.test.ts`、`models/credits/model-credit-{observer,reconciler}.test.ts`、`model-credit-audit.postgres.test.ts` 及 `apps/api/src/billing/billing-{webhook.test,checkout.postgres.test}.ts`。避免只测试 schema 或镜像 mock 的传参。生产自动链路必须经注册入口创建订单、任务、批次和租约，移除必要授权或接线时应在业务断言失败。测试用离线模拟，真实渠道单独联调。

实施后使用仓库固定工具链，按影响跑数据库测试和相关 Vitest、`pnpm test:pi`、`pnpm checks`、`pnpm lint`、`pnpm check`，桌面和 Web E2E 留给 CI。此次仅文档，不将上述产品级检查标成已执行。

## 放行门槛

1. 每个渠道在其获准测试环境跑通下单、成功、取消、原单查证、重复通知、部分和全额退款、账单核对。无官方环境时，使用商户批准的小额验证计划，未授权不得执行。
2. 任何重复履约、跨组织扣款、混币求和、遗漏审计、撤权后新派发、没有证据的扣满或退零均阻止上线。
3. 在目标 Bifrost 镜像和实际配置重跑 01–07、14。未验证协议和降级路由不进入可售目录。按目标并发测延迟及目录访问负载，不能把本机微基准当容量承诺。
4. 留存脱敏试单号、原始响应摘要、数据库核对结果、故障恢复记录和回滚演练。手动会员可以独立验收，代扣、商店内购买和额外模型协议各自放行。


## 复审后增加的拒绝用例

| 复审范围 | 补测 | 重点卡 |
| --- | --- | --- |
| F01–F03 | 旧限额、旧部署、新手清单、推荐、激活和邮件不能污染人民币账。停新购不等于免费 | [X0281](08-tasks/extensions/X0281/TASK-0281.md)、[X0286](08-tasks/extensions/X0286/TASK-0286.md)、[X0293](08-tasks/extensions/X0293/TASK-0293.md)、[X0294](08-tasks/extensions/X0294/TASK-0294.md)、[X0298](08-tasks/extensions/X0298/TASK-0298.md)、[X0299](08-tasks/extensions/X0299/TASK-0299.md)、[X0303](08-tasks/extensions/X0303/TASK-0303.md) |
| F04–F05 | 组织与报价更替，已发出但回执丢失，仅查原执行 | [X0287](08-tasks/extensions/X0287/TASK-0287.md)、[X0302](08-tasks/extensions/X0302/TASK-0302.md)、[X0307](08-tasks/extensions/X0307/TASK-0307.md)、[X0317](08-tasks/extensions/X0317/TASK-0317.md)、[X0332](08-tasks/extensions/X0332/TASK-0332.md) |
| F06–F08、F13 | 两类冻结共存、同订单双实收、受控回跳、超窗与优惠退款 | [X0301](08-tasks/extensions/X0301/TASK-0301.md)、[X0313](08-tasks/extensions/X0313/TASK-0313.md)、[X0316](08-tasks/extensions/X0316/TASK-0316.md)、[X0319](08-tasks/extensions/X0319/TASK-0319.md)、[X0320](08-tasks/extensions/X0320/TASK-0320.md)、[X0326](08-tasks/extensions/X0326/TASK-0326.md) |
| F09–F12 | 真实宿主、旧库升级、未清资金删除保护、版本停售与原单恢复 | [X0289](08-tasks/extensions/X0289/TASK-0289.md)、[X0314](08-tasks/extensions/X0314/TASK-0314.md)、[X0323](08-tasks/extensions/X0323/TASK-0323.md)、[X0324](08-tasks/extensions/X0324/TASK-0324.md)、[X0327](08-tasks/extensions/X0327/TASK-0327.md)、[X0333](08-tasks/extensions/X0333/TASK-0333.md)、[X0334](08-tasks/extensions/X0334/TASK-0334.md) |
| F14–F16 | 会员月界与赠额到期分离、电脑保留、显式本金同意 | [X0339](08-tasks/extensions/X0339/TASK-0339.md)、[X0341](08-tasks/extensions/X0341/TASK-0341.md)、[X0342](08-tasks/extensions/X0342/TASK-0342.md)、[X0343](08-tasks/extensions/X0343/TASK-0343.md)、[X0344](08-tasks/extensions/X0344/TASK-0344.md)、[X0345](08-tasks/extensions/X0345/TASK-0345.md) |
| F17–F18 | 选中渠道独立接管、真实路由与流水分页、网页回读 | [X0315](08-tasks/extensions/X0315/TASK-0315.md)、[X0330](08-tasks/extensions/X0330/TASK-0330.md)、[X0335](08-tasks/extensions/X0335/TASK-0335.md)、[X0346](08-tasks/extensions/X0346/TASK-0346.md)、[X0347](08-tasks/extensions/X0347/TASK-0347.md)、[X0348](08-tasks/extensions/X0348/TASK-0348.md)、[X0349](08-tasks/extensions/X0349/TASK-0349.md)、[X0350](08-tasks/extensions/X0350/TASK-0350.md) |
