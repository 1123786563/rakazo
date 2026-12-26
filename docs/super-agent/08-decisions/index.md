# 架构决策记录

ADR-001 至 ADR-016 记录于 2026-12-24，ADR-017 至 ADR-021 于上海 2026-12-25 补充。设计采用的技术边界可用于契约和试做，任何技术偏好变化、产品默认权限和对外发布分别按[产品待决清单](../12-open-decisions/product-decisions.md)与[上线条件](../10-acceptance/release-checklist.md)确认。

| 记录                    | 范围                                             | 首要证据                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ADR-001](./ADR-001.md) | 长期状态由 Rakazo 统一提交 · 设计采用            | [EXP-01](../07-experiments/EXP-01.md) · [EXP-03](../07-experiments/EXP-03.md) · [EXP-06](../07-experiments/EXP-06.md) · [数据库竞争](../07-experiments/postgres/README.md)                                                     |
| [ADR-002](./ADR-002.md) | 把计划放在批次内 · 设计采用                      | [EXP-01](../07-experiments/EXP-01.md) · [EXP-05](../07-experiments/EXP-05.md) · [EXP-06](../07-experiments/EXP-06.md) · [数据库竞争](../07-experiments/postgres/README.md)                                                     |
| [ADR-003](./ADR-003.md) | 限制 Mastra 的执行权 · 首版选型已由 ADR-021 更新 | [EXP-02](../07-experiments/EXP-02.md) · [EXP-03](../07-experiments/EXP-03.md) · [EXP-04](../07-experiments/EXP-04.md)                                                                                                          |
| [ADR-004](./ADR-004.md) | 协议只承载授权投影 · 设计采用                    | [EXP-02](../07-experiments/EXP-02.md) · [EXP-07](../07-experiments/EXP-07.md)                                                                                                                                                  |
| [ADR-005](./ADR-005.md) | 动作身份与当前授权分开 · 设计采用                | [EXP-03](../07-experiments/EXP-03.md) · [EXP-09](../07-experiments/EXP-09.md) · [EXP-11](../07-experiments/EXP-11.md) · [数据库竞争](../07-experiments/postgres/README.md) · [授权对照](../07-experiments/authority/README.md) |
| [ADR-006](./ADR-006.md) | 窄主题通知和授权重读 · 设计采用                  | [EXP-01](../07-experiments/EXP-01.md) · [EXP-07](../07-experiments/EXP-07.md) · [EXP-10](../07-experiments/EXP-10.md)                                                                                                          |
| [ADR-007](./ADR-007.md) | 连接器通过统一能力入口 · 有条件建议              | [EXP-09](../07-experiments/EXP-09.md) · [EXP-11](../07-experiments/EXP-11.md)                                                                                                                                                  |
| [ADR-008](./ADR-008.md) | 电脑会话与输入控制分离 · 有条件建议              | [EXP-08](../07-experiments/EXP-08.md) · [EXP-11](../07-experiments/EXP-11.md)                                                                                                                                                  |
| [ADR-009](./ADR-009.md) | 三端共享行为和版本 · 设计采用                    | [EXP-07](../07-experiments/EXP-07.md) · [EXP-10](../07-experiments/EXP-10.md)                                                                                                                                                  |
| [ADR-010](./ADR-010.md) | 保留 Mira 的单一入口，独立核验事实 · 有条件建议  | [EXP-04](../07-experiments/EXP-04.md) · [EXP-12](../07-experiments/EXP-12.md) · [实际文件验算](../01-research/mira/verdict.json)                                                                                               |
| [ADR-011](./ADR-011.md) | 按需创建子助手 · 设计采用                        | [EXP-04](../07-experiments/EXP-04.md) · [EXP-05](../07-experiments/EXP-05.md) · [EXP-12](../07-experiments/EXP-12.md)                                                                                                          |
| [ADR-012](./ADR-012.md) | 后备作业只负责接管 · 设计采用                    | [EXP-01](../07-experiments/EXP-01.md) · [EXP-06](../07-experiments/EXP-06.md) · [EXP-11](../07-experiments/EXP-11.md) · [数据库竞争](../07-experiments/postgres/README.md)                                                     |
| [ADR-013](./ADR-013.md) | assistant-ui 读取外部状态 · 有条件建议           | [EXP-02](../07-experiments/EXP-02.md) · [EXP-07](../07-experiments/EXP-07.md)                                                                                                                                                  |
| [ADR-014](./ADR-014.md) | 限定设计系统的引入范围 · 有条件建议              | [EXP-10](../07-experiments/EXP-10.md)                                                                                                                                                                                          |
| [ADR-015](./ADR-015.md) | 记忆与来源证明分开 · 设计采用                    | [EXP-01](../07-experiments/EXP-01.md) · [EXP-04](../07-experiments/EXP-04.md) · [EXP-12](../07-experiments/EXP-12.md)                                                                                                          |
| [ADR-016](./ADR-016.md) | 按风险分级推进交付 · 设计采用                    | [EXP-01](../07-experiments/EXP-01.md) · [EXP-06](../07-experiments/EXP-06.md) · [EXP-10](../07-experiments/EXP-10.md) · [排程变异](../09-tasks/mutations.json)                                                                 |

## 2026 年 12 月 25 日补充决策

- [ADR-017　受控主链先于十线扩展](ADR-017.md)。四人先行，技术负责人验收后开放十线。
- [ADR-018　父记录清理必须兼容新外键](ADR-018.md)。先兼容清理再启用四表写入。
- [ADR-019　规划可以换引擎，授权和交付保持单一](ADR-019.md)。记录 A、B、C 三路初测。首版默认值由 ADR-021 更新。
- [ADR-020　把来源核对和交付核对分开](ADR-020.md)。可复算事实和实际送达分别验收。

- [ADR-021　首版采用 Pi 和 Rakazo 编排，企业平台保留两个接口](ADR-021.md)。P15 已确认。新方案 D 免装企业 SDK。

- [ADR-022　受限 A2UI 进入第一阶段](ADR-022.md)。按原消息绑定报告卡，保留可靠普通答复和独立敏感操作。
