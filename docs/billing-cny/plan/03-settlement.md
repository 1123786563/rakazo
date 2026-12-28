# 模型实扣与退款 · R21–R30

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付边界**　对原价、跨期释放和退款重放做定向验证。原支付与唯一获胜交易保持可追溯，模型预占和退款冻结不得混用。

本页保留原卡定位并插入增补组，实际为第 27 至 38 批，共 60 张。点击任务名称打开修改范围、步骤、数据、命令、验收与交接。`S` 组的五张也必须按前置执行。

[R21](#r21) · [R22](#r22) · [R23](#r23) · [S07](#s07) · [R24](#r24) · [R25](#r25) · [R26](#r26) · [R27](#r27) · [S08](#s08) · [R28](#r28) · [R29](#r29) · [R30](#r30)

## R21

**第 27 批 · 钱包重入、备用路线和账单范围** · M1 按量付费 · 每人至多 120 分钟

### R21-A

**[TASK-0101 给账单导入和异常核查补唯一键，给支付和退款事实补商户及组织作用域限制](../08-tasks/database/TASK-0101.md)** · A21 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A09](../08-tasks/database/TASK-0041.md)、[A13](../08-tasks/database/TASK-0061.md)、[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[A20](../08-tasks/integration/TASK-0096.md)
- 交付　两种原因形成两项待办，第三次重放不新增。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 迁移 · [D01 / D12](../14-product-decisions.md)

### R21-B

**[TASK-0102 对新发布的报价和已授权版本做兼容判定](../08-tasks/runtime/TASK-0102.md)** · B21 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[X0287](../08-tasks/extensions/X0287/TASK-0287.md)、[B08](../08-tasks/runtime/TASK-0037.md)、[B16](../08-tasks/runtime/TASK-0077.md)、[B20](../08-tasks/runtime/TASK-0097.md)
- 交付　已有授权范围内读 R1，新任务确认后按 R2，撤权仍阻止新派发。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D04 / D05](../14-product-decisions.md)

### R21-C

**[TASK-0103 跨日到账时以付款成功日复核额度，处理与关单交叉的消息](../08-tasks/recovery/TASK-0103.md)** · C21 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C05](../08-tasks/backend/TASK-0023.md)、[C15](../08-tasks/database/TASK-0073.md)、[C16](../08-tasks/backend/TASK-0078.md)、[X0308](../08-tasks/extensions/X0308/TASK-0308.md)、[C20](../08-tasks/backend/TASK-0098.md)
- 交付　在 1 月 2 日按 50000 分上限完成，1 月 1 日不再重复计数。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03 / D11](../14-product-decisions.md)

### R21-D

**[TASK-0104 为公钥引用轮换添加新旧可信窗口回归用例](../08-tasks/backend/TASK-0104.md)** · D21 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D08](../08-tasks/backend/TASK-0039.md)、[D14](../08-tasks/backend/TASK-0069.md)
- 交付　轮换窗口内两种有效签名均可识别，未识别时不入账。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R21-E

**[TASK-0105 在通知类型中定义订单、任务变动信号，沿用现有窄主题和权限校验](../08-tasks/sync/TASK-0105.md)** · E21 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E11](../08-tasks/database/TASK-0055.md)、[E20](../08-tasks/backend/TASK-0100.md)
- 交付　授权订阅者接到信号后按当前组织重读，不携带余额与原始通知。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 契约 · [D02 / D06](../14-product-decisions.md)

## R22

**第 28 批 · 批次分配、销售计量和任务调额** · M1 按量付费 · 每人至多 120 分钟

### R22-A

**[TASK-0106 只调整 CNY 批次分配优先级并保留每批来源](../08-tasks/database/TASK-0106.md)** · A22 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A19](../08-tasks/database/TASK-0091.md)
- 交付　按顺序取 2000000、1000000、1000000，永久本金还剩 7000000。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 实库 · [D02 / D08](../14-product-decisions.md)

### R22-B

