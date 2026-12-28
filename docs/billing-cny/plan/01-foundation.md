# 基础契约与账户 · R01–R10

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付边界**　第一轮的五个行为可以单独演示。R10 结束时能验证模型目录筛选与组织权限，保存充值意图，尚未开放收款。

本页保留原卡定位并插入增补组，实际为第 01 至 13 批，共 65 张。点击任务名称打开修改范围、步骤、数据、命令、验收与交接。`S` 组的五张也必须按前置执行。

[R01](#r01) · [R02](#r02) · [R03](#r03) · [S01](#s01) · [R04](#r04) · [R05](#r05) · [S02](#s02) · [R06](#r06) · [R07](#r07) · [R08](#r08) · [R09](#r09) · [S03](#s03) · [R10](#r10)

## R01

**第 01 批 · 五个独立行为** · M1 按量付费 · 每人至多 120 分钟

### R01-A

**[TASK-0001 将整数分精确转换为微元并校验上限](../08-tasks/backend/TASK-0001.md)** · A01 · 105 分钟 · 人民币按量 · 复核 C

- 前置　无
- 交付　0 分得 0，1 分得 10000 微元。922337203685477 分得 9223372036854770000 微元，仍在有符号 64 位范围内。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 单元 · [D03](../14-product-decisions.md)

### R01-B

**[TASK-0002 从 R3 属性提取四桶人民币售价并保留十进制精度](../08-tasks/runtime/TASK-0002.md)** · B01 · 105 分钟 · 人民币按量 · 复核 D

- 前置　无
- 交付　四项读值等价于 18.72、93.60、4.68、23.40，保留有效精度。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D04](../14-product-decisions.md)

### R01-C

**[TASK-0003 生成国内充值档位及默认选择](../08-tasks/backend/TASK-0003.md)** · C01 · 105 分钟 · 人民币按量 · 复核 E

- 前置　无
- 交付　首购仅前三项，非首购四项，均默认 5000 分。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 单元 · [D03](../14-product-decisions.md)

### R01-D

**[TASK-0004 将已验签收款事实与预期订单逐字段核对](../08-tasks/backend/TASK-0004.md)** · D01 · 105 分钟 · 人民币按量 · 复核 A

- 前置　无
- 交付　服务端订单与已验证事实逐项匹配时仅允许进入履约，不直接入账。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 单元 · [D11](../14-product-decisions.md)

### R01-E

**[TASK-0005 增加按显式币种格式化微元字符串的入口](../08-tasks/frontend/TASK-0005.md)** · E01 · 105 分钟 · 人民币按量 · 复核 B

- 前置　无
- 交付　余额显示 ¥100.00，明细 1 微元可读到六位。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 单元 · [D02](../14-product-decisions.md)

## R02

**第 02 批 · 钱包字段、身份与产品版本** · M1 按量付费 · 每人至多 120 分钟

### R02-A

**[TASK-0006 只加钱包币种、组织舍入余数和结算序号，附增量迁移](../08-tasks/database/TASK-0006.md)** · A02 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A01](../08-tasks/backend/TASK-0001.md)
- 交付　旧款 70 微美元原样可读，新钱包三项起始值为零。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D01 / D03](../14-product-decisions.md)

### R02-B

**[TASK-0007 从已授权列表提取启用的稳定 SKU、标签和版本](../08-tasks/runtime/TASK-0007.md)** · B02 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B01](../08-tasks/runtime/TASK-0002.md)
- 交付　给两个有效商品补全 R3 属性，结果只含 a 与 b。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D04](../14-product-decisions.md)

### R02-C

**[TASK-0008 按商品版本锁定本金和有效期，校验请求 SKU](../08-tasks/backend/TASK-0008.md)** · C02 · 105 分钟 · 人民币按量 · 复核 E

- 前置　[C01](../08-tasks/backend/TASK-0003.md)
- 交付　5000 分产生等额永久本金，权益版本可独立回读。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 单元 · [D03](../14-product-decisions.md)

