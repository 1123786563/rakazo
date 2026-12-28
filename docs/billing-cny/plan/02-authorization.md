# 订单与资金授权 · R11–R20

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付边界**　在隔离环境看见一个原单号、一笔本金和一个有预算的模型预占。网关密钥不可作为会员或组织授权。

本页保留原卡定位并插入增补组，实际为第 14 至 26 批，共 65 张。点击任务名称打开修改范围、步骤、数据、命令、验收与交接。`S` 组的五张也必须按前置执行。

[R11](#r11) · [R12](#r12) · [S04](#s04) · [R13](#r13) · [R14](#r14) · [R15](#r15) · [R16](#r16) · [S05](#s05) · [R17](#r17) · [R18](#r18) · [R19](#r19) · [S06](#s06) · [R20](#r20)

## R11

**第 14 批 · 报价快照、支付适配和订单通知** · M1 按量付费 · 每人至多 120 分钟

### R11-A

**[TASK-0051 扩展分录及批次的币种或来源引用，保存报价快照、派发阶段和首次待核时间](../08-tasks/database/TASK-0051.md)** · A11 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A10](../08-tasks/database/TASK-0046.md)
- 交付　历史美元无快照仍能读取，新回执不覆盖原售价和币种。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D04 / D07](../14-product-decisions.md)

### R11-B

**[TASK-0052 从现有数据库访问层读取组织的当前绑定，按组织和代次隔离](../08-tasks/runtime/TASK-0052.md)** · B11 · 115 分钟 · 人民币按量 · 复核 D

- 前置　[B07](../08-tasks/runtime/TASK-0032.md)、[X0292](../08-tasks/extensions/X0292/TASK-0292.md)、[A10](../08-tasks/database/TASK-0046.md)、[B10](../08-tasks/runtime/TASK-0047.md)
- 交付　同一地址分别读回 v1 与 v2，不能共享凭证缓存。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 实库 · [D01](../14-product-decisions.md)

### R11-C

**[TASK-0053 把单个 Web 渠道扩展为有能力声明的注册表，保留商店路径](../08-tasks/backend/TASK-0053.md)** · C11 · 110 分钟 · 人民币按量 · 复核 E

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[C10](../08-tasks/backend/TASK-0048.md)
- 交付　仅微信也能建立国内服务，不要求 Stripe 客户号。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 离线 · [D11](../14-product-decisions.md)

### R11-D

**[TASK-0054 构造 Native 下单并将 code_url 变成二维码动作](../08-tasks/backend/TASK-0054.md)** · D11 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D08](../08-tasks/backend/TASK-0039.md)、[C09](../08-tasks/backend/TASK-0043.md)
- 交付　金额与原订单一致，二维码动作只关联 W1。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R11-E

**[TASK-0055 在已提交的模拟订单上验证变更信号的授权范围，生产接线留到 R34-C](../08-tasks/database/TASK-0055.md)** · E11 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E04](../08-tasks/backend/TASK-0020.md)、[E10](../08-tasks/frontend/TASK-0050.md)
- 交付　只通知仍有权的订阅者，载荷无金额或支付身份。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 实库 · [D01 / D11](../14-product-decisions.md)

## R12

**第 15 批 · 客户用量列、组织绑定和旧客户端** · M1 按量付费 · 每人至多 120 分钟

### R12-A

**[TASK-0056 为 UsageRecord 补客户实扣微元、收费币种和成本完整性，兼容空值](../08-tasks/database/TASK-0056.md)** · A12 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A11](../08-tasks/database/TASK-0051.md)
- 交付　同时保留实扣 37440 和原始美元成本，财务差额不双计。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D04](../14-product-decisions.md)

### R12-B

**[TASK-0057 在数据库实现按代次切换 VK 绑定，保留旧引用用于补查](../08-tasks/runtime/TASK-0057.md)** · B12 · 115 分钟 · 人民币按量 · 复核 D

- 前置　[A10](../08-tasks/database/TASK-0046.md)、[B11](../08-tasks/runtime/TASK-0052.md)
- 交付　唯一活动引用切到第 4 代，旧调用可按第 3 代查证。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 实库 · [D01](../14-product-decisions.md)

### R12-C