**[TASK-0107 用定标运算求四桶点积，按组织上笔余数返回实扣和新余数](../08-tasks/runtime/TASK-0107.md)** · B22 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B03](../08-tasks/backend/TASK-0012.md)、[B19](../08-tasks/runtime/TASK-0092.md)、[E19](../08-tasks/backend/TASK-0095.md)、[B20](../08-tasks/runtime/TASK-0097.md)
- 交付　缓存例 31824，普通例 37440。新价 20.16 与 100.80、输入 10000 输出 2000 得 403200 微元。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 单元 · [D04 / D06](../14-product-decisions.md)

### R22-C

**[TASK-0108 实现预算查询和调额版本比较，保留已用金额，不在这里重新派发](../08-tasks/backend/TASK-0108.md)** · C22 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C10](../08-tasks/backend/TASK-0048.md)、[A16](../08-tasks/database/TASK-0076.md)、[A18](../08-tasks/database/TASK-0086.md)、[E20](../08-tasks/backend/TASK-0100.md)
- 交付　新上限 8 元，剩余 3.70 元，版本前进一次，不自动派发。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R22-D

**[TASK-0109 转换支付宝退款请求，使用本地稳定申请号确保重试同号](../08-tasks/backend/TASK-0109.md)** · D22 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D19](../08-tasks/backend/TASK-0094.md)、[E19](../08-tasks/backend/TASK-0095.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)
- 交付　同号同金额产生 12.34 元申请，原交易号不变。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D12](../14-product-decisions.md)

### R22-E

**[TASK-0110 用服务端状态显示任务上限和剩余额度，提供初始额度输入](../08-tasks/frontend/TASK-0110.md)** · E22 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E20](../08-tasks/backend/TASK-0100.md)
- 交付　任务最多再用 0.70 元，组织余额不能替代本次授权。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · Web · [D06](../14-product-decisions.md)

## R23

**第 29 批 · 结算差额、流式用量与订单续查** · M1 按量付费 · 每人至多 120 分钟

### R23-A

**[TASK-0111 在已有结算事务里应用 CNY 实扣与差额，同锁保存舍入余数及结算序号](../08-tasks/database/TASK-0111.md)** · A23 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A19](../08-tasks/database/TASK-0091.md)、[A20](../08-tasks/integration/TASK-0096.md)、[A21](../08-tasks/database/TASK-0101.md)、[A22](../08-tasks/database/TASK-0106.md)、[B22](../08-tasks/runtime/TASK-0107.md)
- 交付　返还 32760 微元，可用 99962560，结算序号只增加一。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 实库 · [D04 / D07](../14-product-decisions.md)

### R23-B

**[TASK-0112 在现有流式计量入口识别最终用量和交付状态](../08-tasks/runtime/TASK-0112.md)** · B23 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0282](../08-tasks/extensions/X0282/TASK-0282.md)、[B19](../08-tasks/runtime/TASK-0092.md)、[X0307](../08-tasks/extensions/X0307/TASK-0307.md)
- 交付　累计输出取末值 200，正常结束与非流一致。用户停止仅计确证部分。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D07](../14-product-decisions.md)

### R23-C

**[TASK-0113 让订单备份任务先查原渠道，付款成功回同一入账函数](../08-tasks/recovery/TASK-0113.md)** · C23 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C16](../08-tasks/backend/TASK-0078.md)、[D16](../08-tasks/backend/TASK-0079.md)、[D17](../08-tasks/backend/TASK-0084.md)、[C18](../08-tasks/recovery/TASK-0088.md)、[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0309](../08-tasks/extensions/X0309/TASK-0309.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[C20](../08-tasks/backend/TASK-0098.md)、[C21](../08-tasks/recovery/TASK-0103.md)
- 交付　通知丢失，真实备份查获原单后只加一次本金。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D11](../14-product-decisions.md)

### R23-D