### R02-D

**[TASK-0009 在共用支付类型中表达订单、二维码或跳转动作、已验签事实及渠道能力](../08-tasks/backend/TASK-0009.md)** · D02 · 95 分钟 · 人民币按量 · 复核 A

- 前置　[D01](../08-tasks/backend/TASK-0004.md)
- 交付　收单接口能区分二维码、受控跳转、已验付款和未决状态。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 契约 · [D11](../14-product-decisions.md)

### R02-E

**[TASK-0010 扩展状态类型，显式返回 CNY 余额、冻结、权限及版本，旧端字段可选](../08-tasks/backend/TASK-0010.md)** · E02 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E01](../08-tasks/frontend/TASK-0005.md)
- 交付　合法零可用和无权读取可区分，旧响应允许无新增字段。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 契约 · [D02](../14-product-decisions.md)

## R03

**第 03 批 · 共享金额边界与渠道前置** · M1 按量付费 · 每人至多 120 分钟

### R03-A

**[TASK-0011 新增成员授权状态，明确未授权与主动授权的区别，保留旧预算值](../08-tasks/database/TASK-0011.md)** · A03 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A02](../08-tasks/database/TASK-0006.md)
- 交付　未授权与额度零可区分，原成员数据保留。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D01](../14-product-decisions.md)

### R03-B

**[TASK-0012 增加带小数位的销售价解析与定标乘法，公开必要金额工具](../08-tasks/backend/TASK-0012.md)** · B03 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[A01](../08-tasks/backend/TASK-0001.md)、[B01](../08-tasks/runtime/TASK-0002.md)
- 交付　定标价 1872000000，乘量并还原得到 18720 微元。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 单元 · [D04](../14-product-decisions.md)

### R03-C

**[TASK-0013 区分成员预算未授权、显式零与主动解除，金额按分输入并精确转为微元](../08-tasks/backend/TASK-0013.md)** · C03 · 105 分钟 · 人民币按量 · 复核 E

- 前置　[E02](../08-tasks/backend/TASK-0010.md)
- 交付　12.34 元为 1234 分、12340000 微元，明确零仍是限额。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 单元 · [D01](../14-product-decisions.md)

### R03-D

**[TASK-0014 复核两家 SDK 参考向量和 TypeScript 依赖可用性，交付确认的库接口与阻塞列表](../08-tasks/integration/TASK-0014.md)** · D03 · 95 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)
- 交付　分别列清参考库、生产候选、向量来源、维护和许可状态。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 复核 · [D11](../14-product-decisions.md)

### R03-E

**[TASK-0015 从成员及钱包权限推导按量、会员和试用的展示能力，不用套餐价猜权限](../08-tasks/backend/TASK-0015.md)** · E03 · 105 分钟 · 人民币按量 · 复核 B

- 前置　[E02](../08-tasks/backend/TASK-0010.md)
- 交付　显示按量能力，会员与电脑仍未开通。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 单元 · [D02](../14-product-decisions.md)

## S01

**第 04 批 · 增补，安排在 R03 之后** · M1 按量付费 · 每人至多 120 分钟

### S01-A

**[TASK-0281 分开人民币个人限额与旧美元值](../08-tasks/extensions/X0281/TASK-0281.md)** · X0281 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A03](../08-tasks/database/TASK-0011.md)
- 交付　保留旧值 2000000，人民币上限初始为空，显式设置 0 与未设置可区分。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 迁移 · [D01 / D06](../14-product-decisions.md)

### S01-B

**[TASK-0282 补齐模型调用与回执双方可读的单位](../08-tasks/extensions/X0282/TASK-0282.md)** · X0282 · 95 分钟 · 人民币按量 · 复核 D