**[TASK-0058 预算写入时验证所有者并更新成员授权状态与版本](../08-tasks/database/TASK-0058.md)** · C12 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[A03](../08-tasks/database/TASK-0011.md)、[C03](../08-tasks/backend/TASK-0013.md)
- 交付　500 分预算写入后新版本为 3，成员获得明确限额。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D01](../14-product-decisions.md)

### R12-D

**[TASK-0059 处理二维码有效期和支付未确定的异常结果](../08-tasks/backend/TASK-0059.md)** · D12 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D11](../08-tasks/backend/TASK-0054.md)
- 交付　剩余一秒可展示有效动作，到期需查证，不自动发第二单。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R12-E

**[TASK-0060 用服务器的金额与周期替换人民币展示中的固定 USD 月价格式](../08-tasks/frontend/TASK-0060.md)** · E12 · 105 分钟 · 人民币按量 · 复核 B

- 前置　[E01](../08-tasks/frontend/TASK-0005.md)、[E08](../08-tasks/frontend/TASK-0040.md)、[E10](../08-tasks/frontend/TASK-0050.md)
- 交付　同一商品在两语言下仍为 29 元每月。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 单元 · [D03](../14-product-decisions.md)

## S04

**第 16 批 · 增补，安排在 R12 之后** · M1 按量付费 · 每人至多 120 分钟

### S04-A

**[TASK-0296 阻止旧同步覆盖人民币订单](../08-tasks/extensions/X0296/TASK-0296.md)** · X0296 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0291](../08-tasks/extensions/X0291/TASK-0291.md)、[A12](../08-tasks/database/TASK-0056.md)
- 交付　旧渠道给出的 5000 分不能替换国内本金或覆盖退款。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 实库 · [D01 / D03 / D07](../14-product-decisions.md)

### S04-B

**[TASK-0297 交付轮换后历史绑定的只读查询](../08-tasks/extensions/X0297/TASK-0297.md)** · X0297 · 115 分钟 · 人民币按量 · 复核 D

- 前置　[C08](../08-tasks/database/TASK-0038.md)、[A10](../08-tasks/database/TASK-0046.md)、[B12](../08-tasks/runtime/TASK-0057.md)
- 交付　第 2 代仅能追原执行，第 3 代才能发出新调用。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 实库 · [D01 / D04](../14-product-decisions.md)

### S04-C

**[TASK-0298 隔离生命周期邮件中的旧发放行为](../08-tasks/extensions/X0298/TASK-0298.md)** · X0298 · 110 分钟 · 人民币按量 · 复核 E

- 前置　[X0293](../08-tasks/extensions/X0293/TASK-0293.md)、[X0294](../08-tasks/extensions/X0294/TASK-0294.md)
- 交付　没有有效期就不触发旧会员提醒，国内试用不附加钱包写入。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 离线 · [D02 / D08 / D10](../14-product-decisions.md)

### S04-D

**[TASK-0299 隔离旧 BYOK 激活赠额](../08-tasks/extensions/X0299/TASK-0299.md)** · X0299 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[X0293](../08-tasks/extensions/X0293/TASK-0293.md)、[X0294](../08-tasks/extensions/X0294/TASK-0294.md)
- 交付　国内试用最多 7 天，原激活流程未再发放赠额或拉长资格。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D02 / D08 / D10](../14-product-decisions.md)

### S04-E

**[TASK-0300 在角色选项中区分自带与组织出资](../08-tasks/extensions/X0300/TASK-0300.md)** · X0300 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[X0285](../08-tasks/extensions/X0285/TASK-0285.md)、[B10](../08-tasks/runtime/TASK-0047.md)、[E12](../08-tasks/frontend/TASK-0060.md)
- 交付　个人与组织两个选项可辨，平台项展示 20.16 与 100.80 的计量口径。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · Web · [D01 / D02 / D04](../14-product-decisions.md)

## R13

**第 17 批 · 任务授权上限、商品绑定、回调接收** · M1 按量付费 · 每人至多 120 分钟

### R13-A