**[TASK-0114 按原退款号查询并校验微信退款通知的终态](../08-tasks/backend/TASK-0114.md)** · D23 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[X0309](../08-tasks/extensions/X0309/TASK-0309.md)、[D20](../08-tasks/backend/TASK-0099.md)
- 交付　查询和通知得出同一终态，重放保持原号。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D12](../14-product-decisions.md)

### R23-E

**[TASK-0115 接入提额确认与取消，只在明确确认后提交旧版本](../08-tasks/frontend/TASK-0115.md)** · E23 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[C22](../08-tasks/backend/TASK-0108.md)、[E22](../08-tasks/frontend/TASK-0110.md)
- 交付　确认只提交一次原任务版本，重读获准的 8 元。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · Web · [D06](../14-product-decisions.md)

## S07

**第 30 批 · 增补，安排在 R23 之后** · M1 按量付费 · 每人至多 120 分钟

### S07-A

**[TASK-0311 让人民币批次拒绝旧式自动补账](../08-tasks/extensions/X0311/TASK-0311.md)** · X0311 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[A22](../08-tasks/database/TASK-0106.md)
- 交付　o1 被隔离，不能自动生成 100 元永久可花批次。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D03 / D08 / D12](../14-product-decisions.md)

### S07-B

**[TASK-0312 分开平台审核和用户授权的辅助调用](../08-tasks/extensions/X0312/TASK-0312.md)** · X0312 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B18](../08-tasks/runtime/TASK-0087.md)、[B23](../08-tasks/runtime/TASK-0112.md)
- 交付　平台审核保留独立成本证据，用户余额仍为 10000000 微元。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D02 / D06 / D07](../14-product-decisions.md)

### S07-C

**[TASK-0313 限制电脑网站结账页的动作来源](../08-tasks/extensions/X0313/TASK-0313.md)** · X0313 · 110 分钟 · 人民币按量 · 复核 E

- 前置　[D13](../08-tasks/backend/TASK-0064.md)、[C17](../08-tasks/backend/TASK-0083.md)、[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[C20](../08-tasks/backend/TASK-0098.md)
- 交付　00:10 的 u1 可取第 2 版动作，00:15 起拒绝，不把地址当成付款确认。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D01 / D11](../14-product-decisions.md)

### S07-D

**[TASK-0314 让已注册的 Graphile 宿主在下单进程中断后接管](../08-tasks/extensions/X0314/TASK-0314.md)** · X0314 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[C23](../08-tasks/recovery/TASK-0113.md)
- 交付　启用时 w1 被核对一次，移除宿主时最终到账断言无法满足。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D03 / D11](../14-product-decisions.md)

### S07-E

**[TASK-0315 补账户流水身份和稳定游标契约](../08-tasks/extensions/X0315/TASK-0315.md)** · X0315 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E20](../08-tasks/backend/TASK-0100.md)、[C22](../08-tasks/backend/TASK-0108.md)
- 交付　第一页一条，下一页取得另一条，原游标不能跨查看范围使用。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 契约 · [D01 / D06](../14-product-decisions.md)

## R24

**第 31 批 · 客户回执、报价绑定和退款资格** · M1 按量付费 · 每人至多 120 分钟

### R24-A

**[TASK-0116 按出资方和交付状态记录用量，在原事务复用报价结算](../08-tasks/database/TASK-0116.md)** · A24 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A11](../08-tasks/database/TASK-0051.md)、[A12](../08-tasks/database/TASK-0056.md)、[A23](../08-tasks/database/TASK-0111.md)、[B23](../08-tasks/runtime/TASK-0112.md)
- 交付　有效交付只收 37440，成本保留。确证无交付只释放本次，之前正常步骤照常。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 实库 · [D07](../14-product-decisions.md)

### R24-B

