# 年付、代扣与分发扩展 · R49–R56

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付边界**　按渠道能力拆开验收，未批准的产品保持关闭。下列轮次可离线验证，不能代替正式合同、真实商户授权或商店审核。

本页保留原卡定位并插入增补组，实际为第 62 至 70 批，共 45 张。点击任务名称打开修改范围、步骤、数据、命令、验收与交接。`S14` 组只核对选中能力对应的卡，保留共用前置。

## 只部署部分能力时怎么选

保留前两阶段共 305 张，再按选中的扩展筛选 `能力范围`。各项估算均按首次单独选取计，共用卡只做一次。已核准产品才能开放，离线卡不要求先拿到真实交易结果。

| 选中能力       | 需保留的范围                         | 新增卡数 |
| -------------- | ------------------------------------ | -------- |
| 年付           | 年付                                 | 4        |
| 微信代扣       | 代扣共用 + 微信代扣                  | 24       |
| 支付宝代扣     | 代扣共用 + 支付宝代扣                | 24       |
| 微信手机网页   | 微信手机网页 + 网页回读 + 分发复核   | 5        |
| 支付宝手机网页 | 支付宝手机网页 + 网页回读 + 分发复核 | 4        |
| App Store      | App Store + 分发复核                 | 2        |
| Google Play    | Google Play + 分发复核               | 2        |

- 两种代扣都选时新增 32 张，其中共用 16 张。[D52](../08-tasks/sync/TASK-0259.md)、[D53](../08-tasks/backend/TASK-0264.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)、[D56](../08-tasks/integration/TASK-0279.md) 的条件前置按选中渠道核验，未选时不要求另一家实现。
- 两种手机网页都选时新增 7 张，共用 [X0350](../08-tasks/extensions/X0350/TASK-0350.md)、[E56](../08-tasks/integration/TASK-0280.md)。只选支付宝手机网页时直接复用按量结账页。微信 H5 和 JSAPI 共用接入工作，实际开放资格逐项判断。
- 两个商店都选时新增 3 张。仅涉及现有购买来源映射和分发复核，新增原生收银台或送审等待需另估。商店与手机网页合选只计一张 [E56](../08-tasks/integration/TASK-0280.md)。
- 7 个选择开关可独立组合。全选时增加 45 张。条件前置只有在其所属能力被选中时才生效，既有共享文件的最后一版必须接续。