- 前置　[B03](../08-tasks/backend/TASK-0012.md)
- 交付　c1 有 70200 微元上界，但用量仍未知，不能写零元终态。
- 验收　[J05 一次模型调用](acceptance.md#j05) · 契约 · [D04 / D06 / D07](../14-product-decisions.md)

### S01-C

**[TASK-0283 为国内业务保留独立能力入口](../08-tasks/extensions/X0283/TASK-0283.md)** · X0283 · 95 分钟 · 人民币按量 · 复核 E

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[E02](../08-tasks/backend/TASK-0010.md)
- 交付　当前组合只允许已核的受管使用与存量查证，不提供新购。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 契约 · [D01 / D02 / D11](../14-product-decisions.md)

### S01-D

**[TASK-0284 独立准备微信支付依赖](../08-tasks/extensions/X0284/TASK-0284.md)** · X0284 · 95 分钟 · 人民币按量 · 复核 A

- 前置　[D03](../08-tasks/integration/TASK-0014.md)
- 交付　禁用时启动不要求商户配置。准入证据缺失就阻塞真实接入。
- 验收　[J08 微信支付](acceptance.md#j08) · 契约 · [D11](../14-product-decisions.md)

### S01-E

**[TASK-0285 给模型选择传递公开报价版本](../08-tasks/extensions/X0285/TASK-0285.md)** · X0285 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[B01](../08-tasks/runtime/TASK-0002.md)、[E02](../08-tasks/backend/TASK-0010.md)
- 交付　对外可见 demo 的 p3 版人民币报价及组织出资类型，无 VK 和内部成本。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 契约 · [D01 / D02 / D04](../14-product-decisions.md)

## R04

**第 05 批 · 审计、目录完整性和下单身份** · M1 按量付费 · 每人至多 120 分钟

### R04-A

**[TASK-0016 基于最后版本更新信用审计触发器，保留 grant 分类及搜索路径](../08-tasks/database/TASK-0016.md)** · A04 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A02](../08-tasks/database/TASK-0006.md)、[A03](../08-tasks/database/TASK-0011.md)、[X0281](../08-tasks/extensions/X0281/TASK-0281.md)
- 交付　两组织等额赠额各入原币种，来源类型仍是 grant。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D03](../14-product-decisions.md)

### R04-B

**[TASK-0017 按限定 ID 解析别名，唯一化后再选默认项](../08-tasks/runtime/TASK-0017.md)** · B04 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B02](../08-tasks/runtime/TASK-0007.md)
- 交付　相同属性且同域的主项和别名只显示一次。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D04](../14-product-decisions.md)

### R04-C

**[TASK-0018 从可信组织、商品、购买动作生成稳定意图摘要](../08-tasks/backend/TASK-0018.md)** · C04 · 105 分钟 · 人民币按量 · 复核 E

- 前置　[C02](../08-tasks/backend/TASK-0008.md)
- 交付　在明确切换渠道时复用同一业务意图和限额占位。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 单元 · [D01 / D03](../14-product-decisions.md)

### R04-D

**[TASK-0019 对支付宝元字符串做严格两位以内分值转换](../08-tasks/backend/TASK-0019.md)** · D04 · 105 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)
- 交付　前三项均为 10000 分，最后一项为 1 分。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 单元 · [D03 / D11](../14-product-decisions.md)

### R04-E

**[TASK-0020 声明订单接口和受控动作类型，暂不挂入对外 RPC](../08-tasks/backend/TASK-0020.md)** · E04 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[E02](../08-tasks/backend/TASK-0010.md)
- 交付　声明订单引用及过期动作，服务端掌握最终金额。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · 契约 · [D03 / D11](../14-product-decisions.md)

## R05

**第 06 批 · 审计来源、访问凭证和充值配额** · M1 按量付费 · 每人至多 120 分钟

### R05-A

**[TASK-0021 让批次及关户审计使用钱包原币种，用量审计兼容未新增实扣字段的旧记录](../08-tasks/database/TASK-0021.md)** · A05 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A04](../08-tasks/database/TASK-0016.md)
- 交付　过期和关户后仍能按原组织、币种读到历史差额。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D01](../14-product-decisions.md)

### R05-B