**[TASK-0117 预占时持久化受管价格及身份，回执阶段一律读旧快照](../08-tasks/runtime/TASK-0117.md)** · B24 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0302](../08-tasks/extensions/X0302/TASK-0302.md)、[B18](../08-tasks/runtime/TASK-0087.md)、[A19](../08-tasks/database/TASK-0091.md)、[B20](../08-tasks/runtime/TASK-0097.md)、[B21](../08-tasks/runtime/TASK-0102.md)、[B22](../08-tasks/runtime/TASK-0107.md)
- 交付　执行中换价后原 1000 入 200 出仍按 37440 微元结算。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D04 / D06](../14-product-decisions.md)

### R24-C

**[TASK-0118 在原订单锁内计算本金可退范围并关联原批次](../08-tasks/database/TASK-0118.md)** · C24 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[A09](../08-tasks/database/TASK-0041.md)、[A16](../08-tasks/database/TASK-0076.md)、[C16](../08-tasks/backend/TASK-0078.md)、[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[E19](../08-tasks/backend/TASK-0095.md)、[X0311](../08-tasks/extensions/X0311/TASK-0311.md)
- 交付　逐项互斥时可退 59000000 微元。如果批次可用额已扣冻结则以同值对照，不再减一次。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R24-D

**[TASK-0119 按 out_request_no 查询支付宝部分退款终态](../08-tasks/backend/TASK-0119.md)** · D24 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[D22](../08-tasks/backend/TASK-0109.md)
- 交付　只确认 rf2 对应的 1234 分，不把另一笔成功合并。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D12](../14-product-decisions.md)

### R24-E

**[TASK-0120 只显示服务端给出的本金可退范围和尾差说明](../08-tasks/frontend/TASK-0120.md)** · E24 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E19](../08-tasks/backend/TASK-0095.md)
- 交付　可选择合规部分退与退清，退清展示服务端 10 元金额。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · Web · [D03 / D12](../14-product-decisions.md)

## R25

**第 32 批 · 派发所有权与退款冻结** · M1 按量付费 · 每人至多 120 分钟

### R25-A

**[TASK-0121 在现有预占行条件领取一次派发权，复核成员与当前租约](../08-tasks/database/TASK-0121.md)** · A25 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A23](../08-tasks/database/TASK-0111.md)、[A24](../08-tasks/database/TASK-0116.md)、[B24](../08-tasks/runtime/TASK-0117.md)
- 交付　同一调用的两个恢复者只有当前有效者能得到派发权。
- 验收　[J06 中断与计量待核](acceptance.md#j06) · 实库 · [D06 / D07](../14-product-decisions.md)

### R25-B

**[TASK-0122 主模型启动时复用根授权并传入报价观察器](../08-tasks/runtime/TASK-0122.md)** · B25 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B14](../08-tasks/runtime/TASK-0067.md)、[A18](../08-tasks/database/TASK-0086.md)、[B18](../08-tasks/runtime/TASK-0087.md)、[X0307](../08-tasks/extensions/X0307/TASK-0307.md)、[X0312](../08-tasks/extensions/X0312/TASK-0312.md)、[B24](../08-tasks/runtime/TASK-0117.md)
- 交付　主调用获得一个预占，明确个人出资的对照组不扣钱包。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D02 / D06](../14-product-decisions.md)

### R25-C

**[TASK-0123 在原交易、批次锁内创建唯一申请与退款冻结](../08-tasks/database/TASK-0123.md)** · C25 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[A22](../08-tasks/database/TASK-0106.md)、[A23](../08-tasks/database/TASK-0111.md)、[X0311](../08-tasks/extensions/X0311/TASK-0311.md)、[C24](../08-tasks/database/TASK-0118.md)
- 交付　并发申请各退 7 元只能一笔占用，可用 3 元，尚无确认退款负分录。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R25-D

**[TASK-0124 把两渠道已实现的退款与查询能力接到收单描述符](../08-tasks/backend/TASK-0124.md)** · D25 · 95 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[D19](../08-tasks/backend/TASK-0094.md)、[D22](../08-tasks/backend/TASK-0109.md)、[D23](../08-tasks/backend/TASK-0114.md)、[D24](../08-tasks/backend/TASK-0119.md)
- 交付　普通收单可独立开放退款及结果查询，不要求代扣。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 契约 · [D11 / D12](../14-product-decisions.md)