**[TASK-0061 保存根任务的授权上限、版本、暂停状态和分录索引](../08-tasks/database/TASK-0061.md)** · A13 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A11](../08-tasks/database/TASK-0051.md)、[A12](../08-tasks/database/TASK-0056.md)
- 交付　一个组织同根只建一条，其他任务不共享该额度。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 迁移 · [D06](../14-product-decisions.md)

### R13-B

**[TASK-0062 保存模型角色时同时固定 SKU、限定模型和资金来源](../08-tasks/runtime/TASK-0062.md)** · B13 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0285](../08-tasks/extensions/X0285/TASK-0285.md)、[B11](../08-tasks/runtime/TASK-0052.md)、[B12](../08-tasks/runtime/TASK-0057.md)、[X0297](../08-tasks/extensions/X0297/TASK-0297.md)
- 交付　重读同一出资类型及限定模型，个人连接不会与组织选项混同。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D02](../14-product-decisions.md)

### R13-C

**[TASK-0063 增加按已注册渠道分发的通知入口，先限制请求体并保留原字节](../08-tasks/backend/TASK-0063.md)** · C13 · 110 分钟 · 人民币按量 · 复核 E

- 前置　[A09](../08-tasks/database/TASK-0041.md)、[C11](../08-tasks/backend/TASK-0053.md)
- 交付　路由只交给登记的微信解析器，原始字节保持一致。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 离线 · [D11](../14-product-decisions.md)

### R13-D

**[TASK-0064 用订单快照生成电脑网站支付动作，签名表单仅供受控页](../08-tasks/backend/TASK-0064.md)** · D13 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[C09](../08-tasks/backend/TASK-0043.md)、[D10](../08-tasks/backend/TASK-0049.md)
- 交付　发往签约接口的金额为 50.00 元，业务层仅获得受控跳转动作。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R13-E

**[TASK-0065 订阅订单变化并重读，在已有通知封装上用离线样本验证恢复](../08-tasks/frontend/TASK-0065.md)** · E13 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E04](../08-tasks/backend/TASK-0020.md)、[E10](../08-tasks/frontend/TASK-0050.md)、[E11](../08-tasks/database/TASK-0055.md)
- 交付　顺序乱时停在第 6 版，重连再读第 7 版。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D11](../14-product-decisions.md)

## R14

**第 18 批 · 充值到账原语与模型访问控制** · M1 按量付费 · 每人至多 120 分钟

### R14-A

**[TASK-0066 提供交易内的 CNY 本金正分录和永久批次写入入口](../08-tasks/database/TASK-0066.md)** · A14 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A01](../08-tasks/backend/TASK-0001.md)、[B03](../08-tasks/backend/TASK-0012.md)、[X0291](../08-tasks/extensions/X0291/TASK-0291.md)、[A11](../08-tasks/database/TASK-0051.md)、[X0296](../08-tasks/extensions/X0296/TASK-0296.md)
- 交付　原交易产生 100000000 微元正分录和等额永久批次，来源唯一。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 实库 · [D03](../14-product-decisions.md)

### R14-B

**[TASK-0067 替换受管选模的一处全局目录读取，按组织范围传不可变视图](../08-tasks/runtime/TASK-0067.md)** · B14 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B13](../08-tasks/runtime/TASK-0062.md)
- 交付　使用组织视图中 a 的价格和绑定，不读取全局默认。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D02 / D04](../14-product-decisions.md)

### R14-C

**[TASK-0068 保存最少已校验通知字段、通知键和摘要，按商户去重](../08-tasks/database/TASK-0068.md)** · C14 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C08](../08-tasks/database/TASK-0038.md)、[A09](../08-tasks/database/TASK-0041.md)、[X0297](../08-tasks/extensions/X0297/TASK-0297.md)、[C13](../08-tasks/backend/TASK-0063.md)
- 交付　重复同内容保持一条并返回原处理阶段，已入箱不代表已入账。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D11](../14-product-decisions.md)

### R14-D

**[TASK-0069 按固定商户单号查 Native 结果，归一成功和未决](../08-tasks/backend/TASK-0069.md)** · D14 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D11](../08-tasks/backend/TASK-0054.md)
- 交付　商户单号、商户、币种、金额和终态一致时返回 T1。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R14-E

