# 人民币计费复审后的建议派工表

[二次审查](../16-task-audit.md) · [Codex 与 Pi 提示词](../17-code-agent-prompts.md) · [派工 CSV](dispatch.csv) · [补充任务](#补充任务) · [按批领取](#按批领取) · [原卡修订](#原卡修订) · [联合验收](acceptance.md)

**这是建议排期，全部未开始。** 保留[原 350 卡](../08-tasks/index.md)及[原 CSV](tasks.csv)的编号和内容，另附 37 张补充卡。建议先实施 M1，再实施 M2。M3 七项默认全关。第一批仍是 [A01](../08-tasks/backend/TASK-0001.md)、[B01](../08-tasks/runtime/TASK-0002.md)、[C01](../08-tasks/backend/TASK-0003.md)、[D01](../08-tasks/backend/TASK-0004.md)、[E01](../08-tasks/frontend/TASK-0005.md)。

## 适用规则

1. 只有明确采用这份复审排期后才按 [dispatch.csv](dispatch.csv) 派工。以 `执行编号` 为唯一键。原卡 `A01` 对应 `R01-A` 与 `TASK-0001`，`X0325` 对应 `S09-E` 与 `TASK-0325`。补充卡 `N01–N37` 对应 `TASK-0351–TASK-0387`。**决策 D01–D12 与 D 组同号任务分列**，不要把决策当成前置。
2. [产品决策](../14-product-decisions.md)与[仓库约束](../../../AGENTS.md)保持有效。采用新版时，以本表的批号、前置、后继、复核、命令和文件范围覆盖旧排期与扩展卡 `spec.json` 的同名调度信息。原任务书第 1–13 节仍要读，先应用 `范围修订`，其余照原卡。遇到与授权、产品决策或业务正确性冲突时，冻结受影响卡，记录依据再重排。
3. `任务书` 相对 `docs/billing-cny/plan/` 解析，`任务书SHA256` 对应文件原始字节。`直接前置`、`条件前置`、`直接后继`、`条件后继` 均按空格分隔。条件列只取本次入选的任务。`补充直接前置` 和 `补充条件前置` 已并入相应字段，不能再拼一遍原表。
4. `允许写入` 是包含测试的完整清单，路径相对仓库根，按空格分隔。`只读核对` 不授予写权限。含 `<序号>` 的路径由主控先核实唯一的实际迁移名，再做冲突检查，不能当通配符。`验证命令或复核项` 在复核卡中是文字要求，禁止当脚本直接执行。预检只核文档、路径和版本。
5. 先核对启动版本、工作目录、工具链、权限和前置证据。按批从小到大，一人一次一张，单批最多五名执行者。复核另计，同一人不可同时承担两件事。各卡通过独立复核才能解锁直接消费者。某项阻塞时，其他前置齐备、路径互斥且不越阶段的卡可继续，跳过空位。需要调整顺序时，先重新验证本次选项下每个文件最后一个写者已交付。
6. 执行进度放在独立运行记录中，保留输入表和任务书原文。外部批准、目标网关实测、真实渠道、实单及 CI 证据单列。只读卡可完成缺口清点，缺少实施证据的技术前置不能被标为通过。`E40` 或 `E48` 只有收齐本阶段允许本地验证的证据、明确未完成项和关闭范围后才可作为本地阶段交接。

## 阶段与工时

| 范围 | 执行批号 | 批数 | 原卡 | 补充 | 合计 | 卡内估时 | 按上限预留人时 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 按量 | 001–061 | 61 | 255 | 23 | 278 | 514 小时 | 556 |
| M2 手动会员 | 062–078 | 17 | 50 | 9 | 59 | 110 小时 25 分 | 118 |
| M3 全选 | 079–090 | 12 | 45 | 5 | 50 | 91 小时 35 分 | 100 |
| M1 + M2 | 001–078 | 78 | 305 | 32 | 337 | 624 小时 25 分 | 674 |
| 全部 | 001–090 | 90 | 350 | 37 | 387 | 716 小时 | 774 |

估时按原卡分钟与新增卡五段预算逐张求和。上限按每卡 2 人时计，包含测试与交接。复核、拆卡、等待、环境搭建、跨卡整合、CI 和外部审批另计。批数只表示建议执行顺序。前置或复核有延迟时，实际工期会更长。第 85 分钟仍无可验结果就按[退回规则](acceptance.md)缩小范围或拆成后继。

- M1 由 [A40](../08-tasks/integration/TASK-0196.md)、[B40](../08-tasks/integration/TASK-0197.md)、[C40](../08-tasks/integration/TASK-0198.md)、[D40](../08-tasks/integration/TASK-0199.md) 分别给出证据，[E40](../08-tasks/integration/TASK-0200.md) 汇总 J01–J12，先形成可验证的人民币按量闭环。
- M2 经 [A48](../08-tasks/integration/TASK-0236.md)、[B48](../08-tasks/integration/TASK-0237.md)、[C48](../08-tasks/integration/TASK-0238.md)、[D48](../08-tasks/integration/TASK-0239.md)，由 [E48](../08-tasks/integration/TASK-0240.md) 汇总 J13、J14 和受影响的 M1 回归。机时成本、商户或其他外部前提未通过时维持对应开关关闭。
- M3 只汇总所选分支的末端卡。年付取 [A56](../08-tasks/integration/TASK-0276.md)，代扣取被选的 [B56](../08-tasks/integration/TASK-0277.md)、[C56](../08-tasks/integration/TASK-0278.md) 及 [D56](../08-tasks/integration/TASK-0279.md)，网页与商店取 [E56](../08-tasks/integration/TASK-0280.md)。由主控按能力分别记录，避免要求未选渠道也通过。

## 选项展开

`M1` 单独选人民币按量。`M1 + M2` 再选固定会员。打开 M3 的任意能力时先包含 M1 和 M2。逐项选中下表的 `能力范围`，共享能力取并集，仅执行一次。单选增量包含相应的共用卡，不能直接相加。

| M3 独立选项 | 同时纳入的共用范围 | 单选新增卡数 | 终点 |
| --- | --- | --- | --- |
| 年付 | 无 | 6 | [A56](../08-tasks/integration/TASK-0276.md) |
| 微信代扣 | 代扣共用 | 26 | [B56](../08-tasks/integration/TASK-0277.md)、[D56](../08-tasks/integration/TASK-0279.md) |
| 支付宝代扣 | 代扣共用 | 26 | [C56](../08-tasks/integration/TASK-0278.md)、[D56](../08-tasks/integration/TASK-0279.md) |
| 微信手机网页 | 分发复核、网页回读 | 6 | [E56](../08-tasks/integration/TASK-0280.md) |
| 支付宝手机网页 | 分发复核、网页回读 | 5 | [E56](../08-tasks/integration/TASK-0280.md) |
| App Store | 分发复核 | 2 | [E56](../08-tasks/integration/TASK-0280.md) |
| Google Play | 分发复核 | 2 | [E56](../08-tasks/integration/TASK-0280.md) |

例如只开支付宝手机网页，应额外纳入 [D51](../08-tasks/backend/TASK-0254.md)、[N34](supplements/TASK-0384.md)、[E52](../08-tasks/frontend/TASK-0260.md)、[X0350](../08-tasks/extensions/X0350/TASK-0350.md)、[E56](../08-tasks/integration/TASK-0280.md)。同时选择两个代扣渠道时，代扣共用部分仍只处理一次。没有相应许可时只允许已获授权的隔离验证，不启用正式交易。未选择的卡保持未选，保留原批号并跳过空批。

## 补充任务

每个链接均为完整任务书。优先验证前置卡或当前实现是否已经满足行为，有充分证据就复用。补充卡与原卡交接时，只在本表列出的范围内改动。

| 补充卡 | 执行批 | 执行 / 复核 | 目标 | 场景 |
| --- | --- | --- | --- | --- |
| [N01](supplements/TASK-0351.md) | 027 | D / A | 为财务管理命令绑定可核实的操作主体 | [J10 退款与补差](acceptance.md#j10) |
| [N02](supplements/TASK-0352.md) | 023 | B / D | 接通组织网关绑定与轮换的管理入口 | [J04 Bifrost 商品与授权](acceptance.md#j04) |
| [N03](supplements/TASK-0353.md) | 032 | B / D | 从实际请求取得可证明的计量上界 | [J05 调用与成本](acceptance.md#j05) |
| [N04](supplements/TASK-0354.md) | 040 | A / C | 让模型预占和退款预留在原批次上互斥 | [J10 退款与补差](acceptance.md#j10) |
| [N05](supplements/TASK-0355.md) | 051 | B / D | 接通模型待核期限的类型、解析与分派 | [J06 中断与计量待核](acceptance.md#j06) |
| [N06](supplements/TASK-0356.md) | 036 | B / D | 让重启和新步骤取得正确的业务身份 | [J06 中断与计量待核](acceptance.md#j06) |
| [N07](supplements/TASK-0357.md) | 045 | A / C | 把原派发关联到网关父子执行记录 | [J06 中断与计量待核](acceptance.md#j06) |
| [N08](supplements/TASK-0358.md) | 039 | B / D | 把预算不足转成可恢复的原任务暂停 | [J03 组织与任务预算](acceptance.md#j03) |
| [N09](supplements/TASK-0359.md) | 043 | C / E | 为已提额的原任务提供一次性继续入口 | [J03 组织与任务预算](acceptance.md#j03) |
| [N10](supplements/TASK-0360.md) | 044 | E / B | 从真实对话入口展示预算暂停与继续 | [J03 组织与任务预算](acceptance.md#j03) |
| [N11](supplements/TASK-0361.md) | 031 | C / E | 保存定时执行的独立预算授权 | [J03 组织与任务预算](acceptance.md#j03) |
| [N12](supplements/TASK-0362.md) | 041 | B / D | 从实际唤醒与重试入口绑定定时预算 | [J03 组织与任务预算](acceptance.md#j03) |
| [N13](supplements/TASK-0363.md) | 036 | E / B | 在现有定时任务编辑器内确认每次运行上限 | [J12 跨端授权与展示](acceptance.md#j12) |
| [N14](supplements/TASK-0364.md) | 033 | C / E | 从真实订阅入口核验组织和成员可见范围 | [J12 跨端授权与展示](acceptance.md#j12) |
| [N15](supplements/TASK-0365.md) | 051 | A / C | 补齐模型待核释放与退款的提交后通知 | [J12 跨端授权与展示](acceptance.md#j12) |
| [N16](supplements/TASK-0366.md) | 054 | E / B | 修正移动账户摘要与付费墙的人民币状态 | [J12 跨端授权与展示](acceptance.md#j12) |
| [N17](supplements/TASK-0367.md) | 055 | E / B | 让首次引导使用人民币资格和商品意图 | [J12 跨端授权与展示](acceptance.md#j12) |
| [N18](supplements/TASK-0368.md) | 040 | D / A | 用两个渠道的真实订单路径复核跨日占额与先收后关 | [J07 双渠道支付](acceptance.md#j07) |
| [N19](supplements/TASK-0369.md) | 056 | D / A | 为日成本复核提供可追踪的批准基准 | [J05 调用与成本](acceptance.md#j05) |
| [N20](supplements/TASK-0370.md) | 058 | A / C | 在 M1 最后一份迁移上重跑真实升级矩阵 | [J01 升级与回滚](acceptance.md#j01) |
| [N21](supplements/TASK-0371.md) | 053 | D / A | 让已确认的账务差异触发现有告警出口 | [J11 对账与恢复](acceptance.md#j11) |
| [N22](supplements/TASK-0372.md) | 054 | C / E | 提供有版本保护的停开和演练入口 | [J11 对账与恢复](acceptance.md#j11) |
| [N23](supplements/TASK-0373.md) | 025 | D / A | 验证实际渠道注册与商户配置装配 | [J07 双渠道支付](acceptance.md#j07) |
| [N24](supplements/TASK-0374.md) | 065 | A / C | 明确内测活动总额与个人领取上限的持久约束 | [J13 月卡与试用](acceptance.md#j13) |
| [N25](supplements/TASK-0375.md) | 076 | C / E | 处理已批准的月卡退款及剩余权益 | [J13 月卡与试用](acceptance.md#j13) |
| [N26](supplements/TASK-0376.md) | 072 | C / E | 在真正出现会员表后重验注销和管理员删除 | [J11 对账与恢复](acceptance.md#j11) |
| [N27](supplements/TASK-0377.md) | 066 | D / A | 将标准机秒接到真实电脑运行适配层 | [J14 电脑与独立资源](acceptance.md#j14) |
| [N28](supplements/TASK-0378.md) | 071 | D / A | 验证启动、唤醒和持续运行的共同截止 | [J14 电脑与独立资源](acceptance.md#j14) |
| [N29](supplements/TASK-0379.md) | 073 | B / D | 在语音真实准入处区别未开通与不受限 | [J14 电脑与独立资源](acceptance.md#j14) |
| [N30](supplements/TASK-0380.md) | 073 | C / E | 复核依赖旧订阅状态的 API Key 创建资格 | [J13 月卡与试用](acceptance.md#j13) |
| [N31](supplements/TASK-0381.md) | 074 | C / E | 单独接通任务级本金使用同意与撤回 | [J13 月卡与试用](acceptance.md#j13) |
| [N32](supplements/TASK-0382.md) | 083 | C / E | 把获准年付商品接到实际发布和履约路径 | [J15 独立年付](acceptance.md#j15) |
| [N33](supplements/TASK-0383.md) | 085 | E / B | 在现有手动购买控件展示获准年付与逐月发放 | [J15 独立年付](acceptance.md#j15) |
| [N34](supplements/TASK-0384.md) | 083 | D / A | 将已选手机网页动作注册到实际下单入口 | [J17 分发与移动网页](acceptance.md#j17) |
| [N35](supplements/TASK-0385.md) | 088 | C / E | 贯通协议通知的实际挂载、撤销与付款查证 | [J16 连续扣费与取消](acceptance.md#j16) |
| [N36](supplements/TASK-0386.md) | 087 | A / C | 在启用代扣后重验组织关闭与在途实收 | [J16 连续扣费与取消](acceptance.md#j16) |
| [N37](supplements/TASK-0387.md) | 069 | A / C | 在共享剩余时长下验证并发开机的总量上限 | [J14 电脑与独立资源](acceptance.md#j14) |

## 按批领取

下表保留负责人的先后顺序，列名为开发组。每一格链接到任务书。空位用来等待前置、复核或处理退回，无需凑满五人。条件卡仍以选择结果为准。

| 执行批 | 阶段 | A | B | C | D | E |
| --- | --- | --- | --- | --- | --- | --- |
| 001 | M1 | [A01](../08-tasks/backend/TASK-0001.md) | [B01](../08-tasks/runtime/TASK-0002.md) | [C01](../08-tasks/backend/TASK-0003.md) | [D01](../08-tasks/backend/TASK-0004.md) | [E01](../08-tasks/frontend/TASK-0005.md) |
| 002 | M1 | [A02](../08-tasks/database/TASK-0006.md) | [B02](../08-tasks/runtime/TASK-0007.md) | [C02](../08-tasks/backend/TASK-0008.md) | [D02](../08-tasks/backend/TASK-0009.md) | [E02](../08-tasks/backend/TASK-0010.md) |
| 003 | M1 | [A03](../08-tasks/database/TASK-0011.md) | [B03](../08-tasks/backend/TASK-0012.md) | [C03](../08-tasks/backend/TASK-0013.md) | [D03](../08-tasks/integration/TASK-0014.md) | [E03](../08-tasks/backend/TASK-0015.md) |
| 004 | M1 | [X0281](../08-tasks/extensions/X0281/TASK-0281.md) | [X0282](../08-tasks/extensions/X0282/TASK-0282.md) | [X0283](../08-tasks/extensions/X0283/TASK-0283.md) | [X0284](../08-tasks/extensions/X0284/TASK-0284.md) | [X0285](../08-tasks/extensions/X0285/TASK-0285.md) |
| 005 | M1 | [A04](../08-tasks/database/TASK-0016.md) | [B04](../08-tasks/runtime/TASK-0017.md) | [C04](../08-tasks/backend/TASK-0018.md) | [D04](../08-tasks/backend/TASK-0019.md) | [E04](../08-tasks/backend/TASK-0020.md) |
| 006 | M1 | [A05](../08-tasks/database/TASK-0021.md) | [B05](../08-tasks/backend/TASK-0022.md) | [C05](../08-tasks/backend/TASK-0023.md) | [D05](../08-tasks/backend/TASK-0024.md) | [E05](../08-tasks/frontend/TASK-0025.md) |
| 007 | M1 | [X0286](../08-tasks/extensions/X0286/TASK-0286.md) | [X0287](../08-tasks/extensions/X0287/TASK-0287.md) | [X0288](../08-tasks/extensions/X0288/TASK-0288.md) | [X0289](../08-tasks/extensions/X0289/TASK-0289.md) | [X0290](../08-tasks/extensions/X0290/TASK-0290.md) |
| 008 | M1 | [A06](../08-tasks/database/TASK-0026.md) | [B06](../08-tasks/runtime/TASK-0027.md) | [C06](../08-tasks/backend/TASK-0028.md) | [D06](../08-tasks/backend/TASK-0029.md) | [E06](../08-tasks/frontend/TASK-0030.md) |
| 009 | M1 | [A07](../08-tasks/database/TASK-0031.md) | [B07](../08-tasks/runtime/TASK-0032.md) | [C07](../08-tasks/database/TASK-0033.md) | [D07](../08-tasks/backend/TASK-0034.md) | [E07](../08-tasks/frontend/TASK-0035.md) |
| 010 | M1 | [A08](../08-tasks/database/TASK-0036.md) | [B08](../08-tasks/runtime/TASK-0037.md) | [C08](../08-tasks/database/TASK-0038.md) | [D08](../08-tasks/backend/TASK-0039.md) | [E08](../08-tasks/frontend/TASK-0040.md) |
| 011 | M1 | [A09](../08-tasks/database/TASK-0041.md) | [B09](../08-tasks/runtime/TASK-0042.md) | [C09](../08-tasks/backend/TASK-0043.md) | [D09](../08-tasks/backend/TASK-0044.md) | [E09](../08-tasks/frontend/TASK-0045.md) |
| 012 | M1 | [X0291](../08-tasks/extensions/X0291/TASK-0291.md) | [X0292](../08-tasks/extensions/X0292/TASK-0292.md) | [X0293](../08-tasks/extensions/X0293/TASK-0293.md) | [X0294](../08-tasks/extensions/X0294/TASK-0294.md) | [X0295](../08-tasks/extensions/X0295/TASK-0295.md) |
| 013 | M1 | [A10](../08-tasks/database/TASK-0046.md) | [B10](../08-tasks/runtime/TASK-0047.md) | [C10](../08-tasks/backend/TASK-0048.md) | [D10](../08-tasks/backend/TASK-0049.md) | [E10](../08-tasks/frontend/TASK-0050.md) |
| 014 | M1 | [A11](../08-tasks/database/TASK-0051.md) | [B11](../08-tasks/runtime/TASK-0052.md) | [C11](../08-tasks/backend/TASK-0053.md) | [D11](../08-tasks/backend/TASK-0054.md) | [E11](../08-tasks/database/TASK-0055.md) |
| 015 | M1 | [A12](../08-tasks/database/TASK-0056.md) | [B12](../08-tasks/runtime/TASK-0057.md) | [C12](../08-tasks/database/TASK-0058.md) | [D12](../08-tasks/backend/TASK-0059.md) | [E12](../08-tasks/frontend/TASK-0060.md) |
| 016 | M1 | [X0296](../08-tasks/extensions/X0296/TASK-0296.md) | [X0297](../08-tasks/extensions/X0297/TASK-0297.md) | [X0298](../08-tasks/extensions/X0298/TASK-0298.md) | [X0299](../08-tasks/extensions/X0299/TASK-0299.md) | [X0300](../08-tasks/extensions/X0300/TASK-0300.md) |
| 017 | M1 | [A13](../08-tasks/database/TASK-0061.md) | [B13](../08-tasks/runtime/TASK-0062.md) | [C13](../08-tasks/backend/TASK-0063.md) | [D13](../08-tasks/backend/TASK-0064.md) | [E13](../08-tasks/frontend/TASK-0065.md) |
| 018 | M1 | [A14](../08-tasks/database/TASK-0066.md) | [B14](../08-tasks/runtime/TASK-0067.md) | [C14](../08-tasks/database/TASK-0068.md) | [D14](../08-tasks/backend/TASK-0069.md) | [E14](../08-tasks/frontend/TASK-0070.md) |
| 019 | M1 | [A15](../08-tasks/database/TASK-0071.md) | [B15](../08-tasks/runtime/TASK-0072.md) | [C15](../08-tasks/database/TASK-0073.md) | [D15](../08-tasks/backend/TASK-0074.md) | [E15](../08-tasks/frontend/TASK-0075.md) |
| 020 | M1 | [A16](../08-tasks/database/TASK-0076.md) | [B16](../08-tasks/runtime/TASK-0077.md) | [C16](../08-tasks/backend/TASK-0078.md) | [D16](../08-tasks/backend/TASK-0079.md) | [E16](../08-tasks/frontend/TASK-0080.md) |
| 021 | M1 | [X0301](../08-tasks/extensions/X0301/TASK-0301.md) | [X0302](../08-tasks/extensions/X0302/TASK-0302.md) | [X0303](../08-tasks/extensions/X0303/TASK-0303.md) | [X0304](../08-tasks/extensions/X0304/TASK-0304.md) | [X0305](../08-tasks/extensions/X0305/TASK-0305.md) |
| 022 | M1 | [A17](../08-tasks/database/TASK-0081.md) | [B17](../08-tasks/runtime/TASK-0082.md) | [C17](../08-tasks/backend/TASK-0083.md) | [D17](../08-tasks/backend/TASK-0084.md) | [E17](../08-tasks/frontend/TASK-0085.md) |
| 023 | M1 | [A18](../08-tasks/database/TASK-0086.md) | [N02](supplements/TASK-0352.md) | [C18](../08-tasks/recovery/TASK-0088.md) | [D18](../08-tasks/backend/TASK-0089.md) | [E18](../08-tasks/backend/TASK-0090.md) |
| 024 | M1 | [A19](../08-tasks/database/TASK-0091.md) | [B18](../08-tasks/runtime/TASK-0087.md) | [C19](../08-tasks/backend/TASK-0093.md) | [D19](../08-tasks/backend/TASK-0094.md) | [E19](../08-tasks/backend/TASK-0095.md) |
| 025 | M1 | — | [B19](../08-tasks/runtime/TASK-0092.md) | [X0308](../08-tasks/extensions/X0308/TASK-0308.md) | [N23](supplements/TASK-0373.md) | [X0310](../08-tasks/extensions/X0310/TASK-0310.md) |
| 026 | M1 | [X0306](../08-tasks/extensions/X0306/TASK-0306.md) | [X0307](../08-tasks/extensions/X0307/TASK-0307.md) | — | [X0309](../08-tasks/extensions/X0309/TASK-0309.md) | [E20](../08-tasks/backend/TASK-0100.md) |
| 027 | M1 | [A20](../08-tasks/integration/TASK-0096.md) | [B20](../08-tasks/runtime/TASK-0097.md) | [C20](../08-tasks/backend/TASK-0098.md) | [N01](supplements/TASK-0351.md) | [E21](../08-tasks/sync/TASK-0105.md) |
| 028 | M1 | [A21](../08-tasks/database/TASK-0101.md) | [B21](../08-tasks/runtime/TASK-0102.md) | [C21](../08-tasks/recovery/TASK-0103.md) | [D20](../08-tasks/backend/TASK-0099.md) | [E22](../08-tasks/frontend/TASK-0110.md) |
| 029 | M1 | [A22](../08-tasks/database/TASK-0106.md) | [B22](../08-tasks/runtime/TASK-0107.md) | [C22](../08-tasks/backend/TASK-0108.md) | [D21](../08-tasks/backend/TASK-0104.md) | — |
| 030 | M1 | [A23](../08-tasks/database/TASK-0111.md) | [B23](../08-tasks/runtime/TASK-0112.md) | [C23](../08-tasks/recovery/TASK-0113.md) | [D22](../08-tasks/backend/TASK-0109.md) | [E23](../08-tasks/frontend/TASK-0115.md) |
| 031 | M1 | [X0311](../08-tasks/extensions/X0311/TASK-0311.md) | [X0312](../08-tasks/extensions/X0312/TASK-0312.md) | [N11](supplements/TASK-0361.md) | [D23](../08-tasks/backend/TASK-0114.md) | [X0315](../08-tasks/extensions/X0315/TASK-0315.md) |
| 032 | M1 | [A24](../08-tasks/database/TASK-0116.md) | [N03](supplements/TASK-0353.md) | [X0313](../08-tasks/extensions/X0313/TASK-0313.md) | [X0314](../08-tasks/extensions/X0314/TASK-0314.md) | [E24](../08-tasks/frontend/TASK-0120.md) |
| 033 | M1 | — | [B24](../08-tasks/runtime/TASK-0117.md) | [N14](supplements/TASK-0364.md) | [D24](../08-tasks/backend/TASK-0119.md) | — |
| 034 | M1 | [A25](../08-tasks/database/TASK-0121.md) | [B25](../08-tasks/runtime/TASK-0122.md) | [C24](../08-tasks/database/TASK-0118.md) | [D25](../08-tasks/backend/TASK-0124.md) | — |
| 035 | M1 | [A26](../08-tasks/database/TASK-0126.md) | [B26](../08-tasks/runtime/TASK-0127.md) | [C25](../08-tasks/database/TASK-0123.md) | [D26](../08-tasks/backend/TASK-0129.md) | [E25](../08-tasks/backend/TASK-0125.md) |
| 036 | M1 | [A27](../08-tasks/recovery/TASK-0131.md) | [N06](supplements/TASK-0356.md) | [C26](../08-tasks/backend/TASK-0128.md) | [D27](../08-tasks/recovery/TASK-0134.md) | [N13](supplements/TASK-0363.md) |
| 037 | M1 | — | [B27](../08-tasks/runtime/TASK-0132.md) | [C27](../08-tasks/backend/TASK-0133.md) | [X0319](../08-tasks/extensions/X0319/TASK-0319.md) | [E26](../08-tasks/frontend/TASK-0130.md) |
| 038 | M1 | [X0316](../08-tasks/extensions/X0316/TASK-0316.md) | [X0317](../08-tasks/extensions/X0317/TASK-0317.md) | — | [D28](../08-tasks/backend/TASK-0139.md) | [E27](../08-tasks/frontend/TASK-0135.md) |
| 039 | M1 | [A28](../08-tasks/database/TASK-0136.md) | [N08](supplements/TASK-0358.md) | — | [D29](../08-tasks/recovery/TASK-0144.md) | [X0320](../08-tasks/extensions/X0320/TASK-0320.md) |
| 040 | M1 | [N04](supplements/TASK-0354.md) | [B28](../08-tasks/runtime/TASK-0137.md) | [X0318](../08-tasks/extensions/X0318/TASK-0318.md) | [N18](supplements/TASK-0368.md) | [E28](../08-tasks/backend/TASK-0140.md) |
| 041 | M1 | [A29](../08-tasks/backend/TASK-0141.md) | [N12](supplements/TASK-0362.md) | [C28](../08-tasks/backend/TASK-0138.md) | [D30](../08-tasks/recovery/TASK-0149.md) | [E29](../08-tasks/database/TASK-0145.md) |
| 042 | M1 | [A30](../08-tasks/integration/TASK-0146.md) | [B29](../08-tasks/runtime/TASK-0142.md) | [C29](../08-tasks/recovery/TASK-0143.md) | [D31](../08-tasks/recovery/TASK-0154.md) | [E30](../08-tasks/frontend/TASK-0150.md) |
| 043 | M1 | [A31](../08-tasks/database/TASK-0151.md) | [B30](../08-tasks/runtime/TASK-0147.md) | [N09](supplements/TASK-0359.md) | — | — |
| 044 | M1 | — | [B31](../08-tasks/runtime/TASK-0152.md) | [C30](../08-tasks/recovery/TASK-0148.md) | — | [N10](supplements/TASK-0360.md) |
| 045 | M1 | [N07](supplements/TASK-0357.md) | [X0322](../08-tasks/extensions/X0322/TASK-0322.md) | [C31](../08-tasks/backend/TASK-0153.md) | [X0324](../08-tasks/extensions/X0324/TASK-0324.md) | [E31](../08-tasks/database/TASK-0155.md) |
| 046 | M1 | [X0321](../08-tasks/extensions/X0321/TASK-0321.md) | — | [X0323](../08-tasks/extensions/X0323/TASK-0323.md) | [D32](../08-tasks/recovery/TASK-0159.md) | — |
| 047 | M1 | [A32](../08-tasks/recovery/TASK-0156.md) | — | — | — | [X0325](../08-tasks/extensions/X0325/TASK-0325.md) |
| 048 | M1 | [A33](../08-tasks/recovery/TASK-0161.md) | [B32](../08-tasks/runtime/TASK-0157.md) | [C32](../08-tasks/backend/TASK-0158.md) | [D33](../08-tasks/recovery/TASK-0164.md) | [E32](../08-tasks/backend/TASK-0160.md) |
| 049 | M1 | [A34](../08-tasks/recovery/TASK-0166.md) | [B33](../08-tasks/recovery/TASK-0162.md) | [C33](../08-tasks/recovery/TASK-0163.md) | [D34](../08-tasks/recovery/TASK-0169.md) | [E33](../08-tasks/frontend/TASK-0165.md) |
| 050 | M1 | [X0326](../08-tasks/extensions/X0326/TASK-0326.md) | [B34](../08-tasks/recovery/TASK-0167.md) | [C34](../08-tasks/sync/TASK-0168.md) | [X0329](../08-tasks/extensions/X0329/TASK-0329.md) | [E34](../08-tasks/backend/TASK-0170.md) |
| 051 | M1 | [N15](supplements/TASK-0365.md) | [N05](supplements/TASK-0355.md) | [X0328](../08-tasks/extensions/X0328/TASK-0328.md) | [D35](../08-tasks/integration/TASK-0174.md) | [X0330](../08-tasks/extensions/X0330/TASK-0330.md) |
| 052 | M1 | [A35](../08-tasks/database/TASK-0171.md) | [X0327](../08-tasks/extensions/X0327/TASK-0327.md) | [C35](../08-tasks/backend/TASK-0173.md) | [D36](../08-tasks/backend/TASK-0179.md) | [E35](../08-tasks/frontend/TASK-0175.md) |
| 053 | M1 | [A36](../08-tasks/runtime/TASK-0176.md) | [B35](../08-tasks/recovery/TASK-0172.md) | [C36](../08-tasks/backend/TASK-0178.md) | [N21](supplements/TASK-0371.md) | [E36](../08-tasks/frontend/TASK-0180.md) |
| 054 | M1 | — | [B36](../08-tasks/runtime/TASK-0177.md) | [N22](supplements/TASK-0372.md) | [D37](../08-tasks/integration/TASK-0184.md) | [N16](supplements/TASK-0366.md) |
| 055 | M1 | [A37](../08-tasks/recovery/TASK-0181.md) | [B37](../08-tasks/runtime/TASK-0182.md) | [C37](../08-tasks/integration/TASK-0183.md) | — | [N17](supplements/TASK-0367.md) |
| 056 | M1 | [A38](../08-tasks/database/TASK-0186.md) | [B38](../08-tasks/runtime/TASK-0187.md) | [C38](../08-tasks/backend/TASK-0188.md) | [N19](supplements/TASK-0369.md) | [E37](../08-tasks/integration/TASK-0185.md) |
| 057 | M1 | [X0331](../08-tasks/extensions/X0331/TASK-0331.md) | [X0332](../08-tasks/extensions/X0332/TASK-0332.md) | [X0333](../08-tasks/extensions/X0333/TASK-0333.md) | [D38](../08-tasks/runtime/TASK-0189.md) | [E38](../08-tasks/frontend/TASK-0190.md) |
| 058 | M1 | [N20](supplements/TASK-0370.md) | [B39](../08-tasks/integration/TASK-0192.md) | — | [X0334](../08-tasks/extensions/X0334/TASK-0334.md) | [X0335](../08-tasks/extensions/X0335/TASK-0335.md) |
| 059 | M1 | [A39](../08-tasks/integration/TASK-0191.md) | [B40](../08-tasks/integration/TASK-0197.md) | [C39](../08-tasks/integration/TASK-0193.md) | [D39](../08-tasks/integration/TASK-0194.md) | [E39](../08-tasks/integration/TASK-0195.md) |
| 060 | M1 | [A40](../08-tasks/integration/TASK-0196.md) | — | [C40](../08-tasks/integration/TASK-0198.md) | [D40](../08-tasks/integration/TASK-0199.md) | — |
| 061 | M1 | — | — | — | — | [E40](../08-tasks/integration/TASK-0200.md) |
| 062 | M2 | [A41](../08-tasks/database/TASK-0201.md) | [B41](../08-tasks/sync/TASK-0202.md) | [C41](../08-tasks/backend/TASK-0203.md) | [D41](../08-tasks/backend/TASK-0204.md) | [E41](../08-tasks/backend/TASK-0205.md) |
| 063 | M2 | [A42](../08-tasks/database/TASK-0206.md) | [B42](../08-tasks/backend/TASK-0207.md) | [C42](../08-tasks/backend/TASK-0208.md) | [D42](../08-tasks/database/TASK-0209.md) | [E42](../08-tasks/frontend/TASK-0210.md) |
| 064 | M2 | [X0336](../08-tasks/extensions/X0336/TASK-0336.md) | [X0337](../08-tasks/extensions/X0337/TASK-0337.md) | [X0338](../08-tasks/extensions/X0338/TASK-0338.md) | [X0339](../08-tasks/extensions/X0339/TASK-0339.md) | [X0340](../08-tasks/extensions/X0340/TASK-0340.md) |
| 065 | M2 | [N24](supplements/TASK-0374.md) | [B43](../08-tasks/backend/TASK-0212.md) | [C43](../08-tasks/backend/TASK-0213.md) | [D43](../08-tasks/sync/TASK-0214.md) | [E43](../08-tasks/frontend/TASK-0215.md) |
| 066 | M2 | [A43](../08-tasks/database/TASK-0211.md) | [B44](../08-tasks/backend/TASK-0217.md) | — | [N27](supplements/TASK-0377.md) | [E44](../08-tasks/frontend/TASK-0220.md) |
| 067 | M2 | [A44](../08-tasks/database/TASK-0216.md) | [B45](../08-tasks/database/TASK-0222.md) | [C44](../08-tasks/backend/TASK-0218.md) | [D44](../08-tasks/database/TASK-0219.md) | [E45](../08-tasks/frontend/TASK-0225.md) |
| 068 | M2 | [A45](../08-tasks/database/TASK-0221.md) | [B46](../08-tasks/backend/TASK-0227.md) | [C45](../08-tasks/backend/TASK-0223.md) | [D45](../08-tasks/database/TASK-0224.md) | — |
| 069 | M2 | [N37](supplements/TASK-0387.md) | — | [C46](../08-tasks/backend/TASK-0228.md) | — | [E46](../08-tasks/sync/TASK-0230.md) |
| 070 | M2 | [A46](../08-tasks/database/TASK-0226.md) | — | — | [D46](../08-tasks/database/TASK-0229.md) | — |
| 071 | M2 | [X0341](../08-tasks/extensions/X0341/TASK-0341.md) | [X0342](../08-tasks/extensions/X0342/TASK-0342.md) | [X0343](../08-tasks/extensions/X0343/TASK-0343.md) | [N28](supplements/TASK-0378.md) | — |
| 072 | M2 | [A47](../08-tasks/integration/TASK-0231.md) | — | [N26](supplements/TASK-0376.md) | [X0344](../08-tasks/extensions/X0344/TASK-0344.md) | — |
| 073 | M2 | — | [N29](supplements/TASK-0379.md) | [N30](supplements/TASK-0380.md) | — | — |
| 074 | M2 | — | [B47](../08-tasks/integration/TASK-0232.md) | [N31](supplements/TASK-0381.md) | [D47](../08-tasks/integration/TASK-0234.md) | — |
| 075 | M2 | — | — | [C47](../08-tasks/backend/TASK-0233.md) | [D48](../08-tasks/integration/TASK-0239.md) | [X0345](../08-tasks/extensions/X0345/TASK-0345.md) |
| 076 | M2 | — | [B48](../08-tasks/integration/TASK-0237.md) | [N25](supplements/TASK-0375.md) | — | [E47](../08-tasks/frontend/TASK-0235.md) |
| 077 | M2 | [A48](../08-tasks/integration/TASK-0236.md) | — | [C48](../08-tasks/integration/TASK-0238.md) | — | — |
| 078 | M2 | — | — | — | — | [E48](../08-tasks/integration/TASK-0240.md) |
| 079 | M3 | [A49](../08-tasks/database/TASK-0241.md) | [B49](../08-tasks/backend/TASK-0242.md) | [C49](../08-tasks/backend/TASK-0243.md) | [D49](../08-tasks/backend/TASK-0244.md) | [E49](../08-tasks/backend/TASK-0245.md) |
| 080 | M3 | [A50](../08-tasks/database/TASK-0246.md) | [B50](../08-tasks/backend/TASK-0247.md) | [C50](../08-tasks/backend/TASK-0248.md) | [D50](../08-tasks/backend/TASK-0249.md) | — |
| 081 | M3 | [A51](../08-tasks/database/TASK-0251.md) | [B51](../08-tasks/backend/TASK-0252.md) | [C51](../08-tasks/backend/TASK-0253.md) | [D51](../08-tasks/backend/TASK-0254.md) | [E50](../08-tasks/frontend/TASK-0250.md) |
| 082 | M3 | [A52](../08-tasks/database/TASK-0256.md) | [B52](../08-tasks/backend/TASK-0257.md) | [C52](../08-tasks/backend/TASK-0258.md) | [D52](../08-tasks/sync/TASK-0259.md) | [E51](../08-tasks/frontend/TASK-0255.md) |
| 083 | M3 | [A53](../08-tasks/database/TASK-0261.md) | [B53](../08-tasks/backend/TASK-0262.md) | [N32](supplements/TASK-0382.md) | [N34](supplements/TASK-0384.md) | [E52](../08-tasks/frontend/TASK-0260.md) |
| 084 | M3 | — | — | [C53](../08-tasks/backend/TASK-0263.md) | [D53](../08-tasks/backend/TASK-0264.md) | [E53](../08-tasks/backend/TASK-0265.md) |
| 085 | M3 | [A54](../08-tasks/backend/TASK-0266.md) | [B54](../08-tasks/backend/TASK-0267.md) | [C54](../08-tasks/backend/TASK-0268.md) | [D54](../08-tasks/recovery/TASK-0269.md) | [N33](supplements/TASK-0383.md) |
| 086 | M3 | [X0346](../08-tasks/extensions/X0346/TASK-0346.md) | [X0347](../08-tasks/extensions/X0347/TASK-0347.md) | [X0348](../08-tasks/extensions/X0348/TASK-0348.md) | — | [E54](../08-tasks/backend/TASK-0270.md) |
| 087 | M3 | [N36](supplements/TASK-0386.md) | — | — | [X0349](../08-tasks/extensions/X0349/TASK-0349.md) | [X0350](../08-tasks/extensions/X0350/TASK-0350.md) |
| 088 | M3 | [A55](../08-tasks/integration/TASK-0271.md) | — | [N35](supplements/TASK-0385.md) | — | [E55](../08-tasks/frontend/TASK-0275.md) |
| 089 | M3 | [A56](../08-tasks/integration/TASK-0276.md) | [B55](../08-tasks/integration/TASK-0272.md) | [C55](../08-tasks/integration/TASK-0273.md) | [D55](../08-tasks/integration/TASK-0274.md) | [E56](../08-tasks/integration/TASK-0280.md) |
| 090 | M3 | — | [B56](../08-tasks/integration/TASK-0277.md) | [C56](../08-tasks/integration/TASK-0278.md) | [D56](../08-tasks/integration/TASK-0279.md) | — |

## 共享文件

下表列出至少七张卡接手的路径。所有共享路径都在 CSV 的 `允许写入` 中。对每个入选路径按执行批号排序，前一个入选写者必须出现在后一个的有效前置中。读同批尚未通过的新接口也属于依赖冲突，需要另排。

| 路径 | 卡数 | 按本次全选排期交接 |
| --- | --- | --- |
| `packages/db/src/billing/cny-migration.postgres.test.ts` | 22 | [A02](../08-tasks/database/TASK-0006.md) → [A03](../08-tasks/database/TASK-0011.md) → [X0281](../08-tasks/extensions/X0281/TASK-0281.md) → [A04](../08-tasks/database/TASK-0016.md) → [A05](../08-tasks/database/TASK-0021.md) → [X0286](../08-tasks/extensions/X0286/TASK-0286.md) → [A06](../08-tasks/database/TASK-0026.md) → [A07](../08-tasks/database/TASK-0031.md) → [A08](../08-tasks/database/TASK-0036.md) → [A09](../08-tasks/database/TASK-0041.md) → [A10](../08-tasks/database/TASK-0046.md) → [A11](../08-tasks/database/TASK-0051.md) → [A12](../08-tasks/database/TASK-0056.md) → [A13](../08-tasks/database/TASK-0061.md) → [X0301](../08-tasks/extensions/X0301/TASK-0301.md) → [A21](../08-tasks/database/TASK-0101.md) → [A31](../08-tasks/database/TASK-0151.md) → [A35](../08-tasks/database/TASK-0171.md) → [A41](../08-tasks/database/TASK-0201.md) → [X0336](../08-tasks/extensions/X0336/TASK-0336.md) → [N24](supplements/TASK-0374.md) → [A49](../08-tasks/database/TASK-0241.md) |
| `packages/db/prisma/schema.prisma` | 19 | [A02](../08-tasks/database/TASK-0006.md) → [A03](../08-tasks/database/TASK-0011.md) → [X0281](../08-tasks/extensions/X0281/TASK-0281.md) → [X0286](../08-tasks/extensions/X0286/TASK-0286.md) → [A06](../08-tasks/database/TASK-0026.md) → [A08](../08-tasks/database/TASK-0036.md) → [A09](../08-tasks/database/TASK-0041.md) → [A10](../08-tasks/database/TASK-0046.md) → [A11](../08-tasks/database/TASK-0051.md) → [A12](../08-tasks/database/TASK-0056.md) → [A13](../08-tasks/database/TASK-0061.md) → [X0301](../08-tasks/extensions/X0301/TASK-0301.md) → [A21](../08-tasks/database/TASK-0101.md) → [A31](../08-tasks/database/TASK-0151.md) → [A35](../08-tasks/database/TASK-0171.md) → [A41](../08-tasks/database/TASK-0201.md) → [X0336](../08-tasks/extensions/X0336/TASK-0336.md) → [N24](supplements/TASK-0374.md) → [A49](../08-tasks/database/TASK-0241.md) |
| `packages/contracts/src/billing/billing-rpc.ts` | 15 | [E04](../08-tasks/backend/TASK-0020.md) → [C10](../08-tasks/backend/TASK-0048.md) → [E20](../08-tasks/backend/TASK-0100.md) → [C22](../08-tasks/backend/TASK-0108.md) → [X0315](../08-tasks/extensions/X0315/TASK-0315.md) → [E25](../08-tasks/backend/TASK-0125.md) → [C28](../08-tasks/backend/TASK-0138.md) → [N09](supplements/TASK-0359.md) → [C32](../08-tasks/backend/TASK-0158.md) → [X0330](../08-tasks/extensions/X0330/TASK-0330.md) → [X0343](../08-tasks/extensions/X0343/TASK-0343.md) → [N31](supplements/TASK-0381.md) → [E49](../08-tasks/backend/TASK-0245.md) → [A54](../08-tasks/backend/TASK-0266.md) → [X0346](../08-tasks/extensions/X0346/TASK-0346.md) |
| `packages/db/src/billing/model-credits.ts` | 14 | [X0291](../08-tasks/extensions/X0291/TASK-0291.md) → [X0296](../08-tasks/extensions/X0296/TASK-0296.md) → [A14](../08-tasks/database/TASK-0066.md) → [A19](../08-tasks/database/TASK-0091.md) → [A23](../08-tasks/database/TASK-0111.md) → [A25](../08-tasks/database/TASK-0121.md) → [A27](../08-tasks/recovery/TASK-0131.md) → [N04](supplements/TASK-0354.md) → [N07](supplements/TASK-0357.md) → [X0321](../08-tasks/extensions/X0321/TASK-0321.md) → [A32](../08-tasks/recovery/TASK-0156.md) → [A34](../08-tasks/recovery/TASK-0166.md) → [N15](supplements/TASK-0365.md) → [X0342](../08-tasks/extensions/X0342/TASK-0342.md) |
| `packages/db/src/billing/model-credits.postgres.test.ts` | 13 | [X0291](../08-tasks/extensions/X0291/TASK-0291.md) → [X0296](../08-tasks/extensions/X0296/TASK-0296.md) → [A14](../08-tasks/database/TASK-0066.md) → [A19](../08-tasks/database/TASK-0091.md) → [A20](../08-tasks/integration/TASK-0096.md) → [A23](../08-tasks/database/TASK-0111.md) → [A24](../08-tasks/database/TASK-0116.md) → [A25](../08-tasks/database/TASK-0121.md) → [A27](../08-tasks/recovery/TASK-0131.md) → [A32](../08-tasks/recovery/TASK-0156.md) → [A34](../08-tasks/recovery/TASK-0166.md) → [A39](../08-tasks/integration/TASK-0191.md) → [X0342](../08-tasks/extensions/X0342/TASK-0342.md) |
| `packages/db/src/index.ts` | 13 | [C08](../08-tasks/database/TASK-0038.md) → [X0297](../08-tasks/extensions/X0297/TASK-0297.md) → [C14](../08-tasks/database/TASK-0068.md) → [C15](../08-tasks/database/TASK-0073.md) → [A16](../08-tasks/database/TASK-0076.md) → [C24](../08-tasks/database/TASK-0118.md) → [D30](../08-tasks/recovery/TASK-0149.md) → [N07](supplements/TASK-0357.md) → [X0325](../08-tasks/extensions/X0325/TASK-0325.md) → [C34](../08-tasks/sync/TASK-0168.md) → [A37](../08-tasks/recovery/TASK-0181.md) → [A43](../08-tasks/database/TASK-0211.md) → [A50](../08-tasks/database/TASK-0246.md) |
| `apps/api/src/routes/account.ts` | 12 | [C10](../08-tasks/backend/TASK-0048.md) → [C22](../08-tasks/backend/TASK-0108.md) → [N14](supplements/TASK-0364.md) → [C28](../08-tasks/backend/TASK-0138.md) → [N09](supplements/TASK-0359.md) → [C32](../08-tasks/backend/TASK-0158.md) → [X0330](../08-tasks/extensions/X0330/TASK-0330.md) → [C38](../08-tasks/backend/TASK-0188.md) → [X0343](../08-tasks/extensions/X0343/TASK-0343.md) → [N31](supplements/TASK-0381.md) → [A54](../08-tasks/backend/TASK-0266.md) → [X0346](../08-tasks/extensions/X0346/TASK-0346.md) |
| `apps/api/src/billing/billing-job-host.ts` | 7 | [X0304](../08-tasks/extensions/X0304/TASK-0304.md) → [X0306](../08-tasks/extensions/X0306/TASK-0306.md) → [X0324](../08-tasks/extensions/X0324/TASK-0324.md) → [X0329](../08-tasks/extensions/X0329/TASK-0329.md) → [D38](../08-tasks/runtime/TASK-0189.md) → [X0341](../08-tasks/extensions/X0341/TASK-0341.md) → [X0349](../08-tasks/extensions/X0349/TASK-0349.md) |
| `apps/api/src/billing/refund-service.ts` | 7 | [C26](../08-tasks/backend/TASK-0128.md) → [C27](../08-tasks/backend/TASK-0133.md) → [X0318](../08-tasks/extensions/X0318/TASK-0318.md) → [C29](../08-tasks/recovery/TASK-0143.md) → [C33](../08-tasks/recovery/TASK-0163.md) → [C47](../08-tasks/backend/TASK-0233.md) → [N25](supplements/TASK-0375.md) |
| `packages/adapters/src/providers/billing/configured.ts` | 7 | [D18](../08-tasks/backend/TASK-0089.md) → [D19](../08-tasks/backend/TASK-0094.md) → [N23](supplements/TASK-0373.md) → [D25](../08-tasks/backend/TASK-0124.md) → [D29](../08-tasks/recovery/TASK-0144.md) → [N34](supplements/TASK-0384.md) → [X0349](../08-tasks/extensions/X0349/TASK-0349.md) |
| `packages/db/src/billing/task-budget.ts` | 7 | [A16](../08-tasks/database/TASK-0076.md) → [A18](../08-tasks/database/TASK-0086.md) → [N11](supplements/TASK-0361.md) → [A26](../08-tasks/database/TASK-0126.md) → [N08](supplements/TASK-0358.md) → [N15](supplements/TASK-0365.md) → [B44](../08-tasks/backend/TASK-0217.md) |

## 原卡修订

以下列出 119 张前置、范围或任务说明有调整的原卡。仅批次或后继变化的原卡请查 [CSV](dispatch.csv)。空白前置表示没有新增，原有前置仍有效。完整写入范围以 CSV 为准。

| 原卡 | 原批 → 执行批 | 额外前置 | 修订后的任务边界 |
| --- | --- | --- | --- |
| [D03](../08-tasks/integration/TASK-0014.md) | 3 → 003 | — | 清点资料可以完成。未核到拟采用的 Node 依赖及其使用条件时，对应依赖卡必须保持阻塞。离线向量不能给商户产品放行。 |
| [X0284](../08-tasks/extensions/X0284/TASK-0284.md) | 4 → 004 | — | 先查 D03 对本渠道的版本、许可证与原文处理证据。缺批准依赖时只可复核既有离线向量，不临时编写签名算法或安装未核库。 |
| [X0289](../08-tasks/extensions/X0289/TASK-0289.md) | 7 → 007 | — | 只交两套真实起点和早期迁移证据。M1 的最终清单在 N20 验证，M2、M3 各按启用版本复跑。 |
| [D06](../08-tasks/backend/TASK-0029.md) | 8 → 008 | — | 先查 D03 对本渠道的版本、许可证与原文处理证据。缺批准依赖时只可复核既有离线向量，不临时编写签名算法或安装未核库。 |
| [C07](../08-tasks/database/TASK-0033.md) | 9 → 009 | — | 仅从 A06 的组织、意图、已履约标志与业务日读限额。若需访问渠道实收表推迟至 A08 后，原批不要提前引用。 |
| [D07](../08-tasks/backend/TASK-0034.md) | 9 → 009 | — | 先查 D03 对本渠道的版本、许可证与原文处理证据。缺批准依赖时只可复核既有离线向量，不临时编写签名算法或安装未核库。 |
| [C08](../08-tasks/database/TASK-0038.md) | 10 → 010 | — | 先用已落库的隔离商品版本，从内部业务入口验证意图。X0328 和 X0333 接真实发布后再过 C39 与 D39。 |
| [B10](../08-tasks/runtime/TASK-0047.md) | 13 → 013 | — | 只依赖 B07 的只读接口和已批准的假绑定。数据库绑定在 B11 后通过 N02 验证，不能假定同批 A10 已经可用。 |
| [A11](../08-tasks/database/TASK-0051.md) | 14 → 014 | — | 补业务动作、稳定步骤和首个派发引用的兼容存储，供 N06 和 X0317 先用。网关执行子表由 A31 再建，不能提前引用。 |
| [B11](../08-tasks/runtime/TASK-0052.md) | 14 → 014 | — | 先完成当前绑定的受限查询，保留历史查询和导出给 X0297。不绕过包边界访问私有实现。 |
| [E11](../08-tasks/database/TASK-0055.md) | 14 → 014 | — | 临时沿用现有受限信号夹具。新主题由 E21 交付，真实授权和发送分别由 N14、C34、N15 复核。 |
| [A13](../08-tasks/database/TASK-0061.md) | 17 → 017 | — | 核对根任务、定时模板、本金同意各自范围与版本。若无复用位置，明确键与兼容迁移。超时则先拆存储、再做 N11 和 B44。 |
| [E13](../08-tasks/frontend/TASK-0065.md) | 17 → 017 | — | 只验证离线事件乱序、生命周期与清理。不可提前导入 E21 的符号或 C32 路由。E38 真实接线后重跑。 |
| [X0304](../08-tasks/extensions/X0304/TASK-0304.md) | 21 → 021 | — | 仅在获准 API 宿主声明支付任务，验证 API 自有任务名和载荷。通用队列的类型与模型计量属于 N05，不将财务任务暴露给普通执行器。 |
| [B17](../08-tasks/runtime/TASK-0082.md) | 22 → 022 | — | 这里只构造传输头部并接收预存标识样本。不得声称已支持重启后补查。 |
| [A19](../08-tasks/database/TASK-0091.md) | 24 → 024 | — | 调用分配保留原报价与成员版本。早期验证只用完整的受管样本，真实报价上界交 N03，退款并发交 N04。 |
| [C19](../08-tasks/backend/TASK-0093.md) | 24 → 024 | — | 使用测试渠道接 API。不得认定与同批 D19 已经完成实际注册。N23 为真实工厂集成关口。 |
| [X0306](../08-tasks/extensions/X0306/TASK-0306.md) | 25 → 026 | [N23](supplements/TASK-0373.md) | 承接 N23 和 C18，验证实际 API 启停与现有连接池预算。此处不以测试替身宣布已完成 C23 查单恢复。 |
| [C20](../08-tasks/backend/TASK-0098.md) | 26 → 027 | [N23](supplements/TASK-0373.md) | 按新前置交接，保留原卡业务范围。 |
| [C21](../08-tasks/recovery/TASK-0103.md) | 27 → 028 | — | 从原商户核对实收时刻，明确上海日界。同意图只计一份实际履约面额，多收单独挂账。超额和迟到成功以 N18 复核。 |
| [X0314](../08-tasks/extensions/X0314/TASK-0314.md) | 30 → 032 | — | 从内部原订单与尝试的真实注册入口创建恢复键。对外创建路由在 C38 才完成，之后由 C39、D39 复跑。 |
| [E24](../08-tasks/frontend/TASK-0120.md) | 31 → 032 | — | 仅按服务端可退投影样本展示，不引用后续 E25 新类型，不自行计算可退。 |
| [B24](../08-tasks/runtime/TASK-0117.md) | 31 → 033 | [N02](supplements/TASK-0352.md)、[X0307](../08-tasks/extensions/X0307/TASK-0307.md)、[A23](../08-tasks/database/TASK-0111.md)、[B23](../08-tasks/runtime/TASK-0112.md)、[N03](supplements/TASK-0353.md) | 结合已核上界与原价冻结，使用 A23 结算契约。原排期同批的 A24 独立完成，合并后由 B39 验生产路径。 |
| [B25](../08-tasks/runtime/TASK-0122.md) | 32 → 034 | — | 本卡只组装已关闭的受管路径。A25 与 B25 共同通过后由 N06 和 B27 接入真正派发检查。 |
| [D25](../08-tasks/backend/TASK-0124.md) | 32 → 034 | [N23](supplements/TASK-0373.md) | 按新前置交接，保留原卡业务范围。 |
| [A26](../08-tasks/database/TASK-0126.md) | 33 → 035 | [N11](supplements/TASK-0361.md) | 按新前置交接，保留原卡业务范围。 |
| [C26](../08-tasks/backend/TASK-0128.md) | 33 → 036 | — | 在鉴权和渠道决策完成前只接受隔离的已批准样本，真实外发沿原号。渠道窗口、优惠与同号查证在 C29 接齐。 |
| [B27](../08-tasks/runtime/TASK-0132.md) | 34 → 037 | [N03](supplements/TASK-0353.md)、[A26](../08-tasks/database/TASK-0126.md)、[B26](../08-tasks/runtime/TASK-0127.md)、[N06](supplements/TASK-0356.md) | 核对辅助与恢复的授权版本。出网前比较原代次，已发未知一律查原号。 |
| [E26](../08-tasks/frontend/TASK-0130.md) | 33 → 037 | — | 复用 E25 已声明的动作，先用注入式提交函数。真实退款 API 在 C28 后由 E38 挂接。 |
| [X0317](../08-tasks/extensions/X0317/TASK-0317.md) | 35 → 038 | [N03](supplements/TASK-0353.md)、[N06](supplements/TASK-0356.md) | 按新前置交接，保留原卡业务范围。 |
| [E27](../08-tasks/frontend/TASK-0135.md) | 34 → 038 | — | 只发调额和继续意图、渲染状态。C22 不触发继续。N09、N10 单独验证原任务恢复。 |
| [X0318](../08-tasks/extensions/X0318/TASK-0318.md) | 35 → 040 | [N01](supplements/TASK-0351.md)、[X0319](../08-tasks/extensions/X0319/TASK-0319.md)、[X0316](../08-tasks/extensions/X0316/TASK-0316.md)、[X0320](../08-tasks/extensions/X0320/TASK-0320.md) | 只处理审批授权并调用 C26，N01 提供审批依据。未确认真人身份时不能将服务身份记作个人。原路资格检查在 C29 汇合。审批结果只有提交后才可调度，原单规则分别按渠道核对。读已核付款与退款来源，若仍缺资料只登记待核。 |
| [A29](../08-tasks/backend/TASK-0141.md) | 37 → 041 | [X0311](../08-tasks/extensions/X0311/TASK-0311.md) | 检查点和修复入口复用人民币缺来源隔离，不得在重放时自动补批次。 |
| [C28](../08-tasks/backend/TASK-0138.md) | 36 → 041 | [N14](supplements/TASK-0364.md) | 只装配申请和进度读取。行为测试检查确认前不外发。向用户展示的资格受 C29、C30、X0324 和 C38 最终开关约束。 |
| [A30](../08-tasks/integration/TASK-0146.md) | 38 → 042 | [A19](../08-tasks/database/TASK-0091.md) | 确认运行原 CNY 预占事务，不以三个纯判断函数替代。 |
| [C29](../08-tasks/recovery/TASK-0143.md) | 37 → 042 | — | 补齐已批准申请实际执行前的 X0319 和 X0320 检查，同一入口归一主动查询与通知。禁止先发后查资格，未知状态保留原冻结。 |
| [A31](../08-tasks/database/TASK-0151.md) | 39 → 043 | — | 增量增加执行关系，接入原派发而不重新请求。N07 写父子记录。历史缺可靠关联时只能保留待核。 |
| [B31](../08-tasks/runtime/TASK-0152.md) | 39 → 044 | — | 仅翻页查证，不要求读取 A31 的新表。由后继 N07 与 B32 持久化和消费受限证据。 |
| [C30](../08-tasks/recovery/TASK-0148.md) | 38 → 044 | [X0318](../08-tasks/extensions/X0318/TASK-0318.md) | 确认退款事实后复验已核通知及原号查证，补测回调前清空客户端状态。 |
| [C31](../08-tasks/backend/TASK-0153.md) | 39 → 045 | — | 先用已核合成商品验证只读投影，不依赖后续发布管理实现。X0333 和 C38 后再做真实发布至购买的联调。 |
| [X0321](../08-tasks/extensions/X0321/TASK-0321.md) | 40 → 046 | [N07](supplements/TASK-0357.md) | 按新前置交接，保留原卡业务范围。 |
| [X0323](../08-tasks/extensions/X0323/TASK-0323.md) | 40 → 046 | — | M1 只查询已存在的订单、钱包、模型和退款义务，不提前查询 M2/M3 才有的字段。N26 与 N36 分阶段补齐。 |
| [D32](../08-tasks/recovery/TASK-0159.md) | 41 → 046 | [N01](supplements/TASK-0351.md) | 按新前置交接，保留原卡业务范围。 |
| [X0325](../08-tasks/extensions/X0325/TASK-0325.md) | 40 → 047 | [N07](supplements/TASK-0357.md)、[X0321](../08-tasks/extensions/X0321/TASK-0321.md) | 待 X0321 已验收再导出其修正接口。本卡只负责稳定分页和公开出口，禁止自行补写冲正实现。 |
| [A33](../08-tasks/recovery/TASK-0161.md) | 42 → 048 | [N04](supplements/TASK-0354.md) | 按新前置交接，保留原卡业务范围。 |
| [B32](../08-tasks/runtime/TASK-0157.md) | 41 → 048 | [N07](supplements/TASK-0357.md)、[X0325](../08-tasks/extensions/X0325/TASK-0325.md) | 复用已完成的公共导出和 N07 记录。未核实交付不只凭成功子日志扣款。B33 完成前保持真实补查派发关闭。 |
| [C32](../08-tasks/backend/TASK-0158.md) | 41 → 048 | [N09](supplements/TASK-0359.md) | 按新前置交接，保留原卡业务范围。 |
| [D33](../08-tasks/recovery/TASK-0164.md) | 42 → 048 | [N01](supplements/TASK-0351.md) | 按新前置交接，保留原卡业务范围。 |
| [X0326](../08-tasks/extensions/X0326/TASK-0326.md) | 44 → 050 | [N04](supplements/TASK-0354.md) | 按新前置交接，保留原卡业务范围。 |
| [C34](../08-tasks/sync/TASK-0168.md) | 43 → 050 | [N14](supplements/TASK-0364.md) | 按新前置交接，保留原卡业务范围。 |
| [D35](../08-tasks/integration/TASK-0174.md) | 45 → 051 | [N04](supplements/TASK-0354.md)、[N18](supplements/TASK-0368.md) | 按新前置交接，保留原卡业务范围。 |
| [X0327](../08-tasks/extensions/X0327/TASK-0327.md) | 44 → 052 | [N05](supplements/TASK-0355.md) | 类型、解析和映射已由 N05 接通。仅做实际任务登记、到期行为和缺注册对照，不能在测试手造已完成记录。 |
| [C35](../08-tasks/backend/TASK-0173.md) | 45 → 052 | — | M1 做反例。关闭新收款、缺少原订阅或没有独立权益时，不得隐式开放云电脑、付费语音及会议媒体。此卡仅验证真实应用装配。异常时阻塞对应能力，按证据拆给资源负责人。 |
| [E35](../08-tasks/frontend/TASK-0175.md) | 45 → 052 | [N14](supplements/TASK-0364.md)、[C34](../08-tasks/sync/TASK-0168.md)、[N15](supplements/TASK-0365.md) | 用真实信号范围补读，过期账号回包要丢弃。复用 N15 的模型释放和退款回归证据。 |
| [C36](../08-tasks/backend/TASK-0178.md) | 46 → 053 | — | 只校正按量启动时的 CNY 资格与 USD 回退隔离，优先沿用 modelFundingAccess。会员、个人连接与同意分支仍由 X0337 补齐。 额外允许 `apps/api/src/routes/cny-access.test.ts`、`apps/api/src/routes/shared.ts`。 |
| [B36](../08-tasks/runtime/TASK-0177.md) | 46 → 054 | [N07](supplements/TASK-0357.md)、[X0322](../08-tasks/extensions/X0322/TASK-0322.md) | 按原作用域和执行记录落独立采购观测，重复证据不重收客户。 |
| [D37](../08-tasks/integration/TASK-0184.md) | 47 → 054 | — | 补查和通知中断各以真实宿主创建的键接管。C38 后另由 C39、D39 验证外部入口。 |
| [B38](../08-tasks/runtime/TASK-0187.md) | 48 → 056 | [N02](supplements/TASK-0352.md) | 按新前置交接，保留原卡业务范围。 |
| [X0331](../08-tasks/extensions/X0331/TASK-0331.md) | 49 → 057 | [N04](supplements/TASK-0354.md)、[X0325](../08-tasks/extensions/X0325/TASK-0325.md) | 回放包含原收费、误扣冲正与冻结分离。 |
| [X0332](../08-tasks/extensions/X0332/TASK-0332.md) | 49 → 057 | [N06](supplements/TASK-0356.md)、[N07](supplements/TASK-0357.md) | 从实际运行入口验证原派发，不把网关成功等同用户已获交付。 |
| [X0333](../08-tasks/extensions/X0333/TASK-0333.md) | 49 → 057 | [N01](supplements/TASK-0351.md)、[N19](supplements/TASK-0369.md) | 按新前置交接，保留原卡业务范围。 |
| [D38](../08-tasks/runtime/TASK-0189.md) | 48 → 057 | [N19](supplements/TASK-0369.md) | 按新前置交接，保留原卡业务范围。 |
| [E38](../08-tasks/frontend/TASK-0190.md) | 48 → 057 | [C38](../08-tasks/backend/TASK-0188.md) | 按已交付的 C38 创建响应挂接。支付、退款和授权的真实组合在 E39 核对。 |
| [B39](../08-tasks/integration/TASK-0192.md) | 50 → 058 | [N08](supplements/TASK-0358.md)、[N12](supplements/TASK-0362.md)、[N09](supplements/TASK-0359.md) | 按新前置交接，保留原卡业务范围。 |
| [X0334](../08-tasks/extensions/X0334/TASK-0334.md) | 49 → 058 | [N15](supplements/TASK-0365.md)、[N21](supplements/TASK-0371.md)、[N22](supplements/TASK-0372.md)、[C38](../08-tasks/backend/TASK-0188.md)、[X0333](../08-tasks/extensions/X0333/TASK-0333.md) | 在真实创建入口和商品发布通过后演练停开。只可模拟，分别验证旧单恢复、退款与告警可达。 |
| [B40](../08-tasks/integration/TASK-0197.md) | 51 → 059 | [N19](supplements/TASK-0369.md) | 分栏复核 v2.4.0 参考镜像和目标部署。新商品需协议可限量、真实授权和供应成本证据。 |
| [C39](../08-tasks/integration/TASK-0193.md) | 50 → 059 | [B36](../08-tasks/runtime/TASK-0177.md) | 支付到账后核对原调用与采购记录，单独验证普通调用的余额。两渠道差额由 E40 汇总。 |
| [D39](../08-tasks/integration/TASK-0194.md) | 50 → 059 | [B36](../08-tasks/runtime/TASK-0177.md)、[X0333](../08-tasks/extensions/X0333/TASK-0333.md) | 经原商品发布、实际下单及服务端原单查证进入。对照缓存样本独立回读余额。缺批准产品时不得直接捏造已成功订单。 |
| [E39](../08-tasks/integration/TASK-0195.md) | 50 → 059 | [N13](supplements/TASK-0363.md)、[N10](supplements/TASK-0360.md)、[N15](supplements/TASK-0365.md)、[N16](supplements/TASK-0366.md)、[N17](supplements/TASK-0367.md)、[C38](../08-tasks/backend/TASK-0188.md)、[X0333](../08-tasks/extensions/X0333/TASK-0333.md)、[X0334](../08-tasks/extensions/X0334/TASK-0334.md) | 补实际页面与服务端入口联调证据，交互测试与双渠道实库证据分别记录，Web 和桌面端到端留给 CI。只写既定入口集成测试。逐项回读 N10、N13、N16、N17 的原测试与证据，禁止用一个 Web 测试替代原生验证。 |
| [A40](../08-tasks/integration/TASK-0196.md) | 51 → 060 | [N22](supplements/TASK-0372.md)、[N20](supplements/TASK-0370.md) | 收齐最终迁移清单的 N20 证据，缺前版升级或无角色对照时发布保持阻塞。 |
| [C40](../08-tasks/integration/TASK-0198.md) | 51 → 060 | [N23](supplements/TASK-0373.md)、[N01](supplements/TASK-0351.md)、[N18](supplements/TASK-0368.md) | 核对微信 Native 渠道已批准的操作主体、优惠及退款例外。 |
| [D40](../08-tasks/integration/TASK-0199.md) | 51 → 060 | [N23](supplements/TASK-0373.md)、[N01](supplements/TASK-0351.md)、[N18](supplements/TASK-0368.md) | 核对支付宝电脑网站已批准的操作主体与原退款申请号。 |
| [E40](../08-tasks/integration/TASK-0200.md) | 51 → 061 | [N21](supplements/TASK-0371.md)、[B40](../08-tasks/integration/TASK-0197.md)、[A40](../08-tasks/integration/TASK-0196.md)、[C40](../08-tasks/integration/TASK-0198.md)、[D40](../08-tasks/integration/TASK-0199.md) | M1 汇总其他四张复核记录。比较 C39、D39 同价样本的余额差额，只能来自缓存用量。未选代扣或商店不计入。 |
| [A41](../08-tasks/database/TASK-0201.md) | 52 → 062 | [E40](../08-tasks/integration/TASK-0200.md) | 按新前置交接，保留原卡业务范围。 |
| [B41](../08-tasks/sync/TASK-0202.md) | 52 → 062 | [E40](../08-tasks/integration/TASK-0200.md) | 按新前置交接，保留原卡业务范围。 |
| [C41](../08-tasks/backend/TASK-0203.md) | 52 → 062 | [E40](../08-tasks/integration/TASK-0200.md) | 按新前置交接，保留原卡业务范围。 |
| [D41](../08-tasks/backend/TASK-0204.md) | 52 → 062 | [E40](../08-tasks/integration/TASK-0200.md) | 按新前置交接，保留原卡业务范围。 |
| [A42](../08-tasks/database/TASK-0206.md) | 53 → 063 | — | 先复用所有者历史记录验证七天边界。X0336 完成后再通过 C43 和 B47 验真正的唯一领取。 |
| [X0337](../08-tasks/extensions/X0337/TASK-0337.md) | 54 → 064 | — | 复用 C36 的启动投影，追加会员和个人连接，不重复创建访问判定。 |
| [X0340](../08-tasks/extensions/X0340/TASK-0340.md) | 54 → 064 | [E40](../08-tasks/integration/TASK-0200.md) | 即使早期前置齐全也留在 M2。在此之前原生端不提供不完整的编辑能力，服务端继续强制成员预算。 |
| [B44](../08-tasks/backend/TASK-0217.md) | 56 → 066 | [N15](supplements/TASK-0365.md) | 只持久化当前组织、成员、任务范围下的本金选择及其版本，不假定读取数据库等同于已存在前端授权接口。 |
| [B45](../08-tasks/database/TASK-0222.md) | 57 → 067 | [N24](supplements/TASK-0374.md) | 复用 N24 已核的活动与受益人唯一约束，收费与奖励来源分离。未批准的赠额活动默认关闭。 |
| [C44](../08-tasks/backend/TASK-0218.md) | 56 → 067 | — | 只负责已核付款类型分派。C46 完成前不能宣称已覆盖原商店冲突，X0343 后复跑真实路径。 |
| [D44](../08-tasks/database/TASK-0219.md) | 56 → 067 | [N27](supplements/TASK-0377.md) | 先核对数据库层资格，N27 接标准秒。运行中的并发和停止证据由 N37 与 N28 交付。 |
| [A45](../08-tasks/database/TASK-0221.md) | 57 → 068 | — | 服务月补发复用合同槽位键，过期后不复活。任务注册及进程重入交 X0341。 |
| [B46](../08-tasks/backend/TASK-0227.md) | 58 → 068 | [N24](supplements/TASK-0374.md) | 按新前置交接，保留原卡业务范围。 |
| [D46](../08-tasks/database/TASK-0229.md) | 58 → 070 | [N37](supplements/TASK-0387.md) | 按新前置交接，保留原卡业务范围。 |
| [X0341](../08-tasks/extensions/X0341/TASK-0341.md) | 59 → 071 | [N05](supplements/TASK-0355.md) | M2 最终补发必须由已注册宿主验证。 |
| [X0342](../08-tasks/extensions/X0342/TASK-0342.md) | 59 → 071 | [N15](supplements/TASK-0365.md) | 按新前置交接，保留原卡业务范围。 |
| [X0343](../08-tasks/extensions/X0343/TASK-0343.md) | 59 → 071 | — | 限定为装配已有试用、手动续期与到期换档入口。将原卡本金授权读写及其行为验证移交 N31，不在两卡重复实现。 |
| [X0344](../08-tasks/extensions/X0344/TASK-0344.md) | 59 → 072 | — | 仅验证资源模式与已有媒体路径，未配置资源不放开。独立语音路径由 N29 真实准入复查。 |
| [D47](../08-tasks/integration/TASK-0234.md) | 60 → 074 | [N37](supplements/TASK-0387.md)、[N28](supplements/TASK-0378.md)、[N29](supplements/TASK-0379.md) | 覆盖并发开机、续时、耗尽、停新售与语音独立计量。不能只用模型余额或数据库计划值证明运行会停止。 |
| [C47](../08-tasks/backend/TASK-0233.md) | 60 → 075 | — | 只做会员申请分类与审批证据保全，整期权益处置单列 N25。使用过或规则不明的会员留待审核。 |
| [D48](../08-tasks/integration/TASK-0239.md) | 61 → 075 | [N28](supplements/TASK-0378.md)、[N29](supplements/TASK-0379.md) | 按新前置交接，保留原卡业务范围。 |
| [X0345](../08-tasks/extensions/X0345/TASK-0345.md) | 59 → 075 | [X0343](../08-tasks/extensions/X0343/TASK-0343.md)、[N31](supplements/TASK-0381.md) | 实际消费 N31 的任务级授权接口并做撤回负例。只在已核回读后切换出资方，不能依赖同批未完成的路由。 |
| [B48](../08-tasks/integration/TASK-0237.md) | 61 → 076 | [N31](supplements/TASK-0381.md) | 按 N31 和 X0345 的已确认版本分别复核允许与拒绝本金。 |
| [E47](../08-tasks/frontend/TASK-0235.md) | 60 → 076 | [N31](supplements/TASK-0381.md) | 用服务器授权读回确认本金选择与换档动作不会覆盖彼此。 |
| [A48](../08-tasks/integration/TASK-0236.md) | 61 → 077 | [N25](supplements/TASK-0375.md) | 覆盖正式手动会员付款和未使用的整期退款，缺 N25 的处置证据不能通过。 |
| [C48](../08-tasks/integration/TASK-0238.md) | 61 → 077 | [N26](supplements/TASK-0376.md)、[N30](supplements/TASK-0380.md)、[N25](supplements/TASK-0375.md) | 按新前置交接，保留原卡业务范围。 |
| [E48](../08-tasks/integration/TASK-0240.md) | 61 → 078 | [N26](supplements/TASK-0376.md)、[N30](supplements/TASK-0380.md)、[D48](../08-tasks/integration/TASK-0239.md)、[B48](../08-tasks/integration/TASK-0237.md)、[A48](../08-tasks/integration/TASK-0236.md)、[C48](../08-tasks/integration/TASK-0238.md) | 改到其余四张会员验收之后汇总，按端记录可开放内容。机时未经核价不得承诺。对 N24 之后的最终迁移清单复跑 N20。涉及商店的发布许可独立列项。 |
| [A49](../08-tasks/database/TASK-0241.md) | 62 → 079 | [N24](supplements/TASK-0374.md)、[E48](../08-tasks/integration/TASK-0240.md) | 按新前置交接，保留原卡业务范围。 |
| [B49](../08-tasks/backend/TASK-0242.md) | 62 → 079 | [E48](../08-tasks/integration/TASK-0240.md) | 按新前置交接，保留原卡业务范围。 |
| [C49](../08-tasks/backend/TASK-0243.md) | 62 → 079 | [E48](../08-tasks/integration/TASK-0240.md) | 按新前置交接，保留原卡业务范围。 |
| [E49](../08-tasks/backend/TASK-0245.md) | 62 → 079 | [N31](supplements/TASK-0381.md) | 按新前置交接，保留原卡业务范围。 |
| [D51](../08-tasks/backend/TASK-0254.md) | 64 → 081 | [E48](../08-tasks/integration/TASK-0240.md) | 按新前置交接，保留原卡业务范围。 |
| [E50](../08-tasks/frontend/TASK-0250.md) | 63 → 081 | [D50](../08-tasks/backend/TASK-0249.md) | 仅微信手机网页被选时生效。收到已核动作后才能完成 H5 和 JSAPI 两条回读。实际可售由 N34 与 X0350 检查。 |
| [A52](../08-tasks/database/TASK-0256.md) | 65 → 082 | [N25](supplements/TASK-0375.md) | 按新前置交接，保留原卡业务范围。 |
| [E51](../08-tasks/frontend/TASK-0255.md) | 64 → 082 | — | 只实现同意界面并交给已声明的动作，挂接须等 X0346 存在。E55 复验签约、停扣和原期末。 |
| [A54](../08-tasks/backend/TASK-0266.md) | 67 → 085 | [N31](supplements/TASK-0381.md) | 按新前置交接，保留原卡业务范围。 |
| [X0346](../08-tasks/extensions/X0346/TASK-0346.md) | 68 → 086 | — | 仅签约动作可先验证，必须等待 N35 证明实际通知及停扣。 |
| [X0349](../08-tasks/extensions/X0349/TASK-0349.md) | 68 → 087 | [X0346](../08-tasks/extensions/X0346/TASK-0346.md)。选中时 [N34](supplements/TASK-0384.md)、[X0347](../08-tasks/extensions/X0347/TASK-0347.md)、[X0348](../08-tasks/extensions/X0348/TASK-0348.md) | 只组装已批准的渠道。先接收对应协议查证与撤销实现，再注册真实宿主。旧单恢复与新扣款分权。注册时按选择复核实际接口，不提前读取平行工作目录。依赖已能登记意图的 X0346。签约回调和支付联调交 N35。 |
| [X0350](../08-tasks/extensions/X0350/TASK-0350.md) | 68 → 087 | [N34](supplements/TASK-0384.md) | 补选中网页渠道的真实动作来源及跨端回读，未选手机网页跳过本卡。商店能力不从网页推导。 |
| [A55](../08-tasks/integration/TASK-0271.md) | 69 → 088 | [N32](supplements/TASK-0382.md) | 以 N32 的真实获胜支付样本复验年期，保留原先数据库边界回归。禁止用测试价格对外售卖。 |
| [E55](../08-tasks/frontend/TASK-0275.md) | 69 → 088 | [X0349](../08-tasks/extensions/X0349/TASK-0349.md)。选中时 [N33](supplements/TASK-0383.md) | 除停扣按钮外，把原来 E51 的签约意图绑定真实 X0346，并验证签约未付不能增加期限。 |
| [A56](../08-tasks/integration/TASK-0276.md) | 70 → 089 | [N33](supplements/TASK-0383.md) | 年价、试算、完整账单、已付权益、到期和退款证据分别评估，未获批准独立关停。 |
| [B55](../08-tasks/integration/TASK-0272.md) | 69 → 089 | [N35](supplements/TASK-0385.md) | 按新前置交接，保留原卡业务范围。 |
| [C55](../08-tasks/integration/TASK-0273.md) | 69 → 089 | [N35](supplements/TASK-0385.md) | 按新前置交接，保留原卡业务范围。 |
| [D55](../08-tasks/integration/TASK-0274.md) | 69 → 089 | [N36](supplements/TASK-0386.md)、[N35](supplements/TASK-0385.md) | 按新前置交接，保留原卡业务范围。 |
| [D56](../08-tasks/integration/TASK-0279.md) | 70 → 090 | [N36](supplements/TASK-0386.md) | 对实际选中协议的最终迁移清单复跑 N20，停扣后原单仍须可查。 |

[返回二次审查](../16-task-audit.md) · [交给主控](../17-code-agent-prompts.md) · [回看原排期](schedule.md)