### R25-E

**[TASK-0125 定义受限退款申请和结果字段，区分部分退与最终退清](../08-tasks/backend/TASK-0125.md)** · E25 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E20](../08-tasks/backend/TASK-0100.md)、[X0315](../08-tasks/extensions/X0315/TASK-0315.md)、[C24](../08-tasks/database/TASK-0118.md)、[E24](../08-tasks/frontend/TASK-0120.md)
- 交付　普通退款只含原单与分值，退清另用显式模式，进度可查。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 契约 · [D12](../14-product-decisions.md)

## R26

**第 33 批 · 任务继承、辅助模型和退款执行** · M1 按量付费 · 每人至多 120 分钟

### R26-A

**[TASK-0126 让任务恢复沿用根授权，定时新执行实例使用独立授权键](../08-tasks/database/TASK-0126.md)** · A26 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A18](../08-tasks/database/TASK-0086.md)、[A25](../08-tasks/database/TASK-0121.md)
- 交付　重复恢复仍只剩 900000 微元，独立定时作业单独取授权。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D06](../14-product-decisions.md)

### R26-B

**[TASK-0127 只为辅助角色和备选注入已建的同根授权，不重做选模](../08-tasks/runtime/TASK-0127.md)** · B26 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B25](../08-tasks/runtime/TASK-0122.md)
- 交付　辅助步骤完成后同根只剩 500000 微元。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 离线 · [D02 / D06](../14-product-decisions.md)

### R26-C

**[TASK-0128 给已批准退款登记备份并在提交后立即执行](../08-tasks/backend/TASK-0128.md)** · C26 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C25](../08-tasks/database/TASK-0123.md)、[D25](../08-tasks/backend/TASK-0124.md)
- 交付　提交后立即发起，超时留待查，恢复优先查询原号。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R26-D

**[TASK-0129 按指定账日读取微信交易账单，先核文件摘要和日期](../08-tasks/backend/TASK-0129.md)** · D26 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D14](../08-tasks/backend/TASK-0069.md)
- 交付　符合摘要、日期和大小限制的脱敏行产生 10000 分支付记录。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R26-E

**[TASK-0130 提交已选金额和申请键，明确受理反馈与退款到账的区别](../08-tasks/frontend/TASK-0130.md)** · E26 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E24](../08-tasks/frontend/TASK-0120.md)、[E25](../08-tasks/backend/TASK-0125.md)
- 交付　受理后展示处理中，重复点击不换申请键，不宣称到账。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · Web · [D12](../14-product-decisions.md)

## R27

**第 34 批 · 回执顺序、派发复核和退款验证** · M1 按量付费 · 每人至多 120 分钟

### R27-A

**[TASK-0131 对迟到回执应用来源与状态约束，保护首次报价和选定绑定](../08-tasks/recovery/TASK-0131.md)** · A27 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A25](../08-tasks/database/TASK-0121.md)、[A26](../08-tasks/database/TASK-0126.md)
- 交付　同一凭据两次回放只保留一次实扣，原根 ID 与报价不变。
- 验收　[J06 中断与计量待核](acceptance.md#j06) · 实库 · [D07](../14-product-decisions.md)

### R27-B

**[TASK-0132 在出网前检查派发权、成员版本和已批准模型，区分明确未发送](../08-tasks/runtime/TASK-0132.md)** · B27 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[A25](../08-tasks/database/TASK-0121.md)、[B25](../08-tasks/runtime/TASK-0122.md)
- 交付　在可证未发时释放原预占，未知外发则保持待核。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D06 / D07](../14-product-decisions.md)

### R27-C

**[TASK-0133 将退款单号与申请原价、商户、已退额固化，检查首次成功前后状态](../08-tasks/backend/TASK-0133.md)** · C27 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[D24](../08-tasks/backend/TASK-0119.md)、[C26](../08-tasks/backend/TASK-0128.md)
- 交付　确认和原冻结、原单、原商户及金额一一对应。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D11 / D12](../14-product-decisions.md)