**[TASK-0070 让充值选项提交同一个购买意图，复用结账动作和结果页](../08-tasks/frontend/TASK-0070.md)** · E14 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E05](../08-tasks/frontend/TASK-0025.md)、[C10](../08-tasks/backend/TASK-0048.md)、[E13](../08-tasks/frontend/TASK-0065.md)
- 交付　两次点按和重发使用同一个 I，只收到一个可续订单。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D03 / D11](../14-product-decisions.md)

## R15

**第 19 批 · 成员预算、任务开关和双渠道付款事实** · M1 按量付费 · 每人至多 120 分钟

### R15-A

**[TASK-0071 明确单人所有者与未授权新成员的预算判断，按币种汇总](../08-tasks/database/TASK-0071.md)** · A15 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A03](../08-tasks/database/TASK-0011.md)、[C12](../08-tasks/database/TASK-0058.md)、[A13](../08-tasks/database/TASK-0061.md)
- 交付　正好达到 5 元可通过，单人所有者按既定规则判断。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D01](../14-product-decisions.md)

### R15-B

**[TASK-0072 区分网关模式、明确停用和旧部署模式，移除隐式模型回退](../08-tasks/runtime/TASK-0072.md)** · B15 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B14](../08-tasks/runtime/TASK-0067.md)
- 交付　原部署明确选择旧模式时保留现有行为，受管空目录停发。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D02](../14-product-decisions.md)

### R15-C

**[TASK-0073 按商户流水记录付款，在订单锁内选出唯一获胜交易，保留第二笔事实](../08-tasks/database/TASK-0073.md)** · C15 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[D01](../08-tasks/backend/TASK-0004.md)、[A08](../08-tasks/database/TASK-0036.md)、[C14](../08-tasks/database/TASK-0068.md)
- 交付　两笔事实都保存，首先核验成功的 T2 履约，T1 待退。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D11](../14-product-decisions.md)

### R15-D

**[TASK-0074 按原商户单号执行支付宝查单和状态转换](../08-tasks/backend/TASK-0074.md)** · D15 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D13](../08-tasks/backend/TASK-0064.md)
- 交付　成功查询保留原交易号和 5000 分，支付终态单独核对。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R15-E

**[TASK-0075 处理 Electron 外部结账返回及原账号补读](../08-tasks/frontend/TASK-0075.md)** · E15 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E09](../08-tasks/frontend/TASK-0045.md)、[E14](../08-tasks/frontend/TASK-0070.md)
- 交付　原桌面会话恢复时从服务端重读，外部浏览器不获得原组织读取权。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D02 / D11](../14-product-decisions.md)

## R16

**第 20 批 · 任务可用额、注册入口与渠道关单** · M1 按量付费 · 每人至多 120 分钟

### R16-A

**[TASK-0076 锁根授权行，按调用去重汇总已扣和预占，返回本次可用额](../08-tasks/database/TASK-0076.md)** · A16 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A13](../08-tasks/database/TASK-0061.md)、[A15](../08-tasks/database/TASK-0071.md)、[C15](../08-tasks/database/TASK-0073.md)
- 交付　已结加有效冻结后只剩 700000 微元，恰好占满可通过。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R16-B

**[TASK-0077 向 API 和执行端共用的配置读取函数传入已授权目录，校验默认项](../08-tasks/runtime/TASK-0077.md)** · B16 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B11](../08-tasks/runtime/TASK-0052.md)、[X0297](../08-tasks/extensions/X0297/TASK-0297.md)、[B15](../08-tasks/runtime/TASK-0072.md)
- 交付　API 初始化与执行所见限定 SKU 一致，过期目录不能出新价。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D02 / D04](../14-product-decisions.md)

### R16-C

**[TASK-0078 在同一事务组合付款核实、唯一获胜、充值发放和余额投影](../08-tasks/backend/TASK-0078.md)** · C16 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C08](../08-tasks/database/TASK-0038.md)、[X0296](../08-tasks/extensions/X0296/TASK-0296.md)、[A14](../08-tasks/database/TASK-0066.md)、[C14](../08-tasks/database/TASK-0068.md)、[C15](../08-tasks/database/TASK-0073.md)
- 交付　100 次重复送达只产生一条获胜交易、一次本金和一个永久批次。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03 / D11](../14-product-decisions.md)