**[TASK-0022 定义受管目录只读接口，授权上下文携带组织和非密凭证代次](../08-tasks/backend/TASK-0022.md)** · B05 · 95 分钟 · 人民币按量 · 复核 D

- 前置　[B04](../08-tasks/runtime/TASK-0017.md)
- 交付　两组织对同名商品得到各自受限的视图，输出不含凭据。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 契约 · [D01](../14-product-decisions.md)

### R05-C

**[TASK-0023 用充值事实和未决意图算剩余额度，按上海日期分桶](../08-tasks/backend/TASK-0023.md)** · C05 · 105 分钟 · 人民币按量 · 复核 E

- 前置　[B03](../08-tasks/backend/TASK-0012.md)、[C04](../08-tasks/backend/TASK-0018.md)
- 交付　已付 30000 分还可充值 20000 分，恰好 50000 分。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 单元 · [D03](../14-product-decisions.md)

### R05-D

**[TASK-0024 核对微信原通知总额与币种，优惠后的实付不能替代订单总额](../08-tasks/backend/TASK-0024.md)** · D05 · 105 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)
- 交付　按订单总额 10000 分通过，现金 9500 分单独留存。
- 验收　[J08 微信支付](acceptance.md#j08) · 单元 · [D11](../14-product-decisions.md)

### R05-E

**[TASK-0025 依据服务端可选档与默认档渲染和提交 SKU](../08-tasks/frontend/TASK-0025.md)** · E05 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E03](../08-tasks/backend/TASK-0015.md)、[E04](../08-tasks/backend/TASK-0020.md)
- 交付　初始 50 元，手选后只交 100 元对应的商品标识。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D03](../14-product-decisions.md)

## S02

**第 07 批 · 增补，安排在 R05 之后** · M1 按量付费 · 每人至多 120 分钟

### S02-A

**[TASK-0286 固化计费模式与生效代次](../08-tasks/extensions/X0286/TASK-0286.md)** · X0286 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0281](../08-tasks/extensions/X0281/TASK-0281.md)、[A05](../08-tasks/database/TASK-0021.md)
- 交付　第 3 代 CNY 模式保留，落后的第 2 代没有切换资格。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D01 / D02 / D11](../14-product-decisions.md)

### S02-B

**[TASK-0287 给公开报价生成稳定的版本比对值](../08-tasks/extensions/X0287/TASK-0287.md)** · X0287 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B04](../08-tasks/runtime/TASK-0017.md)、[B05](../08-tasks/backend/TASK-0022.md)
- 交付　同价 18.72 与 18.7200 生成同一规范值，跨价格或路由的改变可检测。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D01 / D04 / D05](../14-product-decisions.md)

### S02-C

**[TASK-0288 阻断未分类的旧兑换写入](../08-tasks/extensions/X0288/TASK-0288.md)** · X0288 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C05](../08-tasks/backend/TASK-0023.md)
- 交付　国内账户增加 0 微元，旧码没有被误消耗，未批准的赠额不产生批次。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D02 / D03 / D10](../14-product-decisions.md)

### S02-D

**[TASK-0289 建立旧版迁移与新建库的区别验证](../08-tasks/extensions/X0289/TASK-0289.md)** · X0289 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[A05](../08-tasks/database/TASK-0021.md)
- 交付　旧组织保留 34567 微美元，国内新组织明确建零余额人民币账户。缺旧库起点证据不能通过。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 实库 · [D01 / D03](../14-product-decisions.md)

### S02-E

**[TASK-0290 统一消费、冻结和支付状态的可见字段](../08-tasks/extensions/X0290/TASK-0290.md)** · X0290 · 95 分钟 · 人民币按量 · 复核 B