### R27-D

**[TASK-0134 实现最小异常案件持久化入口，按未结原因去重并验证处置代次](../08-tasks/recovery/TASK-0134.md)** · D27 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[A21](../08-tasks/database/TASK-0101.md)
- 交付　三次同因通知只留一个未结案件，保留可追溯发生记录。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D07 / D12](../14-product-decisions.md)

### R27-E

**[TASK-0135 把已有提额控件接到暂停状态，定时任务显示独立上限与当前暂停原因](../08-tasks/frontend/TASK-0135.md)** · E27 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E21](../08-tasks/sync/TASK-0105.md)、[C22](../08-tasks/backend/TASK-0108.md)、[E23](../08-tasks/frontend/TASK-0115.md)
- 交付　沿用已花 4.2 元的原任务继续，可用 3.8 元。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · Web · [D06](../14-product-decisions.md)

## S08

**第 35 批 · 增补，安排在 R27 之后** · M1 按量付费 · 每人至多 120 分钟

### S08-A

**[TASK-0316 把未履约的第二笔实付原路退回](../08-tasks/extensions/X0316/TASK-0316.md)** · X0316 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[C15](../08-tasks/database/TASK-0073.md)、[C25](../08-tasks/database/TASK-0123.md)、[C27](../08-tasks/backend/TASK-0133.md)
- 交付　ali2 原路处理 10000 分，wx1 的 100000000 微元本金不变。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03 / D11 / D12](../14-product-decisions.md)

### S08-B

**[TASK-0317 让重试与断线沿用已登记的调用身份](../08-tasks/extensions/X0317/TASK-0317.md)** · X0317 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0307](../08-tasks/extensions/X0307/TASK-0307.md)、[B23](../08-tasks/runtime/TASK-0112.md)、[B27](../08-tasks/runtime/TASK-0132.md)
- 交付　a1 第一步仍查 c1，补查期间新增推理次数为零。
- 验收　[J06 中断与计量待核](acceptance.md#j06) · 离线 · [D04 / D06 / D07](../14-product-decisions.md)

### S08-C

**[TASK-0318 将带权限的退款审批接到已有管理入口](../08-tasks/extensions/X0318/TASK-0318.md)** · X0318 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C25](../08-tasks/database/TASK-0123.md)、[C26](../08-tasks/backend/TASK-0128.md)、[C27](../08-tasks/backend/TASK-0133.md)
- 交付　最新版 rf1 只准执行 1234 分，金额或版本变化必须重新核实。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D01 / D12](../14-product-decisions.md)

### S08-D

**[TASK-0319 检查原路退款窗口与异常状态](../08-tasks/extensions/X0319/TASK-0319.md)** · X0319 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D20](../08-tasks/backend/TASK-0099.md)、[D23](../08-tasks/backend/TASK-0114.md)
- 交付　366 天的样例停止自动退款，ABNORMAL 保持待核，不释放原冻结。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11 / D12](../14-product-decisions.md)

### S08-E

**[TASK-0320 按业务终态确认支付宝退款](../08-tasks/extensions/X0320/TASK-0320.md)** · X0320 · 110 分钟 · 人民币按量 · 复核 B

- 前置　[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[D22](../08-tasks/backend/TASK-0109.md)、[D24](../08-tasks/backend/TASK-0119.md)
- 交付　10000 且无退款状态不能冲账，确认 r2 成功且 1234 分相符才核销。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11 / D12](../14-product-decisions.md)

## R28

**第 36 批 · 退款终态和模型执行接线** · M1 按量付费 · 每人至多 120 分钟

### R28-A