### R16-D

**[TASK-0079 增加超时先查再关，复用尝试单号](../08-tasks/backend/TASK-0079.md)** · D16 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D14](../08-tasks/backend/TASK-0069.md)
- 交付　原商户号查证未支付后可关，只有确证才解除占位。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R16-E

**[TASK-0080 为移动端构建服务端权益与允许购买动作的显示模型](../08-tasks/frontend/TASK-0080.md)** · E16 · 105 分钟 · 人民币按量 · 复核 B

- 前置　[E13](../08-tasks/frontend/TASK-0065.md)
- 交付　无购买能力的分发端仍能看到已核权益。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 单元 · [D01 / D02](../14-product-decisions.md)

## S05

**第 21 批 · 增补，安排在 R16 之后** · M1 按量付费 · 每人至多 120 分钟

### S05-A

**[TASK-0301 分离退款冻结与调用预占](../08-tasks/extensions/X0301/TASK-0301.md)** · X0301 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A09](../08-tasks/database/TASK-0041.md)、[A13](../08-tasks/database/TASK-0061.md)
- 交付　9996544 微元受限，3456 微元单列补差，确认前客户消费增量仍为零。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 迁移 · [D03 / D12](../14-product-decisions.md)

### S05-B

**[TASK-0302 在保存模型角色时复查组织与报价](../08-tasks/extensions/X0302/TASK-0302.md)** · X0302 · 115 分钟 · 人民币按量 · 复核 D

- 前置　[X0285](../08-tasks/extensions/X0285/TASK-0285.md)、[B13](../08-tasks/runtime/TASK-0062.md)、[B14](../08-tasks/runtime/TASK-0067.md)
- 交付　R3 当前有效时保存限定 SKU 和组织出资，旧版本提交不覆盖有效值。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 实库 · [D01 / D02 / D04](../14-product-decisions.md)

### S05-C

**[TASK-0303 关闭国内旧充值、月充与调额写入口](../08-tasks/extensions/X0303/TASK-0303.md)** · X0303 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[C06](../08-tasks/backend/TASK-0028.md)、[C11](../08-tasks/backend/TASK-0053.md)、[X0296](../08-tasks/extensions/X0296/TASK-0296.md)
- 交付　国内请求中的 5000 旧分值不产生订单、自动充值或其他渠道请求。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D02 / D03 / D11](../14-product-decisions.md)

### S05-D

**[TASK-0304 声明 API 内的支付恢复任务表与处理器签名](../08-tasks/extensions/X0304/TASK-0304.md)** · X0304 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[C11](../08-tasks/backend/TASK-0053.md)
- 交付　停止新购时 order.lookup 仍有接收者，未授权的操作不能分派。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 离线 · [D11 / D12](../14-product-decisions.md)

### S05-E

**[TASK-0305 移动端识别同名模型的付款来源](../08-tasks/extensions/X0305/TASK-0305.md)** · X0305 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[X0285](../08-tasks/extensions/X0285/TASK-0285.md)、[B13](../08-tasks/runtime/TASK-0062.md)、[E16](../08-tasks/frontend/TASK-0080.md)
- 交付　两个出资选项可以区分。当前分发端不出现额外购买动作。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 移动 · [D02 / D04 / D11](../14-product-decisions.md)

## R17

**第 22 批 · 账户保护、网关请求身份和真实回调路径** · M1 按量付费 · 每人至多 120 分钟

### R17-A

**[TASK-0081 给用户累计上限与审计聚合加币种范围，并保留跨组织约束](../08-tasks/database/TASK-0081.md)** · A17 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0281](../08-tasks/extensions/X0281/TASK-0281.md)、[A16](../08-tasks/database/TASK-0076.md)
- 交付　跨两组织累计后人民币可用 500000 微元，旧美元不合计。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D01 / D06](../14-product-decisions.md)

### R17-B

**[TASK-0082 由服务端从已持久化的调用标识构造请求头，捕获网关和上游 ID](../08-tasks/runtime/TASK-0082.md)** · B17 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0282](../08-tasks/extensions/X0282/TASK-0282.md)、[B16](../08-tasks/runtime/TASK-0077.md)
- 交付　发出的关联号是 g1，回执分列 g1 与 p1。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D06 / D07](../14-product-decisions.md)