- 前置　[E02](../08-tasks/backend/TASK-0010.md)、[E04](../08-tasks/backend/TASK-0020.md)
- 交付　管理者读到可用 80 元、模型预占 16 元、退款冻结 4 元。可用值无需再次减 20 元。
- 验收　[J02 金额与资金守恒](acceptance.md#j02) · 契约 · [D04 / D06](../14-product-decisions.md)

## R06

**第 08 批 · 持久化订单与网关目录读取** · M1 按量付费 · 每人至多 120 分钟

### R06-A

**[TASK-0026 增加商品版本和订单主行，限定组织意图键、金额与商品快照](../08-tasks/database/TASK-0026.md)** · A06 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A03](../08-tasks/database/TASK-0011.md)、[C04](../08-tasks/backend/TASK-0018.md)、[A05](../08-tasks/database/TASK-0021.md)、[X0286](../08-tasks/extensions/X0286/TASK-0286.md)
- 交付　同一意图只建一张订单，另一组织可独立使用同名键。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 迁移 · [D03 / D11](../14-product-decisions.md)

### R06-B

**[TASK-0027 通过指定受管连接带 VK 读限定的模型列表，限制响应和跳转](../08-tasks/runtime/TASK-0027.md)** · B06 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B05](../08-tasks/backend/TASK-0022.md)
- 交付　仅请求当前组织的模型目录，回读完整限定名称。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D01 / D04](../14-product-decisions.md)

### R06-C

**[TASK-0028 拆出组织可购买、可调用及可用 BYOK 三个资格](../08-tasks/backend/TASK-0028.md)** · C06 · 105 分钟 · 人民币按量 · 复核 E

- 前置　[E02](../08-tasks/backend/TASK-0010.md)、[E03](../08-tasks/backend/TASK-0015.md)、[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[X0288](../08-tasks/extensions/X0288/TASK-0288.md)
- 交付　可购买及按量使用，不能用托管 BYOK。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 单元 · [D01 / D02](../14-product-decisions.md)

### R06-D

**[TASK-0029 通过已核准的微信库验证通知原文并解密一次](../08-tasks/backend/TASK-0029.md)** · D06 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D03](../08-tasks/integration/TASK-0014.md)、[X0284](../08-tasks/extensions/X0284/TASK-0284.md)、[D05](../08-tasks/backend/TASK-0024.md)
- 交付　复用临时签名夹具，核原始字节通过后才能获得 T 的解密事实。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R06-E

**[TASK-0030 按动作类型显示二维码或受控跳转，复用现有组件](../08-tasks/frontend/TASK-0030.md)** · E06 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E04](../08-tasks/backend/TASK-0020.md)
- 交付　当前订单只渲染有效二维码，换成允许的受控页时只打开该页。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D11](../14-product-decisions.md)

## R07

**第 09 批 · 数据库约束、网关权限与支付库接线** · M1 按量付费 · 每人至多 120 分钟

### R07-A

**[TASK-0031 为订单及商品新增组织范围和租户读取约束，后续新表随各自迁移继承同一原则](../08-tasks/database/TASK-0031.md)** · A07 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A06](../08-tasks/database/TASK-0026.md)
- 交付　以运行身份读本组织订单成功，独立凭据重读可重现。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 迁移 · [D01 / D03](../14-product-decisions.md)

### R07-B

**[TASK-0032 实现受管连接的授权引用与停用判定，复用已有加密存储接口](../08-tasks/runtime/TASK-0032.md)** · B07 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B06](../08-tasks/runtime/TASK-0027.md)
- 交付　只返回受管绑定身份及代次，凭据仍留在已有存储。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D01](../14-product-decisions.md)

### R07-C

**[TASK-0033 在已锁组织内读取充值事实和未决意图，返回给纯限额规则的最小输入](../08-tasks/database/TASK-0033.md)** · C07 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C05](../08-tasks/backend/TASK-0023.md)、[A06](../08-tasks/database/TASK-0026.md)、[C06](../08-tasks/backend/TASK-0028.md)
- 交付　只有第三项使组织获得后续 200 元购买资格。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03](../14-product-decisions.md)

### R07-D

**[TASK-0034 在适配器包引入获准的支付宝 SDK，核对现有依赖加载入口与锁文件变化](../08-tasks/backend/TASK-0034.md)** · D07 · 95 分钟 · 人民币按量 · 复核 A

