# 按用户流程验收

以下时间为上海时间。表内日期取全量情形，按当前及全部较早阶段完成复核的时刻累计，允许不同流程同日验收。所有时间都以实际测试资源就绪为前提。日期表示最早可组织验收，未签署的门槛继续关闭。M0 评审本轮证据并冻结生产契约，下列原型命令均可先在研究目录运行。M1 以后还要查正式验收卡。M4 先验证受控的读和电脑路径，真实 KVM、跨端和生产开关最晚在 M7 签收。

| 阶段 | 用户可验收流程 | 六时段 | 五时段 | 签收入口 |
| --- | --- | --- | --- | --- |
| M0 契约与可证伪原型 | 用同一份目标夹具恢复旧消息，再拒绝非法计划和跨域回传。 | 2026-12-30 12:00 | 2026-12-30 15:30 | [TASK-1032](../09-tasks/A/TASK-1032.md) |
| M1 主助手的真实回合 | 提交短问题，断线重试后只能有一条回复，停止所见运行。 | 2026-12-31 12:00 | 2027-01-04 10:00 | [TASK-1512](../09-tasks/F/TASK-1512.md)、[TASK-1531](../09-tasks/F/TASK-1531.md)、[TASK-1413](../09-tasks/E/TASK-1413.md) |
| M2 可核验的计划和文件 | 先澄清两家，再以三份明确材料生成报告并查出错误间隔。 | 2027-01-19 16:30 | 2027-01-25 10:00 | [TASK-1132](../09-tasks/B/TASK-1132.md) |
| M3 有界委派与汇总 | 三路并行，隔离上下文，争用预算，所有回传顺序结果一致。 | 2027-01-21 14:30 | 2027-01-27 10:00 | [TASK-1133](../09-tasks/B/TASK-1133.md)、[TASK-1228](../09-tasks/C/TASK-1228.md)、[TASK-1234](../09-tasks/C/TASK-1234.md)、[TASK-1533](../09-tasks/F/TASK-1533.md) |
| M4 结构化读取和电脑控制 | 启用获准连接，读取固定条目，观看、接管和交还电脑，保存报告。 | 2027-01-21 14:30 | 2027-01-27 10:00 | [TASK-1716](../09-tasks/H/TASK-1716.md)、[TASK-1227](../09-tasks/C/TASK-1227.md)、[TASK-1626](../09-tasks/G/TASK-1626.md)、[TASK-1624](../09-tasks/G/TASK-1624.md)、[TASK-1625](../09-tasks/G/TASK-1625.md) |
| M5 关窗后继续与安全停机 | 在审批和投递之间中断、撤权、重启，只核对原回执，空闲无推理。 | 2027-01-26 15:30 | 2027-02-01 15:30 | [TASK-1330](../09-tasks/D/TASK-1330.md)、[TASK-1331](../09-tasks/D/TASK-1331.md)、[TASK-1526](../09-tasks/F/TASK-1526.md)、[TASK-1137](../09-tasks/B/TASK-1137.md)、[TASK-1723](../09-tasks/H/TASK-1723.md)、[TASK-1432](../09-tasks/E/TASK-1432.md) |
| M6 三端同一任务 | Web 发起，桌面找回，手机按最新预览答复，失权后清空。 | 2027-01-26 16:30 | 2027-02-02 10:00 | [TASK-1426](../09-tasks/E/TASK-1426.md)、[TASK-1427](../09-tasks/E/TASK-1427.md)、[TASK-1528](../09-tasks/F/TASK-1528.md)、[TASK-1630](../09-tasks/G/TASK-1630.md)、[TASK-1928](../09-tasks/J/TASK-1928.md)、[TASK-1929](../09-tasks/J/TASK-1929.md)、[TASK-1828](../09-tasks/I/TASK-1828.md) |
| M7 受控上线与回滚 | 核对三端真实记录、文件、通知和审计，关闭供应商后仍可运行核心流程。 | 2027-01-29 10:00 | 2027-02-04 14:30 | [TASK-1534](../09-tasks/F/TASK-1534.md) |

## 可执行演练

| 阶段 | 当前原型命令 | 增量情形五时段完成 |
| --- | --- | --- |
| M0 | `node docs/super-agent/11-acceptance/run.mjs M0` | 2026-12-30 15:30 |
| M1 | `node docs/super-agent/11-acceptance/run.mjs M1` | 2026-12-31 15:30 |
| M2 | `node docs/super-agent/11-acceptance/run.mjs M2` | 2027-01-07 11:00 |
| M3 | `node docs/super-agent/11-acceptance/run.mjs M3` | 2027-01-07 15:30 |
| M4 | `node docs/super-agent/11-acceptance/run.mjs M4` | 2027-01-07 15:30 |
| M5 | `node docs/super-agent/11-acceptance/run.mjs M5` | 2027-01-11 12:00 |
| M6 | `node docs/super-agent/11-acceptance/run.mjs M6` | 2027-01-11 12:00 |
| M7 | `node docs/super-agent/11-acceptance/run.mjs M7` | 2027-01-12 14:30 |
