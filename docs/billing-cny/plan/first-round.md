# 第 01 轮 · 五人各两小时

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [批次与文件交接](schedule.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

| 开发 | 独立任务书 | 预算 | 复核 |
| --- | --- | --- | --- |
| A | [TASK-0001 将整数分精确转换为微元并校验上限](../08-tasks/backend/TASK-0001.md) | 105 分钟 | C |
| B | [TASK-0002 从 R3 属性提取四桶人民币售价并保留十进制精度](../08-tasks/runtime/TASK-0002.md) | 105 分钟 | D |
| C | [TASK-0003 生成国内充值档位及默认选择](../08-tasks/backend/TASK-0003.md) | 105 分钟 | E |
| D | [TASK-0004 将已验签收款事实与预期订单逐字段核对](../08-tasks/backend/TASK-0004.md) | 105 分钟 | A |
| E | [TASK-0005 增加按显式币种格式化微元字符串的入口](../08-tasks/frontend/TASK-0005.md) | 105 分钟 | B |

[排期总表](../13-implementation-plan.md) · [五人排班](roster.md) · [首组任务定位](01-foundation.md) · [决策原文](../14-product-decisions.md)

**这是将来获准开发后的首轮派工。** 当前只写方案。首轮以五个隔离的小行为为交付，每人拿一张卡，五人可同时开始。两小时结束可展示金额解析、报价校验、充值选择、通知核对和用户金额显示。完整资金链还需要后续轮次。

## 共同准备

开始前先核对仓库依赖与独立工作目录是否就绪。先运行 `node --version`、`pnpm --version` 核对根目录 `package.json`。用 `pnpm exec vitest run packages/i18n/src/billing.test.ts` 验证现有测试能实际执行。若环境未就绪，先记环境阻塞，不用两小时中的实现时间排障。各卡只改表内目标文件和对应的同名测试，不改公共出口、锁文件、真实配置和数据库。新文件是规划落点，已有等价函数时优先就近扩展。M1 是后续接入点，单卡合入不代表对外开放了功能。

| 分钟 | 每人交付 |
|---|---|
| 00–15 | 读取卡片引用，核对相邻测试。确定一个会失败的业务例子 |
| 15–35 | 先给出正反输入和断言，观察原行为哪里不满足 |
| 35–85 | 只实现一个可独立调用的行为。不等同轮另一人提供代码 |
| 85–105 | 跑本卡定向测试，保存执行数量和边界输出。UI 另按仓库要求验证 |
| 105–120 | 自查范围、记录待接入点，将样例和结果交给下一轮 |

## R01-A · 分值转微元

- **入口**　阅读 `packages/db/src/billing/model-credits.ts` 的 `reconcileCreditPurchase`，在 `packages/core/src/billing/money.ts` 定义有边界检查的 CNY 分转微元，测试放 `money.test.ts`。
- **步骤**　先把输入限定为规范整数分，按 10,000 精确相乘，验证非负和有符号 64 位结果上限。金额格式不由浮点数推算。
- **验收**　1 分 → 10,000 微元，10,000 分 → 100,000,000 微元。最大输入 922,337,203,685,477 分。负数、小数分、上界再加 1 分均拒绝。通用换算接受 0，商品不允许零价另由业务判断。
- **验证**　`pnpm exec vitest run packages/core/src/billing/money.test.ts`。只交换算与测试，不改真实扣款入口。

## R01-B · 识别人民币模型报价

- **入口**　查 [R3 模型数据](../experiments/observations.md) 和 [目录协议](../02-bifrost-integration.md)，在 `packages/adapters/src/providers/model-gateway/bifrost/price.ts` 提取四个销售单价。
- **步骤**　只接受 `rk_basis=CNY/1M`，保留规范十进制文本。必填 input、output、read、write。输入价须正，其他允许明确零。忽略目录的美元基础价。
- **验收**　样本 18.72 / 93.60 / 4.68 / 23.40 读回等值。去掉写价、负数、币种错误不能生成可售报价。不能再乘 1.4。
- **验证**　`pnpm exec vitest run packages/adapters/src/providers/model-gateway/bifrost/price.test.ts`。不需要网关、VK 或联网。

## R01-C · 充值档位与首购

- **入口**　参考 `apps/api/src/billing/credit-amounts.ts`，在同目录 `cny-products.ts` 添加国内商品选择逻辑，保留旧美元逻辑。
- **步骤**　用整数分列出 1,000、5,000、10,000、20,000。输入是否曾有成功充值，返回可选档和默认档。上游稍后负责从数据库证明首购状态。
- **验收**　首次只有前三档，默认 5,000 分。已充值才有 20,000 分。非档位 3,000 分与超额选项被拒绝。买会员或获得赠额不能算作已充值。
- **验证**　`pnpm exec vitest run apps/api/src/billing/cny-products.test.ts`。不在本卡实现每日并发限额。

## R01-D · 已验签通知与订单比对

- **入口**　读 [支付验签样本](../experiments/payments.md)。在 `apps/api/src/billing/payment-match.ts` 写与渠道无关的核对规则。输入是已验签事实和服务端保存的预期订单。
- **步骤**　固定假商户 M、应用 APP、订单 O、金额 10,000 分，币种 CNY。比较环境、渠道、商户、应用、订单、金额、币种、成功状态，并要求外部流水非空。
- **验收**　完全一致才允许进入后续履约。金额改 10,001、收款人改变或仍在待付均拒绝。签名算法和更新余额都不在本卡。
- **验证**　`pnpm exec vitest run apps/api/src/billing/payment-match.test.ts`。不要把未验证的请求体强制转换为已验签事实。

## R01-E · 人民币显示

- **入口**　查看 `packages/i18n/src/billing.ts` 及相邻 `billing.test.ts`，增加币种显式的微元显示入口。先遵循 `ui-design` 技能中的相关规范。
- **步骤**　按十进制微元字符串格式化。普通余额两位，消费详情可至六位。保留旧 USD 显示，不从语言推断币种。
- **验收**　100,000,000 微元显示 ¥100.00，1 微元明细显示 ¥0.000001。不同地区货币符号允许本地化，非零明细不能显示免费。原美元测试通过。
- **验证**　`pnpm exec vitest run packages/i18n/src/billing.test.ts`。无需改网页或移动端页面。

## 两小时结束时

五人各交一行 `卡号 / 实际改动 / 正例输出 / 反例结果 / 测试文件与执行数 / 未完成项`。当轮按 [总表](../13-implementation-plan.md) 核对通过后才接入消费者。若可投入时间总共只有五人各两小时，到这里停止，不能宣称已完成支付、钱包或会员上线。