- 前置　[D03](../08-tasks/integration/TASK-0014.md)、[X0284](../08-tasks/extensions/X0284/TASK-0284.md)、[D04](../08-tasks/backend/TASK-0019.md)、[D06](../08-tasks/backend/TASK-0029.md)
- 交付　锁文件只出现经批准的依赖变化，无配置不加载实际支付实现。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 契约 · [D11](../14-product-decisions.md)

### R07-E

**[TASK-0035 从共享组织状态展示预算币种和未授权提示](../08-tasks/frontend/TASK-0035.md)** · E07 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E01](../08-tasks/frontend/TASK-0005.md)、[C03](../08-tasks/backend/TASK-0013.md)
- 交付　显示零预算，换未授权样本则显示不同状态。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 移动 · [D01](../14-product-decisions.md)

## R08

**第 10 批 · 渠道尝试、权限缓存与回调字段** · M1 按量付费 · 每人至多 120 分钟

### R08-A

**[TASK-0036 新增渠道尝试行与渠道流水行，保证商户作用域唯一](../08-tasks/database/TASK-0036.md)** · A08 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A06](../08-tasks/database/TASK-0026.md)、[A07](../08-tasks/database/TASK-0031.md)
- 交付　单意图可有两渠道尝试，外部流水各自可追溯。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 迁移 · [D11](../14-product-decisions.md)

### R08-B

**[TASK-0037 展示缓存按网关、组织、VK 代次及版本隔离，执行重读](../08-tasks/runtime/TASK-0037.md)** · B08 · 105 分钟 · 人民币按量 · 复核 D

- 前置　[B04](../08-tasks/runtime/TASK-0017.md)、[X0287](../08-tasks/extensions/X0287/TASK-0287.md)、[B06](../08-tasks/runtime/TASK-0027.md)
- 交付　同键并发读取可合并，服务端正式派发仍重新确认。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 单元 · [D01 / D04](../14-product-decisions.md)

### R08-C

**[TASK-0038 在已有额度查询上添加同事务插入和重入比较。限额函数复用 core](../08-tasks/database/TASK-0038.md)** · C08 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[C05](../08-tasks/backend/TASK-0023.md)、[A06](../08-tasks/database/TASK-0026.md)、[A07](../08-tasks/database/TASK-0031.md)、[C07](../08-tasks/database/TASK-0033.md)
- 交付　两个不同渠道争最后 100 元只有一个订单占位，重复获胜意图复用。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03](../14-product-decisions.md)

### R08-D

**[TASK-0039 把已解密成功通知转换为标准事实，要求事件和交易状态一致](../08-tasks/backend/TASK-0039.md)** · D08 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D03](../08-tasks/integration/TASK-0014.md)、[D05](../08-tasks/backend/TASK-0024.md)、[D06](../08-tasks/backend/TASK-0029.md)
- 交付　商户、应用、原单、流水和 10000 分均完整，交统一核验。
- 验收　[J08 微信支付](acceptance.md#j08) · 离线 · [D11](../14-product-decisions.md)

### R08-E

**[TASK-0040 按服务端投影分开展示可用和待确认金额，保留旧币种显示](../08-tasks/frontend/TASK-0040.md)** · E08 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E01](../08-tasks/frontend/TASK-0005.md)、[E02](../08-tasks/backend/TASK-0010.md)、[X0290](../08-tasks/extensions/X0290/TASK-0290.md)
- 交付　可用 80 元和冻结 20 元分别显示，不能得到 60 元。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D01 / D03](../14-product-decisions.md)

## R09

**第 11 批 · 通知存储、密钥引用和订单出网前准备** · M1 按量付费 · 每人至多 120 分钟

### R09-A

**[TASK-0041 建立通知去重键、退款行及原交易关联，保留渠道分值和平台补差微元](../08-tasks/database/TASK-0041.md)** · A09 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[A08](../08-tasks/database/TASK-0036.md)
- 交付　不同商户可各有 r1，相同商户重复退款仅一个处理对象。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 迁移 · [D11 / D12](../14-product-decisions.md)

