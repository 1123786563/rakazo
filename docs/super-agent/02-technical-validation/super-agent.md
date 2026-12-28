# PoC-08　单一委托、两个子运行、一份可核验的报告

**工程结论**　[首版验证](../07-experiments/pi-first/README.md)由 Pi 提出覆盖范围，Rakazo 分配真实子运行，沿用工作区和审批。早期对照使用 Mastra 提案。首批五次及汇合中断两次均提议一组，符合原提示的两个读者上限。服务端按独立预算分成两组。[三种指令补验](../07-experiments/handoff/partition/README.md)进一步支持模型只选资料，由后端核验和分配。第一条链路要靠代码检查授权、互斥、依赖、证据和合并次数。当前实验足以支持小组集成，尚不足以放行大规模功能扩展。

## 实验协议

用户要求比较甲、乙、丙三份更新、日期与相邻天数，交付带来源的表和总结，确认后为合成客户加备注。[原句与模型指令](../07-experiments/handoff/team.prompt.ts)和[资料](../07-experiments/assistant/sources.json)固定。材料的第二个间隔特意选择 8 天，能识别[在 Mira 观察到的日期错误](../01-research/mira/verdict.json)。

候选方案为单次顺序汇总、全权模型分发、有限并行与确定性核验。前两项的对照见[委派试验](../07-experiments/EXP-04.md)，此处核验第三项能否利用产品接口完成跨端交付。实际依赖包括 Node 26.15.1、PostgreSQL、Rakazo Pi、Mastra Core 1.91.0、MLX 0.32.5、mlx-lm 0.32.2 和[固定权重](../07-experiments/product/weights.json)。客户端版本及审批轨迹见 [PoC-07](cross-platform.md)。

```sh
# 复核五轮，再独立启动一次注入局部故障的完整试验
p=docs/super-agent/07-experiments
node "$p/handoff/audit.mjs"
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --fault
```

[环境、移动入口及拒绝分支](../07-experiments/handoff/README.md)。第一次需要在忽略目录中安装锁定的依赖和测试权重。试验不向外部客户发送任何内容。

## 补验报告本身

2026-12-28 在 `fbee9157f7` 上复用了[甲乙丙原文](../07-experiments/assistant/sources.json)。这次要求逐行标明影响和缺失信息。可以从原文确认涉及环节，但不能据此编造量化收益。下载件中的文件名去掉 `.json` 后对应输入的 `source`。旧版四列表及其下载摘要继续供下文历史记录复核。

| 同一委托的变化                                                                               | 独立判据                                       | 下载样本                                                                             |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| 三份都比较，确认后才写备注                                                                   | A、B、C 依次相隔 7、8 天，三份量化影响都未提供 | [七列报告](../07-experiments/assistant/fixtures/update-comparison/all.md.txt)        |
| 只比较甲和丙                                                                                 | 去掉乙及其引用，重新计算 15 天，旧批准不再适用 | [改范围报告](../07-experiments/assistant/fixtures/update-comparison/two.md.txt)      |
| [改写并打乱跨年日期](../07-experiments/assistant/fixtures/update-comparison/cross-year.json) | 从 K8、V3、Q6 重排为 V3、Q6、K8，相隔 12、7 天 | [跨年报告](../07-experiments/assistant/fixtures/update-comparison/cross-year.md.txt) |

[文件检查](../07-experiments/assistant/check-reports.mjs)从原文重算日期，检查错引、错误环节、虚构影响、额外断言、旧范围和间隔。七列仅约束这组导出样本。审批、换人和恢复各看[独立轨迹](../07-experiments/authority/README.md)，不能从文件正确推断已经授权。

**模型对照。** 使用 Pi 1.11.0、本机 Qwen3-4B-Instruct-2507-4bit、温度 0，交替执行两种方式。短问、三家、两家未指明、明确甲丙、乱序跨年五种输入，各重复五次，每次调用一次模型。前四种输入两组都通过。跨年题中，模型直出五次均沿输入顺序给出 18、1 天。模型只选来源、服务端验范围并计算的五次均通过。两组遇到歧义都只请求补充公司名单。没有计费回执。样本现已公开，后续评估要另留新题。五次确定性重复只能说明这一失败可重复。

**跨端补验。** [脱敏原生记录](../07-experiments/handoff/evidence/ios-native.json)中，Electron 退出时用户 Run 仍在执行。两个子运行交叠 8,681 ms，只有丙多读一次。iOS 模拟器中的 SwiftUI 探针确认一次，Web 与手机读取同一份 461 字节报告。8 次模型调用与 13 个脚本回合分开统计。用[离线反例](../07-experiments/handoff/challenge.mjs)检查，不能由此签收 Expo、实体设备或真实客户系统。

## 真实执行与判据

