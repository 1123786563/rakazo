# 固定期限会员与资源 · R41–R48

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付边界**　验证标准会员、组合会员、一次试用和月底额度处理。没有机器成本证据时不对外承诺时长。

本页保留原卡定位并插入增补组，实际为第 52 至 61 批，共 50 张。点击任务名称打开修改范围、步骤、数据、命令、验收与交接。`S` 组的五张也必须按前置执行。

[R41](#r41) · [R42](#r42) · [S12](#s12) · [R43](#r43) · [R44](#r44) · [R45](#r45) · [R46](#r46) · [S13](#s13) · [R47](#r47) · [R48](#r48)

## R41

**第 52 批 · 会员合同和权益起点** · M2 固定会员 · 每人至多 120 分钟

### R41-A

**[TASK-0201 新增固定期限权益段、成交版本与组织期间唯一约束，不依赖 Stripe customerId](../08-tasks/database/TASK-0201.md)** · A41 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A35](../08-tasks/database/TASK-0171.md)、[A40](../08-tasks/integration/TASK-0196.md)
- 交付　两段首尾相接可保存，国内合同不要求 Stripe customerId。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 迁移 · [D08](../14-product-decisions.md)

### R41-B

**[TASK-0202 从合同原始本地日期计算第 k 个月度边界，缺日截月末](../08-tasks/sync/TASK-0202.md)** · B41 · 105 分钟 · 固定会员 · 复核 D

- 前置　[E03](../08-tasks/backend/TASK-0015.md)、[B40](../08-tasks/integration/TASK-0197.md)
- 交付　第一期末为 2 月 29 日，第二期末恢复到 3 月 31 日同一时刻。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 单元 · [D08](../14-product-decisions.md)

### R41-C

**[TASK-0203 增加 Standard、Pro 固定月卡的版本和权益字段](../08-tasks/backend/TASK-0203.md)** · C41 · 105 分钟 · 固定会员 · 复核 E

- 前置　[C02](../08-tasks/backend/TASK-0008.md)、[X0328](../08-tasks/extensions/X0328/TASK-0328.md)、[C40](../08-tasks/integration/TASK-0198.md)
- 交付　两档均有 BYOK，Standard 没有模型含量，Pro 发 50 元当期权益。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 单元 · [D08](../14-product-decisions.md)

### R41-D

**[TASK-0204 将有效运行时长折算为标准机时，以半个标准机秒为最小计量单位](../08-tasks/backend/TASK-0204.md)** · D41 · 105 分钟 · 固定会员 · 复核 A

- 前置　[A36](../08-tasks/runtime/TASK-0176.md)、[D40](../08-tasks/integration/TASK-0199.md)
- 交付　Large 用去 14400 标准秒，Small 用去 1 标准秒，合计 28802 个半秒。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 单元 · [D09](../14-product-decisions.md)

### R41-E

**[TASK-0205 扩展会员当前档、到期时间、BYOK 资格和当期模型余量投影](../08-tasks/backend/TASK-0205.md)** · E41 · 95 分钟 · 固定会员 · 复核 B

- 前置　[E02](../08-tasks/backend/TASK-0010.md)、[X0290](../08-tasks/extensions/X0290/TASK-0290.md)、[E40](../08-tasks/integration/TASK-0200.md)
- 交付　显示 Pro 剩余 43 元模型权益和真实期末，续期方式为手动。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 契约 · [D08 / D10](../14-product-decisions.md)

## R42

**第 53 批 · 试用资格、到期访问与手动续费报价** · M2 固定会员 · 每人至多 120 分钟

### R42-A

**[TASK-0206 锁所有者复用试用历史，国内仅发一次 7 天 BYOK，取消邀请延长](../08-tasks/database/TASK-0206.md)** · A42 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A41](../08-tasks/database/TASK-0201.md)
- 交付　同一所有者只有一个领取结果，结束于 1 月 8 日 11 点。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D10](../14-product-decisions.md)

### R42-B

**[TASK-0207 按生效区间判断有无会员与可用权益，单列本金资格](../08-tasks/backend/TASK-0207.md)** · B42 · 105 分钟 · 固定会员 · 复核 D

- 前置　[B41](../08-tasks/sync/TASK-0202.md)、[E41](../08-tasks/backend/TASK-0205.md)
- 交付　期末前有 BYOK，恰好期末没有 BYOK，本金仍可用。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 单元 · [D02 / D08](../14-product-decisions.md)

