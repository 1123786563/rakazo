# 里程碑与逐步签收

各里程碑按独立可操作流程判定，允许交叠和不同顺序交付。工作日从正式交接后起算，按本组最晚任务或观察窗口签收。M8 是 MVP 的目标，M10 覆盖所有前置和试运行。每个命令只重查相应的归档，任何缺口仍需真实候选验证。

| 里程碑                   | 验收场景                                                                                      | 验收卡                                                                                                                                                                                                                                                           | 核对方式                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| M0 验证先行链路          | 同一候选双子运行并行，另一设备授权取件。含拒绝和重启回执。                                    | [TASK-3016](../09-tasks/D03/TASK-3016.md)                                                                                                                                                                                                                        | `node docs/super-agent/10-acceptance/run.mjs M0`，组建小组，负责人复核两台独立设备的真实证据。                          |
| M1 契约、Mock 和数据结构 | 安装临时库并回滚，使用已冻结的端口和夹具读取旧线程。                                          | [TASK-1013](../09-tasks/D01/TASK-1013.md)、[TASK-1032](../09-tasks/D01/TASK-1032.md)、[TASK-3101](../09-tasks/D01/TASK-3101.md)、[TASK-3106](../09-tasks/D01/TASK-3106.md)                                                                                       | `node docs/super-agent/10-acceptance/run.mjs M1`，在增量库核对检查、部分唯一性及旧快照。开放正式写入另须 1029 和 3105。 |
| M2 单助手对话            | 直接回答，断开后恢复一份回复，无错误正文。                                                    | [TASK-3123](../09-tasks/D08/TASK-3123.md)、[TASK-3201](../09-tasks/D03/TASK-3201.md)                                                                                                                                                                             | `node docs/super-agent/10-acceptance/run.mjs M2`，保留原消息渲染，校验无额外业务目标。                                  |
| M3 自动计划              | 三份资料生成对比表，少一份明确说明。                                                          | [TASK-1132](../09-tasks/D04/TASK-1132.md)、[TASK-1227](../09-tasks/D03/TASK-1227.md)、[TASK-3202](../09-tasks/D04/TASK-3202.md)                                                                                                                                  | `node docs/super-agent/10-acceptance/run.mjs M3`，重复一次资料不完整的请求。                                            |
| M4 并行与汇合            | 两个独立子运行，发生局部失败后只补一项。                                                      | [TASK-1533](../09-tasks/D08/TASK-1533.md)、[TASK-3203](../09-tasks/D02/TASK-3203.md)、[TASK-3207](../09-tasks/D03/TASK-3207.md)                                                                                                                                  | `node docs/super-agent/10-acceptance/run.mjs M4`，检查授权范围、执行交叠与合并次数。                                    |
| M5 电脑与连接            | 在隔离页输入和回收，查询已授予的只读连接。                                                    | [TASK-1731](../09-tasks/D07/TASK-1731.md)、[TASK-3204](../09-tasks/D06/TASK-3204.md)、[TASK-3205](../09-tasks/D07/TASK-3205.md)                                                                                                                                  | `node docs/super-agent/10-acceptance/run.mjs M5`，KVM 与真实供应商演练在授权环境独立核验。                              |
| M6 工作区与交付物        | 工作区生成文件，在另一已授权会话重新下载。                                                    | [TASK-1830](../09-tasks/D09/TASK-1830.md)、[TASK-3212](../09-tasks/D08/TASK-3212.md)                                                                                                                                                                             | `node docs/super-agent/10-acceptance/run.mjs M6`，预览不可用时授权下载，验证缓存边界。                                  |
| M7 网页与桌面            | 切换布局不丢进度，关窗后服务器继续。                                                          | [TASK-1827](../09-tasks/D09/TASK-1827.md)、[TASK-1828](../09-tasks/D09/TASK-1828.md)、[TASK-1829](../09-tasks/D09/TASK-1829.md)、[TASK-3121](../09-tasks/D08/TASK-3121.md)                                                                                       | `node docs/super-agent/10-acceptance/run.mjs M7`，浏览器及 Electron 候选由 CI 与手工集成复核。                          |
| M8 移动协同与 MVP        | 手机审批后回到 Web 下载同一版报告。同一报告展示获准进度和来源，原生端普通选择与敏感审批分开。 | [TASK-3210](../09-tasks/D05/TASK-3210.md)、[TASK-3211](../09-tasks/D10/TASK-3211.md)、[TASK-3216](../09-tasks/D04/TASK-3216.md)、[TASK-3340](../09-tasks/D04/TASK-3340.md)                                                                                       | `node docs/super-agent/10-acceptance/run.mjs M8`，要求正式客户端和实际双端记录。另验 E16，交错消息不得串卡。            |
| M9 自动化与恢复          | 后台、撤权、等待、故障恢复和幂等重放。                                                        | [TASK-1432](../09-tasks/D05/TASK-1432.md)、[TASK-3206](../09-tasks/D08/TASK-3206.md)、[TASK-3208](../09-tasks/D02/TASK-3208.md)、[TASK-3209](../09-tasks/D04/TASK-3209.md)、[TASK-3213](../09-tasks/D09/TASK-3213.md)、[TASK-3214](../09-tasks/D05/TASK-3214.md) | `node docs/super-agent/10-acceptance/run.mjs M9`，含静默期和进程退出，不确定效果只核对。                                |
| M10 发布候选             | 完整回归，另一账号不可见，试演回退并对账。                                                    | [TASK-1530](../09-tasks/D08/TASK-1530.md)、[TASK-1534](../09-tasks/D08/TASK-1534.md)、[TASK-3215](../09-tasks/D01/TASK-3215.md)                                                                                                                                  | `node docs/super-agent/10-acceptance/run.mjs M10`，全部前置签收后由负责人给出发布决定。                                 |

## 正式交接后的工作日

| 里程碑 | 交接后增量 / 乐观 | 交接后增量 / 常规 | 交接后增量 / 保守 |
| ------ | ----------------- | ----------------- | ----------------- |
| M0     | Day 05            | Day 07            | Day 10            |
| M1     | Day 11            | Day 14            | Day 18            |
| M2     | Day 12            | Day 15            | Day 20            |
| M3     | Day 13            | Day 17            | Day 21            |
| M4     | Day 14            | Day 17            | Day 22            |
| M5     | Day 18            | Day 22            | Day 27            |
| M6     | Day 16            | Day 20            | Day 25            |
| M7     | Day 16            | Day 20            | Day 25            |
| M8     | Day 19            | Day 23            | Day 28            |
| M9     | Day 18            | Day 22            | Day 27            |
| M10    | Day 21            | Day 28            | Day 38            |

## MVP 范围

MVP 覆盖 R01、R02、R03、R04、R05、R06、R07、R08、R09、R10、R11、R12、R18、R19、R20、R22、R23、R27、R28、R29、R30、R31、R33、R34、R44、R45、R46。核心交付走正式的助手、计划、两个工具子运行、受限附件和另一真实设备。生产 KVM、外部连接器和全部场景签收是完整版本条件。若目标涉及这些能力且环境未验，安全降级为仅使用工作区资料。

[用户需求与实施关系](coverage.md)　[16 个业务场景](../10-acceptance/scenarios.md)