### R17-C

**[TASK-0083 接通两个已验签解析器、订单核对和统一付款入口](../08-tasks/backend/TASK-0083.md)** · C17 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[D08](../08-tasks/backend/TASK-0039.md)、[A09](../08-tasks/database/TASK-0041.md)、[D10](../08-tasks/backend/TASK-0049.md)、[C13](../08-tasks/backend/TASK-0063.md)、[C14](../08-tasks/database/TASK-0068.md)、[C15](../08-tasks/database/TASK-0073.md)、[C16](../08-tasks/backend/TASK-0078.md)
- 交付　两种离线合法通知均在业务提交后按本渠道协议成功应答。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D11](../14-product-decisions.md)

### R17-D

**[TASK-0084 按同一尝试执行支付宝关单及迟到成功处理](../08-tasks/backend/TASK-0084.md)** · D17 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D15](../08-tasks/backend/TASK-0074.md)
- 交付　确认关闭后终止该尝试，原号保留用于后续查证。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R17-E

**[TASK-0085 用共享格式展示 CNY 余额和权益到期，按后端能力隐藏购买](../08-tasks/frontend/TASK-0085.md)** · E17 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E16](../08-tasks/frontend/TASK-0080.md)
- 交付　回前台显示 12.34 元，未获准购买时保留查看能力。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 移动 · [D02 / D11](../14-product-decisions.md)

## R18

**第 23 批 · 任务归属、通知凭据与支付恢复接口** · M1 按量付费 · 每人至多 120 分钟

### R18-A

**[TASK-0086 用已授权业务动作登记根任务，保存初始上限和版本](../08-tasks/database/TASK-0086.md)** · A18 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A13](../08-tasks/database/TASK-0061.md)、[A16](../08-tasks/database/TASK-0076.md)
- 交付　无显式金额使用 5000000 微元，同一动作重放不再创建。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R18-B

**[TASK-0087 为根执行与子执行传递已有授权引用，不从模型输入推导](../08-tasks/runtime/TASK-0087.md)** · B18 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[A13](../08-tasks/database/TASK-0061.md)、[B17](../08-tasks/runtime/TASK-0082.md)
- 交付　子轮读取同一根预算，剩余仍共享，未额外分配上限。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 离线 · [D06](../14-product-decisions.md)

### R18-C

**[TASK-0088 定义尝试恢复键和租约所有权检查，接入现有任务注册点](../08-tasks/recovery/TASK-0088.md)** · C18 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C09](../08-tasks/backend/TASK-0043.md)、[X0304](../08-tasks/extensions/X0304/TASK-0304.md)、[C17](../08-tasks/backend/TASK-0083.md)
- 交付　业务事务内只留一个当前恢复键，过期租约不能写订单。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D11](../14-product-decisions.md)

### R18-D

**[TASK-0089 校验两种支付渠道的商户配置和可用动作，允许按渠道单独关新购](../08-tasks/backend/TASK-0089.md)** · D18 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D16](../08-tasks/backend/TASK-0079.md)、[D17](../08-tasks/backend/TASK-0084.md)
- 交付　只启用支付宝时不要求微信或 Stripe，未配置则返回空集。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 离线 · [D11](../14-product-decisions.md)

### R18-E

**[TASK-0090 在保存团队预算时复核角色、组织和授权版本，提交后发变化信号](../08-tasks/backend/TASK-0090.md)** · E18 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E11](../08-tasks/database/TASK-0055.md)、[C12](../08-tasks/database/TASK-0058.md)
- 交付　只有所有者能显式改为零预算，提交后可重读状态。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D01](../14-product-decisions.md)

## R19

**第 24 批 · 锁定任务与钱包、渠道注册和退款金额** · M1 按量付费 · 每人至多 120 分钟

### R19-A

**[TASK-0091 接入 CNY 预占事务，按任务、钱包、个人上限锁序核对额度和报价](../08-tasks/database/TASK-0091.md)** · A19 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0291](../08-tasks/extensions/X0291/TASK-0291.md)、[A11](../08-tasks/database/TASK-0051.md)、[A12](../08-tasks/database/TASK-0056.md)、[A14](../08-tasks/database/TASK-0066.md)、[A16](../08-tasks/database/TASK-0076.md)、[A17](../08-tasks/database/TASK-0081.md)、[A18](../08-tasks/database/TASK-0086.md)
- 交付　扣用 70200 后可用 99929800 微元，同键同快照返回原凭据。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R19-B