### R42-C

**[TASK-0208 固定期限新购和手动续费生成目标区间及权益版本](../08-tasks/backend/TASK-0208.md)** · C42 · 105 分钟 · 固定会员 · 复核 E

- 前置　[B41](../08-tasks/sync/TASK-0202.md)、[C41](../08-tasks/backend/TASK-0203.md)
- 交付　提前付款从 2 月 28 日顺延至 3 月 31 日，独立过期重购从新付款日算。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 单元 · [D08](../14-product-decisions.md)

### R42-D

**[TASK-0209 为人民币会员计算标准机秒池，按月界重置](../08-tasks/database/TASK-0209.md)** · D42 · 115 分钟 · 固定会员 · 复核 A

- 前置　[C35](../08-tasks/backend/TASK-0173.md)、[D41](../08-tasks/backend/TASK-0204.md)
- 交付　当月剩余 28800 标准秒，下一已付服务月重置为 36000。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R42-E

**[TASK-0210 按服务端可售列表提供两档手动月卡选择](../08-tasks/frontend/TASK-0210.md)** · E42 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E12](../08-tasks/frontend/TASK-0060.md)、[C41](../08-tasks/backend/TASK-0203.md)、[E41](../08-tasks/backend/TASK-0205.md)
- 交付　两条月价准确，Pro 显示含当期 50 元，无年价或默认续费。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · Web · [D08](../14-product-decisions.md)

## S12

**第 54 批 · 增补，安排在 R42 之后** · M2 固定会员 · 每人至多 120 分钟

### S12-A

**[TASK-0336 固化试用来源与服务期发放键](../08-tasks/extensions/X0336/TASK-0336.md)** · X0336 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A41](../08-tasks/database/TASK-0201.md)、[A42](../08-tasks/database/TASK-0206.md)
- 交付　同一所有者一次试用，同一 ct1 当月一次权益，下一合法服务月使用独立键。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 迁移 · [D08 / D10](../14-product-decisions.md)

### S12-B

**[TASK-0337 对齐启动、同意和执行时的出资资格](../08-tasks/extensions/X0337/TASK-0337.md)** · X0337 · 110 分钟 · 固定会员 · 复核 D

- 前置　[C36](../08-tasks/backend/TASK-0178.md)、[B42](../08-tasks/backend/TASK-0207.md)
- 交付　允许已授权的 10 元本金用于平台调用，BYOK 到期维持受限，不自动换来源。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 离线 · [D02 / D08](../14-product-decisions.md)

### S12-C

**[TASK-0338 把两档月卡接到版本化商品发布](../08-tasks/extensions/X0338/TASK-0338.md)** · X0338 · 115 分钟 · 固定会员 · 复核 E

- 前置　[X0328](../08-tasks/extensions/X0328/TASK-0328.md)、[X0333](../08-tasks/extensions/X0333/TASK-0333.md)、[C42](../08-tasks/backend/TASK-0208.md)
- 交付　审核样例显示 6900 分对应 50000000 微元当月模型权益。未核机时不得作对外承诺，也不得擅自删减已批准条款来发布。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D11](../14-product-decisions.md)

### S12-D

**[TASK-0339 让电脑保留策略识别已付人民币服务期](../08-tasks/extensions/X0339/TASK-0339.md)** · X0339 · 115 分钟 · 固定会员 · 复核 A

- 前置　[A41](../08-tasks/database/TASK-0201.md)、[D42](../08-tasks/database/TASK-0209.md)
- 交付　当前 home 不应进入待清理集合，余额为零不取消当期保护。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### S12-E

