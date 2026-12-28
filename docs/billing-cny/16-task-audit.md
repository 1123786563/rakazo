# 16 · 人民币计费任务二次审查

[建议派工表](plan/dispatch.md) · [可导入 CSV](plan/dispatch.csv) · [主控与子代理提示词](17-code-agent-prompts.md) · [原 350 张任务](08-tasks/index.md) · [第一次方案审查](15-plan-review.md)

**结论**　首批 [A01](08-tasks/backend/TASK-0001.md)、[B01](08-tasks/runtime/TASK-0002.md)、[C01](08-tasks/backend/TASK-0003.md)、[D01](08-tasks/backend/TASK-0004.md)、[E01](08-tasks/frontend/TASK-0005.md) 可在合格环境并行。建议在批量实施前采用修订排期。原表声明的依赖都早于消费者，但有的任务会读取同批才产出的函数，有的链路停留在组件、数据库或样本测试，缺少实际入口和最终验收人。

这次沿用[已确认的十二项决策](14-product-decisions.md)。调整仅涉及任务边界、先后顺序和证据要求。原任务书、结构化规格与原 CSV 均保留。补充卡优先核对现有实现，能证明已有覆盖就按复用交付。没有执行开发、迁移、真实支付、修改 Bifrost 或调度代理。

## 建议采用的排期

| 范围 | 执行批号 | 批数 | 原卡 | 补充 | 合计 | 卡内估时 | 按上限预留人时 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 按量 | 001–061 | 61 | 255 | 23 | 278 | 514 小时 | 556 |
| M2 手动会员 | 062–078 | 17 | 50 | 9 | 59 | 110 小时 25 分 | 118 |
| M3 全选 | 079–090 | 12 | 45 | 5 | 50 | 91 小时 35 分 | 100 |
| M1 + M2 | 001–078 | 78 | 305 | 32 | 337 | 624 小时 25 分 | 674 |
| 全部 | 001–090 | 90 | 350 | 37 | 387 | 716 小时 | 774 |

