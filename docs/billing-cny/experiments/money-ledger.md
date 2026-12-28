# 金额与 PostgreSQL 实验

[实验范围](README.md) · [脱敏输出](observations.md) · [账本设计](../05-credit-ledger.md)

## EXP-08 · 舍入、费用与价差

Python 3.14.10，`random.Random(20261228)` 按下列顺序为每笔生成四个非负整数，右边界不含。样本数 100,000。输入 `randrange(0,4000)`，输出 `randrange(0,700)`，缓存读 `randrange(0,1000)`，写 `randrange(0,600)`。对应每百万价格为 18.72、93.60、4.68、23.40 元。逐笔使用 Fraction 点积和 Decimal 点积双算，一致才累计。独立模拟旧式 double 计算每桶之和后除以 10⁶ 再乘 10⁶ 取 ceil。

| 算法 | 总微元 | 对精确值的误差 |
|---|---:|---:|
| 精确值 | 7,943,294,169.72 | 0 |
| 每笔向上取整 | 7,943,342,066 | +47,896.28 |
| 每笔四舍五入 | 7,943,294,184 | +14.28 |
| 结算时带上笔余数再四舍五入 | 7,943,294,170 | +0.28 |

逐笔断言余数在 [−0.5,0.5) 内。double 方案与数学上的向上取整有 33 笔不一致。这里比较的是固定数据分布，不能外推真实成本。若首版选择按笔最近舍入，需要明确对微小单次费用的处理。报价固定时销售金额不随成本变化，见[04 的三种定价路径](../04-model-pricing.md)。

## 数据库原型如何复查

运行 `postgres:18-alpine` 独立容器，禁用外网，无端口。通过 `docker exec -i <lab> psql -X -U postgres -d lab -v ON_ERROR_STOP=1` 导入账户、分录、审计触发器和批次。创建仅供实验的 organization、billing_accounts、usage_records、spaces 依赖投影和无登录应用角色。使用下列原迁移节选的依赖顺序：

1. `20261023000000_model_credits`。
2. `20261023000300_billing_audit`、`20261023000400_billing_audit_access`。
3. `20261023000500_credit_expiration`、`20261221120000_model_credit_disputed_micros`。
4. 增加实验账户 currency，除旧对照组默认 usd 外标 cny。临时改写触发器显式注入账本币种。另在回滚事务里单独比较 `20270110000000_model_credit_grant` 的最终信用函数与显式币种版本。

原型用 psql 管理角色，仅验证隔离 SQL 事务和审计，不代表完整迁移、生产 RLS、Prisma 或 Graphile Worker 已过。实验临时表为 lab_orders、lab_cycles、lab_refunds、lab_attempts。每个 pgbench 脚本只调用一个事务函数并记录返回分类。使用 `pgbench -U postgres -n -c <客户数> -j 4 -t <每客户次数> -f <场景> lab`。所有计数按业务分类统计，余额不足属于预期拒绝。

### 事务动作与负例

