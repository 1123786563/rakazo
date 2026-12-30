# 架构阶段验收清单

上海 2026 年 12 月 25 日。**受控试点等待上游交接，尚未签收整阶段。** “已交付”指可打开或运行的本阶段产物。“部分”逐项指明没有观察到的事实。真实功能验收按 [十六项场景](scenarios.md) 和 [候选放行](release-checklist.md) 单独执行。

| 编号 | 要求                     | 状态                       | 核验依据与下一步                                                                                                                                                                                                         |
| ---- | ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 01   | 真实 Rakazo 工程         | 已核对                     | [架构与源码路径](../01-research/rakazo-architecture.md)、[调用链](../01-research/rakazo-codebase.md)、[包依赖](../01-research/evidence/workspace.mmd)。共 26 份清单与 99 条内部边                                        |
| 02   | Mira 产品操作            | 部分                       | [桌面](../01-research/mira-desktop.md)、[Web](../01-research/mira-web.md)、[移动](../01-research/mira-mobile.md)。桌面真实合成对话。网页仅匿名，手机无原生实测。重启、真实外发与跨端复原待验                             |
| 03   | 候选身份、版本和许可     | 版本已核对，采用有条件     | [依赖记录](../02-technical-validation/dependency-versions.md)、[补丁](../07-experiments/patch/README.md)。Open Connector 运行时商业条款与实际销售模式需确认                                                              |
| 04   | 资产复用                 | 已交付                     | [29 项处置](../01-research/rakazo-reuse-matrix.md)与[补充工时](../01-research/effort-delta.md)。在研不等同已上线                                                                                                         |
| 05   | 行为机制                 | 设计已交付                 | [规则](../02-product/assistant-behavior.md)、[六类编排](../02-technical-validation/orchestration.md)。开放式复杂任务尚无生产成功率结论                                                                                   |
| 06   | 核心模块与权威状态       | 已交付                     | [状态矩阵](../03-architecture/state-ownership.md)、[组件和执行图](../03-architecture/system-overview.md)、[22 项 ADR](../08-decisions/index.md)                                                                          |
| 07   | 数据、接口、事件与状态机 | 设计及受控验证已交付       | [端口](../05-contracts/interfaces.md)、[原型验证](../05-contracts/verification.json)、[状态机](../03-architecture/task-state-machine.md)、[清理演练](../07-migration/migration-plan.md)。真实在研父表与 Bot 销毁仍需回归 |
| 08   | Web、Electron、Mobile    | 设计已交付，平台验证部分   | [三端实施边界](../04-platforms/README.md)、[跨端试验](../02-technical-validation/cross-platform.md)。未取得原生真机、系统推送和两台物理设备凭据                                                                          |
| 09   | 可运行选型试验           | 部分                       | [9 个 PoC、12 组 EXP](../02-technical-validation/experiment-results.md)。真实 KVM、供应商 OAuth 和远端生产租户未测。E04、E05 有已知反例                                                                                  |
| 10   | 失败与未验证项           | 已交付                     | [验收记录](results.json)、[试验索引](../07-experiments/index.md)、[风险](../08-planning/risks.md)。缺口不能由通过的负例覆盖                                                                                              |
| 11   | 首条复杂委托闭环         | 隔离链通过，正式双设备待验 | [七轮交互](../02-technical-validation/super-agent.md)、[四轮 API 重启](../07-experiments/handoff/api-restart.md)、[实机复核](pilot.md)。从未在两台实体设备做成套演练                                                     |
| 12   | 一小时任务               | 已生成，人工估时需校准     | [卡片](../08-planning/tasks.md)、[试做](../08-planning/calibration.md)。来源预算 35 至 45 分钟。原生候选单段最多 60 分钟，另计独立复核，部分卡需 TL 签收                                                                 |
| 13   | 十线组织                 | 已交付                     | [分工与工作树](../08-planning/team-ownership.md)、[文件写权](../08-planning/file-ownership.md)、[替补任务](../08-planning/alternates.md)。正式试点四人，首时段三张根卡                                                   |
| 14   | DAG 与日期               | 已交付，有资源假设         | [2,850 条追溯与实施依赖](../08-planning/dependency-graph.md)、[三套增量日历](../08-planning/daily-schedule.md)、[每线负载](../08-planning/workload.md)、[工作簿](../08-planning/project-plan.xlsx)                       |
| 15   | 自动运行检查             | 已执行                     | [任务检查](../08-planning/verified.json)、[历史汇总](verified.json)、[全仓边界](verification.md)。校验只防止计划数据漂移，不能代替实际完成时长                                                                           |
| 16   | 可执行验收               | 验收工具已交付，发布未通过 | [M0 至 M10](../08-planning/milestones.md)、[E01 至 E16](scenarios.md)、[验收程序](run.mjs)。严格检查和生产检查均应拒签                                                                                                   |
| 17   | 产品选择                 | 已列出，尚未代决           | [产品决策与最迟时点](../11-product-decisions.md)。涉及权限、外发和商业授权的能力默认关闭                                                                                                                                 |

## 正式启动条件

[十条线的独立验证](../07-experiments/agents/README.md)已完成。实际派发遵循[Always-on 异步审核与共享库规则](../08-planning/agents/README.md)。正式试点须等[上游正式交接](../08-planning/handoff.md)。[提前准备方案](../08-planning/unified/README.md)须单独获批，仅限隔离工作。交接后，技术负责人先确认隔离账号、候选标识、工作区和设备。D04 可以核对 [三份材料](../09-tasks/D04/TASK-3001.md)，D05 可以核对 [双登录身份](../09-tasks/D05/TASK-3003.md)，D02 可以冻结 [回传键](../09-tasks/D02/TASK-3004.md)。D03 随前置完成接入受限子运行。四人先行并不表示四人第一时刻都有可写卡。后续卡须等待 [TASK-3016](../09-tasks/D03/TASK-3016.md) 和技术负责人核验真实凭据。

[A2UI 追加验收](../08-planning/a2ui.md)属于第一阶段，Web 与桌面独立窗口、原生组件和 46 个反例已运行。正式原生设备与答复事务尚未签收。