- 建议授权开发时先选 M1 和 M2，共 337 张、78 批。M1 按量收口后才进入 M2，M3 七项默认关闭。首轮五个人各领一张，均为 105 分钟。**两小时是单卡预算上限**，整项改造另需复核、整合、环境与外部验收。
- [原卡修订](plan/dispatch.md#原卡修订)列出 119 张发生前置、说明或写入范围变化的原卡。其中 78 张增加前置，84 张附执行说明，两者有重叠。只有 [C36](08-tasks/backend/TASK-0178.md) 扩大原卡的写入范围。其他卡的执行批次和后继也可能变化。
- [37 张补充卡](plan/dispatch.md#补充任务)共增加 68 小时 55 分钟的卡内估时。其中 M1 增加 23 张，M2 增加 9 张，M3 按选项最多增加 5 张。每张都有 13 节、合成输入、预期、反例、命令和接手顺序。工时为估计，未经初级开发者计时实测。
- 全文任务用短编号，如 [D03](08-tasks/integration/TASK-0014.md) 指 SDK 复核。涉及产品决定时写“决策 D03”。原排期与执行批号分开，以下括号内三位数字为**建议执行批次**。

## 高优先级的依赖和顺序问题

| 证据与判定 | 风险 | 调整与验收 |
| --- | --- | --- |
| **确定的同批引用**　[X0325 第 53 行](08-tasks/extensions/X0325/TASK-0325.md#L53) 要从公共出口接入 [X0321](08-tasks/extensions/X0321/TASK-0321.md) 的受限冲正，两卡同在原第 40 批 | 单独检出做 X0325 时尚无被导出符号，容易临时补第二份实现，或绕过可见性检查 | [X0321](08-tasks/extensions/X0321/TASK-0321.md)（046） → [X0325](08-tasks/extensions/X0325/TASK-0325.md)（047）。冲正写入与历史读取分别测试，DB 公共出口的调用方必须能通过检查 |
| **确认动作缺已交付接口**　[X0343 第 54 行](08-tasks/extensions/X0343/TASK-0343.md#L54) 同时挂试用、续购、换档及本金授权，[X0345 第 52 行](08-tasks/extensions/X0345/TASK-0345.md#L52) 要使用已确认的接口，同在原第 59 批 | 仅数据库能保存授权时，前端可能把点击、静态模拟或同一订单当成同意 | [X0343](08-tasks/extensions/X0343/TASK-0343.md)（071） → [N31](plan/supplements/TASK-0381.md)（074） → [X0345](08-tasks/extensions/X0345/TASK-0345.md)（075）。补充卡接手本金授权及其行为测试，验证不同任务、重放、撤回与晚到结果。不要在 X0343 重复开发 |
| **跨阶段读未来表**　[X0323 第 51 行](08-tasks/extensions/X0323/TASK-0323.md#L51) 在 M1 清点代扣义务。会员表 [A41](08-tasks/database/TASK-0201.md) 和协议表 [A49](08-tasks/database/TASK-0241.md) 属于后两阶段 | 提前引用会破坏 M1 独立构建，略过后续补验会漏掉有资金义务的注销 | M1 只验当前事实，M2 加 [N26](plan/supplements/TASK-0376.md)，选中代扣才加 [N36](plan/supplements/TASK-0386.md)。[管理员删除入口](../../apps/api/src/cli/admin/account-delete.ts#L67)和正常注销都要验证 |
| **退款外发顺序**　原第 35 批并排放置 [X0316](08-tasks/extensions/X0316/TASK-0316.md)、[X0318](08-tasks/extensions/X0318/TASK-0318.md)、[X0319](08-tasks/extensions/X0319/TASK-0319.md)、[X0320](08-tasks/extensions/X0320/TASK-0320.md) | 审批逻辑若接通实际退款，可能尚未核原收款、渠道资格和之前提交的退款号 | 先收齐来源及两渠道的规则，再由 [X0318](08-tasks/extensions/X0318/TASK-0318.md)（040） → [C29](08-tasks/recovery/TASK-0143.md)（042） 连接。[C26](08-tasks/backend/TASK-0128.md) 早期只用隔离的批准样本。资格不明先核查，同号查证前禁止再发 |
| **停售演练前提不足**　原第 49 批既有商品管理 [X0333](08-tasks/extensions/X0333/TASK-0333.md)，也有停售演练 [X0334](08-tasks/extensions/X0334/TASK-0334.md) | 仅测试构造的可售状态会跳过真正发布、切换和旧单接管 | [C38](08-tasks/backend/TASK-0188.md)（056） → [X0333](08-tasks/extensions/X0333/TASK-0333.md)（057） → [X0334](08-tasks/extensions/X0334/TASK-0334.md)（058） 按此先后到达演练，后者同时等待两项和 [N21](plan/supplements/TASK-0371.md)、[N22](plan/supplements/TASK-0372.md)。验证停新购后仍能查旧单、退款、告警 |
| **装配早于真实接口**　原第 68 批的 [X0349](08-tasks/extensions/X0349/TASK-0349.md) 需要支持实际查证和解约，而 [X0346](08-tasks/extensions/X0346/TASK-0346.md)、[X0347](08-tasks/extensions/X0347/TASK-0347.md)、[X0348](08-tasks/extensions/X0348/TASK-0348.md) 也在同批 | 离线处理器可以先测。宣称已连通实际渠道还缺注册和原协议事件的证据 | 等签约入口及选中渠道的查证、撤销能力后，依次 [X0349](08-tasks/extensions/X0349/TASK-0349.md)（087） → [N35](plan/supplements/TASK-0385.md)（088）。未选的一方不构成前置 |
| **阶段交接靠人工约定**　原阶段收尾卡同批。仅看前置时 [X0340](08-tasks/extensions/X0340/TASK-0340.md) 在 M1 就可能被选中 | 只看“前置全部通过”的调度器会提前执行或提前汇总 | [A40](08-tasks/integration/TASK-0196.md)、[B40](08-tasks/integration/TASK-0197.md)、[C40](08-tasks/integration/TASK-0198.md)、[D40](08-tasks/integration/TASK-0199.md) 先交 [E40](08-tasks/integration/TASK-0200.md)，M2 的首批及移动成员卡再启动。[A48](08-tasks/integration/TASK-0236.md)、[B48](08-tasks/integration/TASK-0237.md)、[C48](08-tasks/integration/TASK-0238.md)、[D48](08-tasks/integration/TASK-0239.md) 先交 [E48](08-tasks/integration/TASK-0240.md)，M3 只允许已选分支 |

**应保留的并行。** [C19](08-tasks/backend/TASK-0093.md) 明确可以用测试渠道，和 [D19](08-tasks/backend/TASK-0094.md) 同批可行，实际工厂另由 [N23](plan/supplements/TASK-0373.md) 验。[E24](08-tasks/frontend/TASK-0120.md)、[E26](08-tasks/frontend/TASK-0130.md) 可先验证服务端投影样本和提交函数，[C28](08-tasks/backend/TASK-0138.md)、[E38](08-tasks/frontend/TASK-0190.md)、[E39](08-tasks/integration/TASK-0195.md) 再验真实授权。[C08](08-tasks/database/TASK-0038.md)、[C31](08-tasks/backend/TASK-0153.md) 可先用隔离的已发布商品样本，不能倒接后置 [X0328](08-tasks/extensions/X0328/TASK-0328.md)、[X0333](08-tasks/extensions/X0333/TASK-0333.md) 造成环。[E13](08-tasks/frontend/TASK-0065.md) 用离线信号验证乱序，真实订阅和发送由 [N14](plan/supplements/TASK-0364.md)、[N15](plan/supplements/TASK-0365.md)、[E35](08-tasks/frontend/TASK-0175.md) 补齐。手机网页需要真实动作时再按 [D50](08-tasks/backend/TASK-0249.md)（080） → [E50](08-tasks/frontend/TASK-0250.md)（081） 验收。

## M1 必须补上的责任

### 资金、商户与运营

| 缺口 | 责任与最低证明 |
| --- | --- |
| **可信的审批主体**　[AdminContext](../../apps/api/src/cli/admin/admin-command.ts#L5) 与[命令调用](../../apps/api/src/cli/admin.ts#L46)提供运行环境与数据库，不能单凭传入的名字证明哪位审批人同意了退款、冲正或发布 | [N01](plan/supplements/TASK-0351.md) 明确服务主体、授权来源与可追溯审批。撤权后在实际操作前再核。缺个人审批证据时拒绝需要个人批准的动作，不能增加一个自报姓名参数绕过去 |
| **退款与模型预占共享同一批本金**　[X0301](08-tasks/extensions/X0301/TASK-0301.md)、[C25](08-tasks/database/TASK-0123.md)、[X0326](08-tasks/extensions/X0326/TASK-0326.md) 能描述退款冻结或事后余额，仍需明确真实预占选择批次时排除退款预留 | [N04](plan/supplements/TASK-0354.md) 两连接分别先拿锁。余额 ¥10，并发申请退款 ¥7 和模型预占 ¥6，只能一项成功。反转先后仍守恒。不得重复减去已记账的模型冻结，其他合格来源仍可用 |
| **跨日且两家都已实收**　同一购买意图可能有两个实际渠道流水，日额度、关单与回调顺序会交叉 | [N18](plan/supplements/TASK-0368.md)、[D35](08-tasks/integration/TASK-0174.md) 用已完成首充的组织，上海新日先入两笔各 ¥200，再让前一天 ¥100 的两个尝试都成功。可履约时仅入一次本金，共 ¥500，第二笔独立留证处理。另验当日已满、旧关单晚到及退款不回补 |
| **工厂注册与真实 API 装配**　[当前渠道工厂](../../packages/adapters/src/providers/billing/configured.ts#L11)和[应用装配](../../apps/api/src/app.ts#L362)是不同入口。两份单测通过仍可漏注册 | [N23](plan/supplements/TASK-0373.md) 验未配置、单渠道、双渠道、无 Stripe 与停售后查旧单。从实际注册路径去掉一个渠道，断言应失败。[D03](08-tasks/integration/TASK-0014.md) 只盘点参考 SDK 与目标库，未核到依赖时对应卡阻塞 |
| **谁批准采购基准，谁处理差异**　[A37](08-tasks/recovery/TASK-0181.md)、[D38](08-tasks/runtime/TASK-0189.md) 的比较和调度需要已批准的来源。[D27](08-tasks/recovery/TASK-0134.md) 保存异常也不代表告警送达 | [N19](plan/supplements/TASK-0369.md)、[N21](plan/supplements/TASK-0371.md)、[N22](plan/supplements/TASK-0372.md) 分别复核批准基准、已有告警出口和受限停开入口。100 到 105 触发复核，禁止自动改价。去掉接收器应看到告警验证失败。同版本并发切换只允许一份结果 |
| **终版升级证据**　[X0289](08-tasks/extensions/X0289/TASK-0289.md) 位于原第 7 批，之后还有迁移。[常用测试入口](../../packages/testkit/src/cli/harness.ts#L135)会执行迁移，仅插旧格式数据不等于从前版升级 | [N20](plan/supplements/TASK-0370.md)、[A40](08-tasks/integration/TASK-0196.md) 在最终清单上分别从前版库追加和空库全建，使用真实角色回读，保留旧应用读写证据。M2 和入选 M3 涉及新迁移时重新跑该矩阵 |

### Bifrost 与实际任务执行

| 缺口 | 责任与最低证明 |
| --- | --- |
| **绑定轮换缺少真实入口**　[B12](08-tasks/runtime/TASK-0057.md)、[X0297](08-tasks/extensions/X0297/TASK-0297.md) 有绑定与查询，[模型选择入口](../../apps/api/src/routes/models.ts#L307)还要证明跨组织与撤权约束 | [N02](plan/supplements/TASK-0352.md) 从共享连接管理入口验证管理员轮换，过期代次和外组织拒绝。仅保存非密引用，旧绑定仅用于原单核查。Bifrost 继续独占平台模型目录和人民币销售价 |
| **估算无法证明预占上界**　[输入估算](../../packages/adapters/src/runtime/pi/usage/pi-usage.ts#L527)可能缺少工具、缓存或协议限制。[B20](08-tasks/runtime/TASK-0097.md) 的公式需要可信输入 | [N03](plan/supplements/TASK-0353.md)、[B24](08-tasks/runtime/TASK-0117.md) 只先核首个批准文本协议。服务端可证明的输入上限 1,000 和最大输出 500，按[合成价格](04-model-pricing.md)预占 70,200 微元。只有估算、缺上界或无法限制输出时禁止该受管请求 |
| **业务步骤、请求和网关执行混用**　[随机调用号](../../packages/adapters/src/runtime/pi/usage/pi-usage.ts#L440)无法独立承担跨进程步骤身份。[A31](08-tasks/database/TASK-0151.md) 的表晚于 [X0317](08-tasks/extensions/X0317/TASK-0317.md) 的接线 | [A11](08-tasks/database/TASK-0051.md)、[N06](plan/supplements/TASK-0356.md) 先固化根、步骤和派发引用。恢复原步骤只查原派发，新步骤仍共享根上限。[A31](08-tasks/database/TASK-0151.md)、[B31](08-tasks/runtime/TASK-0152.md)、[N07](plan/supplements/TASK-0357.md)、[B32](08-tasks/runtime/TASK-0157.md) 再接执行关系，外组织同号不串账。采购可多笔，用户只为一次有效交付结算 |
| **期限处理器缺少注册链**　[X0327 第 43 行](08-tasks/extensions/X0327/TASK-0327.md#L43) 的文件清单没有[任务名定义](../../packages/adapter-kit/src/background-jobs.ts#L222)和[任务解析表](../../packages/adapter-kit/src/background-jobs.ts#L483)。[实际分派表](../../packages/adapters/src/runs/wakeups/wakeup.ts#L538)也须能找到处理器 | [N05](plan/supplements/TASK-0355.md)、[X0327](08-tasks/extensions/X0327/TASK-0327.md) 优先复用任务类型。通过原业务动作产生接管记录，首次待核起 15 分钟转人工、24 小时仍无证据释放一次。移除注册应失败。支付、退款仍由获准 API 宿主处理，不能套用模型时钟 |
| **提额和继续是两个动作**　[C22](08-tasks/backend/TASK-0108.md) 明确不派发，[E27](08-tasks/frontend/TASK-0135.md) 只持有组件。实际[恢复检查点](../../packages/adapters/src/runs/turn/run-model-turn.ts#L448)和会话入口缺少交接 | [N08](plan/supplements/TASK-0358.md)、[N09](plan/supplements/TASK-0359.md)、[N10](plan/supplements/TASK-0360.md) 分别负责保存暂停、经当前授权继续、在原对话操作。上限 5,000,000，已扣 2,800,000，已占 1,500,000，再申请 700,001 必须暂停。提额不自动发送，显式继续重放最多唤醒一次 |
| **定时任务没有独立授权闭环**　[真实唤醒](../../packages/adapters/src/runs/assembly/run-routines.ts#L160)、[重试](../../packages/adapters/src/runs/assembly/run-routines.ts#L464)与[注册入口](../../packages/adapters/src/runs/wakeups/background-job-handlers.ts#L388)需要一致的触发身份 | [N11](plan/supplements/TASK-0361.md)、[N12](plan/supplements/TASK-0362.md)、[N13](plan/supplements/TASK-0363.md) 验编辑、保存、真实触发与重试。每次 ¥2 的同一触发重试沿用原预算，新一周期才产生新预算。无明确授权时不能套用普通聊天的默认 ¥5 |

### 订阅信号和遗留美元入口

| 缺口 | 责任与最低证明 |
| --- | --- |
| **信号的权限与发出时点**　[订阅路由](../../apps/api/src/routes/account.ts#L534)按当前身份过滤，[现有变更发布](../../packages/db/src/spaces/space-changes.ts#L31)按空间处理。新增类型或付款通知不能覆盖组织钱包与成员隐私 | [N14](plan/supplements/TASK-0364.md)、[N15](plan/supplements/TASK-0365.md) 验两个有权空间、其他组织和中途撤权。付款、退款、模型释放、预算暂停和继续只在事务提交后触发无内容信号。回滚无通知，重连按授权读一次，前端不轮询 |
| **新用户会在进入账单页前接触旧美元路径**　[引导购买](../../apps/web/src/pages/onboarding/use-onboarding-model.ts#L309)、[余额判断](../../apps/web/src/pages/onboarding/use-onboarding-model.ts#L318)和[启动资格回退](../../apps/api/src/routes/shared.ts#L166)仍需核查 | [C36](08-tasks/backend/TASK-0178.md)、[N17](plan/supplements/TASK-0367.md) 在 M1 就验证有人民币本金、无会员的合法使用。旧接口不得将人民币金额塞入美元字段。[X0337](08-tasks/extensions/X0337/TASK-0337.md) 在 M2 再补会员资格，不用提前依赖会员表 |
| **手机账单页之外仍有旧展示**　[移动账户摘要](../../apps/mobile/app/%28settings%29/account.tsx#L200)与[原生付费墙](../../apps/mobile/app/paywall.tsx#L342)直接读取旧值 | [N16](plan/supplements/TASK-0366.md)、[E39](08-tasks/integration/TASK-0195.md) 验人民币显示、无权限、不可购买和换组织。Web 测试不能替代原生行为。M1 未开放的入口可安全只读，不能绕过分发限制。[X0340](08-tasks/extensions/X0340/TASK-0340.md) 保持在 M2，M1 预算仍由服务端强制 |

## M2 与可选能力的遗漏

| 范围 | 缺口和建议 |
| --- | --- |
| 活动赠额 | [现有 AccessGrant](../../packages/db/prisma/schema.prisma#L889) 的邀请码和邮箱不能单独证明有活动总额、时效、同一受益人的跨组织次数限制。[N24](plan/supplements/TASK-0374.md) 在 [B45](08-tasks/database/TASK-0222.md)、[B46](08-tasks/backend/TASK-0227.md) 前先核查存储。复用已有锁与约束，缺失时给出兼容增量。没有批准的活动保持关闭 |
| 月卡退款和注销 | [C47](08-tasks/backend/TASK-0233.md) 只分类送审。[N25](plan/supplements/TASK-0375.md) 在合成的已批准、整期未用场景核对原合同、已发额度、补发任务及重复通知。使用过、部分退或规则不明均交人工。[N26](plan/supplements/TASK-0376.md) 验证普通和管理员删除都不丢未来已付期与待处理资金。没有新增退款权利 |
| 云电脑运行时长 | [现有适配层](../../packages/adapters/src/computers/sandbox/sandbox-allowance.ts#L43)按成本汇总，[持续运行入口](../../packages/adapters/src/computers/computer-idle.ts#L377)还要控制下一段可用时长。[N27](plan/supplements/TASK-0377.md)、[N37](plan/supplements/TASK-0387.md)、[N28](plan/supplements/TASK-0378.md) 分开验证标准秒、并发授权和启停。60 标准秒可给 Large 最多 30 实际秒，两台合计仍受限。若合同只剩 20 秒，单台截止也不能越过合同。不能证明提前控制时，保持相应资源关闭 |
| 语音、会议媒体 | [缺语音计划时返回 null](../../packages/db/src/speech/costs.ts#L38)，[媒体路径依赖计费标志](../../apps/api/src/meetings/media/app-meeting-media.ts#L30)。先在 [C35](08-tasks/backend/TASK-0173.md) 用无独立权益做拒绝样本，再由 [N29](plan/supplements/TASK-0379.md)、[X0344](08-tasks/extensions/X0344/TASK-0344.md)、[D47](08-tasks/integration/TASK-0234.md) 验证实际资源准入。禁止用模型本金或 Pro 额度替付 |
| API Key 资格 | [创建入口仍查旧计费账户](../../apps/api/src/bot-access/api-key-routes.ts#L98)。[N30](plan/supplements/TASK-0380.md) 按现有已批准规则回归会员、仅充值、试用、到期和访客。不能用余额自动扩权，若未批准等价关系，单列阻塞并保留原限制 |
| 独立年付 | [C49](08-tasks/backend/TASK-0243.md)、[A52](08-tasks/database/TASK-0256.md)、[A55](08-tasks/integration/TASK-0271.md)、[A56](08-tasks/integration/TASK-0276.md) 覆盖规则、分月和证据，未明确获批商品到实际付款、页面如何闭环。[N32](plan/supplements/TASK-0382.md)、[N33](plan/supplements/TASK-0383.md) 仅在选中年付时验证，一笔实收最多一份年度合同，按月发放，无年价就不展示。不得用月价简单相乘推导正式售价 |
| 手机网页和商店 | [N34](plan/supplements/TASK-0384.md)、[X0350](08-tasks/extensions/X0350/TASK-0350.md) 将已选微信 H5、JSAPI 或支付宝 WAP 接到真实订单并回读。只开 WAP 不应加载微信实现。[E53](08-tasks/backend/TASK-0265.md)、[E54](08-tasks/backend/TASK-0270.md)、[E56](08-tasks/integration/TASK-0280.md) 沿用[原选做范围](plan/06-optional.md)，仅覆盖既有来源映射和分发复核。新增原生收银台和送审没有计入本次工时 |
| 代扣 | [N35](plan/supplements/TASK-0385.md) 验实际挂载的协议、解约和付款通知，签约不延长已付期。[N36](plan/supplements/TASK-0386.md) 验真实注销时停止新扣款，并独立接管未知原单。只选择一个渠道时另一渠道不得是编译、部署或验收的硬前置 |

## 哪些工作仍可能超过两小时

| 组合 | 建议的最小交付 | 无法收口时的处置 |
| --- | --- | --- |
| [A11](08-tasks/database/TASK-0051.md)、[A13](08-tasks/database/TASK-0061.md)、[N24](plan/supplements/TASK-0374.md) 数据结构 | 先从现有记录中找可复用的存储、唯一性和锁。单次验一个新增的不变量，保留前一版读写 | 需要额外授权表、迁移或多套历史重建时，先分出兼容存储卡，再排调用者和终版升级。禁止修改历史迁移 |
| [N01](plan/supplements/TASK-0351.md)、[N03](plan/supplements/TASK-0353.md)、[N37](plan/supplements/TASK-0387.md) 外部或底层保证 | 验一个已有身份源、一种文本协议、一个共享机时资源。先证明不满足条件时确实拒绝 | 若缺个人审批体系、可证明上界或并发限制，交可复现阻塞证据。有保护性拒绝仍不等同该能力已开通 |
| [N09](plan/supplements/TASK-0359.md)、[N11](plan/supplements/TASK-0361.md)、[N15](plan/supplements/TASK-0365.md)、[N25](plan/supplements/TASK-0375.md) 多层事务 | 各自只接一条已有业务意图。复用已交接的状态、授权、存储和任务宿主，禁止重新设计整套机制 | 若需改未列入范围的共享导出或新建通用恢复设施，先拆上游接口与消费卡，重验写入顺序 |
| [X0343](08-tasks/extensions/X0343/TASK-0343.md)、[N16](plan/supplements/TASK-0366.md)、[N17](plan/supplements/TASK-0367.md)、[E39](08-tasks/integration/TASK-0195.md) 多入口和联调 | 只在原页面挂已有能力，客户端消费服务端投影。汇总卡复跑已有证据，不重写整套测试 | 缺原生测试夹具、必须新建页面或需要补协议时，单列缺口。不能为赶进度把截图或回跳当授权证明 |
| [N18](plan/supplements/TASK-0368.md)、[N20](plan/supplements/TASK-0370.md)、[C39](08-tasks/integration/TASK-0193.md)、[D39](08-tasks/integration/TASK-0194.md) 实库与恢复 | 复用隔离模板、双连接屏障、批准的离线向量和上游已经建好的入口 | 测试环境或升级起点缺失时，先处理准备工作。进程型测试先核 `vitest.processes.json` 触及范围，网页和桌面端到端用例留给 CI |

**执行约束**　每卡到第 85 分钟检查是否能交出可验证行为。若需要继续拆分，保留原号和未交付项，先在运行记录中写清新边界、写者、前置、后继、测试和上限，经主控重排再发。不要把未完成的原卡标为通过。只读复核可以完成材料清点，同时保留“未放行”。

## 可重做的静态检查

基线为 `3cf3891156`，原始 [tasks.csv](plan/tasks.csv) 的 SHA-256 为 `28c14dd3111f052e57eea6124a036bc1a34c1aa1edd4a44a1d3fdbe61e30e140`。复核原 CSV、350 份任务书、70 份扩展规格、[联合验收](plan/acceptance.md)、12 项产品决策与有风险的业务入口。原卡的 350 个定位均可在本基线找到声明的符号，分布于 91 个文件。源文件行号用于本版定位，换版本后须重查。

| 检查 | 原表 | 复审建议表 |
| --- | --- | --- |
| 独立任务 / 排期批数 | 350 / 70 | 387 / 90 |
| 直接前置 / 条件前置 | 1,101 / 21 | 1,370 / 30 |
| 声明的写入路径 / 多张卡共享路径 | 364 / 139 | 422 / 152 |
| 同批重复写入、同人重复执行、结构环 | 均为 0 | 均为 0 |
| 最早可领取 | A01、B01、C01、D01、E01 | 同左 |
| 七项开关组合 | 128 种 | 128 种 |
| 阶段汇总覆盖 | 依赖原排期的人工汇总步骤 | E40 的前置闭包含其余 277 张 M1，E48 的前置闭包含此前 336 张 M1 与 M2 |

1. 先按 `卡号` 与 `组内编号` 映射原任务，核文件标题、符号、预算和扩展规格。复核任务的阅读对象排除在写入清单之外，主文件与所有测试均计入写入冲突。
2. 对七项开关取全部布尔组合，展开[共享范围](plan/dispatch.md#选项展开)。在所选节点内，用“直接前置并上被选中的条件前置”建图，核所有后继反向一致，逐条检查前置存在且批号更早。
3. 每批验证执行者唯一、与本人复核分离、最多五张、写入集合互斥。逐文件检查相邻入选写者有先后约束。另核每阶段的汇总覆盖、任务书摘要、合成 JSON、文档链接及单卡五段时间。重新排期须对同样的选项重做检查。
4. 最后按真实调用路径核对“谁先产出、谁消费、谁能证明接通”。静态检查只覆盖声明和可读范围，无法证明不存在未声明的动态依赖、迁移运行冲突、测试隔离问题或线上竞态。

**尚未验证**　本轮未安装依赖、运行产品测试、读取真实商户或迁移业务库。当前默认 Node 为 26.13.1，低于[项目要求](../../package.json#L7)，已发现另有 26.15.1 可供选择。当前终端未找到 `pnpm`，工作区也缺少本地 Vitest 入口。未来启动时按目标检出重新核对 Node、pnpm 12.18.0、依赖、隔离 PostgreSQL 和测试角色。环境缺失时不把命令文本当作测试结果。

**发布边界**　Bifrost v2.4.0 保持[预研参考版本](experiments/gateway.md)。正式目标镜像、实际协议、采购成本、商户产品、密钥管理、真实收退款、跨端分发和资源时长仍需各自证明。隔离测试通过不授权上线。资金、授权、迁移和签名相关结论由有权限的人员复核，代理审查只提供技术证据。

[按批领取](plan/dispatch.md#按批领取) · [修订派工 CSV](plan/dispatch.csv) · [复制交接提示词](17-code-agent-prompts.md)