| 编号 | 输入和操作 | 实际结果 |
|---|---|---|
| 09 预占 | 本金 1,000 分。32 个客户端各 4 次，以序列产生独立 callId。锁钱包、查重复、余额足够时条件减 1,000,000 微元，同事务占用批次、插入 pending 负分录 | 128/128 提交，10 次成功，118 余额不足，0 SQL 失败 |
| 09 结算 | 同一预占先输入 null，再输入超过上界的 1,000,001。随后 20 客户端各重放 5 次实际值 123,456 微元 | 前两次转核查，100 次中 1 次实扣、99 次重复。可用 876,544，另有 9,000,000 已冻结 |
| 10 支付 | 订单 10,000 分，先传多一分或错币种，再 20×5 同单同交易。订单行锁、核金额、钱包锁、唯一交易、正分录与等额可用批次 | 错误两例均拒绝，正确 1 次入账、99 重复。将同交易关联另一订单触发唯一约束 |
| 11 提交前失败 | 在更新 paid 后、发放前抛出异常。独立样本在事务写完、提交之前，仅对本实验的等待连接执行 pg_terminate_backend | 两种均回滚。断连后为 open、余额 0。再提交原事实后余额 100 元，第二次返回 duplicate。未模拟真实商户查单与应用重启 |
| 12 会员 | 20×5 同单，服务周期唯一键。第二单重复同周期，另一单支付下一周期 | 本期一次、重复 99；同周期另一单待核，下一期成功。两个 30 元模拟槽位合计 60 元，不是正式商品 |
| 13 退款 | 原单 10,000 分，20×5 重放同一 1,234 分退款，锁订单核累计，锁原批次并同步净额，独立记录退款号 | 1 次生效，99 重复。退款号复用为 1,235 分报冲突，再退 8,767 分超过余量，进入核查，余额 87.66 元 |
| 13 跨月 | ¥5 到期批次和 ¥20 永久本金，按到期优先选中前者。构造预占 4，过期 1，确认消耗 2，释放 2 计入过期 | 到期批次剩余 0、使用 2、过期 3，本金仍为 20。这里手动重放 SQL 状态变化，未运行生产分配函数 |
| 15 审计负例 | 旧版本默认未传 currency。对相同 10,000 微元赠额分别运行最终原函数和修订版，尝试改写既有审计 | 原函数记录 grant/usd，修订版 grant/cny。审计更新被 append-only 触发器拒绝。实验对照事务最终回滚 |

年卡额外试验：PostgreSQL 对四个签约锚点分别生成 `k=0…11`，边界为 `anchor + make_interval(months => k)`，下界到下一上界依次相连，跨度 366/365/365/365 天；同一批到期槽位执行两次唯一插入，只有 4 个记录。见[日期与规则](../07-subscriptions.md)。

## EXP-15 · 账本重放

下表为无未决退款或争议债务的简单样本。冻结值仅展示，余额已扣冻结。审计查询对六个 CNY 组织得 47 个事件，总净额 269,536,544 微元。旧 USD 对照仅 1 条 +100 微美元，未参与人民币核对。没有按现金收入求和。

| 场景 | 余额 | 审计差额合计 | 分录净额 | 批次可用合计 | 已冻结 |
|---|---:|---:|---:|---:|---:|
| 断连恢复 | 100000000 | 100000000 | 100000000 | 100000000 | 0 |
| 到期释放 | 20000000 | 20000000 | 20000000 | 20000000 | 0 |
| 故障回滚 | 1000000 | 1000000 | 1000000 | 1000000 | 0 |
| 部分退款 | 87660000 | 87660000 | 87660000 | 87660000 | 0 |
| 订阅 | 60000000 | 60000000 | 60000000 | 60000000 | 0 |
| 并发消费 | 876544 | 876544 | 876544 | 876544 | 9000000 |

原型只读核对语句如下，表结构含实验加列。实际审计应另查孤立、缺账、跨币种记录与检查点，不可只看内连接匹配的账户。

```sql
WITH j AS (
  SELECT "organizationId", currency, sum("amountMicros") AS journal
  FROM billing_audit_events GROUP BY 1, 2
), e AS (
  SELECT "organizationId", sum("amountMicros") AS entries,
         sum(-"amountMicros") FILTER (WHERE pending) AS held
  FROM model_credit_entries GROUP BY 1
), l AS (
  SELECT "organizationId", sum("availableMicros") AS available
  FROM model_credit_lots GROUP BY 1
)
SELECT "organizationId", currency, "balanceMicros", journal, entries,
       available, coalesce(held, 0)
FROM model_credit_accounts JOIN j USING ("organizationId", currency)
JOIN e USING ("organizationId") JOIN l USING ("organizationId")
ORDER BY 1
```

正式放行还需要验证争议债务清偿、到期异步补偿、签约付款重试、会员与充值并发、退款在途冻结、舍入余数并发回放，以及过期 lease 无法提交。