**[TASK-0136 成功时解除原冻结并冲原购买净额，确认失败只解冻](../08-tasks/database/TASK-0136.md)** · A28 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[X0311](../08-tasks/extensions/X0311/TASK-0311.md)、[C25](../08-tasks/database/TASK-0123.md)、[C26](../08-tasks/backend/TASK-0128.md)、[C27](../08-tasks/backend/TASK-0133.md)、[X0316](../08-tasks/extensions/X0316/TASK-0316.md)
- 交付　重放 100 次仍只冲减 12340000 微元，原购买净额 87660000。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R28-B

**[TASK-0137 让明确用平台模型的团队判断走相同预算与观察器](../08-tasks/runtime/TASK-0137.md)** · B28 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0312](../08-tasks/extensions/X0312/TASK-0312.md)、[B25](../08-tasks/runtime/TASK-0122.md)、[A26](../08-tasks/database/TASK-0126.md)、[B27](../08-tasks/runtime/TASK-0132.md)
- 交付　批准使用平台模型的判断计入根预算，平台包含的审核另记。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D02 / D06](../14-product-decisions.md)

### R28-C

**[TASK-0138 发布原订单退款申请与进度读取，复用组织管理权限和既有冻结入口](../08-tasks/backend/TASK-0138.md)** · C28 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C22](../08-tasks/backend/TASK-0108.md)、[D23](../08-tasks/backend/TASK-0114.md)、[D24](../08-tasks/backend/TASK-0119.md)、[E25](../08-tasks/backend/TASK-0125.md)、[C26](../08-tasks/backend/TASK-0128.md)、[C27](../08-tasks/backend/TASK-0133.md)、[X0318](../08-tasks/extensions/X0318/TASK-0318.md)
- 交付　组织管理员可以申请并只读当前进度，是否执行依赖批准。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R28-D

**[TASK-0139 将指定账日支付宝账单的元文本和流水号规范化](../08-tasks/backend/TASK-0139.md)** · D28 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D15](../08-tasks/backend/TASK-0074.md)
- 交付　总额 10000 分，退款 1234 分分列，退款关联原交易。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R28-E

**[TASK-0140 将客户扣款与上游费用拆开表达，标记待确认用量](../08-tasks/backend/TASK-0140.md)** · E28 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[X0315](../08-tasks/extensions/X0315/TASK-0315.md)、[A24](../08-tasks/database/TASK-0116.md)
- 交付　成员仅获实扣和公开用途，待核单返回状态且无虚假零费用。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 契约 · [D01 / D07](../14-product-decisions.md)

## R29

**第 37 批 · 审计重放、摘要与退款补偿** · M1 按量付费 · 每人至多 120 分钟

### R29-A

**[TASK-0141 为检查点、全量合计和修复查询加相同的组织及币种条件](../08-tasks/backend/TASK-0141.md)** · A29 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A05](../08-tasks/database/TASK-0021.md)、[A24](../08-tasks/database/TASK-0116.md)
- 交付　人民币检查点回放与全量均为 4900000 微元，外币独立。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 实库 · [D01 / D04](../14-product-decisions.md)

### R29-B

**[TASK-0142 让摘要沿用授权解析器及根任务预算](../08-tasks/runtime/TASK-0142.md)** · B29 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B26](../08-tasks/runtime/TASK-0127.md)、[B27](../08-tasks/runtime/TASK-0132.md)
- 交付　摘要有独立 c2，归入 t1，不能重复消耗主调用号。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D02 / D06](../14-product-decisions.md)

### R29-C

**[TASK-0143 统一已验退款通知和查退款结果，校验版本后应用一次](../08-tasks/recovery/TASK-0143.md)** · C29 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C26](../08-tasks/backend/TASK-0128.md)、[C27](../08-tasks/backend/TASK-0133.md)、[X0316](../08-tasks/extensions/X0316/TASK-0316.md)、[X0318](../08-tasks/extensions/X0318/TASK-0318.md)、[X0319](../08-tasks/extensions/X0319/TASK-0319.md)、[X0320](../08-tasks/extensions/X0320/TASK-0320.md)、[A28](../08-tasks/database/TASK-0136.md)
- 交付　先存退款事实，补齐付款后仅有 8766 分净本金，重复确认不动。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D12](../14-product-decisions.md)