**[TASK-0340 移动端提交经授权的成员月预算](../08-tasks/extensions/X0340/TASK-0340.md)** · X0340 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E07](../08-tasks/frontend/TASK-0035.md)、[E18](../08-tasks/backend/TASK-0090.md)、[E36](../08-tasks/frontend/TASK-0180.md)
- 交付　12.34 元提交为 1234 分，持久额度 12340000 微元，版本 7 不能重复覆盖。
- 验收　[J03 组织与预算授权](acceptance.md#j03) · 移动 · [D01 / D06](../14-product-decisions.md)

## R43

**第 55 批 · 月卡履约与七天试用** · M2 固定会员 · 每人至多 120 分钟

### R43-A

**[TASK-0211 在订单事务写入唯一服务期并更新当前权益版本](../08-tasks/database/TASK-0211.md)** · A43 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A37](../08-tasks/recovery/TASK-0181.md)、[A41](../08-tasks/database/TASK-0201.md)、[A42](../08-tasks/database/TASK-0206.md)、[C42](../08-tasks/backend/TASK-0208.md)、[X0336](../08-tasks/extensions/X0336/TASK-0336.md)
- 交付　同一服务期只有一次履约，第二笔实付获独立待退记录。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R43-B

**[TASK-0212 受管和个人选模分别应用会员、试用及本金资格](../08-tasks/backend/TASK-0212.md)** · B43 · 110 分钟 · 固定会员 · 复核 D

- 前置　[B14](../08-tasks/runtime/TASK-0067.md)、[C36](../08-tasks/backend/TASK-0178.md)、[B42](../08-tasks/backend/TASK-0207.md)、[X0337](../08-tasks/extensions/X0337/TASK-0337.md)
- 交付　有已授权本金可选受管模型，未获得会员时个人出资路径拒绝。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 离线 · [D02 / D08](../14-product-decisions.md)

### R43-C

**[TASK-0213 将国内领取试用接到组织所有者入口，不生成代扣](../08-tasks/backend/TASK-0213.md)** · C43 · 115 分钟 · 固定会员 · 复核 E

- 前置　[X0299](../08-tasks/extensions/X0299/TASK-0299.md)、[C36](../08-tasks/backend/TASK-0178.md)、[A42](../08-tasks/database/TASK-0206.md)、[B42](../08-tasks/backend/TASK-0207.md)、[X0336](../08-tasks/extensions/X0336/TASK-0336.md)
- 交付　返回一次 7 天资格，原有 10 元本金独立，无新支付订单或协议。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D10](../14-product-decisions.md)

### R43-D

**[TASK-0214 汇总后台实际运行时间与标准机时余额，复用已有闲置策略](../08-tasks/sync/TASK-0214.md)** · D43 · 115 分钟 · 固定会员 · 复核 A

- 前置　[D42](../08-tasks/database/TASK-0209.md)
- 交付　前台和后台计入 2700 秒，睡眠不计，剩余 33300 秒。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R43-E

**[TASK-0215 呈现按量、BYOK 试用和月卡的不同可用操作](../08-tasks/frontend/TASK-0215.md)** · E43 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E38](../08-tasks/frontend/TASK-0190.md)、[B42](../08-tasks/backend/TASK-0207.md)、[E42](../08-tasks/frontend/TASK-0210.md)、[X0337](../08-tasks/extensions/X0337/TASK-0337.md)
- 交付　试用中只给当前结束时间和允许动作，激活 Pro 后能看到 50 元当期权益。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · Web · [D08 / D10](../14-product-decisions.md)

## R44

**第 56 批 · 当期额度、超额保护与资源耗尽** · M2 固定会员 · 每人至多 120 分钟

### R44-A

**[TASK-0216 为单一 Pro 月槽发放有期限的 ¥50 批次，使用来源唯一键](../08-tasks/database/TASK-0216.md)** · A44 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A22](../08-tasks/database/TASK-0106.md)、[A33](../08-tasks/recovery/TASK-0161.md)、[A43](../08-tasks/database/TASK-0211.md)
- 交付　100 次重放仍只有一个 50000000 微元的限期批次。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R44-B

**[TASK-0217 从服务端资金选择带入是否允许用本金补足](../08-tasks/backend/TASK-0217.md)** · B44 · 115 分钟 · 固定会员 · 复核 D

- 前置　[A22](../08-tasks/database/TASK-0106.md)、[B24](../08-tasks/runtime/TASK-0117.md)、[A26](../08-tasks/database/TASK-0126.md)、[B43](../08-tasks/backend/TASK-0212.md)
- 交付　先用 600000 微元权益，再用获准的 400000 微元本金。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D02 / D08](../14-product-decisions.md)

### R44-C

**[TASK-0218 获胜订单按商品类别选择会员服务期或充值，传递已购权益计划](../08-tasks/backend/TASK-0218.md)** · C44 · 115 分钟 · 固定会员 · 复核 E

