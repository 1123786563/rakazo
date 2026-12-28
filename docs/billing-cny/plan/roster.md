# 五人排班表

[排期、工时与验收](../13-implementation-plan.md) · [首轮操作步骤](first-round.md) · [导入任务表](tasks.csv) · [决策原文](../14-product-decisions.md)

横向看同一轮的五项交付，纵向看一个人的工作顺序。点任务名进入详细卡。卡号由轮次和列名组成，例如第 1 行 B 列是 R01-B。每格 120 分钟，未批准的扩展能力可跳过相应卡片，空出的时间不计作交付。

## 基础契约与账户

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R01](01-foundation.md#r01) | [分转微元](01-foundation.md#r01-a) | [四项销售价](01-foundation.md#r01-b) | [首购档位](01-foundation.md#r01-c) | [核对到账事实](01-foundation.md#r01-d) | [金额显示](01-foundation.md#r01-e) |
| [R02](01-foundation.md#r02) | [钱包币种](01-foundation.md#r02-a) | [受限商品列表](01-foundation.md#r02-b) | [商品版本](01-foundation.md#r02-c) | [支付类型](01-foundation.md#r02-d) | [余额契约](01-foundation.md#r02-e) |
| [R03](01-foundation.md#r03) | [成员授权](01-foundation.md#r03-a) | [定标乘法](01-foundation.md#r03-b) | [预算空值](01-foundation.md#r03-c) | [SDK 选型](01-foundation.md#r03-d) | [会员入口资格](01-foundation.md#r03-e) |
| [R04](01-foundation.md#r04) | [分录触发器](01-foundation.md#r04-a) | [别名去重](01-foundation.md#r04-b) | [购买意图摘要](01-foundation.md#r04-c) | [支付宝元转分](01-foundation.md#r04-d) | [订单契约](01-foundation.md#r04-e) |
| [R05](01-foundation.md#r05) | [其他审计币种](01-foundation.md#r05-a) | [目录接口](01-foundation.md#r05-b) | [当日限额](01-foundation.md#r05-c) | [微信订单总额](01-foundation.md#r05-d) | [充值选择](01-foundation.md#r05-e) |
| [R06](01-foundation.md#r06) | [商品和订单](01-foundation.md#r06-a) | [VK 读目录](01-foundation.md#r06-b) | [三类权限](01-foundation.md#r06-c) | [微信验签解密](01-foundation.md#r06-d) | [结账动作](01-foundation.md#r06-e) |
| [R07](01-foundation.md#r07) | [订单租户限制](01-foundation.md#r07-a) | [受管凭证引用](01-foundation.md#r07-b) | [首充事实](01-foundation.md#r07-c) | [支付宝依赖](01-foundation.md#r07-d) | [移动成员预算](01-foundation.md#r07-e) |
| [R08](01-foundation.md#r08) | [支付尝试及流水](01-foundation.md#r08-a) | [多租户缓存](01-foundation.md#r08-b) | [订单重入](01-foundation.md#r08-c) | [微信成功事实](01-foundation.md#r08-d) | [可用与冻结](01-foundation.md#r08-e) |
| [R09](01-foundation.md#r09) | [通知与退款表](01-foundation.md#r09-a) | [受管连接](01-foundation.md#r09-b) | [商户单号](01-foundation.md#r09-c) | [支付宝验签](01-foundation.md#r09-d) | [权益入口](01-foundation.md#r09-e) |
| [R10](01-foundation.md#r10) | [组织 VK 绑定](01-foundation.md#r10-a) | [角色模型列表](01-foundation.md#r10-b) | [订单路由](01-foundation.md#r10-c) | [支付宝事实](01-foundation.md#r10-d) | [订单结果页](01-foundation.md#r10-e) |

## 订单与资金授权

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R11](02-authorization.md#r11) | [报价持久化](02-authorization.md#r11-a) | [读取活动VK](02-authorization.md#r11-b) | [渠道注册接口](02-authorization.md#r11-c) | [Native 下单](02-authorization.md#r11-d) | [订单变更通知](02-authorization.md#r11-e) |
| [R12](02-authorization.md#r12) | [客户实扣字段](02-authorization.md#r12-a) | [切换VK代次](02-authorization.md#r12-b) | [成员预算授权](02-authorization.md#r12-c) | [二维码失效](02-authorization.md#r12-d) | [月价显示](02-authorization.md#r12-e) |
| [R13](02-authorization.md#r13) | [任务授权表](02-authorization.md#r13-a) | [保存模型角色](02-authorization.md#r13-b) | [通知路由](02-authorization.md#r13-c) | [支付宝网页支付](02-authorization.md#r13-d) | [重读订单](02-authorization.md#r13-e) |
| [R14](02-authorization.md#r14) | [本金与批次](02-authorization.md#r14-a) | [运行时选模](02-authorization.md#r14-b) | [通知去重](02-authorization.md#r14-c) | [微信查单](02-authorization.md#r14-d) | [复用购买意图](02-authorization.md#r14-e) |
| [R15](02-authorization.md#r15) | [成员预算检查](02-authorization.md#r15-a) | [禁止回退](02-authorization.md#r15-b) | [选定获胜交易](02-authorization.md#r15-c) | [支付宝查单](02-authorization.md#r15-d) | [桌面端返回](02-authorization.md#r15-e) |
| [R16](02-authorization.md#r16) | [任务剩余额度](02-authorization.md#r16-a) | [API与执行端](02-authorization.md#r16-b) | [充值入账事务](02-authorization.md#r16-c) | [微信关单](02-authorization.md#r16-d) | [移动支付能力](02-authorization.md#r16-e) |
| [R17](02-authorization.md#r17) | [个人累计限额](02-authorization.md#r17-a) | [关联请求标识](02-authorization.md#r17-b) | [通知受理](02-authorization.md#r17-c) | [支付宝关单](02-authorization.md#r17-d) | [移动余额](02-authorization.md#r17-e) |
| [R18](02-authorization.md#r18) | [初始化上限](02-authorization.md#r18-a) | [子任务继承](02-authorization.md#r18-b) | [备份任务键](02-authorization.md#r18-c) | [渠道配置校验](02-authorization.md#r18-d) | [预算权限复核](02-authorization.md#r18-e) |
| [R19](02-authorization.md#r19) | [金额预占](02-authorization.md#r19-a) | [用量归一](02-authorization.md#r19-b) | [API装配](02-authorization.md#r19-c) | [渠道能力注册](02-authorization.md#r19-d) | [退款尾差](02-authorization.md#r19-e) |
| [R20](02-authorization.md#r20) | [并发上限](02-authorization.md#r20-a) | [费用上界](02-authorization.md#r20-b) | [立即发起下单](02-authorization.md#r20-c) | [微信退款](02-authorization.md#r20-d) | [提额契约](02-authorization.md#r20-e) |

## 模型实扣与退款

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R21](03-settlement.md#r21) | [异常与导入表](03-settlement.md#r21-a) | [新旧价判断](03-settlement.md#r21-b) | [跨日付款](03-settlement.md#r21-c) | [微信公钥轮换](03-settlement.md#r21-d) | [失效信号](03-settlement.md#r21-e) |
| [R22](03-settlement.md#r22) | [批次顺序](03-settlement.md#r22-a) | [四桶计价](03-settlement.md#r22-b) | [提额授权](03-settlement.md#r22-c) | [支付宝退款](03-settlement.md#r22-d) | [预算界面](03-settlement.md#r22-e) |
| [R23](03-settlement.md#r23) | [结算差额](03-settlement.md#r23-a) | [流式计量](03-settlement.md#r23-b) | [原单补查](03-settlement.md#r23-c) | [微信退款终态](03-settlement.md#r23-d) | [提额确认](03-settlement.md#r23-e) |
| [R24](03-settlement.md#r24) | [用量入账](03-settlement.md#r24-a) | [客户报价快照](03-settlement.md#r24-b) | [原单可退额](03-settlement.md#r24-c) | [支付宝退款查询](03-settlement.md#r24-d) | [退款范围](03-settlement.md#r24-e) |
| [R25](03-settlement.md#r25) | [独占派发](03-settlement.md#r25-a) | [主调用接线](03-settlement.md#r25-b) | [退款冻结](03-settlement.md#r25-c) | [退款接口](03-settlement.md#r25-d) | [退款契约](03-settlement.md#r25-e) |
| [R26](03-settlement.md#r26) | [恢复原预算](03-settlement.md#r26-a) | [辅助和备选](03-settlement.md#r26-b) | [发起退款](03-settlement.md#r26-c) | [微信账单](03-settlement.md#r26-d) | [申请退款](03-settlement.md#r26-e) |
| [R27](03-settlement.md#r27) | [迟到回执](03-settlement.md#r27-a) | [派发前复核](03-settlement.md#r27-b) | [退款身份](03-settlement.md#r27-c) | [异常案件](03-settlement.md#r27-d) | [继续原任务](03-settlement.md#r27-e) |
| [R28](03-settlement.md#r28) | [退款冲减](03-settlement.md#r28-a) | [团队判断](03-settlement.md#r28-b) | [退款业务入口](03-settlement.md#r28-c) | [支付宝账单](03-settlement.md#r28-d) | [客户用量契约](03-settlement.md#r28-e) |
| [R29](03-settlement.md#r29) | [分币种审计](03-settlement.md#r29-a) | [摘要计费](03-settlement.md#r29-b) | [退款补查](03-settlement.md#r29-c) | [合并账单](03-settlement.md#r29-d) | [用量统计](03-settlement.md#r29-e) |
| [R30](03-settlement.md#r30) | [三重上限](03-settlement.md#r30-a) | [隔离美元工具](03-settlement.md#r30-b) | [注册退款恢复](03-settlement.md#r30-c) | [账单版本](03-settlement.md#r30-d) | [任务消费明细](03-settlement.md#r30-e) |

## 恢复、对账与按量验收

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R31](04-pilot.md#r31) | [网关父子记录](04-pilot.md#r31-a) | [限域查日志](04-pilot.md#r31-b) | [今日可买商品](04-pilot.md#r31-c) | [账单导入](04-pilot.md#r31-d) | [成员月报](04-pilot.md#r31-e) |
| [R32](04-pilot.md#r32) | [待核计时](04-pilot.md#r32-a) | [原价补结算](04-pilot.md#r32-b) | [余额与订单查询](04-pilot.md#r32-c) | [核账命令](04-pilot.md#r32-d) | [个人限额命令](04-pilot.md#r32-e) |
| [R33](04-pilot.md#r33) | [释放到期批次](04-pilot.md#r33-a) | [归属检查](04-pilot.md#r33-b) | [退款差额](04-pilot.md#r33-c) | [人工重查](04-pilot.md#r33-d) | [商店降级](04-pilot.md#r33-e) |
| [R34](04-pilot.md#r34) | [24小时释放](04-pilot.md#r34-a) | [恢复器装配](04-pilot.md#r34-b) | [提交后通知](04-pilot.md#r34-c) | [账单重查任务](04-pilot.md#r34-d) | [管理端金额](04-pilot.md#r34-e) |
| [R35](04-pilot.md#r35) | [采购成本字段](04-pilot.md#r35-a) | [两个恢复时点](04-pilot.md#r35-b) | [收款开关](04-pilot.md#r35-c) | [退款乱序](04-pilot.md#r35-d) | [移动前台恢复](04-pilot.md#r35-e) |
| [R36](04-pilot.md#r36) | [成本阈值](04-pilot.md#r36-a) | [成本证据](04-pilot.md#r36-b) | [旧客户端兼容](04-pilot.md#r36-c) | [隔离美元码](04-pilot.md#r36-d) | [网页成员预算](04-pilot.md#r36-e) |
| [R37](04-pilot.md#r37) | [汇率版本](04-pilot.md#r37-a) | [PI 模型过滤](04-pilot.md#r37-b) | [双渠道应答](04-pilot.md#r37-c) | [中断恢复](04-pilot.md#r37-d) | [核对 Exact](04-pilot.md#r37-e) |
| [R38](04-pilot.md#r38) | [Goal 限额衔接](04-pilot.md#r38-a) | [旧目录收口](04-pilot.md#r38-b) | [结账动作返回](04-pilot.md#r38-c) | [每日成本复核](04-pilot.md#r38-d) | [汇合计费入口](04-pilot.md#r38-e) |
| [R39](04-pilot.md#r39) | [账本重放](04-pilot.md#r39-a) | [执行入口验收](04-pilot.md#r39-b) | [微信全流程](04-pilot.md#r39-c) | [支付宝全流程](04-pilot.md#r39-d) | [多端权限回归](04-pilot.md#r39-e) |
| [R40](04-pilot.md#r40) | [回滚核对](04-pilot.md#r40-a) | [网关差异](04-pilot.md#r40-b) | [微信放行材料](04-pilot.md#r40-c) | [支付宝放行材料](04-pilot.md#r40-d) | [按量发布清单](04-pilot.md#r40-e) |

## 固定期限会员与资源

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R41](05-membership.md#r41) | [会员有效期](05-membership.md#r41-a) | [合同月界](05-membership.md#r41-b) | [两档月价](05-membership.md#r41-c) | [时长换算](05-membership.md#r41-d) | [会员契约](05-membership.md#r41-e) |
| [R42](05-membership.md#r42) | [试用唯一性](05-membership.md#r42-a) | [权益判定](05-membership.md#r42-b) | [续费报价](05-membership.md#r42-c) | [机时池](05-membership.md#r42-d) | [月卡选择](05-membership.md#r42-e) |
| [R43](05-membership.md#r43) | [会员履约](05-membership.md#r43-a) | [会员选模](05-membership.md#r43-b) | [试用领取](05-membership.md#r43-c) | [运行时长](05-membership.md#r43-d) | [会员操作](05-membership.md#r43-e) |
| [R44](05-membership.md#r44) | [Pro月度批次](05-membership.md#r44-a) | [续扣授权](05-membership.md#r44-b) | [商品分流](05-membership.md#r44-c) | [电脑耗尽](05-membership.md#r44-d) | [云电脑用量](05-membership.md#r44-e) |
| [R45](05-membership.md#r45) | [发放补偿](05-membership.md#r45-a) | [定向赠额](05-membership.md#r45-b) | [期末换档](05-membership.md#r45-c) | [媒体隔离](05-membership.md#r45-d) | [移动会员](05-membership.md#r45-e) |
| [R46](05-membership.md#r46) | [到期读取](05-membership.md#r46-a) | [内测领取](05-membership.md#r46-b) | [商店冲突](05-membership.md#r46-c) | [独立资源上限](05-membership.md#r46-d) | [提醒邮件](05-membership.md#r46-e) |
| [R47](05-membership.md#r47) | [月末验证](05-membership.md#r47-a) | [试用回归](05-membership.md#r47-b) | [会员退款审核](05-membership.md#r47-c) | [机型回归](05-membership.md#r47-d) | [手动续期](05-membership.md#r47-e) |
| [R48](05-membership.md#r48) | [月卡支付验收](05-membership.md#r48-a) | [额度顺序](05-membership.md#r48-b) | [跨渠道会员](05-membership.md#r48-c) | [资源成本](05-membership.md#r48-d) | [会员发布清单](05-membership.md#r48-e) |

## 年付、代扣与分发扩展

| 轮次 | A · 金额与数据 | B · 网关与计量 | C · 订单与业务 | D · 支付与核对 | E · 多端与契约 |
|---|---|---|---|---|---|
| [R49](06-optional.md#r49) | [协议字段](06-optional.md#r49-a) | [协议能力](06-optional.md#r49-b) | [年卡审批](06-optional.md#r49-c) | [JSAPI 动作](06-optional.md#r49-d) | [签约契约](06-optional.md#r49-e) |
| [R50](06-optional.md#r50) | [协议确认](06-optional.md#r50-a) | [微信签约](06-optional.md#r50-b) | [支付宝签约](06-optional.md#r50-c) | [微信 H5](06-optional.md#r50-d) | [手机浏览器](06-optional.md#r50-e) |
| [R51](06-optional.md#r51) | [周期唯一键](06-optional.md#r51-a) | [微信预通知](06-optional.md#r51-b) | [支付宝规则](06-optional.md#r51-c) | [支付宝 WAP](06-optional.md#r51-d) | [签约同意](06-optional.md#r51-e) |
| [R52](06-optional.md#r52) | [年卡月槽](06-optional.md#r52-a) | [微信扣款](06-optional.md#r52-b) | [支付宝扣款](06-optional.md#r52-c) | [提醒证据](06-optional.md#r52-d) | [WAP 返回](06-optional.md#r52-e) |
| [R53](06-optional.md#r53) | [停扣代次](06-optional.md#r53-a) | [微信解约](06-optional.md#r53-b) | [支付宝解约](06-optional.md#r53-c) | [续费终态](06-optional.md#r53-d) | [App Store 映射](06-optional.md#r53-e) |
| [R54](06-optional.md#r54) | [取消入口](06-optional.md#r54-a) | [微信协议通知](06-optional.md#r54-b) | [支付宝协议通知](06-optional.md#r54-c) | [取消竞态](06-optional.md#r54-d) | [Play 映射](06-optional.md#r54-e) |
| [R55](06-optional.md#r55) | [年卡回归](06-optional.md#r55-a) | [微信代扣回归](06-optional.md#r55-b) | [支付宝代扣回归](06-optional.md#r55-c) | [解约竞态回归](06-optional.md#r55-d) | [取消续费](06-optional.md#r55-e) |
| [R56](06-optional.md#r56) | [年付复核](06-optional.md#r56-a) | [微信签约核验](06-optional.md#r56-b) | [支付宝签约核验](06-optional.md#r56-c) | [停扣演练](06-optional.md#r56-d) | [分发矩阵](06-optional.md#r56-e) |