### R09-B

**[TASK-0042 把只读绑定传入受管路由，保留个人连接的私网限制。持久化读取在下一阶段接入](../08-tasks/runtime/TASK-0042.md)** · B09 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B05](../08-tasks/backend/TASK-0022.md)、[B06](../08-tasks/runtime/TASK-0027.md)、[B07](../08-tasks/runtime/TASK-0032.md)
- 交付　选择固定受管连接，自带密钥仍走个人路径。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D01](../14-product-decisions.md)

### R09-C

**[TASK-0043 持锁生成或读回同一尝试的商户单号及代次](../08-tasks/backend/TASK-0043.md)** · C09 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[A08](../08-tasks/database/TASK-0036.md)、[C08](../08-tasks/database/TASK-0038.md)
- 交付　微信原尝试复用 W1，切支付宝另建 A1，原订单仍为 O。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D11](../14-product-decisions.md)

### R09-D

**[TASK-0044 单次解码表单、检查字段唯一性，调用配置的官方验签入口](../08-tasks/backend/TASK-0044.md)** · D09 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[D04](../08-tasks/backend/TASK-0019.md)、[D07](../08-tasks/backend/TASK-0034.md)
- 交付　官方本地签名向量按协议只解码一次，含合法转义字段仍可比对。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R09-E

**[TASK-0045 按服务端资金资格分别控制充值和会员入口](../08-tasks/frontend/TASK-0045.md)** · E09 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E03](../08-tasks/backend/TASK-0015.md)、[C06](../08-tasks/backend/TASK-0028.md)、[E06](../08-tasks/frontend/TASK-0030.md)
- 交付　不买会员仍能按量选择平台模型，BYOK 不可用。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D02 / D11](../14-product-decisions.md)

## S03

**第 12 批 · 增补，安排在 R09 之后** · M1 按量付费 · 每人至多 120 分钟

### S03-A

**[TASK-0291 显式开户并处理并发首读](../08-tasks/extensions/X0291/TASK-0291.md)** · X0291 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[X0286](../08-tasks/extensions/X0286/TASK-0286.md)、[X0289](../08-tasks/extensions/X0289/TASK-0289.md)、[A09](../08-tasks/database/TASK-0041.md)
- 交付　两个请求得到同一 CNY 账户，仅一行，初始余额、余数与序号均为零。
- 验收　[J01 迁移与回滚](acceptance.md#j01) · 实库 · [D01 / D03](../14-product-decisions.md)

### S03-B

**[TASK-0292 把受管目录装配到适配器公共入口](../08-tasks/extensions/X0292/TASK-0292.md)** · X0292 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[B05](../08-tasks/backend/TASK-0022.md)、[B06](../08-tasks/runtime/TASK-0027.md)、[B09](../08-tasks/runtime/TASK-0042.md)
- 交付　仅 tenant-a 获准连接可读受管目录。未配置时不加载网关实现。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D01 / D04](../14-product-decisions.md)

### S03-C

**[TASK-0293 让清单奖励遵守试运营资格](../08-tasks/extensions/X0293/TASK-0293.md)** · X0293 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[A05](../08-tasks/database/TASK-0021.md)、[X0286](../08-tasks/extensions/X0286/TASK-0286.md)
- 交付　完成记录可见，不发 100 分旧奖励，也不解锁 ¥200 首充档。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D03 / D10](../14-product-decisions.md)

### S03-D

**[TASK-0294 隔离旧推荐奖励与外部分佣](../08-tasks/extensions/X0294/TASK-0294.md)** · X0294 · 115 分钟 · 人民币按量 · 复核 A

- 前置　[D02](../08-tasks/backend/TASK-0009.md)、[X0283](../08-tasks/extensions/X0283/TASK-0283.md)、[X0286](../08-tasks/extensions/X0286/TASK-0286.md)
- 交付　同一 o1 付款在两条旧路径均不新增分佣、赠额或外部动作。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D03 / D10](../14-product-decisions.md)

