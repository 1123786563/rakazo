# Super Agent 任务入口

任务来源与登记号见[统一任务库](../../projects/super-agent/handoff.md)。部分增量已经登记，不能根据演练编号派工。先看[现行任务清单](../08-planning/tasks.md)、[启动前核对清单](../08-planning/handoff.md#启动前核对清单)和[交接条件](../08-planning/handoff.md)。本目录根部的 [tasks.json](tasks.json) 只用于重放首轮历史计划。

| 要核对的内容                             | 查看位置                                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 一张任务的实现范围、样本、正反例和前后置 | 按 `TASK-xxxx` 查下方分组。数据来自 [backlog.json](../08-planning/backlog.json)                                                       |
| 两张任务能否同时修改同一个文件           | [文件写入顺序](../08-planning/file-ownership.md)和[原生映射](../08-planning/unified/mapping.tsv)中的同文件前序                        |
| 为什么有这条依赖，约简后经过谁           | [逐边依据](../08-planning/unified/dependencies.tsv)与[完整追溯图](../08-planning/dag/full.md)                                         |
| 谁能领取、审核和归集                     | 获批后只使用 [Always-on](../always-on/plan/README.md)。每张完整卡独立过审后立即核对[集成结果](../08-planning/handoff.md#逐卡集成条件) |

## 预算分组

[D01](D01/index.md) · [D02](D02/index.md) · [D03](D03/index.md) · [D04](D04/index.md) · [D05](D05/index.md) · [D06](D06/index.md) · [D07](D07/index.md) · [D08](D08/index.md) · [D09](D09/index.md) · [D10](D10/index.md)

分组不代表执行顺序。462 张来源卡中，[TASK-1804](D09/TASK-1804.md) 和 [TASK-1908](D10/TASK-1908.md) 各分两次送验，形成 464 张候选。原生候选编号只在本次隔离演练中有效。

整批交接后，预算图从 [TASK-3001](D04/TASK-3001.md)、[TASK-3003](D05/TASK-3003.md)、[TASK-3004](D02/TASK-3004.md) 开始。另有七项私有实现仅在[提前方案](../08-planning/unified/README.md)获批后才能前移。正式接线仍须通过 [TASK-3016](D03/TASK-3016.md) 和上游交接。另查[原生路径限制](../08-planning/handoff.md#需要兼容的写入路径)。