**[TASK-0092 归一非流式输入、输出和缓存读写，标记未知用量](../08-tasks/runtime/TASK-0092.md)** · B19 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B01](../08-tasks/runtime/TASK-0002.md)、[B17](../08-tasks/runtime/TASK-0082.md)
- 交付　得到 600 普通输入、200 输出、400 缓存读、0 写。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 单元 · [D04 / D07](../14-product-decisions.md)

### R19-C

**[TASK-0093 将渠道注册接口接到 API 装配及回调挂载，使用上一轮已固定的注册接口和测试渠道](../08-tasks/backend/TASK-0093.md)** · C19 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[C11](../08-tasks/backend/TASK-0053.md)、[X0303](../08-tasks/extensions/X0303/TASK-0303.md)、[X0304](../08-tasks/extensions/X0304/TASK-0304.md)、[C17](../08-tasks/backend/TASK-0083.md)、[C18](../08-tasks/recovery/TASK-0088.md)、[D18](../08-tasks/backend/TASK-0089.md)
- 交付　无 Stripe 仍能接收获准原单的通知，已有计费保持强制。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D11](../14-product-decisions.md)

### R19-D

**[TASK-0094 挂接上一轮批准的两渠道动作，保持未配置渠道关闭](../08-tasks/backend/TASK-0094.md)** · D19 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D12](../08-tasks/backend/TASK-0059.md)、[D16](../08-tasks/backend/TASK-0079.md)、[D17](../08-tasks/backend/TASK-0084.md)、[D18](../08-tasks/backend/TASK-0089.md)
- 交付　仅提供获准的四项能力，其他渠道不出现。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 离线 · [D11](../14-product-decisions.md)

### R19-E

**[TASK-0095 按订单剩余本金计算可退整分及最后退清的微元补差](../08-tasks/backend/TASK-0095.md)** · E19 · 105 分钟 · 人民币按量 · 复核 B

- 前置　[A01](../08-tasks/backend/TASK-0001.md)、[C05](../08-tasks/backend/TASK-0023.md)
- 交付　退清 1000 分，钱包冲减 9996544，平台负担 3456 微元。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 单元 · [D12](../14-product-decisions.md)

## S06

**第 25 批 · 增补，安排在 R19 之后** · M1 按量付费 · 每人至多 120 分钟

### S06-A

**[TASK-0306 把恢复宿主接到 API 启动与停机](../08-tasks/extensions/X0306/TASK-0306.md)** · X0306 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[X0304](../08-tasks/extensions/X0304/TASK-0304.md)、[C18](../08-tasks/recovery/TASK-0088.md)、[C19](../08-tasks/backend/TASK-0093.md)、[D19](../08-tasks/backend/TASK-0094.md)
- 交付　API 在不依赖 Stripe 的条件下识别两家原单查证，停机后不再领取后续任务。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D01 / D11 / D12](../14-product-decisions.md)

### S06-B

**[TASK-0307 从真实传输层关联网关请求](../08-tasks/extensions/X0307/TASK-0307.md)** · X0307 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0282](../08-tasks/extensions/X0282/TASK-0282.md)、[B17](../08-tasks/runtime/TASK-0082.md)、[B18](../08-tasks/runtime/TASK-0087.md)
- 交付　c1、g1、mock-r1 与 p1 能对应同一次调用，四类标识没有互相覆盖。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D04 / D06 / D07](../14-product-decisions.md)

### S06-C

**[TASK-0308 把换渠道与超时重试归入同一购买意图](../08-tasks/extensions/X0308/TASK-0308.md)** · X0308 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C09](../08-tasks/backend/TASK-0043.md)、[C15](../08-tasks/database/TASK-0073.md)、[C16](../08-tasks/backend/TASK-0078.md)、[C18](../08-tasks/recovery/TASK-0088.md)
- 交付　切换后仍只占 100 元，当日合计 500 元，旧尝试继续可查。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D01 / D03 / D11](../14-product-decisions.md)

