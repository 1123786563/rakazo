# Rakazo 人民币计费开发任务清单

共 350 份独立任务书，保留原 280 个编号，另有 [70 张增补卡](extensions/README.md)。每份都含基本信息、13 节任务说明、合成输入、正反断言、检查方式、时间预算与交接人。所有卡当前均为未开始。

[开始领卡](../plan/README.md) · [五人排班](../plan/roster.md) · [批次与文件交接](../plan/schedule.md) · [验收与退回](../plan/acceptance.md) · [任务 CSV](../plan/tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

## 首批可独立开工

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0001 将整数分精确转换为微元并校验上限](backend/TASK-0001.md) | A01 | M1 | 01 | 105 | 无 |
| [TASK-0002 从 R3 属性提取四桶人民币售价并保留十进制精度](runtime/TASK-0002.md) | B01 | M1 | 01 | 105 | 无 |
| [TASK-0003 生成国内充值档位及默认选择](backend/TASK-0003.md) | C01 | M1 | 01 | 105 | 无 |
| [TASK-0004 将已验签收款事实与预期订单逐字段核对](backend/TASK-0004.md) | D01 | M1 | 01 | 105 | 无 |
| [TASK-0005 增加按显式币种格式化微元字符串的入口](frontend/TASK-0005.md) | E01 | M1 | 01 | 105 | 无 |

先看[首轮操作说明](../plan/first-round.md)。五个人每人一张，按第 4 节限定写入，按第 10 节核对失败对照。只读预检可以立即执行，针对拟新增文件的行为测试需等实现。

```sh
test -f docs/billing-cny/08-tasks/backend/TASK-0001.md
git status --short -- packages/core/src/billing/money.ts packages/core/src/billing/money.test.ts
```

## 怎样找卡

- 用 `TASK-0001` 找唯一任务，`A01` 找组内编号，`R01-A` 找原分工。增补卡如 `X0281` 同时对应 `S01-A`。目录名和编号仅在本计费方案内有效。
- [按批次执行](../plan/schedule.md)时穿插增补卡。前三批是 R01、R02、R03，第四批即 S01。后继按实际依赖和同文件交接领取，不能顺着任务号一直做完再补 S 组。
- 当前批次没有已知写入冲突。P0 关系到相应功能的安全或正确性，P1 也要验收。按量、会员和选做扩展的批次分别为 01–51、52–61、62–70。
- 这里借用 [Always-on 独立任务书的形式](../../super-agent/always-on/08-tasks/backend/TASK-0001.md)，只交付计费文档与静态计划数据。两套编号、任务记录和执行环境独立。不要用其他项目的看板领取计费任务。

## 按模块查找