[R49](#r49) · [R50](#r50) · [R51](#r51) · [R52](#r52) · [R53](#r53) · [R54](#r54) · [S14](#s14) · [R55](#r55) · [R56](#r56)

## R49

**第 62 批 · 扩展阶段前提和协议字段** · M3 条件扩展 · 每人至多 120 分钟

### R49-A

**[TASK-0241 增加协议引用密文、授权范围、状态、代次和同周期意图唯一键](../08-tasks/database/TASK-0241.md)** · A49 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[A41](../08-tasks/database/TASK-0201.md)、[X0336](../08-tasks/extensions/X0336/TASK-0336.md)、[A48](../08-tasks/integration/TASK-0236.md)、[D48](../08-tasks/integration/TASK-0239.md)
- 交付　引用按商户与组织隔离，同周期最多一个有效扣款意图。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 迁移 · [D11](../14-product-decisions.md)

### R49-B

**[TASK-0242 增加独立签约、查询、预通知、申请扣款、解约能力](../08-tasks/backend/TASK-0242.md)** · B49 · 95 分钟 · 代扣共用 · 复核 D

- 前置　[D25](../08-tasks/backend/TASK-0124.md)、[B48](../08-tasks/integration/TASK-0237.md)、[C48](../08-tasks/integration/TASK-0238.md)
- 交付　普通一次收款可以省略协议能力，已获准渠道单独声明。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 契约 · [D11](../14-product-decisions.md)

### R49-C

**[TASK-0243 给已审批的年付版本增加商品校验和 12 个按月权益槽](../08-tasks/backend/TASK-0243.md)** · C49 · 105 分钟 · 年付 · 复核 E

- 前置　[C41](../08-tasks/backend/TASK-0203.md)、[C48](../08-tasks/integration/TASK-0238.md)
- 交付　仅隔离的合成年价样本可创建一个意图，服务月尚未发放。
- 验收　[J15 独立年付](acceptance.md#j15) · 单元 · [D08 / D11](../14-product-decisions.md)

### R49-D

**[TASK-0244 按已核准的 JSAPI 场景构造下单和客户端调起参数，不增加用户授权流程](../08-tasks/backend/TASK-0244.md)** · D49 · 110 分钟 · 微信手机网页 · 复核 A

- 前置　[D11](../08-tasks/backend/TASK-0054.md)、[D18](../08-tasks/backend/TASK-0089.md)、[E48](../08-tasks/integration/TASK-0240.md)
- 交付　同应用、同订单、已核准场景才能得到客户端调起参数。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 离线 · [D11](../14-product-decisions.md)

### R49-E

**[TASK-0245 定义显式同意签约、确认协议及取消续约动作的版本参数](../08-tasks/backend/TASK-0245.md)** · E49 · 95 分钟 · 代扣共用 · 复核 B

- 前置　[E25](../08-tasks/backend/TASK-0125.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[E48](../08-tasks/integration/TASK-0240.md)
- 交付　签约、已扣、权益生效三个状态独立表达，合法停扣需当前版本。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 契约 · [D11](../14-product-decisions.md)

## R50

**第 63 批 · 首笔签约与移动网页** · M3 条件扩展 · 每人至多 120 分钟

### R50-A

**[TASK-0246 按渠道和协议引用应用签约确认，持久化授权边界](../08-tasks/database/TASK-0246.md)** · A50 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[A43](../08-tasks/database/TASK-0211.md)、[A49](../08-tasks/database/TASK-0241.md)
- 交付　同一通知重复不提升代次，不产生付费服务期。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R50-B

**[TASK-0247 按获准产品接入微信签约请求与协议查询的离线适配](../08-tasks/backend/TASK-0247.md)** · B50 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[A49](../08-tasks/database/TASK-0241.md)、[B49](../08-tasks/backend/TASK-0242.md)
- 交付　已核验模板和商户下能按原意图查询，确认前保持待签。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R50-C

**[TASK-0248 按批准产品构造支付宝签约动作，校验协议查询归属](../08-tasks/backend/TASK-0248.md)** · C50 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[A49](../08-tasks/database/TASK-0241.md)、[B49](../08-tasks/backend/TASK-0242.md)
- 交付　原协议号、卖家和应用一致才可保存签约状态。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R50-D

**[TASK-0249 增加外部浏览器 H5 动作及受控回跳](../08-tasks/backend/TASK-0249.md)** · D50 · 110 分钟 · 微信手机网页 · 复核 A

- 前置　[D11](../08-tasks/backend/TASK-0054.md)、[D18](../08-tasks/backend/TASK-0089.md)、[D49](../08-tasks/backend/TASK-0244.md)
- 交付　只在获准外部移动浏览器交付原尝试的 H5 动作。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 离线 · [D11](../14-product-decisions.md)

### R50-E

**[TASK-0250 按后端动作能力选择 JSAPI 或 H5，返回后补读原订单](../08-tasks/frontend/TASK-0250.md)** · E50 · 115 分钟 · 微信手机网页 · 复核 B

- 前置　[E06](../08-tasks/frontend/TASK-0030.md)、[D49](../08-tasks/backend/TASK-0244.md)
- 交付　通过服务端能力区分 JSAPI 与 H5，返回只更新原组织原单视图。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · Web · [D11](../14-product-decisions.md)

## R51

**第 64 批 · 周期意图与扣款前通知** · M3 条件扩展 · 每人至多 120 分钟

### R51-A

**[TASK-0251 锁协议和目标服务期，创建唯一扣款意图并保存授权版本](../08-tasks/database/TASK-0251.md)** · A51 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[A50](../08-tasks/database/TASK-0246.md)
- 交付　并发只留一个周期意图与商户业务号，授权快照不可变。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R51-B

**[TASK-0252 按商户获准的微信提醒模式记录发送窗口与响应](../08-tasks/backend/TASK-0252.md)** · B51 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[B50](../08-tasks/backend/TASK-0247.md)
- 交付　已确认提醒并在批准窗口内才允许申请，记录确认来源。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R51-C

**[TASK-0253 从产品协议读取并校验允许金额、扣款日和提醒约束](../08-tasks/backend/TASK-0253.md)** · C51 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[C50](../08-tasks/backend/TASK-0248.md)
- 交付　在合成获准日期和金额内通过，保持用户同意版本。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R51-D

**[TASK-0254 支持已开通的手机网站支付动作](../08-tasks/backend/TASK-0254.md)** · D51 · 110 分钟 · 支付宝手机网页 · 复核 A

- 前置　[D13](../08-tasks/backend/TASK-0064.md)、[D19](../08-tasks/backend/TASK-0094.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)
- 交付　允许的手机浏览器获得原尝试 WAP 动作，查询仍走原商户。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 离线 · [D11](../14-product-decisions.md)

### R51-E

**[TASK-0255 加入独立的周期、金额、日期和解约说明及同意操作](../08-tasks/frontend/TASK-0255.md)** · E51 · 115 分钟 · 代扣共用 · 复核 B

- 前置　[E47](../08-tasks/frontend/TASK-0235.md)、[E49](../08-tasks/backend/TASK-0245.md)
- 交付　未同意时不提交，显示周期、价格、扣费日期与取消方式。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · Web · [D11](../14-product-decisions.md)

## R52

**第 65 批 · 续费派发与年付分配** · M3 条件扩展 · 每人至多 120 分钟

### R52-A

**[TASK-0256 将全年一次付款按合同锚点拆为最多 12 个服务月](../08-tasks/database/TASK-0256.md)** · A52 · 115 分钟 · 年付 · 复核 C

- 前置　[A45](../08-tasks/database/TASK-0221.md)、[C49](../08-tasks/backend/TASK-0243.md)
- 交付　首期至 2 月 29 日，次期至 3 月 31 日，最后一期不超合同结束。
- 验收　[J15 独立年付](acceptance.md#j15) · 实库 · [D08 / D11](../14-product-decisions.md)

### R52-B

**[TASK-0257 按核准扣费窗口及同一个商户单号申请微信代扣](../08-tasks/backend/TASK-0257.md)** · B52 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[A51](../08-tasks/database/TASK-0251.md)、[B51](../08-tasks/backend/TASK-0252.md)
- 交付　一份周期意图只生成一个渠道单号，受理后等已核实付款。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R52-C

**[TASK-0258 仅按有效协议引用和唯一周期意图构造支付宝扣款及原单查询动作](../08-tasks/backend/TASK-0258.md)** · C52 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[A51](../08-tasks/database/TASK-0251.md)、[C51](../08-tasks/backend/TASK-0253.md)
- 交付　有效授权内仅按同一周期单号申请，核实成功才提交履约。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R52-D

**[TASK-0259 登记唯一提醒任务并记录发送证据，按获准渠道应用授权时窗](../08-tasks/sync/TASK-0259.md)** · D52 · 115 分钟 · 代扣共用 · 复核 A

- 前置　[A50](../08-tasks/database/TASK-0246.md)、[A51](../08-tasks/database/TASK-0251.md)。仅按需 [B51](../08-tasks/backend/TASK-0252.md)、[C51](../08-tasks/backend/TASK-0253.md)
- 交付　同一授权和周期重试只保留一份可追踪确认。按合同决定是否已满足提醒。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R52-E

**[TASK-0260 受控页支持支付宝手机网站动作并在返回时补读订单，复用已有 WAP 适配能力](../08-tasks/frontend/TASK-0260.md)** · E52 · 115 分钟 · 支付宝手机网页 · 复核 B

- 前置　[E06](../08-tasks/frontend/TASK-0030.md)、[D51](../08-tasks/backend/TASK-0254.md)。仅按需 [E50](../08-tasks/frontend/TASK-0250.md)
- 交付　回跳仅发起获准的原单重读，等待服务器状态。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · Web · [D11](../14-product-decisions.md)

## R53

**第 66 批 · 解约、扣款结果与商店映射** · M3 条件扩展 · 每人至多 120 分钟

### R53-A

**[TASK-0261 停扣立即提升代次，保存渠道解约待确认状态](../08-tasks/database/TASK-0261.md)** · A53 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[A51](../08-tasks/database/TASK-0251.md)
- 交付　原子提高至第 4 代，重复取消不继续升代，立即禁止新派发。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R53-B

**[TASK-0262 调用微信解约并查证最终状态，保存安全状态码](../08-tasks/backend/TASK-0262.md)** · B53 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[B50](../08-tasks/backend/TASK-0247.md)、[B52](../08-tasks/backend/TASK-0257.md)
- 交付　原协议重查确认终止，重复回调不恢复授权。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R53-C

**[TASK-0263 按协议号执行支付宝解约并核对商户与返回状态](../08-tasks/backend/TASK-0263.md)** · C53 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[C51](../08-tasks/backend/TASK-0253.md)、[C52](../08-tasks/backend/TASK-0258.md)
- 交付　解约成功不改变本期已付到期日，原协议不再扣款。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R53-D

**[TASK-0264 在出网前复查协议，按付款终态交由原会员入账函数](../08-tasks/backend/TASK-0264.md)** · D53 · 115 分钟 · 代扣共用 · 复核 A

- 前置　[A45](../08-tasks/database/TASK-0221.md)、[D52](../08-tasks/sync/TASK-0259.md)。仅按需 [B52](../08-tasks/backend/TASK-0257.md)、[C52](../08-tasks/backend/TASK-0258.md)
- 交付　当期实付只延一期，处理中只查原单，申请前复核授权。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R53-E

**[TASK-0265 把已核实 App Store SKU 映射为对应权益，保留商店原价](../08-tasks/backend/TASK-0265.md)** · E53 · 110 分钟 · App Store · 复核 B

- 前置　[E48](../08-tasks/integration/TASK-0240.md)
- 交付　恢复原商店商品和币种，按其条款保留不可过期购买额度。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 离线 · [D08 / D11](../14-product-decisions.md)

## R54

**第 67 批 · 取消与回调交叉** · M3 条件扩展 · 每人至多 120 分钟

### R54-A

**[TASK-0266 接入独立停扣动作，在事务内保存解约请求并登记恢复任务](../08-tasks/backend/TASK-0266.md)** · A54 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[C38](../08-tasks/backend/TASK-0188.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[E49](../08-tasks/backend/TASK-0245.md)、[A53](../08-tasks/database/TASK-0261.md)、[D53](../08-tasks/backend/TASK-0264.md)
- 交付　开始解约即停扣，原服务期仍有效，重入得到同一进度。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R54-B

**[TASK-0267 将签约、扣款和解约通知按已开通产品版本分流](../08-tasks/backend/TASK-0267.md)** · B54 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[D21](../08-tasks/backend/TASK-0104.md)、[B53](../08-tasks/backend/TASK-0262.md)、[D53](../08-tasks/backend/TASK-0264.md)
- 交付　三个事件分发到各自入口，只有已核付款触发当期履约。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R54-C

**[TASK-0268 分离支付宝协议通知和支付通知，绑定同一合同和代次](../08-tasks/backend/TASK-0268.md)** · C54 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[D10](../08-tasks/backend/TASK-0049.md)、[C53](../08-tasks/backend/TASK-0263.md)、[D53](../08-tasks/backend/TASK-0264.md)
- 交付　签约只更新授权，两次付款通知只对应一个周期。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### R54-D

**[TASK-0269 对取消与已发出支付交叉的结果保存实收并隔离处理](../08-tasks/recovery/TASK-0269.md)** · D54 · 115 分钟 · 代扣共用 · 复核 A

- 前置　[A53](../08-tasks/database/TASK-0261.md)、[D53](../08-tasks/backend/TASK-0264.md)
- 交付　已发后确认实收需登记渠道事实，按条款隔离处理，授权仍停止。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R54-E

**[TASK-0270 按 Play 商品与 base plan 验证权益及本地化价格](../08-tasks/backend/TASK-0270.md)** · E54 · 110 分钟 · Google Play · 复核 B

- 前置　[C46](../08-tasks/backend/TASK-0228.md)、[E48](../08-tasks/integration/TASK-0240.md)
- 交付　恢复与取消均维持原来源及周期，客户端显示商店本地价格。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 离线 · [D08 / D11](../14-product-decisions.md)

## S14

**第 68 批 · 增补，安排在 R54 之后** · M3 条件扩展 · 每人至多 120 分钟

### S14-A

**[TASK-0346 让签约同意经授权路由绑定到当前合同](../08-tasks/extensions/X0346/TASK-0346.md)** · X0346 · 115 分钟 · 代扣共用 · 复核 C

- 前置　[A50](../08-tasks/database/TASK-0246.md)、[A51](../08-tasks/database/TASK-0251.md)、[E51](../08-tasks/frontend/TASK-0255.md)、[A54](../08-tasks/backend/TASK-0266.md)。仅按需 [B50](../08-tasks/backend/TASK-0247.md)、[C50](../08-tasks/backend/TASK-0248.md)
- 交付　仅同意第 2 版才能取得该版签约动作，不能据此增加服务期。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### S14-B

**[TASK-0347 接通微信已签协议查证与撤销结果](../08-tasks/extensions/X0347/TASK-0347.md)** · X0347 · 110 分钟 · 微信代扣 · 复核 D

- 前置　[B53](../08-tasks/backend/TASK-0262.md)、[B54](../08-tasks/backend/TASK-0267.md)
- 交付　第 3 代回执只能归档到原代，第 4 代状态不能被改写。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### S14-C

**[TASK-0348 核对支付宝协议状态与原商户归属](../08-tasks/extensions/X0348/TASK-0348.md)** · X0348 · 110 分钟 · 支付宝代扣 · 复核 E

- 前置　[C53](../08-tasks/backend/TASK-0263.md)、[C54](../08-tasks/backend/TASK-0268.md)
- 交付　确认签约但无实收时只更新授权，新增已付服务期为零。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 离线 · [D11](../14-product-decisions.md)

### S14-D

**[TASK-0349 在已授权宿主装配提醒、扣款与解约恢复](../08-tasks/extensions/X0349/TASK-0349.md)** · X0349 · 115 分钟 · 代扣共用 · 复核 A

- 前置　[D29](../08-tasks/recovery/TASK-0144.md)、[X0341](../08-tasks/extensions/X0341/TASK-0341.md)、[D52](../08-tasks/sync/TASK-0259.md)、[D53](../08-tasks/backend/TASK-0264.md)、[D54](../08-tasks/recovery/TASK-0269.md)。仅按需 [B54](../08-tasks/backend/TASK-0267.md)、[C54](../08-tasks/backend/TASK-0268.md)
- 交付　新代扣申请为零，old-payment 可补查，原解约仍可核实。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### S14-E

**[TASK-0350 验证手机网页支付入口和跨端回读](../08-tasks/extensions/X0350/TASK-0350.md)** · X0350 · 115 分钟 · 网页回读 · 复核 B

- 前置　[E48](../08-tasks/integration/TASK-0240.md)。仅按需 [D50](../08-tasks/backend/TASK-0249.md)、[E50](../08-tasks/frontend/TASK-0250.md)、[D51](../08-tasks/backend/TASK-0254.md)、[E52](../08-tasks/frontend/TASK-0260.md)
- 交付　回跳初始为待查，核实后才变已付，身份改变时原页面不再展示或执行旧动作。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · Web · [D11](../14-product-decisions.md)

## R55

**第 69 批 · 扩展能力回归** · M3 条件扩展 · 每人至多 120 分钟

### R55-A

**[TASK-0271 在年卡期初重放补发与重启，核实原始锚点和服务月边界](../08-tasks/integration/TASK-0271.md)** · A55 · 115 分钟 · 年付 · 复核 C

- 前置　[X0341](../08-tasks/extensions/X0341/TASK-0341.md)、[A47](../08-tasks/integration/TASK-0231.md)、[C49](../08-tasks/backend/TASK-0243.md)、[A52](../08-tasks/database/TASK-0256.md)
- 交付　截至 5 月 2 日仅 4 个已开始月期，当前有效期为 4 月 30 日起，未来 8 期不可用。
- 验收　[J15 独立年付](acceptance.md#j15) · 实库 · [D08 / D11](../14-product-decisions.md)

### R55-B

**[TASK-0272 从已注册的微信协议路径走提醒、申请、成功和重试](../08-tasks/integration/TASK-0272.md)** · B55 · 115 分钟 · 微信代扣 · 复核 D

- 前置　[B53](../08-tasks/backend/TASK-0262.md)、[A54](../08-tasks/backend/TASK-0266.md)、[B54](../08-tasks/backend/TASK-0267.md)、[D54](../08-tasks/recovery/TASK-0269.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0347](../08-tasks/extensions/X0347/TASK-0347.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)
- 交付　合法周期只延一次，核对一笔申请、一个成功流水和一份有效权益。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R55-C

**[TASK-0273 从支付宝协议路径模拟通知乱序和扣款查询](../08-tasks/integration/TASK-0273.md)** · C55 · 115 分钟 · 支付宝代扣 · 复核 E

- 前置　[C53](../08-tasks/backend/TASK-0263.md)、[A54](../08-tasks/backend/TASK-0266.md)、[C54](../08-tasks/backend/TASK-0268.md)、[D54](../08-tasks/recovery/TASK-0269.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0348](../08-tasks/extensions/X0348/TASK-0348.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)
- 交付　先查单成功、后收到通知仍只延一期，不重复登记收款。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R55-D

**[TASK-0274 同时触发解约与恢复任务，断言代次生效](../08-tasks/integration/TASK-0274.md)** · D55 · 115 分钟 · 代扣共用 · 复核 A

- 前置　[A54](../08-tasks/backend/TASK-0266.md)、[D54](../08-tasks/recovery/TASK-0269.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)
- 交付　取消前已发一笔可查，停扣后只有原单查证，没有新请求。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 实库 · [D11](../14-product-decisions.md)

### R55-E

**[TASK-0275 连接解约按钮、停扣进度和原期末展示](../08-tasks/frontend/TASK-0275.md)** · E55 · 115 分钟 · 代扣共用 · 复核 B

- 前置　[E51](../08-tasks/frontend/TASK-0255.md)、[A54](../08-tasks/backend/TASK-0266.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)
- 交付　取消后显示正在确认解约和原期末，无重复申请入口。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · Web · [D11](../14-product-decisions.md)

## R56

**第 70 批 · 后续渠道按能力验收** · M3 条件扩展 · 每人至多 120 分钟

### R56-A

**[TASK-0276 核对月度账单与年付商品批准证据，单列未开放年度价格](../08-tasks/integration/TASK-0276.md)** · A56 · 95 分钟 · 年付 · 复核 C

- 前置　[A55](../08-tasks/integration/TASK-0271.md)
- 交付　列出已核账期和未审批年价，未获批准部分继续关闭。
- 验收　[J15 独立年付](acceptance.md#j15) · 复核 · [D08 / D11](../14-product-decisions.md)

### R56-B

**[TASK-0277 按商户授权范围复核微信签约、通知、解约与扣费凭据](../08-tasks/integration/TASK-0277.md)** · B56 · 95 分钟 · 微信代扣 · 复核 D

- 前置　[C40](../08-tasks/integration/TASK-0198.md)、[X0347](../08-tasks/extensions/X0347/TASK-0347.md)、[B55](../08-tasks/integration/TASK-0272.md)、[D55](../08-tasks/integration/TASK-0274.md)、[E55](../08-tasks/frontend/TASK-0275.md)
- 交付　分别记录签约、到期提醒、申请、支付、取消和退款的实证状态。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 复核 · [D11](../14-product-decisions.md)

### R56-C

**[TASK-0278 复核支付宝协议、在途扣款、用户取消及退款验收记录](../08-tasks/integration/TASK-0278.md)** · C56 · 95 分钟 · 支付宝代扣 · 复核 E

- 前置　[D40](../08-tasks/integration/TASK-0199.md)、[X0348](../08-tasks/extensions/X0348/TASK-0348.md)、[C55](../08-tasks/integration/TASK-0273.md)、[D55](../08-tasks/integration/TASK-0274.md)、[E55](../08-tasks/frontend/TASK-0275.md)
- 交付　所有协议与支付动作可关联，列出在途付款和已处理退款的证据缺口。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 复核 · [D11](../14-product-decisions.md)

### R56-D

**[TASK-0279 根据隔离演练记录复核停开新扣款后原单恢复与告警路径](../08-tasks/integration/TASK-0279.md)** · D56 · 95 分钟 · 代扣共用 · 复核 A

- 前置　[D37](../08-tasks/integration/TASK-0184.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)、[D55](../08-tasks/integration/TASK-0274.md)、[E55](../08-tasks/frontend/TASK-0275.md)。仅按需 [B55](../08-tasks/integration/TASK-0272.md)、[C55](../08-tasks/integration/TASK-0273.md)
- 交付　停开前后的原单均可追踪，已发生退款仍能确认，未派发意图停止。
- 验收　[J16 连续扣费与取消](acceptance.md#j16) · 复核 · [D11](../14-product-decisions.md)

### R56-E

**[TASK-0280 按本轮开放范围汇总 Web、Electron、移动浏览器与商店的验收和 CI 证据](../08-tasks/integration/TASK-0280.md)** · E56 · 95 分钟 · 分发复核 · 复核 B

- 前置　[E48](../08-tasks/integration/TASK-0240.md)。仅按需 [D50](../08-tasks/backend/TASK-0249.md)、[E50](../08-tasks/frontend/TASK-0250.md)、[E52](../08-tasks/frontend/TASK-0260.md)、[E53](../08-tasks/backend/TASK-0265.md)、[E54](../08-tasks/backend/TASK-0270.md)、[X0350](../08-tasks/extensions/X0350/TASK-0350.md)
- 交付　逐端登记实际商品、权限、证据版本和未开动作，不要求未选渠道上线。
- 验收　[J17 手机网页与商店分发](acceptance.md#j17) · 复核 · [D11](../14-product-decisions.md)

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