- 前置　[C34](../08-tasks/sync/TASK-0168.md)、[C41](../08-tasks/backend/TASK-0203.md)、[C42](../08-tasks/backend/TASK-0208.md)、[X0338](../08-tasks/extensions/X0338/TASK-0338.md)、[A43](../08-tasks/database/TASK-0211.md)
- 交付　仅产生服务期和月度权益计划，不走充值本金写入。Standard 仅产生期限。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R44-D

**[TASK-0219 为电脑启动和恢复复用同一时长资格检查，沿用现有闲置休眠策略](../08-tasks/database/TASK-0219.md)** · D44 · 115 分钟 · 固定会员 · 复核 A

- 前置　[D42](../08-tasks/database/TASK-0209.md)、[X0339](../08-tasks/extensions/X0339/TASK-0339.md)、[D43](../08-tasks/sync/TASK-0214.md)
- 交付　只能再运行 30 秒实际 Large 时间，到时按现有调度停止继续使用。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R44-E

**[TASK-0220 按标准机时展示当期用量与可用机型，区分待开放状态](../08-tasks/frontend/TASK-0220.md)** · E44 · 115 分钟 · 固定会员 · 复核 B

- 前置　[D43](../08-tasks/sync/TASK-0214.md)
- 交付　展示已用 4 标准机时、剩余 6 标准机时，机型可区分。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · Web · [D09](../14-product-decisions.md)

## R45

**第 57 批 · 按月发放补偿与资源边界** · M2 固定会员 · 每人至多 120 分钟

### R45-A

**[TASK-0221 为当期发放绑定同事务权益键和补发任务，按原锚点判有效](../08-tasks/database/TASK-0221.md)** · A45 · 115 分钟 · 固定会员 · 复核 C

- 前置　[X0336](../08-tasks/extensions/X0336/TASK-0336.md)、[A43](../08-tasks/database/TASK-0211.md)、[A44](../08-tasks/database/TASK-0216.md)、[C44](../08-tasks/backend/TASK-0218.md)
- 交付　两次并发读取只有一个有效月度批次，当前可用，不需等待扫表。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R45-B

**[TASK-0222 在现有赠额入口原子检查定向活动总额和单人次数，写带期限的一个批次](../08-tasks/database/TASK-0222.md)** · B45 · 115 分钟 · 固定会员 · 复核 D

- 前置　[C43](../08-tasks/backend/TASK-0213.md)
- 交付　首次生成 2 元限期批次，活动余量归零，不能退款或解锁首购。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D10](../14-product-decisions.md)

### R45-C

**[TASK-0223 只允许创建期末换档预约并校验当前权益版本](../08-tasks/backend/TASK-0223.md)** · C45 · 115 分钟 · 固定会员 · 复核 E

- 前置　[C42](../08-tasks/backend/TASK-0208.md)、[X0338](../08-tasks/extensions/X0338/TASK-0338.md)、[C44](../08-tasks/backend/TASK-0218.md)
- 交付　本期继续按 Pro 服务，下期仅在按新档支付后生效。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R45-D

**[TASK-0224 核对国内模型账与独立媒体权益来源，默认无额外付费媒体预算](../08-tasks/database/TASK-0224.md)** · D45 · 115 分钟 · 固定会员 · 复核 A

- 前置　[D44](../08-tasks/database/TASK-0219.md)
- 交付　仅在媒体账内记录一次，模型钱包仍为 9000000 微元。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R45-E

**[TASK-0225 移动端读取月卡权益、用量、到期日，按分发能力展示](../08-tasks/frontend/TASK-0225.md)** · E45 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E17](../08-tasks/frontend/TASK-0085.md)、[E35](../08-tasks/frontend/TASK-0175.md)、[X0340](../08-tasks/extensions/X0340/TASK-0340.md)、[E43](../08-tasks/frontend/TASK-0215.md)、[E44](../08-tasks/frontend/TASK-0220.md)
- 交付　商店展示自己的商品价格、恢复入口和期末，已付权益与后端一致。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 移动 · [D08 / D09](../14-product-decisions.md)

## R46

**第 58 批 · 合同有效期、赠送和会员冲突** · M2 固定会员 · 每人至多 120 分钟

### R46-A

**[TASK-0226 读取合同时按已付区间判访问，调用已建好的月槽补发入口](../08-tasks/database/TASK-0226.md)** · A46 · 115 分钟 · 固定会员 · 复核 C

