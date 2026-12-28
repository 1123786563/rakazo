# 单卡验收、联合验收与退回

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

**交付任务、验证整条业务、允许对外开放分别登记。** 一张任务通过只表示限定范围可复验。资质、实单、目标镜像或成本缺证据时，相应功能仍须关闭。具体产品要求见[第 12 章](../12-test-and-acceptance.md)，判定依据见[已确认决策](../14-product-decisions.md)。

## 每张卡怎么验

1. 开发者交付第 4 节实际文件、可复查版本、命令、执行数量和业务结果。记录第 12 节五段实耗，标明是否超出 120 分钟。只读卡提交核查清单，无须产品差异。
2. 复核人应为另一人。默认 A 交 C，B 交 D，C 交 E，D 交 A，E 交 B。若只是五位初级同事，另安排有权限的模块负责人复核金额、签名、并发、授权、迁移和恢复，再决定发布。
3. 先按原条件复现，通过后再运行第 10 节的故障对照。改变一个输入时要求行为正好按预期反转。需要证明能检测故障时，仅在独立副本移除一个关键条件，记录失败的业务断言，还原并再次通过。环境失败、选择了零文件、跳过用例、只看截图均不能替代证据。
4. 复核人比对版本、文件和实际结果，写明通过或退回原因。上游在验收后改变契约、约束或授权时，按卡中后继找出受影响的消费者，重跑相关行为和联合场景。
5. 第 85 分钟仍无法交付可验证行为时，将剩余范围拆为后续卡，原卡先标阻塞。只读复核允许结论为“材料清点完成，试点阻塞”。禁止用未取得的证据填满检查项。

| 类型       | 最小证据                                                                         | 退回示例                                                   |
| ---------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 单元、离线 | 直接调用业务函数或实际挂载点，带预期数值、拒绝原因和副作用次数                   | 只核模块被调用，无法证明结果正确                           |
| 契约、依赖 | 新旧调用方与包检查、适用的合法和非法样本、后续接线编号。独立业务逻辑仍需行为测试 | 只测试 Zod 或把包检查当作支付功能有效                      |
| 实库、迁移 | 对应临时库、真实权限角色、迁移起止点、事务提交后的读回、并发前后对照             | 以管理员越权读代替业务角色，先迁到最新再插入旧数据冒充升级 |
| 自动任务   | 从业务入口生成原凭据、任务和租约。先执行当前进程，模拟退出再用已注册宿主接管     | 测试直接插终态、手工调用处理器、靠扫描代替到期任务         |
| 交互       | 当前授权、操作、反馈、取消或失效、回到前台，记录适用的移动与 CI 结果             | 前端按回跳发放权益，轮询余额，或静态文案代替行为           |
| 只读       | 证据范围、版本、日期、核对人、缺项和外部开放条件                                 | 仅保留“已完成”字样或把示例误作正式凭据                     |

### 恢复验证的最小步骤