### R29-D

**[TASK-0144 按商户账日和交易号对齐两种标准行，算支付、退款和手续费差异](../08-tasks/recovery/TASK-0144.md)** · D29 · 105 分钟 · 人民币按量 · 复核 A

- 前置　[D19](../08-tasks/backend/TASK-0094.md)、[D25](../08-tasks/backend/TASK-0124.md)、[D26](../08-tasks/backend/TASK-0129.md)、[D28](../08-tasks/backend/TASK-0139.md)
- 交付　客户订单净额 8766 分，含手续费的渠道净入 8706 分，费用单列。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 单元 · [D11 / D12](../14-product-decisions.md)

### R29-E

**[TASK-0145 客户统计按实际扣费微元和资金来源聚合，单列缺数](../08-tasks/database/TASK-0145.md)** · E29 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[A24](../08-tasks/database/TASK-0116.md)、[E28](../08-tasks/backend/TASK-0140.md)
- 交付　实扣 30000 微元和 1 条客户待核，个人和平台费用不混加。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 实库 · [D01 / D07](../14-product-decisions.md)

## R30

**第 38 批 · 授权边界与通知回放验收** · M1 按量付费 · 每人至多 120 分钟

### R30-A

**[TASK-0146 覆盖成员预算、用户累计限制和任务上限同时生效](../08-tasks/integration/TASK-0146.md)** · A30 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A17](../08-tasks/database/TASK-0081.md)、[A25](../08-tasks/database/TASK-0121.md)、[A26](../08-tasks/database/TASK-0126.md)
- 交付　恰好可占 0.50 元。依次收紧三个范围均在派发前被拒绝。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 实库 · [D01 / D06](../14-product-decisions.md)

### R30-B

**[TASK-0147 隔离旧服务工具的 USD 上限与 CNY 钱包，缺正式报价时禁用该扣费](../08-tasks/runtime/TASK-0147.md)** · B30 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[A24](../08-tasks/database/TASK-0116.md)、[B25](../08-tasks/runtime/TASK-0122.md)
- 交付　无人民币报价时国内受管调用不发起。原 USD 业务与独立站外付款照旧。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 离线 · [D02 / D07](../14-product-decisions.md)

### R30-C

**[TASK-0148 接入退款回调及查证处理函数，统一应用已确认结果](../08-tasks/recovery/TASK-0148.md)** · C30 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C17](../08-tasks/backend/TASK-0083.md)、[C23](../08-tasks/recovery/TASK-0113.md)、[X0313](../08-tasks/extensions/X0313/TASK-0313.md)、[C29](../08-tasks/recovery/TASK-0143.md)
- 交付　丢失通知后处理入口能查证一次，完整宿主恢复再由 X0324 验收。
- 验收　[J10 退款与平台补差](acceptance.md#j10) · 实库 · [D11 / D12](../14-product-decisions.md)

### R30-D

**[TASK-0149 按账单版本写入对账差异，复用上一轮的匹配结果及现有未结案件](../08-tasks/recovery/TASK-0149.md)** · D30 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[C15](../08-tasks/database/TASK-0073.md)、[C24](../08-tasks/database/TASK-0118.md)、[D27](../08-tasks/recovery/TASK-0134.md)、[D29](../08-tasks/recovery/TASK-0144.md)
- 交付　同一摘要重放只有一个未结差异，修订文件不覆盖旧版。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D11 / D12](../14-product-decisions.md)

### R30-E

**[TASK-0150 在用量明细中按任务汇总各步调用并单列冻结](../08-tasks/frontend/TASK-0150.md)** · E30 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E08](../08-tasks/frontend/TASK-0040.md)、[E22](../08-tasks/frontend/TASK-0110.md)、[E29](../08-tasks/database/TASK-0145.md)
- 交付　有效实扣 69264 微元，待确认 70200 微元另列。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · Web · [D06 / D07](../14-product-decisions.md)

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