- 前置　[A42](../08-tasks/database/TASK-0206.md)、[A45](../08-tasks/database/TASK-0221.md)
- 交付　即使后台未执行，3 月 1 日零点也无已过期权限，当前有效期可幂等补发。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R46-B

**[TASK-0227 接入命名活动的定向发放并复用领取历史](../08-tasks/backend/TASK-0227.md)** · B46 · 115 分钟 · 固定会员 · 复核 D

- 前置　[X0288](../08-tasks/extensions/X0288/TASK-0288.md)、[D36](../08-tasks/backend/TASK-0179.md)、[B45](../08-tasks/database/TASK-0222.md)
- 交付　只有获准的定向名单且在期内可得一次 1 元，不增加充值本金。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D10](../14-product-decisions.md)

### R46-C

**[TASK-0228 国内开单前检查活动商店订阅，按原渠道限制操作](../08-tasks/backend/TASK-0228.md)** · C46 · 115 分钟 · 固定会员 · 复核 E

- 前置　[A43](../08-tasks/database/TASK-0211.md)、[C45](../08-tasks/backend/TASK-0223.md)
- 交付　商店有效期内不建立国内重复会员，核实期末后才可新购。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D11](../14-product-decisions.md)

### R46-D

**[TASK-0229 从国内资源档移除语音、媒体的旧比例推导，按独立授权处理](../08-tasks/database/TASK-0229.md)** · D46 · 115 分钟 · 固定会员 · 复核 A

- 前置　[D44](../08-tasks/database/TASK-0219.md)、[D45](../08-tasks/database/TASK-0224.md)
- 交付　默认无附送付费语音或媒体资源，已核准独立权益保持自身上限。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R46-E

**[TASK-0230 根据合同来源选择已有提醒键和格式化日期金额占位符](../08-tasks/sync/TASK-0230.md)** · E46 · 105 分钟 · 固定会员 · 复核 B

- 前置　[X0298](../08-tasks/extensions/X0298/TASK-0298.md)、[C45](../08-tasks/backend/TASK-0223.md)
- 交付　复用手动到期适用的邮件键和正确币种、日期，缺键时明确列为待配。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 单元 · [D08](../14-product-decisions.md)

## S13

**第 59 批 · 增补，安排在 R46 之后** · M2 固定会员 · 每人至多 120 分钟

### S13-A

**[TASK-0341 注册服务月补发并测试进程重启](../08-tasks/extensions/X0341/TASK-0341.md)** · X0341 · 115 分钟 · 固定会员 · 复核 C

- 前置　[X0329](../08-tasks/extensions/X0329/TASK-0329.md)、[C35](../08-tasks/backend/TASK-0173.md)、[D38](../08-tasks/runtime/TASK-0189.md)、[C44](../08-tasks/backend/TASK-0218.md)、[A45](../08-tasks/database/TASK-0221.md)、[A46](../08-tasks/database/TASK-0226.md)
- 交付　二月 Pro 只增加一份当期权益，上月重放不增加当前可用。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D10](../14-product-decisions.md)

### S13-B

**[TASK-0342 区分 Pro 当月额度与更晚到期赠额](../08-tasks/extensions/X0342/TASK-0342.md)** · X0342 · 115 分钟 · 固定会员 · 复核 D

- 前置　[A34](../08-tasks/recovery/TASK-0166.md)、[A39](../08-tasks/integration/TASK-0191.md)、[B44](../08-tasks/backend/TASK-0217.md)、[A45](../08-tasks/database/TASK-0221.md)、[A46](../08-tasks/database/TASK-0226.md)
- 交付　当月权益总额 50 元，重置日为 2 月 1 日。另 2 元赠额及其 3 月 1 日期限独立显示。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D02 / D08](../14-product-decisions.md)

### S13-C

**[TASK-0343 在组织路由公开试用、手动续购与换档意图](../08-tasks/extensions/X0343/TASK-0343.md)** · X0343 · 115 分钟 · 固定会员 · 复核 E