### S03-E

**[TASK-0295 在清单读取处去掉未开放的领款动作](../08-tasks/extensions/X0295/TASK-0295.md)** · X0295 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E02](../08-tasks/backend/TASK-0010.md)、[X0286](../08-tasks/extensions/X0286/TASK-0286.md)
- 交付　可以显示已完成，领取奖励动作与旧奖励金额都不可见。
- 验收　[J11 对账、停开与恢复](acceptance.md#j11) · 实库 · [D03 / D10](../14-product-decisions.md)

## R10

**第 13 批 · 网关绑定、订单受理和客户端结果** · M1 按量付费 · 每人至多 120 分钟

### R10-A

**[TASK-0046 为组织网关绑定保存非密 ID、代次与密文引用，限制单活跃代次](../08-tasks/database/TASK-0046.md)** · A10 · 115 分钟 · 人民币按量 · 复核 C

- 前置　[B05](../08-tasks/backend/TASK-0022.md)、[A09](../08-tasks/database/TASK-0041.md)
- 交付　保留两代引用，只有第 2 代拥有当前派发资格。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 迁移 · [D01](../14-product-decisions.md)

### R10-B

**[TASK-0047 把受限目录投影接到角色列表，使用绑定接口和离线授权样本](../08-tasks/runtime/TASK-0047.md)** · B10 · 110 分钟 · 人民币按量 · 复核 D

- 前置　[X0285](../08-tasks/extensions/X0285/TASK-0285.md)、[B05](../08-tasks/backend/TASK-0022.md)、[B08](../08-tasks/runtime/TASK-0037.md)、[B09](../08-tasks/runtime/TASK-0042.md)、[X0292](../08-tasks/extensions/X0292/TASK-0292.md)
- 交付　同名模型保留两个资金来源，公开报价只含允许字段。
- 验收　[J04 Bifrost 商品与授权](acceptance.md#j04) · 离线 · [D01 / D04](../14-product-decisions.md)

### R10-C

**[TASK-0048 将下单意图路由接到权限、商品和持久化入口，仅返回本地订单状态](../08-tasks/backend/TASK-0048.md)** · C10 · 115 分钟 · 人民币按量 · 复核 E

- 前置　[E04](../08-tasks/backend/TASK-0020.md)、[C06](../08-tasks/backend/TASK-0028.md)、[C08](../08-tasks/database/TASK-0038.md)、[C09](../08-tasks/backend/TASK-0043.md)
- 交付　从商品版本读到 10000 分并返回可追溯引用，首次阶段不发渠道请求。
- 验收　[J07 充值与双渠道实付](acceptance.md#j07) · 实库 · [D03 / D11](../14-product-decisions.md)

### R10-D

**[TASK-0049 从已验签表单生成应用、卖家、订单和交易状态事实](../08-tasks/backend/TASK-0049.md)** · D10 · 110 分钟 · 人民币按量 · 复核 A

- 前置　[D04](../08-tasks/backend/TASK-0019.md)、[D09](../08-tasks/backend/TASK-0044.md)
- 交付　识别交易 T，映射到 O 和 10000 分，核实固定境内产品。
- 验收　[J09 支付宝支付](acceptance.md#j09) · 离线 · [D11](../14-product-decisions.md)

### R10-E

**[TASK-0050 按订单投影展示待付、已履约与待核查，暂用离线状态](../08-tasks/frontend/TASK-0050.md)** · E10 · 115 分钟 · 人民币按量 · 复核 B

- 前置　[E06](../08-tasks/frontend/TASK-0030.md)、[E08](../08-tasks/frontend/TASK-0040.md)
- 交付　先待付、再已核实、最后到账。仅最后一步显示本金已可用。
- 验收　[J12 跨端授权与展示](acceptance.md#j12) · Web · [D01 / D11](../14-product-decisions.md)

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