- 在隔离库使用真实 API 或已登记的运行入口，记录事务提交的恢复键、当前租约代次和应到时间。使用合成传输，不访问真实商户或模型。支付凭据只在获准的 API 宿主解析。
- 分开模拟登记前回滚、登记后退出、外发后无响应、已完成但返回丢失。比较实际外发次数、查证次数、付款或调用终态和最终余额。丢失租约的原执行者晚到时不得重复写入或发新请求。
- 使用项目真实 Graphile 处理表或相应的已注册恢复入口。当前[测试脚手架](../../../packages/testkit/src/cli/harness.ts#L90)的默认唤醒方式需显式核对。若场景只跑了内存回调，不能判跨进程接管通过。
- 单独撤掉所需注册或授权并重跑。该次预期停止在安全状态，原“最终完成”断言应能发现缺失。重新恢复后验证同一业务键最多一次有效履约。需要另起进程的测试按仓库约定登记，先在范围表明确文件归属。

## 分阶段汇总

| 里程碑      | 汇总卡                                                                                                                                                                                                                          | 必查证据                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| M1 按量     | [A40](../08-tasks/integration/TASK-0196.md)、[B40](../08-tasks/integration/TASK-0197.md)、[C40](../08-tasks/integration/TASK-0198.md)、[D40](../08-tasks/integration/TASK-0199.md)、[E40](../08-tasks/integration/TASK-0200.md) | J01–J12 适用场景。迁移、Bifrost、双渠道、真实恢复、跨端及开票。后续权益卡不阻塞首版按量。两家首发渠道需分别有真实准入和验收 |
| M2 手动月卡 | [A48](../08-tasks/integration/TASK-0236.md)、[B48](../08-tasks/integration/TASK-0237.md)、[C48](../08-tasks/integration/TASK-0238.md)、[D48](../08-tasks/integration/TASK-0239.md)、[E48](../08-tasks/integration/TASK-0240.md) | 按量链与 J13、J14。月界、赠额、试用、同意本金、来源冲突、资源成本及耗尽                                                     |
| M3 条件扩展 | [A56](../08-tasks/integration/TASK-0276.md)、[B56](../08-tasks/integration/TASK-0277.md)、[C56](../08-tasks/integration/TASK-0278.md)、[D56](../08-tasks/integration/TASK-0279.md)、[E56](../08-tasks/integration/TASK-0280.md) | 只验所选的 J15–J17。按合同、渠道和分发范围分别放行。未取得批准的产品维持关闭                                                |

## 联合验收导航

场景关联可以跨阶段。按所属阶段和已选能力执行，标出后续项目与不适用原因，不能反向要求按量试点先做年付或代扣。每条路径的“重点卡”用于复现，完整依赖取任务书与 CSV。

| 场景                                        | 复现起点                                                               | 核对卡                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [J01 迁移与回滚](acceptance.md#j01)         | 把含旧美元余额的旧版库升级，另在空库建立人民币组织，保留旧应用读写样本 | [X0289](../08-tasks/extensions/X0289/TASK-0289.md)、[A04](../08-tasks/database/TASK-0016.md)、[A05](../08-tasks/database/TASK-0021.md)、[X0331](../08-tasks/extensions/X0331/TASK-0331.md)、[A39](../08-tasks/integration/TASK-0191.md)、[A40](../08-tasks/integration/TASK-0196.md)                                                                                                                                                                                                                                                                                   |
| [J02 金额与资金守恒](acceptance.md#j02)     | 从整数分建立永久本金，用一部分预占、结算、退款，再冲正一笔误扣         | [A01](../08-tasks/backend/TASK-0001.md)、[B03](../08-tasks/backend/TASK-0012.md)、[A14](../08-tasks/database/TASK-0066.md)、[A22](../08-tasks/database/TASK-0106.md)、[A23](../08-tasks/database/TASK-0111.md)、[X0321](../08-tasks/extensions/X0321/TASK-0321.md)、[X0326](../08-tasks/extensions/X0326/TASK-0326.md)、[X0331](../08-tasks/extensions/X0331/TASK-0331.md)                                                                                                                                                                                             |
| [J03 组织与预算授权](acceptance.md#j03)     | 同一成员在两个组织使用平台模型，主调用和辅助调用共享根任务             | [A15](../08-tasks/database/TASK-0071.md)、[A16](../08-tasks/database/TASK-0076.md)、[A19](../08-tasks/database/TASK-0091.md)、[A20](../08-tasks/integration/TASK-0096.md)、[C22](../08-tasks/backend/TASK-0108.md)、[A30](../08-tasks/integration/TASK-0146.md)、[E27](../08-tasks/frontend/TASK-0135.md)、[E36](../08-tasks/frontend/TASK-0180.md)、[X0340](../08-tasks/extensions/X0340/TASK-0340.md)                                                                                                                                                                |
| [J04 Bifrost 商品与授权](acceptance.md#j04) | 同一模型在两个组织和个人连接中并存，替换批准版本与 VK 代次             | [B01](../08-tasks/runtime/TASK-0002.md)、[B04](../08-tasks/runtime/TASK-0017.md)、[X0287](../08-tasks/extensions/X0287/TASK-0287.md)、[B12](../08-tasks/runtime/TASK-0057.md)、[X0302](../08-tasks/extensions/X0302/TASK-0302.md)、[B21](../08-tasks/runtime/TASK-0102.md)、[B38](../08-tasks/runtime/TASK-0187.md)、[B40](../08-tasks/integration/TASK-0197.md)                                                                                                                                                                                                       |
| [J05 一次模型调用](acceptance.md#j05)       | 按原价冻结 70200 微元，分别消费普通输入和其中 400 个缓存读取的版本     | [B19](../08-tasks/runtime/TASK-0092.md)、[B20](../08-tasks/runtime/TASK-0097.md)、[B22](../08-tasks/runtime/TASK-0107.md)、[A24](../08-tasks/database/TASK-0116.md)、[B27](../08-tasks/runtime/TASK-0132.md)、[X0307](../08-tasks/extensions/X0307/TASK-0307.md)、[X0312](../08-tasks/extensions/X0312/TASK-0312.md)、[B39](../08-tasks/integration/TASK-0192.md)                                                                                                                                                                                                      |
| [J06 中断与计量待核](acceptance.md#j06)     | 派发后丢响应，原进程退出，恢复者按原网关标识查询父子执行               | [A25](../08-tasks/database/TASK-0121.md)、[X0317](../08-tasks/extensions/X0317/TASK-0317.md)、[A32](../08-tasks/recovery/TASK-0156.md)、[B32](../08-tasks/runtime/TASK-0157.md)、[A34](../08-tasks/recovery/TASK-0166.md)、[X0327](../08-tasks/extensions/X0327/TASK-0327.md)、[B35](../08-tasks/recovery/TASK-0172.md)、[X0332](../08-tasks/extensions/X0332/TASK-0332.md)                                                                                                                                                                                            |
| [J07 充值与双渠道实付](acceptance.md#j07)   | 组织在 Web 或桌面下单，切换扫码与电脑网站，两个渠道实际都支付          | [C08](../08-tasks/database/TASK-0038.md)、[C15](../08-tasks/database/TASK-0073.md)、[C16](../08-tasks/backend/TASK-0078.md)、[X0308](../08-tasks/extensions/X0308/TASK-0308.md)、[C21](../08-tasks/recovery/TASK-0103.md)、[X0316](../08-tasks/extensions/X0316/TASK-0316.md)、[D35](../08-tasks/integration/TASK-0174.md)、[C39](../08-tasks/integration/TASK-0193.md)、[D39](../08-tasks/integration/TASK-0194.md)                                                                                                                                                   |
| [J08 微信支付](acceptance.md#j08)           | 创建 Native 动作，验证离线通知，再用原单查证、退款并核对日账单         | [D06](../08-tasks/backend/TASK-0029.md)、[D11](../08-tasks/backend/TASK-0054.md)、[X0309](../08-tasks/extensions/X0309/TASK-0309.md)、[D23](../08-tasks/backend/TASK-0114.md)、[X0319](../08-tasks/extensions/X0319/TASK-0319.md)、[C39](../08-tasks/integration/TASK-0193.md)、[C40](../08-tasks/integration/TASK-0198.md)                                                                                                                                                                                                                                            |
| [J09 支付宝支付](acceptance.md#j09)         | 从受控电脑网站动作返回，即使通知缺失也能按原商户单号核实付款           | [D09](../08-tasks/backend/TASK-0044.md)、[D13](../08-tasks/backend/TASK-0064.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[X0313](../08-tasks/extensions/X0313/TASK-0313.md)、[D24](../08-tasks/backend/TASK-0119.md)、[X0320](../08-tasks/extensions/X0320/TASK-0320.md)、[D39](../08-tasks/integration/TASK-0194.md)、[D40](../08-tasks/integration/TASK-0199.md)                                                                                                                                                                                        |
| [J10 退款与平台补差](acceptance.md#j10)     | 对有历史消费的购买发起部分退款和最后退清，期间与模型预占并发           | [E19](../08-tasks/backend/TASK-0095.md)、[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[C25](../08-tasks/database/TASK-0123.md)、[X0318](../08-tasks/extensions/X0318/TASK-0318.md)、[A28](../08-tasks/database/TASK-0136.md)、[C33](../08-tasks/recovery/TASK-0163.md)、[X0326](../08-tasks/extensions/X0326/TASK-0326.md)、[D35](../08-tasks/integration/TASK-0174.md)                                                                                                                                                                                         |
| [J11 对账、停开与恢复](acceptance.md#j11)   | 停止新购并中断提交前后两种进程，以已有任务宿主接管旧单、退款和账单     | [X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0314](../08-tasks/extensions/X0314/TASK-0314.md)、[X0323](../08-tasks/extensions/X0323/TASK-0323.md)、[X0324](../08-tasks/extensions/X0324/TASK-0324.md)、[X0329](../08-tasks/extensions/X0329/TASK-0329.md)、[D37](../08-tasks/integration/TASK-0184.md)、[X0334](../08-tasks/extensions/X0334/TASK-0334.md)、[E40](../08-tasks/integration/TASK-0200.md)                                                                                                                                                       |
| [J12 跨端授权与展示](acceptance.md#j12)     | 同一订单在 Web 创建、桌面返回，手机恢复前台后再切换组织                | [E01](../08-tasks/frontend/TASK-0005.md)、[E11](../08-tasks/database/TASK-0055.md)、[E13](../08-tasks/frontend/TASK-0065.md)、[E15](../08-tasks/frontend/TASK-0075.md)、[E35](../08-tasks/frontend/TASK-0175.md)、[E37](../08-tasks/integration/TASK-0185.md)、[X0330](../08-tasks/extensions/X0330/TASK-0330.md)、[X0335](../08-tasks/extensions/X0335/TASK-0335.md)、[E39](../08-tasks/integration/TASK-0195.md)、[E40](../08-tasks/integration/TASK-0200.md)                                                                                                        |
| [J13 月卡与七天试用](acceptance.md#j13)     | 领取试用、跨组织重领，再购买两档月卡，月末提前续期、换档和到期         | [A42](../08-tasks/database/TASK-0206.md)、[A44](../08-tasks/database/TASK-0216.md)、[B44](../08-tasks/backend/TASK-0217.md)、[X0341](../08-tasks/extensions/X0341/TASK-0341.md)、[X0342](../08-tasks/extensions/X0342/TASK-0342.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[X0345](../08-tasks/extensions/X0345/TASK-0345.md)、[A48](../08-tasks/integration/TASK-0236.md)、[B48](../08-tasks/integration/TASK-0237.md)、[C48](../08-tasks/integration/TASK-0238.md)                                                                                     |
| [J14 电脑与独立资源](acceptance.md#j14)     | 会员在四种机型各运行一小时，包含前台、后台及休眠，随后耗尽与关新购     | [D41](../08-tasks/backend/TASK-0204.md)、[X0339](../08-tasks/extensions/X0339/TASK-0339.md)、[D44](../08-tasks/database/TASK-0219.md)、[D46](../08-tasks/database/TASK-0229.md)、[X0344](../08-tasks/extensions/X0344/TASK-0344.md)、[D47](../08-tasks/integration/TASK-0234.md)、[D48](../08-tasks/integration/TASK-0239.md)、[E48](../08-tasks/integration/TASK-0240.md)                                                                                                                                                                                             |
| [J15 独立年付](acceptance.md#j15)           | 用隔离批准样本成交一次，按原合同锚点逐月进入服务期                     | [C49](../08-tasks/backend/TASK-0243.md)、[A52](../08-tasks/database/TASK-0256.md)、[A55](../08-tasks/integration/TASK-0271.md)、[A56](../08-tasks/integration/TASK-0276.md)                                                                                                                                                                                                                                                                                                                                                                                            |
| [J16 连续扣费与取消](acceptance.md#j16)     | 只对已选渠道签约、提醒、申请、查证，再分别在派发前后取消               | [A51](../08-tasks/database/TASK-0251.md)、[D52](../08-tasks/sync/TASK-0259.md)、[A53](../08-tasks/database/TASK-0261.md)、[D54](../08-tasks/recovery/TASK-0269.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0347](../08-tasks/extensions/X0347/TASK-0347.md)、[X0348](../08-tasks/extensions/X0348/TASK-0348.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)、[B55](../08-tasks/integration/TASK-0272.md)、[C55](../08-tasks/integration/TASK-0273.md)、[D55](../08-tasks/integration/TASK-0274.md)、[D56](../08-tasks/integration/TASK-0279.md) |
| [J17 手机网页与商店分发](acceptance.md#j17) | 按当前分发资质选择网页动作或原生商店恢复，关闭窗口后重入               | [D49](../08-tasks/backend/TASK-0244.md)、[D50](../08-tasks/backend/TASK-0249.md)、[E50](../08-tasks/frontend/TASK-0250.md)、[D51](../08-tasks/backend/TASK-0254.md)、[E52](../08-tasks/frontend/TASK-0260.md)、[E53](../08-tasks/backend/TASK-0265.md)、[E54](../08-tasks/backend/TASK-0270.md)、[X0350](../08-tasks/extensions/X0350/TASK-0350.md)、[E56](../08-tasks/integration/TASK-0280.md)                                                                                                                                                                       |

## J01

**迁移与回滚**

- 起点与操作　把含旧美元余额的旧版库升级，另在空库建立人民币组织，保留旧应用读写样本。
- 成功证据　原币种、组织隔离、余额、触发器与检查点一致。首次人民币事实后保留可读新账的最低版本。
- 拒绝或故障对照　跳过一条增量迁移或换成无权限的运行角色，必须在对应余额或隔离断言发现问题。
- 恢复与核账　停新写入并保留查证入口，比较两份迁移清单、前版读写结果和恢复记录。
- 重点卡　[X0289](../08-tasks/extensions/X0289/TASK-0289.md)、[A04](../08-tasks/database/TASK-0016.md)、[A05](../08-tasks/database/TASK-0021.md)、[X0331](../08-tasks/extensions/X0331/TASK-0331.md)、[A39](../08-tasks/integration/TASK-0191.md)、[A40](../08-tasks/integration/TASK-0196.md)

## J02

**金额与资金守恒**

- 起点与操作　从整数分建立永久本金，用一部分预占、结算、退款，再冲正一笔误扣。
- 成功证据　整数微元与组织余数可重放。100000000 − 37440 + 5616 − 12340000 = 87628176。
- 拒绝或故障对照　移除一次冲正或重复减去退款冻结，余额、批次和审计至少一项必须报差。
- 恢复与核账　按原调用修订冲正。比对可用、冻结、过期、账面净额和独立审计，不回写历史。
- 重点卡　[A01](../08-tasks/backend/TASK-0001.md)、[B03](../08-tasks/backend/TASK-0012.md)、[A14](../08-tasks/database/TASK-0066.md)、[A22](../08-tasks/database/TASK-0106.md)、[A23](../08-tasks/database/TASK-0111.md)、[X0321](../08-tasks/extensions/X0321/TASK-0321.md)、[X0326](../08-tasks/extensions/X0326/TASK-0326.md)、[X0331](../08-tasks/extensions/X0331/TASK-0331.md)

## J03

**组织与预算授权**

- 起点与操作　同一成员在两个组织使用平台模型，主调用和辅助调用共享根任务。
- 成功证据　个人、组织、成员与任务限额同时生效。128 个各 1 元请求只受 10 元钱包限制时成功 10 次，另设 5 元任务限额时成功 5 次。
- 拒绝或故障对照　分别撤销成员资格、降低一个上限或重放旧版本。拒绝后没有额外占用。
- 恢复与核账　用户明确提高原任务额度后继续，核对授权版本、原进度和可用额度。
- 重点卡　[A15](../08-tasks/database/TASK-0071.md)、[A16](../08-tasks/database/TASK-0076.md)、[A19](../08-tasks/database/TASK-0091.md)、[A20](../08-tasks/integration/TASK-0096.md)、[C22](../08-tasks/backend/TASK-0108.md)、[A30](../08-tasks/integration/TASK-0146.md)、[E27](../08-tasks/frontend/TASK-0135.md)、[E36](../08-tasks/frontend/TASK-0180.md)、[X0340](../08-tasks/extensions/X0340/TASK-0340.md)

## J04

**Bifrost 商品与授权**

- 起点与操作　同一模型在两个组织和个人连接中并存，替换批准版本与 VK 代次。
- 成功证据　仅当前组织可见、可调用的稳定商品可选。报价四项完整，使用已发布售价，不再乘 1.4。
- 拒绝或故障对照　混版、别名冲突、缺写价、目录撤权或旧代次均不能通过新授权。
- 恢复与核账　撤权同时关闭推理能力。保留原快照、脱敏绑定版本、公告及逐项回读结果。
- 重点卡　[B01](../08-tasks/runtime/TASK-0002.md)、[B04](../08-tasks/runtime/TASK-0017.md)、[X0287](../08-tasks/extensions/X0287/TASK-0287.md)、[B12](../08-tasks/runtime/TASK-0057.md)、[X0302](../08-tasks/extensions/X0302/TASK-0302.md)、[B21](../08-tasks/runtime/TASK-0102.md)、[B38](../08-tasks/runtime/TASK-0187.md)、[B40](../08-tasks/integration/TASK-0197.md)

## J05

**一次模型调用**

- 起点与操作　按原价冻结 70200 微元，分别消费普通输入和其中 400 个缓存读取的版本。
- 成功证据　1000 入、200 出扣 37440 微元，含 400 缓存读改扣 31824 微元。平台审核和 BYOK 不计用户模型费。
- 拒绝或故障对照　仅有完成标记、估算或不一致的缓存读数不得完成客户结算。内部重试只收一次有效交付。
- 恢复与核账　记录业务步骤、派发、网关与最终交付证据。复核预占差额、余数和独立采购成本。
- 重点卡　[B19](../08-tasks/runtime/TASK-0092.md)、[B20](../08-tasks/runtime/TASK-0097.md)、[B22](../08-tasks/runtime/TASK-0107.md)、[A24](../08-tasks/database/TASK-0116.md)、[B27](../08-tasks/runtime/TASK-0132.md)、[X0307](../08-tasks/extensions/X0307/TASK-0307.md)、[X0312](../08-tasks/extensions/X0312/TASK-0312.md)、[B39](../08-tasks/integration/TASK-0192.md)

## J06

**中断与计量待核**

- 起点与操作　派发后丢响应，原进程退出，恢复者按原网关标识查询父子执行。
- 成功证据　不重新推理。15 分钟转人工，24 小时仍无证据释放一次。迟到结果只核成本。
- 拒绝或故障对照　撤掉已注册的期限处理器，耗尽普通重试后应在期限断言失败。明确失败且无交付直接释放。
- 恢复与核账　从首次待核或派发超时计时。保存旧代失效、任务执行次数、原分配与释放记录。
- 重点卡　[A25](../08-tasks/database/TASK-0121.md)、[X0317](../08-tasks/extensions/X0317/TASK-0317.md)、[A32](../08-tasks/recovery/TASK-0156.md)、[B32](../08-tasks/runtime/TASK-0157.md)、[A34](../08-tasks/recovery/TASK-0166.md)、[X0327](../08-tasks/extensions/X0327/TASK-0327.md)、[B35](../08-tasks/recovery/TASK-0172.md)、[X0332](../08-tasks/extensions/X0332/TASK-0332.md)

## J07

**充值与双渠道实付**

- 起点与操作　组织在 Web 或桌面下单，切换扫码与电脑网站，两个渠道实际都支付。
- 成功证据　同一意图只占用一份日额度，两个收款事实、一笔履约。多余款项按其原交易退回，钱包不再变化。
- 拒绝或故障对照　错商户、差一分、重复通知、成功与关单交叉均不得重复履约。跨日满额实收须保留。
- 恢复与核账　先查原交易再决定补履约或独立退回。逐项列意图、尝试、交易、批次和待退义务。
- 重点卡　[C08](../08-tasks/database/TASK-0038.md)、[C15](../08-tasks/database/TASK-0073.md)、[C16](../08-tasks/backend/TASK-0078.md)、[X0308](../08-tasks/extensions/X0308/TASK-0308.md)、[C21](../08-tasks/recovery/TASK-0103.md)、[X0316](../08-tasks/extensions/X0316/TASK-0316.md)、[D35](../08-tasks/integration/TASK-0174.md)、[C39](../08-tasks/integration/TASK-0193.md)、[D39](../08-tasks/integration/TASK-0194.md)

## J08

**微信支付**

- 起点与操作　创建 Native 动作，验证离线通知，再用原单查证、退款并核对日账单。
- 成功证据　同源身份和原单金额均相符才履约。100 元充值，普通调用后退 12.34 元，剩 87.622560 元。
- 拒绝或故障对照　替换原始字节或主体，超窗、次数不足、异常退款均不得当作成功。
- 恢复与核账　转人工时保留原申请。记录签名库版本、公钥轮换、商户资格、查关单、退款和日账单。
- 重点卡　[D06](../08-tasks/backend/TASK-0029.md)、[D11](../08-tasks/backend/TASK-0054.md)、[X0309](../08-tasks/extensions/X0309/TASK-0309.md)、[D23](../08-tasks/backend/TASK-0114.md)、[X0319](../08-tasks/extensions/X0319/TASK-0319.md)、[C39](../08-tasks/integration/TASK-0193.md)、[C40](../08-tasks/integration/TASK-0198.md)

## J09

**支付宝支付**

- 起点与操作　从受控电脑网站动作返回，即使通知缺失也能按原商户单号核实付款。
- 成功证据　交易、应用、卖家和金额一致才履约。100 元充值，缓存读样本后退 12.34 元，剩 87.628176 元。
- 拒绝或故障对照　错卖家、重复表单字段、回跳伪成功或只有查询成功码均不能确认资金终态。
- 恢复与核账　按原交易与退款申请号补查，核对退款状态、实退金额、渠道及费用明细。
- 重点卡　[D09](../08-tasks/backend/TASK-0044.md)、[D13](../08-tasks/backend/TASK-0064.md)、[X0310](../08-tasks/extensions/X0310/TASK-0310.md)、[X0313](../08-tasks/extensions/X0313/TASK-0313.md)、[D24](../08-tasks/backend/TASK-0119.md)、[X0320](../08-tasks/extensions/X0320/TASK-0320.md)、[D39](../08-tasks/integration/TASK-0194.md)、[D40](../08-tasks/integration/TASK-0199.md)

## J10

**退款与平台补差**

- 起点与操作　对有历史消费的购买发起部分退款和最后退清，期间与模型预占并发。
- 成功证据　申请只冻结。示例原 10 元，剩 9996544 微元，退清 1000 分，平台补 3456 微元。仅确认成功才核销。
- 拒绝或故障对照　重复批准、归属错误、退款先到、优惠组成不明或外部强退不得跨批次冲减。
- 恢复与核账　不明保留冻结并查原号，确定未退才解冻。核对审批、渠道金额、用户现金、补差与反馈时限。
- 重点卡　[E19](../08-tasks/backend/TASK-0095.md)、[X0301](../08-tasks/extensions/X0301/TASK-0301.md)、[C25](../08-tasks/database/TASK-0123.md)、[X0318](../08-tasks/extensions/X0318/TASK-0318.md)、[A28](../08-tasks/database/TASK-0136.md)、[C33](../08-tasks/recovery/TASK-0163.md)、[X0326](../08-tasks/extensions/X0326/TASK-0326.md)、[D35](../08-tasks/integration/TASK-0174.md)

## J11

**对账、停开与恢复**

- 起点与操作　停止新购并中断提交前后两种进程，以已有任务宿主接管旧单、退款和账单。
- 成功证据　旧单可查、客户计费仍受约束、差异有归属。删除组织前处理所有未清义务。
- 拒绝或故障对照　关闭作用域外的处理器或移除注册，最终状态必须无法到达。仅看队列长度不通过。
- 恢复与核账　核对授权、租约、尝试次数、告警和超期案件。原文件与修订、结案以及开票冲回均可追溯。
- 重点卡　[X0306](../08-tasks/extensions/X0306/TASK-0306.md)、[X0314](../08-tasks/extensions/X0314/TASK-0314.md)、[X0323](../08-tasks/extensions/X0323/TASK-0323.md)、[X0324](../08-tasks/extensions/X0324/TASK-0324.md)、[X0329](../08-tasks/extensions/X0329/TASK-0329.md)、[D37](../08-tasks/integration/TASK-0184.md)、[X0334](../08-tasks/extensions/X0334/TASK-0334.md)、[E40](../08-tasks/integration/TASK-0200.md)

## J12

**跨端授权与展示**

- 起点与操作　同一订单在 Web 创建、桌面返回，手机恢复前台后再切换组织。
- 成功证据　客户端初读后只凭提交后的空信号和生命周期重读。按授权显示币种、可用、冻结、当期权益与明细。
- 拒绝或故障对照　旧组织晚到、无权限、浏览器跳转或仅客户端声称成功时不展示越权金额、不授予权益。
- 恢复与核账　核对本地交互回归、无轮询、键盘和读屏、原生限制、旧版只读与适用 CI 记录。
- 重点卡　[E01](../08-tasks/frontend/TASK-0005.md)、[E11](../08-tasks/database/TASK-0055.md)、[E13](../08-tasks/frontend/TASK-0065.md)、[E15](../08-tasks/frontend/TASK-0075.md)、[E35](../08-tasks/frontend/TASK-0175.md)、[E37](../08-tasks/integration/TASK-0185.md)、[X0330](../08-tasks/extensions/X0330/TASK-0330.md)、[X0335](../08-tasks/extensions/X0335/TASK-0335.md)、[E39](../08-tasks/integration/TASK-0195.md)、[E40](../08-tasks/integration/TASK-0200.md)

## J13

**月卡与七天试用**

- 起点与操作　领取试用、跨组织重领，再购买两档月卡，月末提前续期、换档和到期。
- 成功证据　同一所有者仅领一次。月末按原锚点计算。Standard 不发模型权益，Pro 每月 50 元，晚到期赠额不改变月界。
- 拒绝或故障对照　撤销本金同意后不足即暂停，旧商店快照不得覆盖新合同，使用过的会员退款走人工。
- 恢复与核账　按已付服务月补发一次。保留来源、付款、权益批次、到期日、试用历史与同意版本。
- 重点卡　[A42](../08-tasks/database/TASK-0206.md)、[A44](../08-tasks/database/TASK-0216.md)、[B44](../08-tasks/backend/TASK-0217.md)、[X0341](../08-tasks/extensions/X0341/TASK-0341.md)、[X0342](../08-tasks/extensions/X0342/TASK-0342.md)、[X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[X0345](../08-tasks/extensions/X0345/TASK-0345.md)、[A48](../08-tasks/integration/TASK-0236.md)、[B48](../08-tasks/integration/TASK-0237.md)、[C48](../08-tasks/integration/TASK-0238.md)

## J14

**电脑与独立资源**

- 起点与操作　会员在四种机型各运行一小时，包含前台、后台及休眠，随后耗尽与关新购。
- 成功证据　各消耗 1800、3600、7200、14400 标准秒。未配置的语音和媒体不随套餐派生。
- 拒绝或故障对照　无额度不得启动或继续超额运行。停收不能放开免费资源，有效权益不能误入清理。
- 恢复与核账　复核保护条件、运行截止和报价。10 小时仅为试算，满用可变成本上限约 23.20 与 19.49 元。
- 重点卡　[D41](../08-tasks/backend/TASK-0204.md)、[X0339](../08-tasks/extensions/X0339/TASK-0339.md)、[D44](../08-tasks/database/TASK-0219.md)、[D46](../08-tasks/database/TASK-0229.md)、[X0344](../08-tasks/extensions/X0344/TASK-0344.md)、[D47](../08-tasks/integration/TASK-0234.md)、[D48](../08-tasks/integration/TASK-0239.md)、[E48](../08-tasks/integration/TASK-0240.md)

## J15

**独立年付**

- 起点与操作　用隔离批准样本成交一次，按原合同锚点逐月进入服务期。
- 成功证据　最多十二期。2024 年 1 月 31 日起到 5 月 2 日仅四个已开始月槽，未来期不可提前花。
- 拒绝或故障对照　删除年价批准或完整月度核对证据时保持关闭，禁止按月价自动拼年价。
- 恢复与核账　重启后只补合法服务月。记录批准年价、一次收款、分期与退款处理。
- 重点卡　[C49](../08-tasks/backend/TASK-0243.md)、[A52](../08-tasks/database/TASK-0256.md)、[A55](../08-tasks/integration/TASK-0271.md)、[A56](../08-tasks/integration/TASK-0276.md)

## J16

**连续扣费与取消**

- 起点与操作　只对已选渠道签约、提醒、申请、查证，再分别在派发前后取消。
- 成功证据　签约不延长服务期。按合格提醒和真实收款延一期，停扣提升代次，在途实付可查。
- 拒绝或故障对照　只有签约、提醒缺失、旧代请求或金额越权时不能新发。停扣后未决收款不得丢弃。
- 恢复与核账　核对授权、提醒回执、原交易、取消确认、在途退款和已付期末。逐渠道给出结论。
- 重点卡　[A51](../08-tasks/database/TASK-0251.md)、[D52](../08-tasks/sync/TASK-0259.md)、[A53](../08-tasks/database/TASK-0261.md)、[D54](../08-tasks/recovery/TASK-0269.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0347](../08-tasks/extensions/X0347/TASK-0347.md)、[X0348](../08-tasks/extensions/X0348/TASK-0348.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)、[B55](../08-tasks/integration/TASK-0272.md)、[C55](../08-tasks/integration/TASK-0273.md)、[D55](../08-tasks/integration/TASK-0274.md)、[D56](../08-tasks/integration/TASK-0279.md)

## J17

**手机网页与商店分发**

- 起点与操作　按当前分发资质选择网页动作或原生商店恢复，关闭窗口后重入。
- 成功证据　网页仅重读原单，原生仅呈现获准 SKU 和当地价格，已购权益按来源恢复。
- 拒绝或故障对照　错误应用、未知商品、跨账号回跳或无资质环境不能绕开限制。
- 恢复与核账　逐个登记选定入口的准入版本、验证录像或 CI、来源和恢复结论，未选入口维持关闭。
- 重点卡　[D49](../08-tasks/backend/TASK-0244.md)、[D50](../08-tasks/backend/TASK-0249.md)、[E50](../08-tasks/frontend/TASK-0250.md)、[D51](../08-tasks/backend/TASK-0254.md)、[E52](../08-tasks/frontend/TASK-0260.md)、[E53](../08-tasks/backend/TASK-0265.md)、[E54](../08-tasks/backend/TASK-0270.md)、[X0350](../08-tasks/extensions/X0350/TASK-0350.md)、[E56](../08-tasks/integration/TASK-0280.md)

## 退回与再次确认

差异至少写清触发数据、预期、实得、失败位置和原版本。若只缺外部证据，保留已通过的离线行为并在开放结论登记阻塞。涉及钱款差异、组织越权、旧代仍能外发或审计不可重放时，立即暂停受影响的新动作，原单查证和已授权退款继续按恢复规程处理。

```text
任务 / 原版本 / 复核版本 / 复核人 / 实际文件
正例期望与实得 / 反例期望与实得 / 故障对照与还原证据
命令或核查入口 / 实际选中文件数与通过数 / 适用 CI
实耗五段 / 单卡结论 / 联合场景及状态 / 对外开放结论
缺项与下一责任人 / 关联后继 / 证据位置
```

仅保存脱敏摘要和受控证据定位信息。不得把商户凭据、真实身份、原始回调或账单写入公开仓库。

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