- 前置　[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0330](../08-tasks/extensions/X0330/TASK-0330.md)、[C38](../08-tasks/backend/TASK-0188.md)、[C43](../08-tasks/backend/TASK-0213.md)、[B44](../08-tasks/backend/TASK-0217.md)、[C45](../08-tasks/backend/TASK-0223.md)、[A46](../08-tasks/database/TASK-0226.md)、[C46](../08-tasks/backend/TASK-0228.md)
- 交付　合同版本 v2 的预约只影响下一期，任务资金同意独立保存，不立即修改本期权益。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D02 / D08 / D10](../14-product-decisions.md)

### S13-D

**[TASK-0344 避免关闭收款时把电脑与媒体解释为免费](../08-tasks/extensions/X0344/TASK-0344.md)** · X0344 · 115 分钟 · 固定会员 · 复核 A

- 前置　[X0339](../08-tasks/extensions/X0339/TASK-0339.md)、[D44](../08-tasks/database/TASK-0219.md)、[D45](../08-tasks/database/TASK-0224.md)、[D46](../08-tasks/database/TASK-0229.md)
- 交付　国内电脑、语音和媒体均不得因停收而放开，模型本金没有资源扣费。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### S13-E

**[TASK-0345 明确选择用完权益后是否继续扣本金](../08-tasks/extensions/X0345/TASK-0345.md)** · X0345 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E43](../08-tasks/frontend/TASK-0215.md)、[B44](../08-tasks/backend/TASK-0217.md)、[E45](../08-tasks/frontend/TASK-0225.md)、[A46](../08-tasks/database/TASK-0226.md)
- 交付　未同意时继续暂停，只有服务端返回当前任务已获准才可使用本金。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · Web · [D02 / D08](../14-product-decisions.md)

## R47

**第 60 批 · 续期、会员退款和试用回归** · M2 固定会员 · 每人至多 120 分钟

### R47-A

**[TASK-0231 重放月末、闰日、提前续费和过期再购的完整读取路径](../08-tasks/integration/TASK-0231.md)** · A47 · 115 分钟 · 固定会员 · 复核 C

- 前置　[X0336](../08-tasks/extensions/X0336/TASK-0336.md)、[A45](../08-tasks/database/TASK-0221.md)、[A46](../08-tasks/database/TASK-0226.md)、[X0341](../08-tasks/extensions/X0341/TASK-0341.md)
- 交付　合同每期按原锚点取月末，提前续费不截短已付天数，新旧区间无交叠。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08](../14-product-decisions.md)

### R47-B

**[TASK-0232 从公开试用入口验证所有者换组织、邀请和取消](../08-tasks/integration/TASK-0232.md)** · B47 · 115 分钟 · 固定会员 · 复核 D

- 前置　[B43](../08-tasks/backend/TASK-0212.md)、[B46](../08-tasks/backend/TASK-0227.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)
- 交付　只领一次，七天后不能使用 BYOK，1 元旧本金仍可按授权使用。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D02 / D10](../14-product-decisions.md)

### R47-C

**[TASK-0233 区分会员订单与充值本金退款，会员权益争议转人工](../08-tasks/backend/TASK-0233.md)** · C47 · 115 分钟 · 固定会员 · 复核 E

- 前置　[A28](../08-tasks/database/TASK-0136.md)、[C33](../08-tasks/recovery/TASK-0163.md)、[A45](../08-tasks/database/TASK-0221.md)、[C46](../08-tasks/backend/TASK-0228.md)
- 交付　已使用的会员退款送人工，保留合同及用量，不对当期含量退现金。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D12](../14-product-decisions.md)

### R47-D

**[TASK-0234 复核四机型、后台运行、休眠和耗尽的真实额度读取](../08-tasks/integration/TASK-0234.md)** · D47 · 115 分钟 · 固定会员 · 复核 A

- 前置　[X0339](../08-tasks/extensions/X0339/TASK-0339.md)、[D43](../08-tasks/sync/TASK-0214.md)、[D44](../08-tasks/database/TASK-0219.md)、[D46](../08-tasks/database/TASK-0229.md)、[X0344](../08-tasks/extensions/X0344/TASK-0344.md)
- 交付　四个独立样本分别消耗 1800、3600、7200、14400 标准秒，休眠不加计。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 实库 · [D09](../14-product-decisions.md)

### R47-E

**[TASK-0235 接期末换档操作，手动续费用当前合同确认，复用现有下单入口](../08-tasks/frontend/TASK-0235.md)** · E47 · 115 分钟 · 固定会员 · 复核 B

