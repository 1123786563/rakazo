# 五人排班表

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

纵向查看个人顺序，横向查看同批交付。每格直达独立任务书。点击定位号查看原卡和插入位置。A–E 是建议分工，默认复核依次为 C、D、E、A、B。每人每轮最多两小时，复核、等待、返工与外部审批另计。

## 基础契约与账户

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | [R01](01-foundation.md#r01) | [A01 分转微元](../08-tasks/backend/TASK-0001.md) | [B01 四项销售价](../08-tasks/runtime/TASK-0002.md) | [C01 首购档位](../08-tasks/backend/TASK-0003.md) | [D01 核对到账事实](../08-tasks/backend/TASK-0004.md) | [E01 金额显示](../08-tasks/frontend/TASK-0005.md) |
| 02 | [R02](01-foundation.md#r02) | [A02 钱包币种](../08-tasks/database/TASK-0006.md) | [B02 受限商品列表](../08-tasks/runtime/TASK-0007.md) | [C02 商品版本](../08-tasks/backend/TASK-0008.md) | [D02 支付类型](../08-tasks/backend/TASK-0009.md) | [E02 余额契约](../08-tasks/backend/TASK-0010.md) |
| 03 | [R03](01-foundation.md#r03) | [A03 成员授权](../08-tasks/database/TASK-0011.md) | [B03 定标乘法](../08-tasks/backend/TASK-0012.md) | [C03 预算空值](../08-tasks/backend/TASK-0013.md) | [D03 SDK 选型](../08-tasks/integration/TASK-0014.md) | [E03 会员入口资格](../08-tasks/backend/TASK-0015.md) |
| 04 | [S01](01-foundation.md#s01) | [X0281 分币种限额](../08-tasks/extensions/X0281/TASK-0281.md) | [X0282 计量入口](../08-tasks/extensions/X0282/TASK-0282.md) | [X0283 服务能力](../08-tasks/extensions/X0283/TASK-0283.md) | [X0284 微信依赖](../08-tasks/extensions/X0284/TASK-0284.md) | [X0285 选模报价](../08-tasks/extensions/X0285/TASK-0285.md) |
| 05 | [R04](01-foundation.md#r04) | [A04 分录触发器](../08-tasks/database/TASK-0016.md) | [B04 别名去重](../08-tasks/runtime/TASK-0017.md) | [C04 购买意图摘要](../08-tasks/backend/TASK-0018.md) | [D04 支付宝元转分](../08-tasks/backend/TASK-0019.md) | [E04 订单类型声明](../08-tasks/backend/TASK-0020.md) |
| 06 | [R05](01-foundation.md#r05) | [A05 其他审计币种](../08-tasks/database/TASK-0021.md) | [B05 目录接口](../08-tasks/backend/TASK-0022.md) | [C05 当日限额](../08-tasks/backend/TASK-0023.md) | [D05 微信订单总额](../08-tasks/backend/TASK-0024.md) | [E05 充值选择](../08-tasks/frontend/TASK-0025.md) |
| 07 | [S02](01-foundation.md#s02) | [X0286 部署代次](../08-tasks/extensions/X0286/TASK-0286.md) | [X0287 报价比对](../08-tasks/extensions/X0287/TASK-0287.md) | [X0288 旧码隔离](../08-tasks/extensions/X0288/TASK-0288.md) | [X0289 真实升级](../08-tasks/extensions/X0289/TASK-0289.md) | [X0290 金额状态](../08-tasks/extensions/X0290/TASK-0290.md) |
| 08 | [R06](01-foundation.md#r06) | [A06 商品和订单](../08-tasks/database/TASK-0026.md) | [B06 VK 读目录](../08-tasks/runtime/TASK-0027.md) | [C06 三类权限](../08-tasks/backend/TASK-0028.md) | [D06 微信通知校验](../08-tasks/backend/TASK-0029.md) | [E06 结账动作](../08-tasks/frontend/TASK-0030.md) |
| 09 | [R07](01-foundation.md#r07) | [A07 订单租户限制](../08-tasks/database/TASK-0031.md) | [B07 受管凭证引用](../08-tasks/runtime/TASK-0032.md) | [C07 首充事实](../08-tasks/database/TASK-0033.md) | [D07 支付宝依赖](../08-tasks/backend/TASK-0034.md) | [E07 移动成员预算](../08-tasks/frontend/TASK-0035.md) |
| 10 | [R08](01-foundation.md#r08) | [A08 支付尝试及流水](../08-tasks/database/TASK-0036.md) | [B08 多租户缓存](../08-tasks/runtime/TASK-0037.md) | [C08 订单重入](../08-tasks/database/TASK-0038.md) | [D08 微信成功事实](../08-tasks/backend/TASK-0039.md) | [E08 可用与冻结](../08-tasks/frontend/TASK-0040.md) |
| 11 | [R09](01-foundation.md#r09) | [A09 通知与退款表](../08-tasks/database/TASK-0041.md) | [B09 受管连接](../08-tasks/runtime/TASK-0042.md) | [C09 商户单号](../08-tasks/backend/TASK-0043.md) | [D09 支付宝验签](../08-tasks/backend/TASK-0044.md) | [E09 权益入口](../08-tasks/frontend/TASK-0045.md) |
| 12 | [S03](01-foundation.md#s03) | [X0291 并发开户](../08-tasks/extensions/X0291/TASK-0291.md) | [X0292 网关装配](../08-tasks/extensions/X0292/TASK-0292.md) | [X0293 清单奖励](../08-tasks/extensions/X0293/TASK-0293.md) | [X0294 推荐分佣](../08-tasks/extensions/X0294/TASK-0294.md) | [X0295 清单入口](../08-tasks/extensions/X0295/TASK-0295.md) |
| 13 | [R10](01-foundation.md#r10) | [A10 组织 VK 绑定](../08-tasks/database/TASK-0046.md) | [B10 角色模型列表](../08-tasks/runtime/TASK-0047.md) | [C10 订单路由](../08-tasks/backend/TASK-0048.md) | [D10 支付宝事实](../08-tasks/backend/TASK-0049.md) | [E10 订单结果页](../08-tasks/frontend/TASK-0050.md) |

## 订单与资金授权

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 14 | [R11](02-authorization.md#r11) | [A11 报价持久化](../08-tasks/database/TASK-0051.md) | [B11 读取活动VK](../08-tasks/runtime/TASK-0052.md) | [C11 渠道注册接口](../08-tasks/backend/TASK-0053.md) | [D11 Native 下单](../08-tasks/backend/TASK-0054.md) | [E11 订单变更通知](../08-tasks/database/TASK-0055.md) |
| 15 | [R12](02-authorization.md#r12) | [A12 客户实扣字段](../08-tasks/database/TASK-0056.md) | [B12 切换VK代次](../08-tasks/runtime/TASK-0057.md) | [C12 成员预算授权](../08-tasks/database/TASK-0058.md) | [D12 二维码失效](../08-tasks/backend/TASK-0059.md) | [E12 月价显示](../08-tasks/frontend/TASK-0060.md) |
| 16 | [S04](02-authorization.md#s04) | [X0296 历史同步](../08-tasks/extensions/X0296/TASK-0296.md) | [X0297 旧绑定查证](../08-tasks/extensions/X0297/TASK-0297.md) | [X0298 邮件资格](../08-tasks/extensions/X0298/TASK-0298.md) | [X0299 旧激活隔离](../08-tasks/extensions/X0299/TASK-0299.md) | [X0300 角色资金来源](../08-tasks/extensions/X0300/TASK-0300.md) |
| 17 | [R13](02-authorization.md#r13) | [A13 任务授权表](../08-tasks/database/TASK-0061.md) | [B13 保存模型角色](../08-tasks/runtime/TASK-0062.md) | [C13 通知路由](../08-tasks/backend/TASK-0063.md) | [D13 支付宝网页支付](../08-tasks/backend/TASK-0064.md) | [E13 重读订单](../08-tasks/frontend/TASK-0065.md) |
| 18 | [R14](02-authorization.md#r14) | [A14 本金与批次](../08-tasks/database/TASK-0066.md) | [B14 运行时选模](../08-tasks/runtime/TASK-0067.md) | [C14 通知去重](../08-tasks/database/TASK-0068.md) | [D14 微信查单](../08-tasks/backend/TASK-0069.md) | [E14 复用购买意图](../08-tasks/frontend/TASK-0070.md) |
| 19 | [R15](02-authorization.md#r15) | [A15 成员预算检查](../08-tasks/database/TASK-0071.md) | [B15 禁止回退](../08-tasks/runtime/TASK-0072.md) | [C15 选定获胜交易](../08-tasks/database/TASK-0073.md) | [D15 支付宝查单](../08-tasks/backend/TASK-0074.md) | [E15 桌面端返回](../08-tasks/frontend/TASK-0075.md) |
| 20 | [R16](02-authorization.md#r16) | [A16 任务剩余额度](../08-tasks/database/TASK-0076.md) | [B16 API与执行端](../08-tasks/runtime/TASK-0077.md) | [C16 充值入账事务](../08-tasks/backend/TASK-0078.md) | [D16 微信关单](../08-tasks/backend/TASK-0079.md) | [E16 移动支付能力](../08-tasks/frontend/TASK-0080.md) |
| 21 | [S05](02-authorization.md#s05) | [X0301 退款预留](../08-tasks/extensions/X0301/TASK-0301.md) | [X0302 选模复核](../08-tasks/extensions/X0302/TASK-0302.md) | [X0303 关闭旧写入](../08-tasks/extensions/X0303/TASK-0303.md) | [X0304 恢复任务表](../08-tasks/extensions/X0304/TASK-0304.md) | [X0305 移动端选模](../08-tasks/extensions/X0305/TASK-0305.md) |
| 22 | [R17](02-authorization.md#r17) | [A17 个人累计限额](../08-tasks/database/TASK-0081.md) | [B17 关联请求标识](../08-tasks/runtime/TASK-0082.md) | [C17 通知受理](../08-tasks/backend/TASK-0083.md) | [D17 支付宝关单](../08-tasks/backend/TASK-0084.md) | [E17 移动余额](../08-tasks/frontend/TASK-0085.md) |
| 23 | [R18](02-authorization.md#r18) | [A18 初始化上限](../08-tasks/database/TASK-0086.md) | [B18 子任务继承](../08-tasks/runtime/TASK-0087.md) | [C18 备份任务键](../08-tasks/recovery/TASK-0088.md) | [D18 渠道配置校验](../08-tasks/backend/TASK-0089.md) | [E18 预算权限复核](../08-tasks/backend/TASK-0090.md) |
| 24 | [R19](02-authorization.md#r19) | [A19 金额预占](../08-tasks/database/TASK-0091.md) | [B19 用量归一](../08-tasks/runtime/TASK-0092.md) | [C19 API装配](../08-tasks/backend/TASK-0093.md) | [D19 渠道能力注册](../08-tasks/backend/TASK-0094.md) | [E19 退款尾差](../08-tasks/backend/TASK-0095.md) |
| 25 | [S06](02-authorization.md#s06) | [X0306 启动恢复宿主](../08-tasks/extensions/X0306/TASK-0306.md) | [X0307 传输关联](../08-tasks/extensions/X0307/TASK-0307.md) | [X0308 换渠道重入](../08-tasks/extensions/X0308/TASK-0308.md) | [X0309 微信主动响应](../08-tasks/extensions/X0309/TASK-0309.md) | [X0310 支付宝主动响应](../08-tasks/extensions/X0310/TASK-0310.md) |
| 26 | [R20](02-authorization.md#r20) | [A20 并发上限](../08-tasks/integration/TASK-0096.md) | [B20 费用上界](../08-tasks/runtime/TASK-0097.md) | [C20 立即发起下单](../08-tasks/backend/TASK-0098.md) | [D20 微信退款](../08-tasks/backend/TASK-0099.md) | [E20 提额契约](../08-tasks/backend/TASK-0100.md) |

## 模型实扣与退款

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 27 | [R21](03-settlement.md#r21) | [A21 异常与导入表](../08-tasks/database/TASK-0101.md) | [B21 新旧价判断](../08-tasks/runtime/TASK-0102.md) | [C21 跨日付款](../08-tasks/recovery/TASK-0103.md) | [D21 微信公钥轮换](../08-tasks/backend/TASK-0104.md) | [E21 失效信号](../08-tasks/sync/TASK-0105.md) |
| 28 | [R22](03-settlement.md#r22) | [A22 批次顺序](../08-tasks/database/TASK-0106.md) | [B22 四桶计价](../08-tasks/runtime/TASK-0107.md) | [C22 提额授权](../08-tasks/backend/TASK-0108.md) | [D22 支付宝退款](../08-tasks/backend/TASK-0109.md) | [E22 预算界面](../08-tasks/frontend/TASK-0110.md) |
| 29 | [R23](03-settlement.md#r23) | [A23 结算差额](../08-tasks/database/TASK-0111.md) | [B23 流式计量](../08-tasks/runtime/TASK-0112.md) | [C23 原单补查](../08-tasks/recovery/TASK-0113.md) | [D23 微信退款终态](../08-tasks/backend/TASK-0114.md) | [E23 提额确认](../08-tasks/frontend/TASK-0115.md) |
| 30 | [S07](03-settlement.md#s07) | [X0311 拒绝补账](../08-tasks/extensions/X0311/TASK-0311.md) | [X0312 审核出资](../08-tasks/extensions/X0312/TASK-0312.md) | [X0313 受控结账页](../08-tasks/extensions/X0313/TASK-0313.md) | [X0314 下单接管](../08-tasks/extensions/X0314/TASK-0314.md) | [X0315 流水契约](../08-tasks/extensions/X0315/TASK-0315.md) |
| 31 | [R24](03-settlement.md#r24) | [A24 用量入账](../08-tasks/database/TASK-0116.md) | [B24 客户报价快照](../08-tasks/runtime/TASK-0117.md) | [C24 原单可退额](../08-tasks/database/TASK-0118.md) | [D24 支付宝退款查询](../08-tasks/backend/TASK-0119.md) | [E24 退款范围](../08-tasks/frontend/TASK-0120.md) |
| 32 | [R25](03-settlement.md#r25) | [A25 独占派发](../08-tasks/database/TASK-0121.md) | [B25 主调用接线](../08-tasks/runtime/TASK-0122.md) | [C25 申请与冻结](../08-tasks/database/TASK-0123.md) | [D25 退款能力映射](../08-tasks/backend/TASK-0124.md) | [E25 退款契约](../08-tasks/backend/TASK-0125.md) |
| 33 | [R26](03-settlement.md#r26) | [A26 恢复原预算](../08-tasks/database/TASK-0126.md) | [B26 辅助和备选](../08-tasks/runtime/TASK-0127.md) | [C26 批准后执行](../08-tasks/backend/TASK-0128.md) | [D26 微信账单](../08-tasks/backend/TASK-0129.md) | [E26 申请退款](../08-tasks/frontend/TASK-0130.md) |
| 34 | [R27](03-settlement.md#r27) | [A27 迟到回执](../08-tasks/recovery/TASK-0131.md) | [B27 派发前复核](../08-tasks/runtime/TASK-0132.md) | [C27 退款身份](../08-tasks/backend/TASK-0133.md) | [D27 异常案件](../08-tasks/recovery/TASK-0134.md) | [E27 继续原任务](../08-tasks/frontend/TASK-0135.md) |
| 35 | [S08](03-settlement.md#s08) | [X0316 第二笔原退](../08-tasks/extensions/X0316/TASK-0316.md) | [X0317 重启原号](../08-tasks/extensions/X0317/TASK-0317.md) | [X0318 退款审批](../08-tasks/extensions/X0318/TASK-0318.md) | [X0319 微信退款窗口](../08-tasks/extensions/X0319/TASK-0319.md) | [X0320 支付宝退款终态](../08-tasks/extensions/X0320/TASK-0320.md) |
| 36 | [R28](03-settlement.md#r28) | [A28 退款冲减](../08-tasks/database/TASK-0136.md) | [B28 团队判断](../08-tasks/runtime/TASK-0137.md) | [C28 退款业务入口](../08-tasks/backend/TASK-0138.md) | [D28 支付宝账单](../08-tasks/backend/TASK-0139.md) | [E28 客户用量契约](../08-tasks/backend/TASK-0140.md) |
| 37 | [R29](03-settlement.md#r29) | [A29 分币种审计](../08-tasks/backend/TASK-0141.md) | [B29 摘要计费](../08-tasks/runtime/TASK-0142.md) | [C29 退款补查](../08-tasks/recovery/TASK-0143.md) | [D29 合并账单](../08-tasks/recovery/TASK-0144.md) | [E29 用量统计](../08-tasks/database/TASK-0145.md) |
| 38 | [R30](03-settlement.md#r30) | [A30 三重上限](../08-tasks/integration/TASK-0146.md) | [B30 隔离美元工具](../08-tasks/runtime/TASK-0147.md) | [C30 退款查证处理](../08-tasks/recovery/TASK-0148.md) | [D30 账单版本](../08-tasks/recovery/TASK-0149.md) | [E30 任务消费明细](../08-tasks/frontend/TASK-0150.md) |

## 恢复、对账与按量验收

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 39 | [R31](04-pilot.md#r31) | [A31 网关父子记录](../08-tasks/database/TASK-0151.md) | [B31 限域查日志](../08-tasks/runtime/TASK-0152.md) | [C31 今日可买商品](../08-tasks/backend/TASK-0153.md) | [D31 账单导入](../08-tasks/recovery/TASK-0154.md) | [E31 成员月报](../08-tasks/database/TASK-0155.md) |
| 40 | [S09](04-pilot.md#s09) | [X0321 误扣冲正](../08-tasks/extensions/X0321/TASK-0321.md) | [X0322 日志范围](../08-tasks/extensions/X0322/TASK-0322.md) | [X0323 删除保护](../08-tasks/extensions/X0323/TASK-0323.md) | [X0324 退款账单接管](../08-tasks/extensions/X0324/TASK-0324.md) | [X0325 流水分页](../08-tasks/extensions/X0325/TASK-0325.md) |
| 41 | [R32](04-pilot.md#r32) | [A32 待核计时](../08-tasks/recovery/TASK-0156.md) | [B32 原价补结算](../08-tasks/runtime/TASK-0157.md) | [C32 余额与订单查询](../08-tasks/backend/TASK-0158.md) | [D32 核账命令](../08-tasks/recovery/TASK-0159.md) | [E32 个人限额命令](../08-tasks/backend/TASK-0160.md) |
| 42 | [R33](04-pilot.md#r33) | [A33 释放到期批次](../08-tasks/recovery/TASK-0161.md) | [B33 归属检查](../08-tasks/recovery/TASK-0162.md) | [C33 退款差额](../08-tasks/recovery/TASK-0163.md) | [D33 人工重查](../08-tasks/recovery/TASK-0164.md) | [E33 商店降级](../08-tasks/frontend/TASK-0165.md) |
| 43 | [R34](04-pilot.md#r34) | [A34 24小时释放](../08-tasks/recovery/TASK-0166.md) | [B34 恢复器装配](../08-tasks/recovery/TASK-0167.md) | [C34 提交后通知](../08-tasks/sync/TASK-0168.md) | [D34 账单重查任务](../08-tasks/recovery/TASK-0169.md) | [E34 管理端金额](../08-tasks/backend/TASK-0170.md) |
| 44 | [S10](04-pilot.md#s10) | [X0326 双冻结守恒](../08-tasks/extensions/X0326/TASK-0326.md) | [X0327 待核期限](../08-tasks/extensions/X0327/TASK-0327.md) | [X0328 充值版本](../08-tasks/extensions/X0328/TASK-0328.md) | [X0329 通知接管](../08-tasks/extensions/X0329/TASK-0329.md) | [X0330 流水路由](../08-tasks/extensions/X0330/TASK-0330.md) |
| 45 | [R35](04-pilot.md#r35) | [A35 采购成本字段](../08-tasks/database/TASK-0171.md) | [B35 两个恢复时点](../08-tasks/recovery/TASK-0172.md) | [C35 收款开关](../08-tasks/backend/TASK-0173.md) | [D35 退款乱序](../08-tasks/integration/TASK-0174.md) | [E35 移动前台恢复](../08-tasks/frontend/TASK-0175.md) |
| 46 | [R36](04-pilot.md#r36) | [A36 成本阈值](../08-tasks/runtime/TASK-0176.md) | [B36 成本证据](../08-tasks/runtime/TASK-0177.md) | [C36 旧客户端兼容](../08-tasks/backend/TASK-0178.md) | [D36 隔离美元码](../08-tasks/backend/TASK-0179.md) | [E36 网页成员预算](../08-tasks/frontend/TASK-0180.md) |
| 47 | [R37](04-pilot.md#r37) | [A37 汇率版本](../08-tasks/recovery/TASK-0181.md) | [B37 PI 模型过滤](../08-tasks/runtime/TASK-0182.md) | [C37 双渠道应答](../08-tasks/integration/TASK-0183.md) | [D37 中断恢复](../08-tasks/integration/TASK-0184.md) | [E37 核对 Exact](../08-tasks/integration/TASK-0185.md) |
| 48 | [R38](04-pilot.md#r38) | [A38 Goal 限额衔接](../08-tasks/database/TASK-0186.md) | [B38 旧目录收口](../08-tasks/runtime/TASK-0187.md) | [C38 结账动作返回](../08-tasks/backend/TASK-0188.md) | [D38 每日成本复核](../08-tasks/runtime/TASK-0189.md) | [E38 汇合计费入口](../08-tasks/frontend/TASK-0190.md) |
| 49 | [S11](04-pilot.md#s11) | [X0331 重放审计](../08-tasks/extensions/X0331/TASK-0331.md) | [X0332 重启不重发](../08-tasks/extensions/X0332/TASK-0332.md) | [X0333 商品发布](../08-tasks/extensions/X0333/TASK-0333.md) | [X0334 停售演练](../08-tasks/extensions/X0334/TASK-0334.md) | [X0335 流水明细](../08-tasks/extensions/X0335/TASK-0335.md) |
| 50 | [R39](04-pilot.md#r39) | [A39 账本重放](../08-tasks/integration/TASK-0191.md) | [B39 执行入口验收](../08-tasks/integration/TASK-0192.md) | [C39 微信全流程](../08-tasks/integration/TASK-0193.md) | [D39 支付宝全流程](../08-tasks/integration/TASK-0194.md) | [E39 多端权限回归](../08-tasks/integration/TASK-0195.md) |
| 51 | [R40](04-pilot.md#r40) | [A40 回滚核对](../08-tasks/integration/TASK-0196.md) | [B40 网关差异](../08-tasks/integration/TASK-0197.md) | [C40 微信放行材料](../08-tasks/integration/TASK-0198.md) | [D40 支付宝放行材料](../08-tasks/integration/TASK-0199.md) | [E40 按量发布清单](../08-tasks/integration/TASK-0200.md) |

## 固定期限会员与资源

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 52 | [R41](05-membership.md#r41) | [A41 会员有效期](../08-tasks/database/TASK-0201.md) | [B41 合同月界](../08-tasks/sync/TASK-0202.md) | [C41 两档月价](../08-tasks/backend/TASK-0203.md) | [D41 时长换算](../08-tasks/backend/TASK-0204.md) | [E41 会员契约](../08-tasks/backend/TASK-0205.md) |
| 53 | [R42](05-membership.md#r42) | [A42 试用唯一性](../08-tasks/database/TASK-0206.md) | [B42 权益判定](../08-tasks/backend/TASK-0207.md) | [C42 续费报价](../08-tasks/backend/TASK-0208.md) | [D42 机时池](../08-tasks/database/TASK-0209.md) | [E42 月卡选择](../08-tasks/frontend/TASK-0210.md) |
| 54 | [S12](05-membership.md#s12) | [X0336 领取与发放键](../08-tasks/extensions/X0336/TASK-0336.md) | [X0337 出资资格](../08-tasks/extensions/X0337/TASK-0337.md) | [X0338 月卡发布](../08-tasks/extensions/X0338/TASK-0338.md) | [X0339 电脑保留](../08-tasks/extensions/X0339/TASK-0339.md) | [X0340 移动端调额](../08-tasks/extensions/X0340/TASK-0340.md) |
| 55 | [R43](05-membership.md#r43) | [A43 会员履约](../08-tasks/database/TASK-0211.md) | [B43 会员选模](../08-tasks/backend/TASK-0212.md) | [C43 试用领取](../08-tasks/backend/TASK-0213.md) | [D43 运行时长](../08-tasks/sync/TASK-0214.md) | [E43 会员操作](../08-tasks/frontend/TASK-0215.md) |
| 56 | [R44](05-membership.md#r44) | [A44 Pro月度批次](../08-tasks/database/TASK-0216.md) | [B44 续扣授权](../08-tasks/backend/TASK-0217.md) | [C44 商品分流](../08-tasks/backend/TASK-0218.md) | [D44 电脑耗尽](../08-tasks/database/TASK-0219.md) | [E44 云电脑用量](../08-tasks/frontend/TASK-0220.md) |
| 57 | [R45](05-membership.md#r45) | [A45 发放补偿](../08-tasks/database/TASK-0221.md) | [B45 定向赠额](../08-tasks/database/TASK-0222.md) | [C45 期末换档](../08-tasks/backend/TASK-0223.md) | [D45 媒体隔离](../08-tasks/database/TASK-0224.md) | [E45 移动会员](../08-tasks/frontend/TASK-0225.md) |
| 58 | [R46](05-membership.md#r46) | [A46 到期读取](../08-tasks/database/TASK-0226.md) | [B46 内测领取](../08-tasks/backend/TASK-0227.md) | [C46 商店冲突](../08-tasks/backend/TASK-0228.md) | [D46 独立资源上限](../08-tasks/database/TASK-0229.md) | [E46 提醒邮件](../08-tasks/sync/TASK-0230.md) |
| 59 | [S13](05-membership.md#s13) | [X0341 服务月接管](../08-tasks/extensions/X0341/TASK-0341.md) | [X0342 权益与赠额](../08-tasks/extensions/X0342/TASK-0342.md) | [X0343 会员和授权](../08-tasks/extensions/X0343/TASK-0343.md) | [X0344 资源停用](../08-tasks/extensions/X0344/TASK-0344.md) | [X0345 本金确认](../08-tasks/extensions/X0345/TASK-0345.md) |
| 60 | [R47](05-membership.md#r47) | [A47 月末验证](../08-tasks/integration/TASK-0231.md) | [B47 试用回归](../08-tasks/integration/TASK-0232.md) | [C47 会员退款审核](../08-tasks/backend/TASK-0233.md) | [D47 机型回归](../08-tasks/integration/TASK-0234.md) | [E47 手动续期](../08-tasks/frontend/TASK-0235.md) |
| 61 | [R48](05-membership.md#r48) | [A48 月卡支付验收](../08-tasks/integration/TASK-0236.md) | [B48 额度顺序](../08-tasks/integration/TASK-0237.md) | [C48 跨渠道会员](../08-tasks/integration/TASK-0238.md) | [D48 资源成本](../08-tasks/integration/TASK-0239.md) | [E48 会员发布清单](../08-tasks/integration/TASK-0240.md) |

## 年付、代扣与分发扩展

| 批次 | 定位 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
| --- | --- | --- | --- | --- | --- | --- |
| 62 | [R49](06-optional.md#r49) | [A49 协议字段](../08-tasks/database/TASK-0241.md) | [B49 协议能力](../08-tasks/backend/TASK-0242.md) | [C49 年卡审批](../08-tasks/backend/TASK-0243.md) | [D49 JSAPI 动作](../08-tasks/backend/TASK-0244.md) | [E49 签约契约](../08-tasks/backend/TASK-0245.md) |
| 63 | [R50](06-optional.md#r50) | [A50 协议确认](../08-tasks/database/TASK-0246.md) | [B50 微信签约](../08-tasks/backend/TASK-0247.md) | [C50 支付宝签约](../08-tasks/backend/TASK-0248.md) | [D50 微信 H5](../08-tasks/backend/TASK-0249.md) | [E50 手机浏览器](../08-tasks/frontend/TASK-0250.md) |
| 64 | [R51](06-optional.md#r51) | [A51 周期唯一键](../08-tasks/database/TASK-0251.md) | [B51 微信预通知](../08-tasks/backend/TASK-0252.md) | [C51 支付宝规则](../08-tasks/backend/TASK-0253.md) | [D51 支付宝 WAP](../08-tasks/backend/TASK-0254.md) | [E51 签约同意](../08-tasks/frontend/TASK-0255.md) |
| 65 | [R52](06-optional.md#r52) | [A52 年卡月槽](../08-tasks/database/TASK-0256.md) | [B52 微信扣款](../08-tasks/backend/TASK-0257.md) | [C52 支付宝扣款](../08-tasks/backend/TASK-0258.md) | [D52 提醒证据](../08-tasks/sync/TASK-0259.md) | [E52 WAP 返回](../08-tasks/frontend/TASK-0260.md) |
| 66 | [R53](06-optional.md#r53) | [A53 停扣代次](../08-tasks/database/TASK-0261.md) | [B53 微信解约](../08-tasks/backend/TASK-0262.md) | [C53 支付宝解约](../08-tasks/backend/TASK-0263.md) | [D53 续费终态](../08-tasks/backend/TASK-0264.md) | [E53 App Store 映射](../08-tasks/backend/TASK-0265.md) |
| 67 | [R54](06-optional.md#r54) | [A54 取消入口](../08-tasks/backend/TASK-0266.md) | [B54 微信协议通知](../08-tasks/backend/TASK-0267.md) | [C54 支付宝协议通知](../08-tasks/backend/TASK-0268.md) | [D54 取消竞态](../08-tasks/recovery/TASK-0269.md) | [E54 Play 映射](../08-tasks/backend/TASK-0270.md) |
| 68 | [S14](06-optional.md#s14) | [X0346 签约入口](../08-tasks/extensions/X0346/TASK-0346.md) | [X0347 微信协议核验](../08-tasks/extensions/X0347/TASK-0347.md) | [X0348 支付宝协议核验](../08-tasks/extensions/X0348/TASK-0348.md) | [X0349 代扣接管](../08-tasks/extensions/X0349/TASK-0349.md) | [X0350 网页返回](../08-tasks/extensions/X0350/TASK-0350.md) |
| 69 | [R55](06-optional.md#r55) | [A55 年卡回归](../08-tasks/integration/TASK-0271.md) | [B55 微信代扣回归](../08-tasks/integration/TASK-0272.md) | [C55 支付宝代扣回归](../08-tasks/integration/TASK-0273.md) | [D55 解约竞态回归](../08-tasks/integration/TASK-0274.md) | [E55 取消续费](../08-tasks/frontend/TASK-0275.md) |
| 70 | [R56](06-optional.md#r56) | [A56 年付复核](../08-tasks/integration/TASK-0276.md) | [B56 微信签约核验](../08-tasks/integration/TASK-0277.md) | [C56 支付宝签约核验](../08-tasks/integration/TASK-0278.md) | [D56 停扣演练](../08-tasks/integration/TASK-0279.md) | [E56 分发矩阵](../08-tasks/integration/TASK-0280.md) |


[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