### S06-D

**[TASK-0309 核对微信主动响应与原请求归属](../08-tasks/extensions/X0309/TASK-0309.md)** · X0309 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D06](../08-tasks/backend/TASK-0029.md)、[D12](../08-tasks/backend/TASK-0059.md)、[D14](../08-tasks/backend/TASK-0069.md)、[D16](../08-tasks/backend/TASK-0079.md)、[D19](../08-tasks/backend/TASK-0094.md)
- 交付　原请求 g1 可追到 M 与 O。只有已核实原订单的金额及实付终态才可交给履约。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11 / D12](../14-product-decisions.md)

### S06-E

**[TASK-0310 约束支付宝主动查询的响应归属](../08-tasks/extensions/X0310/TASK-0310.md)** · X0310 · 110 分钟 · 人民币按量 · 复核 B

- 前置　[D07](../08-tasks/backend/TASK-0034.md)、[D13](../08-tasks/backend/TASK-0064.md)、[D15](../08-tasks/backend/TASK-0074.md)、[D17](../08-tasks/backend/TASK-0084.md)、[D19](../08-tasks/backend/TASK-0094.md)
- 交付　100.00 元对应 10000 分，成功码和可核实的交易成功状态共同进入付款核对。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11 / D12](../14-product-decisions.md)

## R20

**第 26 批 · 并发、安全上界和立即下单** · M1 按量付费 · 每人至多 120 分钟

### R20-A

**[TASK-0096 用现有入口并发预占，分别制造钱包和任务上限竞争](../08-tasks/integration/TASK-0096.md)** · A20 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A19](../08-tasks/database/TASK-0091.md)
- 交付　只受钱包限制时成功 10、拒绝 118，钱包为零。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R20-B

**[TASK-0097 在预占前按实际协议上界取最高适用单价，向上取整](../08-tasks/runtime/TASK-0097.md)** · B20 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B03](../08-tasks/backend/TASK-0012.md)、[X0282](../08-tasks/extensions/X0282/TASK-0282.md)、[B19](../08-tasks/runtime/TASK-0092.md)
- 交付　取最高输入桶 23.40 与输出 93.60，预占 70200 微元。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 单元 · [D04 / D06](../14-product-decisions.md)

### R20-C

**[TASK-0098 用已注册的尝试恢复键与订单一并提交，再立即发起下单并清理成功备份](../08-tasks/backend/TASK-0098.md)** · C20 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C09](../08-tasks/backend/TASK-0043.md)、[C18](../08-tasks/recovery/TASK-0088.md)、[D18](../08-tasks/backend/TASK-0089.md)、[C19](../08-tasks/backend/TASK-0093.md)、[D19](../08-tasks/backend/TASK-0094.md)、[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0308](../08-tasks/extensions/X0308/TASK-0308.md)、[X0309](../08-tasks/extensions/X0309/TASK-0309.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)
- 交付　业务提交后仅发起一次。受理后结束派发备份，保留未决交易查证，直到已付或确证已关。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03 / D11](../14-product-decisions.md)

### R20-D

**[TASK-0099 将获批退款转换为微信原单退款请求，复用退款号](../08-tasks/backend/TASK-0099.md)** · D20 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D19](../08-tasks/backend/TASK-0094.md)、[E19](../08-tasks/backend/TASK-0095.md)、[X0309](../08-tasks/extensions/X0309/TASK-0309.md)
- 交付　部分退款使用原总额 10000 分和本次 1234 分，查询使用相同退款号。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D12](../14-product-decisions.md)

### R20-E

**[TASK-0100 补充任务预算查询与显式调额契约，支持首次设置和暂停后提额](../08-tasks/backend/TASK-0100.md)** · E20 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E04](../08-tasks/backend/TASK-0020.md)、[X0290](../08-tasks/extensions/X0290/TASK-0290.md)、[C10](../08-tasks/backend/TASK-0048.md)、[A16](../08-tasks/database/TASK-0076.md)
- 交付　读取和写入内容分开，提额请求只含目标、版本与明确选择。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 契约 · [D06](../14-product-decisions.md)

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