- 前置　[E42](../08-tasks/frontend/TASK-0210.md)、[E45](../08-tasks/frontend/TASK-0225.md)、[E46](../08-tasks/sync/TASK-0230.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[X0345](../08-tasks/extensions/X0345/TASK-0345.md)
- 交付　用户能分辨现有权益与拟购档位，只有服务端确认后才展示新服务期。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · Web · [D08 / D11](../14-product-decisions.md)

## R48

**第 61 批 · 固定会员阶段验收** · M2 固定会员 · 每人至多 120 分钟

### R48-A

**[TASK-0236 验证 Standard、Pro 支付、退款转核与到期读链路](../08-tasks/integration/TASK-0236.md)** · A48 · 115 分钟 · 固定会员 · 复核 C

- 前置　[X0299](../08-tasks/extensions/X0299/TASK-0299.md)、[X0341](../08-tasks/extensions/X0341/TASK-0341.md)、[X0342](../08-tasks/extensions/X0342/TASK-0342.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[A47](../08-tasks/integration/TASK-0231.md)、[C47](../08-tasks/backend/TASK-0233.md)
- 交付　一段已付服务期和 50000000 微元模型权益，原本金仍为 3000000 微元。Standard 对照无模型含量。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D12](../14-product-decisions.md)

### R48-B

**[TASK-0237 验证批次消耗顺序与释放不复活过期额度，分开复用现有调用样例](../08-tasks/integration/TASK-0237.md)** · B48 · 115 分钟 · 固定会员 · 复核 D

- 前置　[B39](../08-tasks/integration/TASK-0192.md)、[B44](../08-tasks/backend/TASK-0217.md)、[A45](../08-tasks/database/TASK-0221.md)、[X0342](../08-tasks/extensions/X0342/TASK-0342.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[X0345](../08-tasks/extensions/X0345/TASK-0345.md)、[B47](../08-tasks/integration/TASK-0232.md)
- 交付　先用 1 元当期、2 元赠额、1 元本金，过期部分释放后不复活。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D02 / D08](../14-product-decisions.md)

### R48-C

**[TASK-0238 模拟商店并存、到期换档与续费回调交叉](../08-tasks/integration/TASK-0238.md)** · C48 · 115 分钟 · 固定会员 · 复核 E

- 前置　[C43](../08-tasks/backend/TASK-0213.md)、[C45](../08-tasks/backend/TASK-0223.md)、[C46](../08-tasks/backend/TASK-0228.md)、[X0342](../08-tasks/extensions/X0342/TASK-0342.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[C47](../08-tasks/backend/TASK-0233.md)
- 交付　期末且新付款已确认才切换一次，原商店晚到信息不抹去新合同。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 实库 · [D08 / D11](../14-product-decisions.md)

### R48-D

**[TASK-0239 按试算数据核两档可用成本并列明实际报价证据缺口，不能自行发布时长](../08-tasks/integration/TASK-0239.md)** · D48 · 95 分钟 · 固定会员 · 复核 A

- 前置　[A36](../08-tasks/runtime/TASK-0176.md)、[X0344](../08-tasks/extensions/X0344/TASK-0344.md)、[D47](../08-tasks/integration/TASK-0234.md)
- 交付　两档资源和其他可变成本可用 23.20 元、约 19.49 元。每小时 2 元满用时 Pro 暂缓。
- 验收　[J14 电脑与独立资源](acceptance.md#j14) · 复核 · [D04 / D09](../14-product-decisions.md)

### R48-E

**[TASK-0240 复核多端会员、授权恢复、7 天试用和手动续期验收证据](../08-tasks/integration/TASK-0240.md)** · E48 · 95 分钟 · 固定会员 · 复核 B

- 前置　[E40](../08-tasks/integration/TASK-0200.md)、[X0340](../08-tasks/extensions/X0340/TASK-0340.md)、[E45](../08-tasks/frontend/TASK-0225.md)、[X0345](../08-tasks/extensions/X0345/TASK-0345.md)、[E47](../08-tasks/frontend/TASK-0235.md)
- 交付　列出试用、年末月界、付款、补发、到期与资源证据，未开放商店可独立保持关闭。
- 验收　[J13 月卡与七天试用](acceptance.md#j13) · 复核 · [D08 / D10](../14-product-decisions.md)

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