1. [产品入口](../07-experiments/handoff/boot.mjs)注册独立登录会话、建立模型连接并上传合成材料。双提交必须得到同一 Run。
2. [规划与读取](../07-experiments/handoff/planner.mjs)调用模型，收到一组 A、B、C 后按预算分成 A 与 C、B 两个集合。每组只见授权范围。实际 Pi 同回合两次调用 run_subagent。必须有两个独立 helper Run，都需调用 read_file，时间区间必须交叠。
3. [协议桥](../07-experiments/handoff/start.mjs)传送每个读者独立选择及抽取的字段。C 首读临时失败时只补该片。全部成功读必须恰好覆盖三个来源。不可把拒绝授权、未知写入结果当作可重试的读失败。
4. 第一份 helper_result 到达时尚无文件。第二份返回且两子运行均已结束后，按原文复核字段，规范日期后求差，write_file 和 attach_file 请求各一次。统一回复附一份[原始报告](../07-experiments/handoff/evidence/report.md.txt)。备注单独审批，拒绝不抹掉已交付的文件。
5. 审批前不得有备注。恢复后工具事件可能再次出现，同一业务动作只能在演练接收端生效一次。其他用户即使带正确缓存标识也不能拿到文件。任一判据不满足则失败。

## 实际结果

每一项时间均为毫秒。首响取用户 Run 的 response 相对试验起点，含启动开销。总时长含审批和取件，跨轮负载不同。模型用量取 MLX 实际计数，协议桥的额外轮次不计入模型 Token。

| 原始样本                                                      | 决定 |  首响 | 子运行交叠 | 等审批 | 总时长 | 读取成功 / 尝试 | 输入 + 输出 | 生效 |
| ------------------------------------------------------------- | ---- | ----: | ---------: | -----: | -----: | --------------: | ----------: | ---: |
| [首次修复后](../07-experiments/handoff/evidence/pilot.json)   | 允许 |  3986 |       6661 |   7830 |  24088 |             3/4 |   684 + 141 |    1 |
| [无故障](../07-experiments/handoff/evidence/deny.json)        | 拒绝 |  8706 |      15854 |  21243 |  64108 |             3/3 |   606 + 129 |    0 |
| [模拟器网页](../07-experiments/handoff/evidence/ios.json)     | 允许 |  9295 |      11748 | 112506 | 160343 |             3/4 |   684 + 141 |    1 |
| [复跑一](../07-experiments/handoff/evidence/repeat.json)      | 允许 | 11970 |      15078 |  28835 |  73472 |             3/4 |   684 + 141 |    1 |
| [复跑二](../07-experiments/handoff/evidence/deny-repeat.json) | 拒绝 | 10801 |       7920 |  37273 |  78884 |             3/4 |   684 + 141 |    0 |

[第一次故障](../07-experiments/handoff/evidence/initial-failure.txt)为协议桥把 TEMPORARY_READ_UNAVAILABLE 解析成 JSON，一个 helper 和相应回调失败。保留[模型输出](../07-experiments/handoff/evidence/initial-mlx.jsonl)。改为先识别这一个暂时性读取错误，再限次补读。上述五轮均为修复后的固定任务。独立[复查器](../07-experiments/handoff/audit.mjs)复算原始表格、7 天和 8 天、395 字节及 SHA-256。八项破坏后的记录全部被拒绝。不能由此估计任意目标成功率。

## 技术边界与放行条件

当前固定了文件清单、扇出预算、角色、回复阶段和备注，模型协议桥中的聚合集合驻留内存，CRM 是接收替身。代理只对试验角色提供本机入口。模型自由发现材料另见[范围试验](../07-experiments/product/discovery.md)，进程恢复另见[真实数据库与 Graphile 试验](../07-experiments/live/README.md)。三项结果分别成立。

十人同时扩展前，负责人要看到同一份候选构建在两个独立设备上使用常规登录，两个子执行并行，销毁任一无状态前端后继续，第二端取得同一文件。还要在收齐第一份结果后重启执行进程，确认第二份能按持久化记录合并，批准与拒绝各一轮。只有归档复查通过不能解除这道限制。

## 后续故障对照

针对默认集合不能跨进程恢复的问题，增加了[独立 PostgreSQL 汇总器](../07-experiments/handoff/collector.mjs)。在首份结果提交后终止汇总子进程，在第二份结果处发起两进程竞争。两轮均有一份 395 字节报告。允许分支耗时 17.213 秒，拒绝分支 26.329 秒，均含移动组件确认等待。并发回传只有一次获得汇合权，旧版本、同键异内容与重放三类输入均未推进。另有[六组反例](../07-experiments/handoff/evidence/restart.json)及[计时与交付](../07-experiments/handoff/evidence/restart-journey.json)。

这两轮没有终止整个 API。最后一步必须保证汇合权和待写入意图同一事务提交。若新进程只得到 joined 而找不到附件收据，应先按原效果号核对文件服务，禁止直接另写一份。

## 在审批停点重建 API

[四轮新库实跑](../07-experiments/handoff/api-restart.md)在收到待审批后终止整个隔离 API 进程。用同一用户的另一登录会话读回原审批、五个 Run 和报告。两轮批准各写一笔，两轮拒绝均为零笔。等待期间无模型请求，恢复后没有重读资料。新尝试只在答复后产生。数据库、受控协议端点和物理机未重启。