| 模块 | 原卡 | 增补 | 合计 |
| --- | --- | --- | --- |
| [共享契约与业务接口](#backend) | 97 | 30 | 127 |
| [数据库与事务](#database) | 54 | 14 | 68 |
| [Web、Electron 与 Expo 交互](#frontend) | 32 | 6 | 38 |
| [网关、模型与运行时](#runtime) | 35 | 7 | 42 |
| [并发控制与恢复](#recovery) | 22 | 6 | 28 |
| [时钟、对账与多端同步](#sync) | 6 | 2 | 8 |
| [联调、回归与验收](#integration) | 34 | 5 | 39 |

## backend

**共享契约与业务接口** · 127 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0001 将整数分精确转换为微元并校验上限](backend/TASK-0001.md) | A01 | M1 | 01 | 105 | 无 |
| [TASK-0003 生成国内充值档位及默认选择](backend/TASK-0003.md) | C01 | M1 | 01 | 105 | 无 |
| [TASK-0004 将已验签收款事实与预期订单逐字段核对](backend/TASK-0004.md) | D01 | M1 | 01 | 105 | 无 |
| [TASK-0008 按商品版本锁定本金和有效期，校验请求 SKU](backend/TASK-0008.md) | C02 | M1 | 02 | 105 | [C01](backend/TASK-0003.md) |
| [TASK-0009 在共用支付类型中表达订单、二维码或跳转动作、已验签事实及渠道能力](backend/TASK-0009.md) | D02 | M1 | 02 | 95 | [D01](backend/TASK-0004.md) |
| [TASK-0010 扩展状态类型，显式返回 CNY 余额、冻结、权限及版本，旧端字段可选](backend/TASK-0010.md) | E02 | M1 | 02 | 95 | [E01](frontend/TASK-0005.md) |
| [TASK-0012 增加带小数位的销售价解析与定标乘法，公开必要金额工具](backend/TASK-0012.md) | B03 | M1 | 03 | 105 | [A01](backend/TASK-0001.md)、[B01](runtime/TASK-0002.md) |
| [TASK-0013 区分成员预算未授权、显式零与主动解除，金额按分输入并精确转为微元](backend/TASK-0013.md) | C03 | M1 | 03 | 105 | [E02](backend/TASK-0010.md) |
| [TASK-0015 从成员及钱包权限推导按量、会员和试用的展示能力，不用套餐价猜权限](backend/TASK-0015.md) | E03 | M1 | 03 | 105 | [E02](backend/TASK-0010.md) |
| [TASK-0282 补齐模型调用与回执双方可读的单位](extensions/X0282/TASK-0282.md) | X0282 | M1 | 04 | 95 | [B03](backend/TASK-0012.md) |
| [TASK-0283 为国内业务保留独立能力入口](extensions/X0283/TASK-0283.md) | X0283 | M1 | 04 | 95 | [D02](backend/TASK-0009.md)、[E02](backend/TASK-0010.md) |
| [TASK-0284 独立准备微信支付依赖](extensions/X0284/TASK-0284.md) | X0284 | M1 | 04 | 95 | [D03](integration/TASK-0014.md) |
| [TASK-0285 给模型选择传递公开报价版本](extensions/X0285/TASK-0285.md) | X0285 | M1 | 04 | 95 | [B01](runtime/TASK-0002.md)、[E02](backend/TASK-0010.md) |
| [TASK-0018 从可信组织、商品、购买动作生成稳定意图摘要](backend/TASK-0018.md) | C04 | M1 | 05 | 105 | [C02](backend/TASK-0008.md) |
| [TASK-0019 对支付宝元字符串做严格两位以内分值转换](backend/TASK-0019.md) | D04 | M1 | 05 | 105 | [D02](backend/TASK-0009.md) |
| [TASK-0020 声明订单接口和受控动作类型，暂不挂入对外 RPC](backend/TASK-0020.md) | E04 | M1 | 05 | 95 | [D02](backend/TASK-0009.md)、[E02](backend/TASK-0010.md) |
| [TASK-0022 定义受管目录只读接口，授权上下文携带组织和非密凭证代次](backend/TASK-0022.md) | B05 | M1 | 06 | 95 | [B04](runtime/TASK-0017.md) |
| [TASK-0023 用充值事实和未决意图算剩余额度，按上海日期分桶](backend/TASK-0023.md) | C05 | M1 | 06 | 105 | [B03](backend/TASK-0012.md)、[C04](backend/TASK-0018.md) |
| [TASK-0024 核对微信原通知总额与币种，优惠后的实付不能替代订单总额](backend/TASK-0024.md) | D05 | M1 | 06 | 105 | [D02](backend/TASK-0009.md) |
| [TASK-0288 阻断未分类的旧兑换写入](extensions/X0288/TASK-0288.md) | X0288 | M1 | 07 | 115 | [C05](backend/TASK-0023.md) |
| [TASK-0290 统一消费、冻结和支付状态的可见字段](extensions/X0290/TASK-0290.md) | X0290 | M1 | 07 | 95 | [E02](backend/TASK-0010.md)、[E04](backend/TASK-0020.md) |
| [TASK-0028 拆出组织可购买、可调用及可用 BYOK 三个资格](backend/TASK-0028.md) | C06 | M1 | 08 | 105 | [E02](backend/TASK-0010.md)、[E03](backend/TASK-0015.md)、[X0283](extensions/X0283/TASK-0283.md)、[X0288](extensions/X0288/TASK-0288.md) |
| [TASK-0029 通过已核准的微信库验证通知原文并解密一次](backend/TASK-0029.md) | D06 | M1 | 08 | 110 | [D03](integration/TASK-0014.md)、[X0284](extensions/X0284/TASK-0284.md)、[D05](backend/TASK-0024.md) |
| [TASK-0034 在适配器包引入获准的支付宝 SDK，核对现有依赖加载入口与锁文件变化](backend/TASK-0034.md) | D07 | M1 | 09 | 95 | [D03](integration/TASK-0014.md)、[X0284](extensions/X0284/TASK-0284.md)、[D04](backend/TASK-0019.md)、[D06](backend/TASK-0029.md) |
| [TASK-0039 把已解密成功通知转换为标准事实，要求事件和交易状态一致](backend/TASK-0039.md) | D08 | M1 | 10 | 110 | [D03](integration/TASK-0014.md)、[D05](backend/TASK-0024.md)、[D06](backend/TASK-0029.md) |
| [TASK-0043 持锁生成或读回同一尝试的商户单号及代次](backend/TASK-0043.md) | C09 | M1 | 11 | 115 | [A08](database/TASK-0036.md)、[C08](database/TASK-0038.md) |
| [TASK-0044 单次解码表单、检查字段唯一性，调用配置的官方验签入口](backend/TASK-0044.md) | D09 | M1 | 11 | 110 | [D02](backend/TASK-0009.md)、[D04](backend/TASK-0019.md)、[D07](backend/TASK-0034.md) |
| [TASK-0294 隔离旧推荐奖励与外部分佣](extensions/X0294/TASK-0294.md) | X0294 | M1 | 12 | 115 | [D02](backend/TASK-0009.md)、[X0283](extensions/X0283/TASK-0283.md)、[X0286](extensions/X0286/TASK-0286.md) |
| [TASK-0295 在清单读取处去掉未开放的领款动作](extensions/X0295/TASK-0295.md) | X0295 | M1 | 12 | 115 | [E02](backend/TASK-0010.md)、[X0286](extensions/X0286/TASK-0286.md) |
| [TASK-0048 将下单意图路由接到权限、商品和持久化入口，仅返回本地订单状态](backend/TASK-0048.md) | C10 | M1 | 13 | 115 | [E04](backend/TASK-0020.md)、[C06](backend/TASK-0028.md)、[C08](database/TASK-0038.md)、[C09](backend/TASK-0043.md) |
| [TASK-0049 从已验签表单生成应用、卖家、订单和交易状态事实](backend/TASK-0049.md) | D10 | M1 | 13 | 110 | [D04](backend/TASK-0019.md)、[D09](backend/TASK-0044.md) |
| [TASK-0053 把单个 Web 渠道扩展为有能力声明的注册表，保留商店路径](backend/TASK-0053.md) | C11 | M1 | 14 | 110 | [D02](backend/TASK-0009.md)、[X0283](extensions/X0283/TASK-0283.md)、[C10](backend/TASK-0048.md) |
| [TASK-0054 构造 Native 下单并将 code_url 变成二维码动作](backend/TASK-0054.md) | D11 | M1 | 14 | 110 | [D08](backend/TASK-0039.md)、[C09](backend/TASK-0043.md) |
| [TASK-0059 处理二维码有效期和支付未确定的异常结果](backend/TASK-0059.md) | D12 | M1 | 15 | 110 | [D11](backend/TASK-0054.md) |
| [TASK-0298 隔离生命周期邮件中的旧发放行为](extensions/X0298/TASK-0298.md) | X0298 | M1 | 16 | 110 | [X0293](extensions/X0293/TASK-0293.md)、[X0294](extensions/X0294/TASK-0294.md) |
| [TASK-0299 隔离旧 BYOK 激活赠额](extensions/X0299/TASK-0299.md) | X0299 | M1 | 16 | 115 | [X0293](extensions/X0293/TASK-0293.md)、[X0294](extensions/X0294/TASK-0294.md) |
| [TASK-0063 增加按已注册渠道分发的通知入口，先限制请求体并保留原字节](backend/TASK-0063.md) | C13 | M1 | 17 | 110 | [A09](database/TASK-0041.md)、[C11](backend/TASK-0053.md) |
| [TASK-0064 用订单快照生成电脑网站支付动作，签名表单仅供受控页](backend/TASK-0064.md) | D13 | M1 | 17 | 110 | [C09](backend/TASK-0043.md)、[D10](backend/TASK-0049.md) |
| [TASK-0069 按固定商户单号查 Native 结果，归一成功和未决](backend/TASK-0069.md) | D14 | M1 | 18 | 110 | [D11](backend/TASK-0054.md) |
| [TASK-0074 按原商户单号执行支付宝查单和状态转换](backend/TASK-0074.md) | D15 | M1 | 19 | 110 | [D13](backend/TASK-0064.md) |
| [TASK-0078 在同一事务组合付款核实、唯一获胜、充值发放和余额投影](backend/TASK-0078.md) | C16 | M1 | 20 | 115 | [C08](database/TASK-0038.md)、[X0296](extensions/X0296/TASK-0296.md)、[A14](database/TASK-0066.md)、[C14](database/TASK-0068.md)、[C15](database/TASK-0073.md) |
| [TASK-0079 增加超时先查再关，复用尝试单号](backend/TASK-0079.md) | D16 | M1 | 20 | 110 | [D14](backend/TASK-0069.md) |
| [TASK-0303 关闭国内旧充值、月充与调额写入口](extensions/X0303/TASK-0303.md) | X0303 | M1 | 21 | 115 | [X0283](extensions/X0283/TASK-0283.md)、[C06](backend/TASK-0028.md)、[C11](backend/TASK-0053.md)、[X0296](extensions/X0296/TASK-0296.md) |
| [TASK-0083 接通两个已验签解析器、订单核对和统一付款入口](backend/TASK-0083.md) | C17 | M1 | 22 | 115 | [D08](backend/TASK-0039.md)、[A09](database/TASK-0041.md)、[D10](backend/TASK-0049.md)、[C13](backend/TASK-0063.md)、[C14](database/TASK-0068.md)、[C15](database/TASK-0073.md)、[C16](backend/TASK-0078.md) |
| [TASK-0084 按同一尝试执行支付宝关单及迟到成功处理](backend/TASK-0084.md) | D17 | M1 | 22 | 110 | [D15](backend/TASK-0074.md) |
| [TASK-0089 校验两种支付渠道的商户配置和可用动作，允许按渠道单独关新购](backend/TASK-0089.md) | D18 | M1 | 23 | 110 | [D16](backend/TASK-0079.md)、[D17](backend/TASK-0084.md) |
| [TASK-0090 在保存团队预算时复核角色、组织和授权版本，提交后发变化信号](backend/TASK-0090.md) | E18 | M1 | 23 | 115 | [E11](database/TASK-0055.md)、[C12](database/TASK-0058.md) |
| [TASK-0093 将渠道注册接口接到 API 装配及回调挂载，使用上一轮已固定的注册接口和测试渠道](backend/TASK-0093.md) | C19 | M1 | 24 | 115 | [X0283](extensions/X0283/TASK-0283.md)、[C11](backend/TASK-0053.md)、[X0303](extensions/X0303/TASK-0303.md)、[X0304](extensions/X0304/TASK-0304.md)、[C17](backend/TASK-0083.md)、[C18](recovery/TASK-0088.md)、[D18](backend/TASK-0089.md) |
| [TASK-0094 挂接上一轮批准的两渠道动作，保持未配置渠道关闭](backend/TASK-0094.md) | D19 | M1 | 24 | 110 | [D12](backend/TASK-0059.md)、[D16](backend/TASK-0079.md)、[D17](backend/TASK-0084.md)、[D18](backend/TASK-0089.md) |
| [TASK-0095 按订单剩余本金计算可退整分及最后退清的微元补差](backend/TASK-0095.md) | E19 | M1 | 24 | 105 | [A01](backend/TASK-0001.md)、[C05](backend/TASK-0023.md) |
| [TASK-0308 把换渠道与超时重试归入同一购买意图](extensions/X0308/TASK-0308.md) | X0308 | M1 | 25 | 115 | [C09](backend/TASK-0043.md)、[C15](database/TASK-0073.md)、[C16](backend/TASK-0078.md)、[C18](recovery/TASK-0088.md) |
| [TASK-0309 核对微信主动响应与原请求归属](extensions/X0309/TASK-0309.md) | X0309 | M1 | 25 | 110 | [D06](backend/TASK-0029.md)、[D12](backend/TASK-0059.md)、[D14](backend/TASK-0069.md)、[D16](backend/TASK-0079.md)、[D19](backend/TASK-0094.md) |
| [TASK-0310 约束支付宝主动查询的响应归属](extensions/X0310/TASK-0310.md) | X0310 | M1 | 25 | 110 | [D07](backend/TASK-0034.md)、[D13](backend/TASK-0064.md)、[D15](backend/TASK-0074.md)、[D17](backend/TASK-0084.md)、[D19](backend/TASK-0094.md) |
| [TASK-0098 用已注册的尝试恢复键与订单一并提交，再立即发起下单并清理成功备份](backend/TASK-0098.md) | C20 | M1 | 26 | 115 | [C09](backend/TASK-0043.md)、[C18](recovery/TASK-0088.md)、[D18](backend/TASK-0089.md)、[C19](backend/TASK-0093.md)、[D19](backend/TASK-0094.md)、[X0306](extensions/X0306/TASK-0306.md)、[X0308](extensions/X0308/TASK-0308.md)、[X0309](extensions/X0309/TASK-0309.md)、[X0310](extensions/X0310/TASK-0310.md) |
| [TASK-0099 将获批退款转换为微信原单退款请求，复用退款号](backend/TASK-0099.md) | D20 | M1 | 26 | 110 | [D19](backend/TASK-0094.md)、[E19](backend/TASK-0095.md)、[X0309](extensions/X0309/TASK-0309.md) |
| [TASK-0100 补充任务预算查询与显式调额契约，支持首次设置和暂停后提额](backend/TASK-0100.md) | E20 | M1 | 26 | 95 | [E04](backend/TASK-0020.md)、[X0290](extensions/X0290/TASK-0290.md)、[C10](backend/TASK-0048.md)、[A16](database/TASK-0076.md) |
| [TASK-0104 为公钥引用轮换添加新旧可信窗口回归用例](backend/TASK-0104.md) | D21 | M1 | 27 | 110 | [D08](backend/TASK-0039.md)、[D14](backend/TASK-0069.md) |
| [TASK-0108 实现预算查询和调额版本比较，保留已用金额，不在这里重新派发](backend/TASK-0108.md) | C22 | M1 | 28 | 115 | [C10](backend/TASK-0048.md)、[A16](database/TASK-0076.md)、[A18](database/TASK-0086.md)、[E20](backend/TASK-0100.md) |
| [TASK-0109 转换支付宝退款请求，使用本地稳定申请号确保重试同号](backend/TASK-0109.md) | D22 | M1 | 28 | 110 | [D19](backend/TASK-0094.md)、[E19](backend/TASK-0095.md)、[X0310](extensions/X0310/TASK-0310.md) |
| [TASK-0114 按原退款号查询并校验微信退款通知的终态](backend/TASK-0114.md) | D23 | M1 | 29 | 110 | [X0309](extensions/X0309/TASK-0309.md)、[D20](backend/TASK-0099.md) |
| [TASK-0313 限制电脑网站结账页的动作来源](extensions/X0313/TASK-0313.md) | X0313 | M1 | 30 | 110 | [D13](backend/TASK-0064.md)、[C17](backend/TASK-0083.md)、[X0306](extensions/X0306/TASK-0306.md)、[X0310](extensions/X0310/TASK-0310.md)、[C20](backend/TASK-0098.md) |
| [TASK-0315 补账户流水身份和稳定游标契约](extensions/X0315/TASK-0315.md) | X0315 | M1 | 30 | 95 | [E20](backend/TASK-0100.md)、[C22](backend/TASK-0108.md) |
| [TASK-0119 按 out_request_no 查询支付宝部分退款终态](backend/TASK-0119.md) | D24 | M1 | 31 | 110 | [X0310](extensions/X0310/TASK-0310.md)、[D22](backend/TASK-0109.md) |
| [TASK-0124 把两渠道已实现的退款与查询能力接到收单描述符](backend/TASK-0124.md) | D25 | M1 | 32 | 95 | [D02](backend/TASK-0009.md)、[D19](backend/TASK-0094.md)、[D22](backend/TASK-0109.md)、[D23](backend/TASK-0114.md)、[D24](backend/TASK-0119.md) |
| [TASK-0125 定义受限退款申请和结果字段，区分部分退与最终退清](backend/TASK-0125.md) | E25 | M1 | 32 | 95 | [E20](backend/TASK-0100.md)、[X0315](extensions/X0315/TASK-0315.md)、[C24](database/TASK-0118.md)、[E24](frontend/TASK-0120.md) |
| [TASK-0128 给已批准退款登记备份并在提交后立即执行](backend/TASK-0128.md) | C26 | M1 | 33 | 115 | [C25](database/TASK-0123.md)、[D25](backend/TASK-0124.md) |
| [TASK-0129 按指定账日读取微信交易账单，先核文件摘要和日期](backend/TASK-0129.md) | D26 | M1 | 33 | 110 | [D14](backend/TASK-0069.md) |
| [TASK-0133 将退款单号与申请原价、商户、已退额固化，检查首次成功前后状态](backend/TASK-0133.md) | C27 | M1 | 34 | 115 | [D24](backend/TASK-0119.md)、[C26](backend/TASK-0128.md) |
| [TASK-0318 将带权限的退款审批接到已有管理入口](extensions/X0318/TASK-0318.md) | X0318 | M1 | 35 | 115 | [C25](database/TASK-0123.md)、[C26](backend/TASK-0128.md)、[C27](backend/TASK-0133.md) |
| [TASK-0319 检查原路退款窗口与异常状态](extensions/X0319/TASK-0319.md) | X0319 | M1 | 35 | 110 | [D20](backend/TASK-0099.md)、[D23](backend/TASK-0114.md) |
| [TASK-0320 按业务终态确认支付宝退款](extensions/X0320/TASK-0320.md) | X0320 | M1 | 35 | 110 | [X0310](extensions/X0310/TASK-0310.md)、[D22](backend/TASK-0109.md)、[D24](backend/TASK-0119.md) |
| [TASK-0138 发布原订单退款申请与进度读取，复用组织管理权限和既有冻结入口](backend/TASK-0138.md) | C28 | M1 | 36 | 115 | [C22](backend/TASK-0108.md)、[D23](backend/TASK-0114.md)、[D24](backend/TASK-0119.md)、[E25](backend/TASK-0125.md)、[C26](backend/TASK-0128.md)、[C27](backend/TASK-0133.md)、[X0318](extensions/X0318/TASK-0318.md) |
| [TASK-0139 将指定账日支付宝账单的元文本和流水号规范化](backend/TASK-0139.md) | D28 | M1 | 36 | 110 | [D15](backend/TASK-0074.md) |
| [TASK-0140 将客户扣款与上游费用拆开表达，标记待确认用量](backend/TASK-0140.md) | E28 | M1 | 36 | 95 | [X0315](extensions/X0315/TASK-0315.md)、[A24](database/TASK-0116.md) |
| [TASK-0141 为检查点、全量合计和修复查询加相同的组织及币种条件](backend/TASK-0141.md) | A29 | M1 | 37 | 115 | [A05](database/TASK-0021.md)、[A24](database/TASK-0116.md) |
| [TASK-0153 返回当前可买商品和余下日额度，只读取已获准的入口](backend/TASK-0153.md) | C31 | M1 | 39 | 115 | [C06](backend/TASK-0028.md)、[X0303](extensions/X0303/TASK-0303.md)、[C19](backend/TASK-0093.md)、[C20](backend/TASK-0098.md)、[C21](recovery/TASK-0103.md)、[C23](recovery/TASK-0113.md) |
| [TASK-0158 将商品、订单和余额读取映射到新 CNY 契约，按当前组织裁剪](backend/TASK-0158.md) | C32 | M1 | 41 | 115 | [C10](backend/TASK-0048.md)、[X0315](extensions/X0315/TASK-0315.md)、[C28](backend/TASK-0138.md)、[C31](backend/TASK-0153.md)、[X0325](extensions/X0325/TASK-0325.md) |
| [TASK-0160 人民币累计上限命令带单位解析与精确显示](backend/TASK-0160.md) | E32 | M1 | 41 | 105 | [X0281](extensions/X0281/TASK-0281.md)、[E28](backend/TASK-0140.md)、[E31](database/TASK-0155.md) |
| [TASK-0170 将账本、退款和查询的旧美元输出改成带币种的只读投影](backend/TASK-0170.md) | E34 | M1 | 43 | 105 | [C32](backend/TASK-0158.md)、[D32](recovery/TASK-0159.md) |
| [TASK-0328 将试运营商品写成不可变的可发布版本](extensions/X0328/TASK-0328.md) | X0328 | M1 | 44 | 115 | [C02](backend/TASK-0008.md)、[C08](database/TASK-0038.md)、[X0291](extensions/X0291/TASK-0291.md)、[C31](backend/TASK-0153.md)、[C32](backend/TASK-0158.md) |
| [TASK-0330 用真实账户路由公开受限流水查询](extensions/X0330/TASK-0330.md) | X0330 | M1 | 44 | 115 | [X0315](extensions/X0315/TASK-0315.md)、[X0325](extensions/X0325/TASK-0325.md)、[C32](backend/TASK-0158.md)、[C34](sync/TASK-0168.md) |
| [TASK-0173 分离收款开关与模型计费强制状态，拒绝旧 API 覆盖部署代次](backend/TASK-0173.md) | C35 | M1 | 45 | 115 | [X0286](extensions/X0286/TASK-0286.md)、[X0293](extensions/X0293/TASK-0293.md)、[X0294](extensions/X0294/TASK-0294.md)、[X0295](extensions/X0295/TASK-0295.md)、[X0298](extensions/X0298/TASK-0298.md)、[X0299](extensions/X0299/TASK-0299.md)、[X0303](extensions/X0303/TASK-0303.md)、[C19](backend/TASK-0093.md)、[D19](backend/TASK-0094.md)、[X0306](extensions/X0306/TASK-0306.md)、[X0313](extensions/X0313/TASK-0313.md)、[C30](recovery/TASK-0148.md)、[C34](sync/TASK-0168.md)、[X0328](extensions/X0328/TASK-0328.md) |
| [TASK-0178 为旧客户端提供安全的只读状态，限制原美元购买入口](backend/TASK-0178.md) | C36 | M1 | 46 | 115 | [E12](frontend/TASK-0060.md)、[C31](backend/TASK-0153.md)、[C35](backend/TASK-0173.md) |
| [TASK-0179 隔离旧美元兑换码，给定向人民币试点保留独立入口](backend/TASK-0179.md) | D36 | M1 | 46 | 105 | [C32](backend/TASK-0158.md) |
| [TASK-0188 把已注册渠道下单动作接回订单创建响应，核对重入和晚到结果](backend/TASK-0188.md) | C38 | M1 | 48 | 115 | [C20](backend/TASK-0098.md)、[X0313](extensions/X0313/TASK-0313.md)、[C32](backend/TASK-0158.md)、[X0328](extensions/X0328/TASK-0328.md)、[X0330](extensions/X0330/TASK-0330.md)、[C35](backend/TASK-0173.md)、[C37](integration/TASK-0183.md) |
| [TASK-0333 从管理入口发布或停用人民币商品](extensions/X0333/TASK-0333.md) | X0333 | M1 | 49 | 115 | [D33](recovery/TASK-0164.md)、[D34](recovery/TASK-0169.md)、[E34](backend/TASK-0170.md)、[X0328](extensions/X0328/TASK-0328.md)、[C36](backend/TASK-0178.md) |
| [TASK-0203 增加 Standard、Pro 固定月卡的版本和权益字段](backend/TASK-0203.md) | C41 | M2 | 52 | 105 | [C02](backend/TASK-0008.md)、[X0328](extensions/X0328/TASK-0328.md)、[C40](integration/TASK-0198.md) |
| [TASK-0204 将有效运行时长折算为标准机时，以半个标准机秒为最小计量单位](backend/TASK-0204.md) | D41 | M2 | 52 | 105 | [A36](runtime/TASK-0176.md)、[D40](integration/TASK-0199.md) |
| [TASK-0205 扩展会员当前档、到期时间、BYOK 资格和当期模型余量投影](backend/TASK-0205.md) | E41 | M2 | 52 | 95 | [E02](backend/TASK-0010.md)、[X0290](extensions/X0290/TASK-0290.md)、[E40](integration/TASK-0200.md) |
| [TASK-0207 按生效区间判断有无会员与可用权益，单列本金资格](backend/TASK-0207.md) | B42 | M2 | 53 | 105 | [B41](sync/TASK-0202.md)、[E41](backend/TASK-0205.md) |
| [TASK-0208 固定期限新购和手动续费生成目标区间及权益版本](backend/TASK-0208.md) | C42 | M2 | 53 | 105 | [B41](sync/TASK-0202.md)、[C41](backend/TASK-0203.md) |
| [TASK-0337 对齐启动、同意和执行时的出资资格](extensions/X0337/TASK-0337.md) | X0337 | M2 | 54 | 110 | [C36](backend/TASK-0178.md)、[B42](backend/TASK-0207.md) |
| [TASK-0338 把两档月卡接到版本化商品发布](extensions/X0338/TASK-0338.md) | X0338 | M2 | 54 | 115 | [X0328](extensions/X0328/TASK-0328.md)、[X0333](extensions/X0333/TASK-0333.md)、[C42](backend/TASK-0208.md) |
| [TASK-0212 受管和个人选模分别应用会员、试用及本金资格](backend/TASK-0212.md) | B43 | M2 | 55 | 110 | [B14](runtime/TASK-0067.md)、[C36](backend/TASK-0178.md)、[B42](backend/TASK-0207.md)、[X0337](extensions/X0337/TASK-0337.md) |
| [TASK-0213 将国内领取试用接到组织所有者入口，不生成代扣](backend/TASK-0213.md) | C43 | M2 | 55 | 115 | [X0299](extensions/X0299/TASK-0299.md)、[C36](backend/TASK-0178.md)、[A42](database/TASK-0206.md)、[B42](backend/TASK-0207.md)、[X0336](extensions/X0336/TASK-0336.md) |
| [TASK-0217 从服务端资金选择带入是否允许用本金补足](backend/TASK-0217.md) | B44 | M2 | 56 | 115 | [A22](database/TASK-0106.md)、[B24](runtime/TASK-0117.md)、[A26](database/TASK-0126.md)、[B43](backend/TASK-0212.md) |
| [TASK-0218 获胜订单按商品类别选择会员服务期或充值，传递已购权益计划](backend/TASK-0218.md) | C44 | M2 | 56 | 115 | [C34](sync/TASK-0168.md)、[C41](backend/TASK-0203.md)、[C42](backend/TASK-0208.md)、[X0338](extensions/X0338/TASK-0338.md)、[A43](database/TASK-0211.md) |
| [TASK-0223 只允许创建期末换档预约并校验当前权益版本](backend/TASK-0223.md) | C45 | M2 | 57 | 115 | [C42](backend/TASK-0208.md)、[X0338](extensions/X0338/TASK-0338.md)、[C44](backend/TASK-0218.md) |
| [TASK-0227 接入命名活动的定向发放并复用领取历史](backend/TASK-0227.md) | B46 | M2 | 58 | 115 | [X0288](extensions/X0288/TASK-0288.md)、[D36](backend/TASK-0179.md)、[B45](database/TASK-0222.md) |
| [TASK-0228 国内开单前检查活动商店订阅，按原渠道限制操作](backend/TASK-0228.md) | C46 | M2 | 58 | 115 | [A43](database/TASK-0211.md)、[C45](backend/TASK-0223.md) |
| [TASK-0343 在组织路由公开试用、手动续购与换档意图](extensions/X0343/TASK-0343.md) | X0343 | M2 | 59 | 115 | [X0306](extensions/X0306/TASK-0306.md)、[X0330](extensions/X0330/TASK-0330.md)、[C38](backend/TASK-0188.md)、[C43](backend/TASK-0213.md)、[B44](backend/TASK-0217.md)、[C45](backend/TASK-0223.md)、[A46](database/TASK-0226.md)、[C46](backend/TASK-0228.md) |
| [TASK-0344 避免关闭收款时把电脑与媒体解释为免费](extensions/X0344/TASK-0344.md) | X0344 | M2 | 59 | 115 | [X0339](extensions/X0339/TASK-0339.md)、[D44](database/TASK-0219.md)、[D45](database/TASK-0224.md)、[D46](database/TASK-0229.md) |
| [TASK-0233 区分会员订单与充值本金退款，会员权益争议转人工](backend/TASK-0233.md) | C47 | M2 | 60 | 115 | [A28](database/TASK-0136.md)、[C33](recovery/TASK-0163.md)、[A45](database/TASK-0221.md)、[C46](backend/TASK-0228.md) |
| [TASK-0242 增加独立签约、查询、预通知、申请扣款、解约能力](backend/TASK-0242.md) | B49 | M3 | 62 | 95 | [D25](backend/TASK-0124.md)、[B48](integration/TASK-0237.md)、[C48](integration/TASK-0238.md) |
| [TASK-0243 给已审批的年付版本增加商品校验和 12 个按月权益槽](backend/TASK-0243.md) | C49 | M3 | 62 | 105 | [C41](backend/TASK-0203.md)、[C48](integration/TASK-0238.md) |
| [TASK-0244 按已核准的 JSAPI 场景构造下单和客户端调起参数，不增加用户授权流程](backend/TASK-0244.md) | D49 | M3 | 62 | 110 | [D11](backend/TASK-0054.md)、[D18](backend/TASK-0089.md)、[E48](integration/TASK-0240.md) |
| [TASK-0245 定义显式同意签约、确认协议及取消续约动作的版本参数](backend/TASK-0245.md) | E49 | M3 | 62 | 95 | [E25](backend/TASK-0125.md)、[X0343](extensions/X0343/TASK-0343.md)、[E48](integration/TASK-0240.md) |
| [TASK-0247 按获准产品接入微信签约请求与协议查询的离线适配](backend/TASK-0247.md) | B50 | M3 | 63 | 110 | [A49](database/TASK-0241.md)、[B49](backend/TASK-0242.md) |
| [TASK-0248 按批准产品构造支付宝签约动作，校验协议查询归属](backend/TASK-0248.md) | C50 | M3 | 63 | 110 | [A49](database/TASK-0241.md)、[B49](backend/TASK-0242.md) |
| [TASK-0249 增加外部浏览器 H5 动作及受控回跳](backend/TASK-0249.md) | D50 | M3 | 63 | 110 | [D11](backend/TASK-0054.md)、[D18](backend/TASK-0089.md)、[D49](backend/TASK-0244.md) |
| [TASK-0252 按商户获准的微信提醒模式记录发送窗口与响应](backend/TASK-0252.md) | B51 | M3 | 64 | 110 | [B50](backend/TASK-0247.md) |
| [TASK-0253 从产品协议读取并校验允许金额、扣款日和提醒约束](backend/TASK-0253.md) | C51 | M3 | 64 | 110 | [C50](backend/TASK-0248.md) |
| [TASK-0254 支持已开通的手机网站支付动作](backend/TASK-0254.md) | D51 | M3 | 64 | 110 | [D13](backend/TASK-0064.md)、[D19](backend/TASK-0094.md)、[X0310](extensions/X0310/TASK-0310.md) |
| [TASK-0257 按核准扣费窗口及同一个商户单号申请微信代扣](backend/TASK-0257.md) | B52 | M3 | 65 | 110 | [A51](database/TASK-0251.md)、[B51](backend/TASK-0252.md) |
| [TASK-0258 仅按有效协议引用和唯一周期意图构造支付宝扣款及原单查询动作](backend/TASK-0258.md) | C52 | M3 | 65 | 110 | [A51](database/TASK-0251.md)、[C51](backend/TASK-0253.md) |
| [TASK-0262 调用微信解约并查证最终状态，保存安全状态码](backend/TASK-0262.md) | B53 | M3 | 66 | 110 | [B50](backend/TASK-0247.md)、[B52](backend/TASK-0257.md) |
| [TASK-0263 按协议号执行支付宝解约并核对商户与返回状态](backend/TASK-0263.md) | C53 | M3 | 66 | 110 | [C51](backend/TASK-0253.md)、[C52](backend/TASK-0258.md) |
| [TASK-0264 在出网前复查协议，按付款终态交由原会员入账函数](backend/TASK-0264.md) | D53 | M3 | 66 | 115 | [A45](database/TASK-0221.md)、[D52](sync/TASK-0259.md)。按需 [B52](backend/TASK-0257.md)、[C52](backend/TASK-0258.md) |
| [TASK-0265 把已核实 App Store SKU 映射为对应权益，保留商店原价](backend/TASK-0265.md) | E53 | M3 | 66 | 110 | [E48](integration/TASK-0240.md) |
| [TASK-0266 接入独立停扣动作，在事务内保存解约请求并登记恢复任务](backend/TASK-0266.md) | A54 | M3 | 67 | 115 | [C38](backend/TASK-0188.md)、[X0343](extensions/X0343/TASK-0343.md)、[E49](backend/TASK-0245.md)、[A53](database/TASK-0261.md)、[D53](backend/TASK-0264.md) |
| [TASK-0267 将签约、扣款和解约通知按已开通产品版本分流](backend/TASK-0267.md) | B54 | M3 | 67 | 110 | [D21](backend/TASK-0104.md)、[B53](backend/TASK-0262.md)、[D53](backend/TASK-0264.md) |
| [TASK-0268 分离支付宝协议通知和支付通知，绑定同一合同和代次](backend/TASK-0268.md) | C54 | M3 | 67 | 110 | [D10](backend/TASK-0049.md)、[C53](backend/TASK-0263.md)、[D53](backend/TASK-0264.md) |
| [TASK-0270 按 Play 商品与 base plan 验证权益及本地化价格](backend/TASK-0270.md) | E54 | M3 | 67 | 110 | [C46](backend/TASK-0228.md)、[E48](integration/TASK-0240.md) |
| [TASK-0346 让签约同意经授权路由绑定到当前合同](extensions/X0346/TASK-0346.md) | X0346 | M3 | 68 | 115 | [A50](database/TASK-0246.md)、[A51](database/TASK-0251.md)、[E51](frontend/TASK-0255.md)、[A54](backend/TASK-0266.md)。按需 [B50](backend/TASK-0247.md)、[C50](backend/TASK-0248.md) |
| [TASK-0347 接通微信已签协议查证与撤销结果](extensions/X0347/TASK-0347.md) | X0347 | M3 | 68 | 110 | [B53](backend/TASK-0262.md)、[B54](backend/TASK-0267.md) |
| [TASK-0348 核对支付宝协议状态与原商户归属](extensions/X0348/TASK-0348.md) | X0348 | M3 | 68 | 110 | [C53](backend/TASK-0263.md)、[C54](backend/TASK-0268.md) |
| [TASK-0349 在已授权宿主装配提醒、扣款与解约恢复](extensions/X0349/TASK-0349.md) | X0349 | M3 | 68 | 115 | [D29](recovery/TASK-0144.md)、[X0341](extensions/X0341/TASK-0341.md)、[D52](sync/TASK-0259.md)、[D53](backend/TASK-0264.md)、[D54](recovery/TASK-0269.md)。按需 [B54](backend/TASK-0267.md)、[C54](backend/TASK-0268.md) |

## database

**数据库与事务** · 68 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0006 只加钱包币种、组织舍入余数和结算序号，附增量迁移](database/TASK-0006.md) | A02 | M1 | 02 | 115 | [A01](backend/TASK-0001.md) |
| [TASK-0011 新增成员授权状态，明确未授权与主动授权的区别，保留旧预算值](database/TASK-0011.md) | A03 | M1 | 03 | 115 | [A02](database/TASK-0006.md) |
| [TASK-0281 分开人民币个人限额与旧美元值](extensions/X0281/TASK-0281.md) | X0281 | M1 | 04 | 115 | [A03](database/TASK-0011.md) |
| [TASK-0016 基于最后版本更新信用审计触发器，保留 grant 分类及搜索路径](database/TASK-0016.md) | A04 | M1 | 05 | 115 | [A02](database/TASK-0006.md)、[A03](database/TASK-0011.md)、[X0281](extensions/X0281/TASK-0281.md) |
| [TASK-0021 让批次及关户审计使用钱包原币种，用量审计兼容未新增实扣字段的旧记录](database/TASK-0021.md) | A05 | M1 | 06 | 115 | [A04](database/TASK-0016.md) |
| [TASK-0286 固化计费模式与生效代次](extensions/X0286/TASK-0286.md) | X0286 | M1 | 07 | 115 | [X0281](extensions/X0281/TASK-0281.md)、[A05](database/TASK-0021.md) |
| [TASK-0026 增加商品版本和订单主行，限定组织意图键、金额与商品快照](database/TASK-0026.md) | A06 | M1 | 08 | 115 | [A03](database/TASK-0011.md)、[C04](backend/TASK-0018.md)、[A05](database/TASK-0021.md)、[X0286](extensions/X0286/TASK-0286.md) |
| [TASK-0031 为订单及商品新增组织范围和租户读取约束，后续新表随各自迁移继承同一原则](database/TASK-0031.md) | A07 | M1 | 09 | 115 | [A06](database/TASK-0026.md) |
| [TASK-0033 在已锁组织内读取充值事实和未决意图，返回给纯限额规则的最小输入](database/TASK-0033.md) | C07 | M1 | 09 | 115 | [C05](backend/TASK-0023.md)、[A06](database/TASK-0026.md)、[C06](backend/TASK-0028.md) |
| [TASK-0036 新增渠道尝试行与渠道流水行，保证商户作用域唯一](database/TASK-0036.md) | A08 | M1 | 10 | 115 | [A06](database/TASK-0026.md)、[A07](database/TASK-0031.md) |
| [TASK-0038 在已有额度查询上添加同事务插入和重入比较。限额函数复用 core](database/TASK-0038.md) | C08 | M1 | 10 | 115 | [C05](backend/TASK-0023.md)、[A06](database/TASK-0026.md)、[A07](database/TASK-0031.md)、[C07](database/TASK-0033.md) |
| [TASK-0041 建立通知去重键、退款行及原交易关联，保留渠道分值和平台补差微元](database/TASK-0041.md) | A09 | M1 | 11 | 115 | [A08](database/TASK-0036.md) |
| [TASK-0291 显式开户并处理并发首读](extensions/X0291/TASK-0291.md) | X0291 | M1 | 12 | 115 | [X0286](extensions/X0286/TASK-0286.md)、[X0289](extensions/X0289/TASK-0289.md)、[A09](database/TASK-0041.md) |
| [TASK-0293 让清单奖励遵守试运营资格](extensions/X0293/TASK-0293.md) | X0293 | M1 | 12 | 115 | [A05](database/TASK-0021.md)、[X0286](extensions/X0286/TASK-0286.md) |
| [TASK-0046 为组织网关绑定保存非密 ID、代次与密文引用，限制单活跃代次](database/TASK-0046.md) | A10 | M1 | 13 | 115 | [B05](backend/TASK-0022.md)、[A09](database/TASK-0041.md) |
| [TASK-0051 扩展分录及批次的币种或来源引用，保存报价快照、派发阶段和首次待核时间](database/TASK-0051.md) | A11 | M1 | 14 | 115 | [A10](database/TASK-0046.md) |
| [TASK-0055 在已提交的模拟订单上验证变更信号的授权范围，生产接线留到 R34-C](database/TASK-0055.md) | E11 | M1 | 14 | 115 | [E04](backend/TASK-0020.md)、[E10](frontend/TASK-0050.md) |
| [TASK-0056 为 UsageRecord 补客户实扣微元、收费币种和成本完整性，兼容空值](database/TASK-0056.md) | A12 | M1 | 15 | 115 | [A11](database/TASK-0051.md) |
| [TASK-0058 预算写入时验证所有者并更新成员授权状态与版本](database/TASK-0058.md) | C12 | M1 | 15 | 115 | [A03](database/TASK-0011.md)、[C03](backend/TASK-0013.md) |
| [TASK-0296 阻止旧同步覆盖人民币订单](extensions/X0296/TASK-0296.md) | X0296 | M1 | 16 | 115 | [X0291](extensions/X0291/TASK-0291.md)、[A12](database/TASK-0056.md) |
| [TASK-0297 交付轮换后历史绑定的只读查询](extensions/X0297/TASK-0297.md) | X0297 | M1 | 16 | 115 | [C08](database/TASK-0038.md)、[A10](database/TASK-0046.md)、[B12](runtime/TASK-0057.md) |
| [TASK-0061 保存根任务的授权上限、版本、暂停状态和分录索引](database/TASK-0061.md) | A13 | M1 | 17 | 115 | [A11](database/TASK-0051.md)、[A12](database/TASK-0056.md) |
| [TASK-0066 提供交易内的 CNY 本金正分录和永久批次写入入口](database/TASK-0066.md) | A14 | M1 | 18 | 115 | [A01](backend/TASK-0001.md)、[B03](backend/TASK-0012.md)、[X0291](extensions/X0291/TASK-0291.md)、[A11](database/TASK-0051.md)、[X0296](extensions/X0296/TASK-0296.md) |
| [TASK-0068 保存最少已校验通知字段、通知键和摘要，按商户去重](database/TASK-0068.md) | C14 | M1 | 18 | 115 | [C08](database/TASK-0038.md)、[A09](database/TASK-0041.md)、[X0297](extensions/X0297/TASK-0297.md)、[C13](backend/TASK-0063.md) |
| [TASK-0071 明确单人所有者与未授权新成员的预算判断，按币种汇总](database/TASK-0071.md) | A15 | M1 | 19 | 115 | [A03](database/TASK-0011.md)、[C12](database/TASK-0058.md)、[A13](database/TASK-0061.md) |
| [TASK-0073 按商户流水记录付款，在订单锁内选出唯一获胜交易，保留第二笔事实](database/TASK-0073.md) | C15 | M1 | 19 | 115 | [D01](backend/TASK-0004.md)、[A08](database/TASK-0036.md)、[C14](database/TASK-0068.md) |
| [TASK-0076 锁根授权行，按调用去重汇总已扣和预占，返回本次可用额](database/TASK-0076.md) | A16 | M1 | 20 | 115 | [A13](database/TASK-0061.md)、[A15](database/TASK-0071.md)、[C15](database/TASK-0073.md) |
| [TASK-0301 分离退款冻结与调用预占](extensions/X0301/TASK-0301.md) | X0301 | M1 | 21 | 115 | [A09](database/TASK-0041.md)、[A13](database/TASK-0061.md) |
| [TASK-0081 给用户累计上限与审计聚合加币种范围，并保留跨组织约束](database/TASK-0081.md) | A17 | M1 | 22 | 115 | [X0281](extensions/X0281/TASK-0281.md)、[A16](database/TASK-0076.md) |
| [TASK-0086 用已授权业务动作登记根任务，保存初始上限和版本](database/TASK-0086.md) | A18 | M1 | 23 | 115 | [A13](database/TASK-0061.md)、[A16](database/TASK-0076.md) |
| [TASK-0091 接入 CNY 预占事务，按任务、钱包、个人上限锁序核对额度和报价](database/TASK-0091.md) | A19 | M1 | 24 | 115 | [X0291](extensions/X0291/TASK-0291.md)、[A11](database/TASK-0051.md)、[A12](database/TASK-0056.md)、[A14](database/TASK-0066.md)、[A16](database/TASK-0076.md)、[A17](database/TASK-0081.md)、[A18](database/TASK-0086.md) |
| [TASK-0101 给账单导入和异常核查补唯一键，给支付和退款事实补商户及组织作用域限制](database/TASK-0101.md) | A21 | M1 | 27 | 115 | [A09](database/TASK-0041.md)、[A13](database/TASK-0061.md)、[X0301](extensions/X0301/TASK-0301.md)、[A20](integration/TASK-0096.md) |
| [TASK-0106 只调整 CNY 批次分配优先级并保留每批来源](database/TASK-0106.md) | A22 | M1 | 28 | 115 | [A19](database/TASK-0091.md) |
| [TASK-0111 在已有结算事务里应用 CNY 实扣与差额，同锁保存舍入余数及结算序号](database/TASK-0111.md) | A23 | M1 | 29 | 115 | [A19](database/TASK-0091.md)、[A20](integration/TASK-0096.md)、[A21](database/TASK-0101.md)、[A22](database/TASK-0106.md)、[B22](runtime/TASK-0107.md) |
| [TASK-0311 让人民币批次拒绝旧式自动补账](extensions/X0311/TASK-0311.md) | X0311 | M1 | 30 | 115 | [X0301](extensions/X0301/TASK-0301.md)、[A22](database/TASK-0106.md) |
| [TASK-0116 按出资方和交付状态记录用量，在原事务复用报价结算](database/TASK-0116.md) | A24 | M1 | 31 | 115 | [A11](database/TASK-0051.md)、[A12](database/TASK-0056.md)、[A23](database/TASK-0111.md)、[B23](runtime/TASK-0112.md) |
| [TASK-0118 在原订单锁内计算本金可退范围并关联原批次](database/TASK-0118.md) | C24 | M1 | 31 | 115 | [A09](database/TASK-0041.md)、[A16](database/TASK-0076.md)、[C16](backend/TASK-0078.md)、[X0301](extensions/X0301/TASK-0301.md)、[E19](backend/TASK-0095.md)、[X0311](extensions/X0311/TASK-0311.md) |
| [TASK-0121 在现有预占行条件领取一次派发权，复核成员与当前租约](database/TASK-0121.md) | A25 | M1 | 32 | 115 | [A23](database/TASK-0111.md)、[A24](database/TASK-0116.md)、[B24](runtime/TASK-0117.md) |
| [TASK-0123 在原交易、批次锁内创建唯一申请与退款冻结](database/TASK-0123.md) | C25 | M1 | 32 | 115 | [X0301](extensions/X0301/TASK-0301.md)、[A22](database/TASK-0106.md)、[A23](database/TASK-0111.md)、[X0311](extensions/X0311/TASK-0311.md)、[C24](database/TASK-0118.md) |
| [TASK-0126 让任务恢复沿用根授权，定时新执行实例使用独立授权键](database/TASK-0126.md) | A26 | M1 | 33 | 115 | [A18](database/TASK-0086.md)、[A25](database/TASK-0121.md) |
| [TASK-0316 把未履约的第二笔实付原路退回](extensions/X0316/TASK-0316.md) | X0316 | M1 | 35 | 115 | [C15](database/TASK-0073.md)、[C25](database/TASK-0123.md)、[C27](backend/TASK-0133.md) |
| [TASK-0136 成功时解除原冻结并冲原购买净额，确认失败只解冻](database/TASK-0136.md) | A28 | M1 | 36 | 115 | [X0301](extensions/X0301/TASK-0301.md)、[X0311](extensions/X0311/TASK-0311.md)、[C25](database/TASK-0123.md)、[C26](backend/TASK-0128.md)、[C27](backend/TASK-0133.md)、[X0316](extensions/X0316/TASK-0316.md) |
| [TASK-0145 客户统计按实际扣费微元和资金来源聚合，单列缺数](database/TASK-0145.md) | E29 | M1 | 37 | 115 | [A24](database/TASK-0116.md)、[E28](backend/TASK-0140.md) |
| [TASK-0151 新增网关执行根子关系、调用索引与网关请求唯一约束，保留历史代次](database/TASK-0151.md) | A31 | M1 | 39 | 115 | [A11](database/TASK-0051.md)、[A21](database/TASK-0101.md)、[A28](database/TASK-0136.md) |
| [TASK-0155 把成员账单已有查询改为实扣和冻结分栏，按币种返回微元字符串](database/TASK-0155.md) | E31 | M1 | 39 | 115 | [A15](database/TASK-0071.md)、[E29](database/TASK-0145.md) |
| [TASK-0321 按批准修订冲正已确认的模型误扣](extensions/X0321/TASK-0321.md) | X0321 | M1 | 40 | 115 | [B22](runtime/TASK-0107.md)、[A23](database/TASK-0111.md)、[A24](database/TASK-0116.md)、[A27](recovery/TASK-0131.md)、[A29](backend/TASK-0141.md) |
| [TASK-0325 按组织和时间稳定分页读取钱包流水](extensions/X0325/TASK-0325.md) | X0325 | M1 | 40 | 115 | [X0315](extensions/X0315/TASK-0315.md)、[E29](database/TASK-0145.md)、[D30](recovery/TASK-0149.md)、[E31](database/TASK-0155.md) |
| [TASK-0326 验证退款与模型冻结并存时余额守恒](extensions/X0326/TASK-0326.md) | X0326 | M1 | 44 | 115 | [X0316](extensions/X0316/TASK-0316.md)、[A28](database/TASK-0136.md)、[A34](recovery/TASK-0166.md) |
| [TASK-0171 添加采购来源、原币、汇率引用与修订约束，报价与供应商成本分开](database/TASK-0171.md) | A35 | M1 | 45 | 115 | [A31](database/TASK-0151.md) |
| [TASK-0186 若目标分支含 Goal，将同次实扣与目标限额按同币种关联。无 Goal 时交兼容边界回归](database/TASK-0186.md) | A38 | M1 | 48 | 115 | [A21](database/TASK-0101.md)、[A23](database/TASK-0111.md)、[A24](database/TASK-0116.md)、[E32](backend/TASK-0160.md)、[D33](recovery/TASK-0164.md)、[A34](recovery/TASK-0166.md) |
| [TASK-0201 新增固定期限权益段、成交版本与组织期间唯一约束，不依赖 Stripe customerId](database/TASK-0201.md) | A41 | M2 | 52 | 115 | [A35](database/TASK-0171.md)、[A40](integration/TASK-0196.md) |
| [TASK-0206 锁所有者复用试用历史，国内仅发一次 7 天 BYOK，取消邀请延长](database/TASK-0206.md) | A42 | M2 | 53 | 115 | [A41](database/TASK-0201.md) |
| [TASK-0209 为人民币会员计算标准机秒池，按月界重置](database/TASK-0209.md) | D42 | M2 | 53 | 115 | [C35](backend/TASK-0173.md)、[D41](backend/TASK-0204.md) |
| [TASK-0336 固化试用来源与服务期发放键](extensions/X0336/TASK-0336.md) | X0336 | M2 | 54 | 115 | [A41](database/TASK-0201.md)、[A42](database/TASK-0206.md) |
| [TASK-0211 在订单事务写入唯一服务期并更新当前权益版本](database/TASK-0211.md) | A43 | M2 | 55 | 115 | [A37](recovery/TASK-0181.md)、[A41](database/TASK-0201.md)、[A42](database/TASK-0206.md)、[C42](backend/TASK-0208.md)、[X0336](extensions/X0336/TASK-0336.md) |
| [TASK-0216 为单一 Pro 月槽发放有期限的 ¥50 批次，使用来源唯一键](database/TASK-0216.md) | A44 | M2 | 56 | 115 | [A22](database/TASK-0106.md)、[A33](recovery/TASK-0161.md)、[A43](database/TASK-0211.md) |
| [TASK-0219 为电脑启动和恢复复用同一时长资格检查，沿用现有闲置休眠策略](database/TASK-0219.md) | D44 | M2 | 56 | 115 | [D42](database/TASK-0209.md)、[X0339](extensions/X0339/TASK-0339.md)、[D43](sync/TASK-0214.md) |
| [TASK-0221 为当期发放绑定同事务权益键和补发任务，按原锚点判有效](database/TASK-0221.md) | A45 | M2 | 57 | 115 | [X0336](extensions/X0336/TASK-0336.md)、[A43](database/TASK-0211.md)、[A44](database/TASK-0216.md)、[C44](backend/TASK-0218.md) |
| [TASK-0222 在现有赠额入口原子检查定向活动总额和单人次数，写带期限的一个批次](database/TASK-0222.md) | B45 | M2 | 57 | 115 | [C43](backend/TASK-0213.md) |
| [TASK-0224 核对国内模型账与独立媒体权益来源，默认无额外付费媒体预算](database/TASK-0224.md) | D45 | M2 | 57 | 115 | [D44](database/TASK-0219.md) |
| [TASK-0226 读取合同时按已付区间判访问，调用已建好的月槽补发入口](database/TASK-0226.md) | A46 | M2 | 58 | 115 | [A42](database/TASK-0206.md)、[A45](database/TASK-0221.md) |
| [TASK-0229 从国内资源档移除语音、媒体的旧比例推导，按独立授权处理](database/TASK-0229.md) | D46 | M2 | 58 | 115 | [D44](database/TASK-0219.md)、[D45](database/TASK-0224.md) |
| [TASK-0342 区分 Pro 当月额度与更晚到期赠额](extensions/X0342/TASK-0342.md) | X0342 | M2 | 59 | 115 | [A34](recovery/TASK-0166.md)、[A39](integration/TASK-0191.md)、[B44](backend/TASK-0217.md)、[A45](database/TASK-0221.md)、[A46](database/TASK-0226.md) |
| [TASK-0241 增加协议引用密文、授权范围、状态、代次和同周期意图唯一键](database/TASK-0241.md) | A49 | M3 | 62 | 115 | [A41](database/TASK-0201.md)、[X0336](extensions/X0336/TASK-0336.md)、[A48](integration/TASK-0236.md)、[D48](integration/TASK-0239.md) |
| [TASK-0246 按渠道和协议引用应用签约确认，持久化授权边界](database/TASK-0246.md) | A50 | M3 | 63 | 115 | [A43](database/TASK-0211.md)、[A49](database/TASK-0241.md) |
| [TASK-0251 锁协议和目标服务期，创建唯一扣款意图并保存授权版本](database/TASK-0251.md) | A51 | M3 | 64 | 115 | [A50](database/TASK-0246.md) |
| [TASK-0256 将全年一次付款按合同锚点拆为最多 12 个服务月](database/TASK-0256.md) | A52 | M3 | 65 | 115 | [A45](database/TASK-0221.md)、[C49](backend/TASK-0243.md) |
| [TASK-0261 停扣立即提升代次，保存渠道解约待确认状态](database/TASK-0261.md) | A53 | M3 | 66 | 115 | [A51](database/TASK-0251.md) |

## frontend

**Web、Electron 与 Expo 交互** · 38 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0005 增加按显式币种格式化微元字符串的入口](frontend/TASK-0005.md) | E01 | M1 | 01 | 105 | 无 |
| [TASK-0025 依据服务端可选档与默认档渲染和提交 SKU](frontend/TASK-0025.md) | E05 | M1 | 06 | 115 | [E03](backend/TASK-0015.md)、[E04](backend/TASK-0020.md) |
| [TASK-0030 按动作类型显示二维码或受控跳转，复用现有组件](frontend/TASK-0030.md) | E06 | M1 | 08 | 115 | [E04](backend/TASK-0020.md) |
| [TASK-0035 从共享组织状态展示预算币种和未授权提示](frontend/TASK-0035.md) | E07 | M1 | 09 | 115 | [E01](frontend/TASK-0005.md)、[C03](backend/TASK-0013.md) |
| [TASK-0040 按服务端投影分开展示可用和待确认金额，保留旧币种显示](frontend/TASK-0040.md) | E08 | M1 | 10 | 115 | [E01](frontend/TASK-0005.md)、[E02](backend/TASK-0010.md)、[X0290](extensions/X0290/TASK-0290.md) |
| [TASK-0045 按服务端资金资格分别控制充值和会员入口](frontend/TASK-0045.md) | E09 | M1 | 11 | 115 | [E03](backend/TASK-0015.md)、[C06](backend/TASK-0028.md)、[E06](frontend/TASK-0030.md) |
| [TASK-0050 按订单投影展示待付、已履约与待核查，暂用离线状态](frontend/TASK-0050.md) | E10 | M1 | 13 | 115 | [E06](frontend/TASK-0030.md)、[E08](frontend/TASK-0040.md) |
| [TASK-0060 用服务器的金额与周期替换人民币展示中的固定 USD 月价格式](frontend/TASK-0060.md) | E12 | M1 | 15 | 105 | [E01](frontend/TASK-0005.md)、[E08](frontend/TASK-0040.md)、[E10](frontend/TASK-0050.md) |
| [TASK-0300 在角色选项中区分自带与组织出资](extensions/X0300/TASK-0300.md) | X0300 | M1 | 16 | 115 | [X0285](extensions/X0285/TASK-0285.md)、[B10](runtime/TASK-0047.md)、[E12](frontend/TASK-0060.md) |
| [TASK-0065 订阅订单变化并重读，在已有通知封装上用离线样本验证恢复](frontend/TASK-0065.md) | E13 | M1 | 17 | 115 | [E04](backend/TASK-0020.md)、[E10](frontend/TASK-0050.md)、[E11](database/TASK-0055.md) |
| [TASK-0070 让充值选项提交同一个购买意图，复用结账动作和结果页](frontend/TASK-0070.md) | E14 | M1 | 18 | 115 | [E05](frontend/TASK-0025.md)、[C10](backend/TASK-0048.md)、[E13](frontend/TASK-0065.md) |
| [TASK-0075 处理 Electron 外部结账返回及原账号补读](frontend/TASK-0075.md) | E15 | M1 | 19 | 115 | [E09](frontend/TASK-0045.md)、[E14](frontend/TASK-0070.md) |
| [TASK-0080 为移动端构建服务端权益与允许购买动作的显示模型](frontend/TASK-0080.md) | E16 | M1 | 20 | 105 | [E13](frontend/TASK-0065.md) |
| [TASK-0305 移动端识别同名模型的付款来源](extensions/X0305/TASK-0305.md) | X0305 | M1 | 21 | 115 | [X0285](extensions/X0285/TASK-0285.md)、[B13](runtime/TASK-0062.md)、[E16](frontend/TASK-0080.md) |
| [TASK-0085 用共享格式展示 CNY 余额和权益到期，按后端能力隐藏购买](frontend/TASK-0085.md) | E17 | M1 | 22 | 115 | [E16](frontend/TASK-0080.md) |
| [TASK-0110 用服务端状态显示任务上限和剩余额度，提供初始额度输入](frontend/TASK-0110.md) | E22 | M1 | 28 | 115 | [E20](backend/TASK-0100.md) |
| [TASK-0115 接入提额确认与取消，只在明确确认后提交旧版本](frontend/TASK-0115.md) | E23 | M1 | 29 | 115 | [C22](backend/TASK-0108.md)、[E22](frontend/TASK-0110.md) |
| [TASK-0120 只显示服务端给出的本金可退范围和尾差说明](frontend/TASK-0120.md) | E24 | M1 | 31 | 115 | [E19](backend/TASK-0095.md) |
| [TASK-0130 提交已选金额和申请键，明确受理反馈与退款到账的区别](frontend/TASK-0130.md) | E26 | M1 | 33 | 115 | [E24](frontend/TASK-0120.md)、[E25](backend/TASK-0125.md) |
| [TASK-0135 把已有提额控件接到暂停状态，定时任务显示独立上限与当前暂停原因](frontend/TASK-0135.md) | E27 | M1 | 34 | 115 | [E21](sync/TASK-0105.md)、[C22](backend/TASK-0108.md)、[E23](frontend/TASK-0115.md) |
| [TASK-0150 在用量明细中按任务汇总各步调用并单列冻结](frontend/TASK-0150.md) | E30 | M1 | 38 | 115 | [E08](frontend/TASK-0040.md)、[E22](frontend/TASK-0110.md)、[E29](database/TASK-0145.md) |
| [TASK-0165 检查人民币组织下商店 SKU 或不可购买降级，保留恢复购买](frontend/TASK-0165.md) | E33 | M1 | 42 | 105 | [E07](frontend/TASK-0035.md)、[E17](frontend/TASK-0085.md)、[C32](backend/TASK-0158.md) |
| [TASK-0175 前台恢复时只读一次当前组织权益并响应内容为空的变更](frontend/TASK-0175.md) | E35 | M1 | 45 | 115 | [E17](frontend/TASK-0085.md)、[C32](backend/TASK-0158.md) |
| [TASK-0180 在现有成员设置中显示币种与未授权状态，绑定所有者预算写入](frontend/TASK-0180.md) | E36 | M1 | 46 | 115 | [E18](backend/TASK-0090.md)、[E31](database/TASK-0155.md) |
| [TASK-0190 从现有计费页链接已经实现的结账、恢复和原单退款动作](frontend/TASK-0190.md) | E38 | M1 | 48 | 115 | [E13](frontend/TASK-0065.md)、[E14](frontend/TASK-0070.md)、[X0313](extensions/X0313/TASK-0313.md)、[E26](frontend/TASK-0130.md)、[E27](frontend/TASK-0135.md)、[C28](backend/TASK-0138.md)、[C32](backend/TASK-0158.md)、[C34](sync/TASK-0168.md)、[E36](frontend/TASK-0180.md) |
| [TASK-0335 把已核流水与在途金额接回消费明细](extensions/X0335/TASK-0335.md) | X0335 | M1 | 49 | 115 | [E30](frontend/TASK-0150.md)、[X0330](extensions/X0330/TASK-0330.md)、[E38](frontend/TASK-0190.md) |
| [TASK-0210 按服务端可售列表提供两档手动月卡选择](frontend/TASK-0210.md) | E42 | M2 | 53 | 115 | [E12](frontend/TASK-0060.md)、[C41](backend/TASK-0203.md)、[E41](backend/TASK-0205.md) |
| [TASK-0340 移动端提交经授权的成员月预算](extensions/X0340/TASK-0340.md) | X0340 | M2 | 54 | 115 | [E07](frontend/TASK-0035.md)、[E18](backend/TASK-0090.md)、[E36](frontend/TASK-0180.md) |
| [TASK-0215 呈现按量、BYOK 试用和月卡的不同可用操作](frontend/TASK-0215.md) | E43 | M2 | 55 | 115 | [E38](frontend/TASK-0190.md)、[B42](backend/TASK-0207.md)、[E42](frontend/TASK-0210.md)、[X0337](extensions/X0337/TASK-0337.md) |
| [TASK-0220 按标准机时展示当期用量与可用机型，区分待开放状态](frontend/TASK-0220.md) | E44 | M2 | 56 | 115 | [D43](sync/TASK-0214.md) |
| [TASK-0225 移动端读取月卡权益、用量、到期日，按分发能力展示](frontend/TASK-0225.md) | E45 | M2 | 57 | 115 | [E17](frontend/TASK-0085.md)、[E35](frontend/TASK-0175.md)、[X0340](extensions/X0340/TASK-0340.md)、[E43](frontend/TASK-0215.md)、[E44](frontend/TASK-0220.md) |
| [TASK-0345 明确选择用完权益后是否继续扣本金](extensions/X0345/TASK-0345.md) | X0345 | M2 | 59 | 115 | [E43](frontend/TASK-0215.md)、[B44](backend/TASK-0217.md)、[E45](frontend/TASK-0225.md)、[A46](database/TASK-0226.md) |
| [TASK-0235 接期末换档操作，手动续费用当前合同确认，复用现有下单入口](frontend/TASK-0235.md) | E47 | M2 | 60 | 115 | [E42](frontend/TASK-0210.md)、[E45](frontend/TASK-0225.md)、[E46](sync/TASK-0230.md)、[X0343](extensions/X0343/TASK-0343.md)、[X0345](extensions/X0345/TASK-0345.md) |
| [TASK-0250 按后端动作能力选择 JSAPI 或 H5，返回后补读原订单](frontend/TASK-0250.md) | E50 | M3 | 63 | 115 | [E06](frontend/TASK-0030.md)、[D49](backend/TASK-0244.md) |
| [TASK-0255 加入独立的周期、金额、日期和解约说明及同意操作](frontend/TASK-0255.md) | E51 | M3 | 64 | 115 | [E47](frontend/TASK-0235.md)、[E49](backend/TASK-0245.md) |
| [TASK-0260 受控页支持支付宝手机网站动作并在返回时补读订单，复用已有 WAP 适配能力](frontend/TASK-0260.md) | E52 | M3 | 65 | 115 | [E06](frontend/TASK-0030.md)、[D51](backend/TASK-0254.md)。按需 [E50](frontend/TASK-0250.md) |
| [TASK-0350 验证手机网页支付入口和跨端回读](extensions/X0350/TASK-0350.md) | X0350 | M3 | 68 | 115 | [E48](integration/TASK-0240.md)。按需 [D50](backend/TASK-0249.md)、[E50](frontend/TASK-0250.md)、[D51](backend/TASK-0254.md)、[E52](frontend/TASK-0260.md) |
| [TASK-0275 连接解约按钮、停扣进度和原期末展示](frontend/TASK-0275.md) | E55 | M3 | 69 | 115 | [E51](frontend/TASK-0255.md)、[A54](backend/TASK-0266.md)、[X0346](extensions/X0346/TASK-0346.md) |

## runtime

**网关、模型与运行时** · 42 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0002 从 R3 属性提取四桶人民币售价并保留十进制精度](runtime/TASK-0002.md) | B01 | M1 | 01 | 105 | 无 |
| [TASK-0007 从已授权列表提取启用的稳定 SKU、标签和版本](runtime/TASK-0007.md) | B02 | M1 | 02 | 105 | [B01](runtime/TASK-0002.md) |
| [TASK-0017 按限定 ID 解析别名，唯一化后再选默认项](runtime/TASK-0017.md) | B04 | M1 | 05 | 105 | [B02](runtime/TASK-0007.md) |
| [TASK-0287 给公开报价生成稳定的版本比对值](extensions/X0287/TASK-0287.md) | X0287 | M1 | 07 | 105 | [B04](runtime/TASK-0017.md)、[B05](backend/TASK-0022.md) |
| [TASK-0027 通过指定受管连接带 VK 读限定的模型列表，限制响应和跳转](runtime/TASK-0027.md) | B06 | M1 | 08 | 110 | [B05](backend/TASK-0022.md) |
| [TASK-0032 实现受管连接的授权引用与停用判定，复用已有加密存储接口](runtime/TASK-0032.md) | B07 | M1 | 09 | 110 | [B06](runtime/TASK-0027.md) |
| [TASK-0037 展示缓存按网关、组织、VK 代次及版本隔离，执行重读](runtime/TASK-0037.md) | B08 | M1 | 10 | 105 | [B04](runtime/TASK-0017.md)、[X0287](extensions/X0287/TASK-0287.md)、[B06](runtime/TASK-0027.md) |
| [TASK-0042 把只读绑定传入受管路由，保留个人连接的私网限制。持久化读取在下一阶段接入](runtime/TASK-0042.md) | B09 | M1 | 11 | 110 | [B05](backend/TASK-0022.md)、[B06](runtime/TASK-0027.md)、[B07](runtime/TASK-0032.md) |
| [TASK-0292 把受管目录装配到适配器公共入口](extensions/X0292/TASK-0292.md) | X0292 | M1 | 12 | 110 | [B05](backend/TASK-0022.md)、[B06](runtime/TASK-0027.md)、[B09](runtime/TASK-0042.md) |
| [TASK-0047 把受限目录投影接到角色列表，使用绑定接口和离线授权样本](runtime/TASK-0047.md) | B10 | M1 | 13 | 110 | [X0285](extensions/X0285/TASK-0285.md)、[B05](backend/TASK-0022.md)、[B08](runtime/TASK-0037.md)、[B09](runtime/TASK-0042.md)、[X0292](extensions/X0292/TASK-0292.md) |
| [TASK-0052 从现有数据库访问层读取组织的当前绑定，按组织和代次隔离](runtime/TASK-0052.md) | B11 | M1 | 14 | 115 | [B07](runtime/TASK-0032.md)、[X0292](extensions/X0292/TASK-0292.md)、[A10](database/TASK-0046.md)、[B10](runtime/TASK-0047.md) |
| [TASK-0057 在数据库实现按代次切换 VK 绑定，保留旧引用用于补查](runtime/TASK-0057.md) | B12 | M1 | 15 | 115 | [A10](database/TASK-0046.md)、[B11](runtime/TASK-0052.md) |
| [TASK-0062 保存模型角色时同时固定 SKU、限定模型和资金来源](runtime/TASK-0062.md) | B13 | M1 | 17 | 110 | [X0285](extensions/X0285/TASK-0285.md)、[B11](runtime/TASK-0052.md)、[B12](runtime/TASK-0057.md)、[X0297](extensions/X0297/TASK-0297.md) |
| [TASK-0067 替换受管选模的一处全局目录读取，按组织范围传不可变视图](runtime/TASK-0067.md) | B14 | M1 | 18 | 110 | [B13](runtime/TASK-0062.md) |
| [TASK-0072 区分网关模式、明确停用和旧部署模式，移除隐式模型回退](runtime/TASK-0072.md) | B15 | M1 | 19 | 110 | [B14](runtime/TASK-0067.md) |
| [TASK-0077 向 API 和执行端共用的配置读取函数传入已授权目录，校验默认项](runtime/TASK-0077.md) | B16 | M1 | 20 | 110 | [B11](runtime/TASK-0052.md)、[X0297](extensions/X0297/TASK-0297.md)、[B15](runtime/TASK-0072.md) |
| [TASK-0302 在保存模型角色时复查组织与报价](extensions/X0302/TASK-0302.md) | X0302 | M1 | 21 | 115 | [X0285](extensions/X0285/TASK-0285.md)、[B13](runtime/TASK-0062.md)、[B14](runtime/TASK-0067.md) |
| [TASK-0082 由服务端从已持久化的调用标识构造请求头，捕获网关和上游 ID](runtime/TASK-0082.md) | B17 | M1 | 22 | 110 | [X0282](extensions/X0282/TASK-0282.md)、[B16](runtime/TASK-0077.md) |
| [TASK-0087 为根执行与子执行传递已有授权引用，不从模型输入推导](runtime/TASK-0087.md) | B18 | M1 | 23 | 110 | [A13](database/TASK-0061.md)、[B17](runtime/TASK-0082.md) |
| [TASK-0092 归一非流式输入、输出和缓存读写，标记未知用量](runtime/TASK-0092.md) | B19 | M1 | 24 | 105 | [B01](runtime/TASK-0002.md)、[B17](runtime/TASK-0082.md) |
| [TASK-0307 从真实传输层关联网关请求](extensions/X0307/TASK-0307.md) | X0307 | M1 | 25 | 110 | [X0282](extensions/X0282/TASK-0282.md)、[B17](runtime/TASK-0082.md)、[B18](runtime/TASK-0087.md) |
| [TASK-0097 在预占前按实际协议上界取最高适用单价，向上取整](runtime/TASK-0097.md) | B20 | M1 | 26 | 105 | [B03](backend/TASK-0012.md)、[X0282](extensions/X0282/TASK-0282.md)、[B19](runtime/TASK-0092.md) |
| [TASK-0102 对新发布的报价和已授权版本做兼容判定](runtime/TASK-0102.md) | B21 | M1 | 27 | 105 | [X0287](extensions/X0287/TASK-0287.md)、[B08](runtime/TASK-0037.md)、[B16](runtime/TASK-0077.md)、[B20](runtime/TASK-0097.md) |
| [TASK-0107 用定标运算求四桶点积，按组织上笔余数返回实扣和新余数](runtime/TASK-0107.md) | B22 | M1 | 28 | 105 | [B03](backend/TASK-0012.md)、[B19](runtime/TASK-0092.md)、[E19](backend/TASK-0095.md)、[B20](runtime/TASK-0097.md) |
| [TASK-0112 在现有流式计量入口识别最终用量和交付状态](runtime/TASK-0112.md) | B23 | M1 | 29 | 110 | [X0282](extensions/X0282/TASK-0282.md)、[B19](runtime/TASK-0092.md)、[X0307](extensions/X0307/TASK-0307.md) |
| [TASK-0312 分开平台审核和用户授权的辅助调用](extensions/X0312/TASK-0312.md) | X0312 | M1 | 30 | 110 | [B18](runtime/TASK-0087.md)、[B23](runtime/TASK-0112.md) |
| [TASK-0117 预占时持久化受管价格及身份，回执阶段一律读旧快照](runtime/TASK-0117.md) | B24 | M1 | 31 | 110 | [X0302](extensions/X0302/TASK-0302.md)、[B18](runtime/TASK-0087.md)、[A19](database/TASK-0091.md)、[B20](runtime/TASK-0097.md)、[B21](runtime/TASK-0102.md)、[B22](runtime/TASK-0107.md) |
| [TASK-0122 主模型启动时复用根授权并传入报价观察器](runtime/TASK-0122.md) | B25 | M1 | 32 | 110 | [B14](runtime/TASK-0067.md)、[A18](database/TASK-0086.md)、[B18](runtime/TASK-0087.md)、[X0307](extensions/X0307/TASK-0307.md)、[X0312](extensions/X0312/TASK-0312.md)、[B24](runtime/TASK-0117.md) |
| [TASK-0127 只为辅助角色和备选注入已建的同根授权，不重做选模](runtime/TASK-0127.md) | B26 | M1 | 33 | 110 | [B25](runtime/TASK-0122.md) |
| [TASK-0132 在出网前检查派发权、成员版本和已批准模型，区分明确未发送](runtime/TASK-0132.md) | B27 | M1 | 34 | 110 | [A25](database/TASK-0121.md)、[B25](runtime/TASK-0122.md) |
| [TASK-0317 让重试与断线沿用已登记的调用身份](extensions/X0317/TASK-0317.md) | X0317 | M1 | 35 | 110 | [X0307](extensions/X0307/TASK-0307.md)、[B23](runtime/TASK-0112.md)、[B27](runtime/TASK-0132.md) |
| [TASK-0137 让明确用平台模型的团队判断走相同预算与观察器](runtime/TASK-0137.md) | B28 | M1 | 36 | 110 | [X0312](extensions/X0312/TASK-0312.md)、[B25](runtime/TASK-0122.md)、[A26](database/TASK-0126.md)、[B27](runtime/TASK-0132.md) |
| [TASK-0142 让摘要沿用授权解析器及根任务预算](runtime/TASK-0142.md) | B29 | M1 | 37 | 110 | [B26](runtime/TASK-0127.md)、[B27](runtime/TASK-0132.md) |
| [TASK-0147 隔离旧服务工具的 USD 上限与 CNY 钱包，缺正式报价时禁用该扣费](runtime/TASK-0147.md) | B30 | M1 | 38 | 110 | [A24](database/TASK-0116.md)、[B25](runtime/TASK-0122.md) |
| [TASK-0152 按授权范围分页读取网关父子记录，保留明确的证据缺口](runtime/TASK-0152.md) | B31 | M1 | 39 | 110 | [B17](runtime/TASK-0082.md)、[B23](runtime/TASK-0112.md)、[X0317](extensions/X0317/TASK-0317.md) |
| [TASK-0322 限制网关日志回读的数据范围](extensions/X0322/TASK-0322.md) | X0322 | M1 | 40 | 110 | [X0297](extensions/X0297/TASK-0297.md)、[B31](runtime/TASK-0152.md) |
| [TASK-0157 通过原绑定、原价及完整用量恢复受管分录，禁用旧估算回退](runtime/TASK-0157.md) | B32 | M1 | 41 | 115 | [B24](runtime/TASK-0117.md)、[A29](backend/TASK-0141.md)、[A31](database/TASK-0151.md)、[B31](runtime/TASK-0152.md)、[X0321](extensions/X0321/TASK-0321.md)、[X0322](extensions/X0322/TASK-0322.md) |
| [TASK-0176 以批准版本计算采购变动和贡献边界，用十进制定标运算](runtime/TASK-0176.md) | A36 | M1 | 46 | 105 | [B22](runtime/TASK-0107.md)、[A35](database/TASK-0171.md) |
| [TASK-0177 按 gatewayRequestId 写执行及成本观察，供应商与估算版本分开，客户售价保持不变](runtime/TASK-0177.md) | B36 | M1 | 46 | 115 | [B31](runtime/TASK-0152.md)、[A35](database/TASK-0171.md) |
| [TASK-0182 将 PI 模型过滤改为使用同一已批准视图，保留个人选择](runtime/TASK-0182.md) | B37 | M1 | 47 | 110 | [B15](runtime/TASK-0072.md)、[X0302](extensions/X0302/TASK-0302.md)、[B28](runtime/TASK-0137.md)、[B29](runtime/TASK-0142.md) |
| [TASK-0187 对照旧目录读取点复核受管模式，停用 JSON 时拒绝所有缺授权请求](runtime/TASK-0187.md) | B38 | M1 | 48 | 110 | [B34](recovery/TASK-0167.md)、[B37](runtime/TASK-0182.md) |
| [TASK-0189 按已有定时注册入口触发日成本检查，发布需要复核的通知](runtime/TASK-0189.md) | D38 | M1 | 48 | 115 | [X0329](extensions/X0329/TASK-0329.md)、[B36](runtime/TASK-0177.md)、[A37](recovery/TASK-0181.md) |

## recovery

**并发控制与恢复** · 28 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0304 声明 API 内的支付恢复任务表与处理器签名](extensions/X0304/TASK-0304.md) | X0304 | M1 | 21 | 110 | [X0283](extensions/X0283/TASK-0283.md)、[C11](backend/TASK-0053.md) |
| [TASK-0088 定义尝试恢复键和租约所有权检查，接入现有任务注册点](recovery/TASK-0088.md) | C18 | M1 | 23 | 115 | [C09](backend/TASK-0043.md)、[X0304](extensions/X0304/TASK-0304.md)、[C17](backend/TASK-0083.md) |
| [TASK-0306 把恢复宿主接到 API 启动与停机](extensions/X0306/TASK-0306.md) | X0306 | M1 | 25 | 115 | [X0283](extensions/X0283/TASK-0283.md)、[X0304](extensions/X0304/TASK-0304.md)、[C18](recovery/TASK-0088.md)、[C19](backend/TASK-0093.md)、[D19](backend/TASK-0094.md) |
| [TASK-0103 跨日到账时以付款成功日复核额度，处理与关单交叉的消息](recovery/TASK-0103.md) | C21 | M1 | 27 | 115 | [C05](backend/TASK-0023.md)、[C15](database/TASK-0073.md)、[C16](backend/TASK-0078.md)、[X0308](extensions/X0308/TASK-0308.md)、[C20](backend/TASK-0098.md) |
| [TASK-0113 让订单备份任务先查原渠道，付款成功回同一入账函数](recovery/TASK-0113.md) | C23 | M1 | 29 | 115 | [C16](backend/TASK-0078.md)、[D16](backend/TASK-0079.md)、[D17](backend/TASK-0084.md)、[C18](recovery/TASK-0088.md)、[X0306](extensions/X0306/TASK-0306.md)、[X0309](extensions/X0309/TASK-0309.md)、[X0310](extensions/X0310/TASK-0310.md)、[C20](backend/TASK-0098.md)、[C21](recovery/TASK-0103.md) |
| [TASK-0131 对迟到回执应用来源与状态约束，保护首次报价和选定绑定](recovery/TASK-0131.md) | A27 | M1 | 34 | 115 | [A25](database/TASK-0121.md)、[A26](database/TASK-0126.md) |
| [TASK-0134 实现最小异常案件持久化入口，按未结原因去重并验证处置代次](recovery/TASK-0134.md) | D27 | M1 | 34 | 115 | [A21](database/TASK-0101.md) |
| [TASK-0143 统一已验退款通知和查退款结果，校验版本后应用一次](recovery/TASK-0143.md) | C29 | M1 | 37 | 115 | [C26](backend/TASK-0128.md)、[C27](backend/TASK-0133.md)、[X0316](extensions/X0316/TASK-0316.md)、[X0318](extensions/X0318/TASK-0318.md)、[X0319](extensions/X0319/TASK-0319.md)、[X0320](extensions/X0320/TASK-0320.md)、[A28](database/TASK-0136.md) |
| [TASK-0144 按商户账日和交易号对齐两种标准行，算支付、退款和手续费差异](recovery/TASK-0144.md) | D29 | M1 | 37 | 105 | [D19](backend/TASK-0094.md)、[D25](backend/TASK-0124.md)、[D26](backend/TASK-0129.md)、[D28](backend/TASK-0139.md) |
| [TASK-0148 接入退款回调及查证处理函数，统一应用已确认结果](recovery/TASK-0148.md) | C30 | M1 | 38 | 115 | [C17](backend/TASK-0083.md)、[C23](recovery/TASK-0113.md)、[X0313](extensions/X0313/TASK-0313.md)、[C29](recovery/TASK-0143.md) |
| [TASK-0149 按账单版本写入对账差异，复用上一轮的匹配结果及现有未结案件](recovery/TASK-0149.md) | D30 | M1 | 38 | 115 | [C15](database/TASK-0073.md)、[C24](database/TASK-0118.md)、[D27](recovery/TASK-0134.md)、[D29](recovery/TASK-0144.md) |
| [TASK-0154 从已有渠道能力按账日启动一次导入并留下恢复键](recovery/TASK-0154.md) | D31 | M1 | 39 | 115 | [D30](recovery/TASK-0149.md) |
| [TASK-0323 在删除账户和组织前保护未清资金](extensions/X0323/TASK-0323.md) | X0323 | M1 | 40 | 115 | [X0316](extensions/X0316/TASK-0316.md)、[C30](recovery/TASK-0148.md)、[C31](backend/TASK-0153.md) |
| [TASK-0324 在生产处理表注册退款与账单复查](extensions/X0324/TASK-0324.md) | X0324 | M1 | 40 | 115 | [X0306](extensions/X0306/TASK-0306.md)、[C30](recovery/TASK-0148.md)、[D31](recovery/TASK-0154.md) |
| [TASK-0156 首次缺证据时固化待核起点，定时恢复只推进原版本](recovery/TASK-0156.md) | A32 | M1 | 41 | 115 | [A23](database/TASK-0111.md)、[A27](recovery/TASK-0131.md)、[D27](recovery/TASK-0134.md)、[D30](recovery/TASK-0149.md)、[A31](database/TASK-0151.md)、[X0321](extensions/X0321/TASK-0321.md) |
| [TASK-0159 增加只读人民币对账差异与原单追溯输出](recovery/TASK-0159.md) | D32 | M1 | 41 | 105 | [X0318](extensions/X0318/TASK-0318.md)、[D31](recovery/TASK-0154.md) |
| [TASK-0161 为超时释放核对原分配并按到期状态反向归还](recovery/TASK-0161.md) | A33 | M1 | 42 | 115 | [A22](database/TASK-0106.md)、[X0311](extensions/X0311/TASK-0311.md)、[A27](recovery/TASK-0131.md)、[A32](recovery/TASK-0156.md) |
| [TASK-0162 补查时按网关 ID、虚拟凭证、路由组、时窗核对所有成功候选](recovery/TASK-0162.md) | B33 | M1 | 42 | 110 | [B27](runtime/TASK-0132.md)、[B31](runtime/TASK-0152.md)、[X0322](extensions/X0322/TASK-0322.md)、[B32](runtime/TASK-0157.md) |
| [TASK-0163 处理渠道已退但可用本金不足或退款早到的例外](recovery/TASK-0163.md) | C33 | M1 | 42 | 115 | [A28](database/TASK-0136.md)、[C29](recovery/TASK-0143.md)、[D30](recovery/TASK-0149.md) |
| [TASK-0164 在受限管理入口按版本发起重查与已批准修正](recovery/TASK-0164.md) | D33 | M1 | 42 | 115 | [D30](recovery/TASK-0149.md)、[X0321](extensions/X0321/TASK-0321.md)、[X0325](extensions/X0325/TASK-0325.md)、[D32](recovery/TASK-0159.md) |
| [TASK-0166 24 小时缺证据时锁原分录，追加平台承担原因，按原批次只释放一次](recovery/TASK-0166.md) | A34 | M1 | 43 | 115 | [X0321](extensions/X0321/TASK-0321.md)、[A32](recovery/TASK-0156.md)、[B32](runtime/TASK-0157.md)、[A33](recovery/TASK-0161.md) |
| [TASK-0167 在运行时装配中注入受管调用的恢复读取器，验证实际补查](recovery/TASK-0167.md) | B34 | M1 | 43 | 115 | [A32](recovery/TASK-0156.md)、[B32](runtime/TASK-0157.md)、[B33](recovery/TASK-0162.md) |
| [TASK-0169 注册到期账日与异常重查任务，核对任务代次](recovery/TASK-0169.md) | D34 | M1 | 43 | 115 | [D31](recovery/TASK-0154.md)、[X0324](extensions/X0324/TASK-0324.md)、[D32](recovery/TASK-0159.md)、[D33](recovery/TASK-0164.md) |
| [TASK-0327 从后台注册表接入模型待核时钟](extensions/X0327/TASK-0327.md) | X0327 | M1 | 44 | 115 | [A32](recovery/TASK-0156.md)、[A34](recovery/TASK-0166.md)、[B34](recovery/TASK-0167.md) |
| [TASK-0329 补上已验签持久化后的中断恢复](extensions/X0329/TASK-0329.md) | X0329 | M1 | 44 | 115 | [C17](backend/TASK-0083.md)、[C30](recovery/TASK-0148.md)、[X0324](extensions/X0324/TASK-0324.md) |
| [TASK-0172 挂接两项待核时钟并核对真实调度入口，慢扫描只兜底](recovery/TASK-0172.md) | B35 | M1 | 45 | 115 | [A34](recovery/TASK-0166.md)、[B34](recovery/TASK-0167.md)、[X0327](extensions/X0327/TASK-0327.md) |
| [TASK-0181 持久化已批准汇率版本，按实际来源比较并聚合一次复核事件](recovery/TASK-0181.md) | A37 | M1 | 47 | 115 | [D30](recovery/TASK-0149.md)、[C34](sync/TASK-0168.md)、[A35](database/TASK-0171.md)、[A36](runtime/TASK-0176.md)、[B36](runtime/TASK-0177.md) |
| [TASK-0269 对取消与已发出支付交叉的结果保存实收并隔离处理](recovery/TASK-0269.md) | D54 | M3 | 67 | 115 | [A53](database/TASK-0261.md)、[D53](backend/TASK-0264.md) |

## sync

**时钟、对账与多端同步** · 8 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0105 在通知类型中定义订单、任务变动信号，沿用现有窄主题和权限校验](sync/TASK-0105.md) | E21 | M1 | 27 | 95 | [E11](database/TASK-0055.md)、[E20](backend/TASK-0100.md) |
| [TASK-0168 在确认入账提交后发送空变更通知，重复读取按版本恢复](sync/TASK-0168.md) | C34 | M1 | 43 | 115 | [E11](database/TASK-0055.md)、[C16](backend/TASK-0078.md)、[C17](backend/TASK-0083.md)、[C21](recovery/TASK-0103.md)、[E21](sync/TASK-0105.md)、[C30](recovery/TASK-0148.md)、[X0325](extensions/X0325/TASK-0325.md)、[C32](backend/TASK-0158.md) |
| [TASK-0202 从合同原始本地日期计算第 k 个月度边界，缺日截月末](sync/TASK-0202.md) | B41 | M2 | 52 | 105 | [E03](backend/TASK-0015.md)、[B40](integration/TASK-0197.md) |
| [TASK-0339 让电脑保留策略识别已付人民币服务期](extensions/X0339/TASK-0339.md) | X0339 | M2 | 54 | 115 | [A41](database/TASK-0201.md)、[D42](database/TASK-0209.md) |
| [TASK-0214 汇总后台实际运行时间与标准机时余额，复用已有闲置策略](sync/TASK-0214.md) | D43 | M2 | 55 | 115 | [D42](database/TASK-0209.md) |
| [TASK-0230 根据合同来源选择已有提醒键和格式化日期金额占位符](sync/TASK-0230.md) | E46 | M2 | 58 | 105 | [X0298](extensions/X0298/TASK-0298.md)、[C45](backend/TASK-0223.md) |
| [TASK-0341 注册服务月补发并测试进程重启](extensions/X0341/TASK-0341.md) | X0341 | M2 | 59 | 115 | [X0329](extensions/X0329/TASK-0329.md)、[C35](backend/TASK-0173.md)、[D38](runtime/TASK-0189.md)、[C44](backend/TASK-0218.md)、[A45](database/TASK-0221.md)、[A46](database/TASK-0226.md) |
| [TASK-0259 登记唯一提醒任务并记录发送证据，按获准渠道应用授权时窗](sync/TASK-0259.md) | D52 | M3 | 65 | 115 | [A50](database/TASK-0246.md)、[A51](database/TASK-0251.md)。按需 [B51](backend/TASK-0252.md)、[C51](backend/TASK-0253.md) |

## integration

**联调、回归与验收** · 39 份，按实际交付批次排列。增补卡保存在各自的扩展目录。

| 任务书 | 组内编号 | 阶段 | 批次 | 分钟 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [TASK-0014 复核两家 SDK 参考向量和 TypeScript 依赖可用性，交付确认的库接口与阻塞列表](integration/TASK-0014.md) | D03 | M1 | 03 | 95 | [D02](backend/TASK-0009.md) |
| [TASK-0289 建立旧版迁移与新建库的区别验证](extensions/X0289/TASK-0289.md) | X0289 | M1 | 07 | 115 | [A05](database/TASK-0021.md) |
| [TASK-0096 用现有入口并发预占，分别制造钱包和任务上限竞争](integration/TASK-0096.md) | A20 | M1 | 26 | 115 | [A19](database/TASK-0091.md) |
| [TASK-0314 让已注册的 Graphile 宿主在下单进程中断后接管](extensions/X0314/TASK-0314.md) | X0314 | M1 | 30 | 115 | [X0306](extensions/X0306/TASK-0306.md)、[C23](recovery/TASK-0113.md) |
| [TASK-0146 覆盖成员预算、用户累计限制和任务上限同时生效](integration/TASK-0146.md) | A30 | M1 | 38 | 115 | [A17](database/TASK-0081.md)、[A25](database/TASK-0121.md)、[A26](database/TASK-0126.md) |
| [TASK-0174 在已有订单实库用例中覆盖退款先到和第二笔实付，断言净额与异常记录](integration/TASK-0174.md) | D35 | M1 | 45 | 115 | [X0308](extensions/X0308/TASK-0308.md)、[X0316](extensions/X0316/TASK-0316.md)、[X0319](extensions/X0319/TASK-0319.md)、[X0320](extensions/X0320/TASK-0320.md)、[C29](recovery/TASK-0143.md)、[C30](recovery/TASK-0148.md)、[C33](recovery/TASK-0163.md)、[X0326](extensions/X0326/TASK-0326.md) |
| [TASK-0183 通过挂载入口验证双渠道签名、错误应答及通知早到](integration/TASK-0183.md) | C37 | M1 | 47 | 115 | [X0294](extensions/X0294/TASK-0294.md)、[C13](backend/TASK-0063.md)、[X0309](extensions/X0309/TASK-0309.md)、[X0310](extensions/X0310/TASK-0310.md)、[D21](backend/TASK-0104.md)、[C34](sync/TASK-0168.md)、[X0329](extensions/X0329/TASK-0329.md)、[C35](backend/TASK-0173.md) |
| [TASK-0184 中断付款提交前连接并从原备份重试，重放提交后丢应答](integration/TASK-0184.md) | D37 | M1 | 47 | 115 | [X0314](extensions/X0314/TASK-0314.md)、[X0324](extensions/X0324/TASK-0324.md)、[D34](recovery/TASK-0169.md)、[X0329](extensions/X0329/TASK-0329.md)、[D35](integration/TASK-0174.md) |
| [TASK-0185 只读复查 Exact 旧版的币种和购买限制，列出需隔离的入口和证据](integration/TASK-0185.md) | E37 | M1 | 47 | 95 | [E33](frontend/TASK-0165.md)、[C36](backend/TASK-0178.md) |
| [TASK-0331 验证旧检查点和退款修订不会重复过账](extensions/X0331/TASK-0331.md) | X0331 | M1 | 49 | 115 | [X0321](extensions/X0321/TASK-0321.md)、[X0326](extensions/X0326/TASK-0326.md)、[D35](integration/TASK-0174.md)、[A38](database/TASK-0186.md) |
| [TASK-0332 从运行入口验证已派发未知时不再发起推理](extensions/X0332/TASK-0332.md) | X0332 | M1 | 49 | 115 | [X0317](extensions/X0317/TASK-0317.md)、[X0327](extensions/X0327/TASK-0327.md)、[B35](recovery/TASK-0172.md)、[B37](runtime/TASK-0182.md)、[B38](runtime/TASK-0187.md) |
| [TASK-0334 验证停止销售后仍能查单、退款和告警](extensions/X0334/TASK-0334.md) | X0334 | M1 | 49 | 115 | [X0324](extensions/X0324/TASK-0324.md)、[D34](recovery/TASK-0169.md)、[X0329](extensions/X0329/TASK-0329.md)、[C35](backend/TASK-0173.md)、[D37](integration/TASK-0184.md) |
| [TASK-0191 从已生成分录重放审计，对比余额、批次和在途冻结](integration/TASK-0191.md) | A39 | M1 | 50 | 115 | [X0289](extensions/X0289/TASK-0289.md)、[A28](database/TASK-0136.md)、[A29](backend/TASK-0141.md)、[A30](integration/TASK-0146.md)、[X0321](extensions/X0321/TASK-0321.md)、[X0323](extensions/X0323/TASK-0323.md)、[A34](recovery/TASK-0166.md)、[X0326](extensions/X0326/TASK-0326.md)、[A37](recovery/TASK-0181.md)、[A38](database/TASK-0186.md)、[X0331](extensions/X0331/TASK-0331.md) |
| [TASK-0192 从运行入口验证价格变化、流式中断与超额停止](integration/TASK-0192.md) | B39 | M1 | 50 | 115 | [B27](runtime/TASK-0132.md)、[X0317](extensions/X0317/TASK-0317.md)、[A29](backend/TASK-0141.md)、[B30](runtime/TASK-0147.md)、[X0327](extensions/X0327/TASK-0327.md)、[B35](recovery/TASK-0172.md)、[C35](backend/TASK-0173.md)、[B37](runtime/TASK-0182.md)、[B38](runtime/TASK-0187.md)、[X0332](extensions/X0332/TASK-0332.md) |
| [TASK-0193 用微信离线通知跑充值到正常调用及部分退款的公开入口](integration/TASK-0193.md) | C39 | M1 | 50 | 115 | [X0314](extensions/X0314/TASK-0314.md)、[X0316](extensions/X0316/TASK-0316.md)、[X0318](extensions/X0318/TASK-0318.md)、[A29](backend/TASK-0141.md)、[C30](recovery/TASK-0148.md)、[X0326](extensions/X0326/TASK-0326.md)、[B35](recovery/TASK-0172.md)、[C37](integration/TASK-0183.md)、[D37](integration/TASK-0184.md)、[B38](runtime/TASK-0187.md)、[C38](backend/TASK-0188.md)、[X0333](extensions/X0333/TASK-0333.md)、[X0334](extensions/X0334/TASK-0334.md) |
| [TASK-0194 用支付宝样本跑 400 缓存读的同一流程](integration/TASK-0194.md) | D39 | M1 | 50 | 115 | [X0316](extensions/X0316/TASK-0316.md)、[X0318](extensions/X0318/TASK-0318.md)、[A29](backend/TASK-0141.md)、[C30](recovery/TASK-0148.md)、[X0326](extensions/X0326/TASK-0326.md)、[B35](recovery/TASK-0172.md)、[C37](integration/TASK-0183.md)、[D37](integration/TASK-0184.md)、[B38](runtime/TASK-0187.md)、[C38](backend/TASK-0188.md)、[X0334](extensions/X0334/TASK-0334.md) |
| [TASK-0195 验证入口授权、订单返回、任务预算与剩余本金状态的切换](integration/TASK-0195.md) | E39 | M1 | 50 | 115 | [E07](frontend/TASK-0035.md)、[X0295](extensions/X0295/TASK-0295.md)、[E12](frontend/TASK-0060.md)、[X0300](extensions/X0300/TASK-0300.md)、[E15](frontend/TASK-0075.md)、[X0305](extensions/X0305/TASK-0305.md)、[E30](frontend/TASK-0150.md)、[X0325](extensions/X0325/TASK-0325.md)、[E34](backend/TASK-0170.md)、[X0330](extensions/X0330/TASK-0330.md)、[E35](frontend/TASK-0175.md)、[E36](frontend/TASK-0180.md)、[E37](integration/TASK-0185.md)、[E38](frontend/TASK-0190.md)、[X0335](extensions/X0335/TASK-0335.md) |
| [TASK-0196 依据上一轮隔离库结果复核升级与检查点，给出按量版本回滚边界](integration/TASK-0196.md) | A40 | M1 | 51 | 95 | [X0289](extensions/X0289/TASK-0289.md)、[X0326](extensions/X0326/TASK-0326.md)、[D36](backend/TASK-0179.md)、[X0331](extensions/X0331/TASK-0331.md)、[A39](integration/TASK-0191.md) |
| [TASK-0197 按已有脱敏证据复核参考版与目标网关的拒绝、撤权、别名和恢复差异](integration/TASK-0197.md) | B40 | M1 | 51 | 95 | [X0322](extensions/X0322/TASK-0322.md)、[B38](runtime/TASK-0187.md)、[D38](runtime/TASK-0189.md)、[X0332](extensions/X0332/TASK-0332.md)、[B39](integration/TASK-0192.md) |
| [TASK-0198 核对微信准入、离线通知、查关单与退款结果，逐项标明商户阻塞](integration/TASK-0198.md) | C40 | M1 | 51 | 95 | [X0319](extensions/X0319/TASK-0319.md)、[X0323](extensions/X0323/TASK-0323.md)、[X0324](extensions/X0324/TASK-0324.md)、[D34](recovery/TASK-0169.md)、[X0329](extensions/X0329/TASK-0329.md)、[C35](backend/TASK-0173.md)、[X0333](extensions/X0333/TASK-0333.md)、[X0334](extensions/X0334/TASK-0334.md)、[C39](integration/TASK-0193.md) |
| [TASK-0199 核对支付宝产品、账日、退款号及账单差异留证](integration/TASK-0199.md) | D40 | M1 | 51 | 95 | [D03](integration/TASK-0014.md)、[X0320](extensions/X0320/TASK-0320.md)、[X0324](extensions/X0324/TASK-0324.md)、[D33](recovery/TASK-0164.md)、[D34](recovery/TASK-0169.md)、[X0329](extensions/X0329/TASK-0329.md)、[C35](backend/TASK-0173.md)、[X0334](extensions/X0334/TASK-0334.md)、[D39](integration/TASK-0194.md) |
| [TASK-0200 收齐多端回归、告警和停开演练证据，逐项标记通过或阻塞](integration/TASK-0200.md) | E40 | M1 | 51 | 95 | [E37](integration/TASK-0185.md)、[X0334](extensions/X0334/TASK-0334.md)、[X0335](extensions/X0335/TASK-0335.md)、[E39](integration/TASK-0195.md) |
| [TASK-0231 重放月末、闰日、提前续费和过期再购的完整读取路径](integration/TASK-0231.md) | A47 | M2 | 60 | 115 | [X0336](extensions/X0336/TASK-0336.md)、[A45](database/TASK-0221.md)、[A46](database/TASK-0226.md)、[X0341](extensions/X0341/TASK-0341.md) |
| [TASK-0232 从公开试用入口验证所有者换组织、邀请和取消](integration/TASK-0232.md) | B47 | M2 | 60 | 115 | [B43](backend/TASK-0212.md)、[B46](backend/TASK-0227.md)、[X0343](extensions/X0343/TASK-0343.md) |
| [TASK-0234 复核四机型、后台运行、休眠和耗尽的真实额度读取](integration/TASK-0234.md) | D47 | M2 | 60 | 115 | [X0339](extensions/X0339/TASK-0339.md)、[D43](sync/TASK-0214.md)、[D44](database/TASK-0219.md)、[D46](database/TASK-0229.md)、[X0344](extensions/X0344/TASK-0344.md) |
| [TASK-0236 验证 Standard、Pro 支付、退款转核与到期读链路](integration/TASK-0236.md) | A48 | M2 | 61 | 115 | [X0299](extensions/X0299/TASK-0299.md)、[X0341](extensions/X0341/TASK-0341.md)、[X0342](extensions/X0342/TASK-0342.md)、[X0343](extensions/X0343/TASK-0343.md)、[A47](integration/TASK-0231.md)、[C47](backend/TASK-0233.md) |
| [TASK-0237 验证批次消耗顺序与释放不复活过期额度，分开复用现有调用样例](integration/TASK-0237.md) | B48 | M2 | 61 | 115 | [B39](integration/TASK-0192.md)、[B44](backend/TASK-0217.md)、[A45](database/TASK-0221.md)、[X0342](extensions/X0342/TASK-0342.md)、[X0343](extensions/X0343/TASK-0343.md)、[X0345](extensions/X0345/TASK-0345.md)、[B47](integration/TASK-0232.md) |
| [TASK-0238 模拟商店并存、到期换档与续费回调交叉](integration/TASK-0238.md) | C48 | M2 | 61 | 115 | [C43](backend/TASK-0213.md)、[C45](backend/TASK-0223.md)、[C46](backend/TASK-0228.md)、[X0342](extensions/X0342/TASK-0342.md)、[X0343](extensions/X0343/TASK-0343.md)、[C47](backend/TASK-0233.md) |
| [TASK-0239 按试算数据核两档可用成本并列明实际报价证据缺口，不能自行发布时长](integration/TASK-0239.md) | D48 | M2 | 61 | 95 | [A36](runtime/TASK-0176.md)、[X0344](extensions/X0344/TASK-0344.md)、[D47](integration/TASK-0234.md) |
| [TASK-0240 复核多端会员、授权恢复、7 天试用和手动续期验收证据](integration/TASK-0240.md) | E48 | M2 | 61 | 95 | [E40](integration/TASK-0200.md)、[X0340](extensions/X0340/TASK-0340.md)、[E45](frontend/TASK-0225.md)、[X0345](extensions/X0345/TASK-0345.md)、[E47](frontend/TASK-0235.md) |
| [TASK-0271 在年卡期初重放补发与重启，核实原始锚点和服务月边界](integration/TASK-0271.md) | A55 | M3 | 69 | 115 | [X0341](extensions/X0341/TASK-0341.md)、[A47](integration/TASK-0231.md)、[C49](backend/TASK-0243.md)、[A52](database/TASK-0256.md) |
| [TASK-0272 从已注册的微信协议路径走提醒、申请、成功和重试](integration/TASK-0272.md) | B55 | M3 | 69 | 115 | [B53](backend/TASK-0262.md)、[A54](backend/TASK-0266.md)、[B54](backend/TASK-0267.md)、[D54](recovery/TASK-0269.md)、[X0346](extensions/X0346/TASK-0346.md)、[X0347](extensions/X0347/TASK-0347.md)、[X0349](extensions/X0349/TASK-0349.md) |
| [TASK-0273 从支付宝协议路径模拟通知乱序和扣款查询](integration/TASK-0273.md) | C55 | M3 | 69 | 115 | [C53](backend/TASK-0263.md)、[A54](backend/TASK-0266.md)、[C54](backend/TASK-0268.md)、[D54](recovery/TASK-0269.md)、[X0346](extensions/X0346/TASK-0346.md)、[X0348](extensions/X0348/TASK-0348.md)、[X0349](extensions/X0349/TASK-0349.md) |
| [TASK-0274 同时触发解约与恢复任务，断言代次生效](integration/TASK-0274.md) | D55 | M3 | 69 | 115 | [A54](backend/TASK-0266.md)、[D54](recovery/TASK-0269.md)、[X0346](extensions/X0346/TASK-0346.md)、[X0349](extensions/X0349/TASK-0349.md) |
| [TASK-0276 核对月度账单与年付商品批准证据，单列未开放年度价格](integration/TASK-0276.md) | A56 | M3 | 70 | 95 | [A55](integration/TASK-0271.md) |
| [TASK-0277 按商户授权范围复核微信签约、通知、解约与扣费凭据](integration/TASK-0277.md) | B56 | M3 | 70 | 95 | [C40](integration/TASK-0198.md)、[X0347](extensions/X0347/TASK-0347.md)、[B55](integration/TASK-0272.md)、[D55](integration/TASK-0274.md)、[E55](frontend/TASK-0275.md) |
| [TASK-0278 复核支付宝协议、在途扣款、用户取消及退款验收记录](integration/TASK-0278.md) | C56 | M3 | 70 | 95 | [D40](integration/TASK-0199.md)、[X0348](extensions/X0348/TASK-0348.md)、[C55](integration/TASK-0273.md)、[D55](integration/TASK-0274.md)、[E55](frontend/TASK-0275.md) |
| [TASK-0279 根据隔离演练记录复核停开新扣款后原单恢复与告警路径](integration/TASK-0279.md) | D56 | M3 | 70 | 95 | [D37](integration/TASK-0184.md)、[X0349](extensions/X0349/TASK-0349.md)、[D55](integration/TASK-0274.md)、[E55](frontend/TASK-0275.md)。按需 [B55](integration/TASK-0272.md)、[C55](integration/TASK-0273.md) |
| [TASK-0280 按本轮开放范围汇总 Web、Electron、移动浏览器与商店的验收和 CI 证据](integration/TASK-0280.md) | E56 | M3 | 70 | 95 | [E48](integration/TASK-0240.md)。按需 [D50](backend/TASK-0249.md)、[E50](frontend/TASK-0250.md)、[E52](frontend/TASK-0260.md)、[E53](backend/TASK-0265.md)、[E54](backend/TASK-0270.md)、[X0350](extensions/X0350/TASK-0350.md) |

[开始领卡](../plan/README.md) · [五人排班](../plan/roster.md) · [批次与文件交接](../plan/schedule.md) · [验收与退回](../plan/acceptance.md) · [任务 CSV](../plan/tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
