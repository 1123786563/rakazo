# Always-on 开发任务清单

首版 175 张独立任务书。按模块查改动，按编号查细节，按验收记录领取。五个工作组可以随时加入新人，增补卡不改变以下编号、排期或已领工作。

[开始领卡或扩编](../plan/README.md) · [批次及文件交接](../plan/schedule.md) · [验收与退回](../plan/acceptance.md) · [实验记录](../plan/experiments.md) · [架构总览](../README.md)

## 首批可独立开工

| 任务书                                                       | 组内编号 | 阶段 | 分钟 | 前置 |
| ------------------------------------------------------------ | -------- | ---- | ---- | ---- |
| [TASK-0001 识别同一次创建意图](backend/TASK-0001.md)         | A01      | G0   | 85   | 无   |
| [TASK-0002 给来源事件分配可重放的键](sync/TASK-0002.md)      | B01      | G0   | 85   | 无   |
| [TASK-0003 把委托触发与普通对话分开](backend/TASK-0003.md)   | C01      | G0   | 100  | 无   |
| [TASK-0004 计算代理能做的最小动作集合](backend/TASK-0004.md) | D01      | G0   | 100  | 无   |
| [TASK-0005 离线重连只采纳较新快照](sync/TASK-0005.md)        | E01      | G0   | 85   | 无   |

在仓库根执行单卡预检。将示例编号换成任意卡号，命令也接受组内编号。

```sh
node docs/super-agent/always-on/plan/board.mjs check TASK-0008
node docs/super-agent/always-on/plan/board.mjs show A02
node docs/super-agent/always-on/plan/board.mjs status
```

每卡有一份合成场景、一个限定写入清单和一条实施测试命令。P0 先保障数据、执行与验收安全，P1 补足交互。两者均需通过。两小时是含读码、调试和交接的估算，真人用时另记。

## 按模块查找

- [数据库与事务](database/) · 33 张 · 3655 人分钟
- [共享契约与业务接口](backend/) · 36 张 · 3715 人分钟
- [Web、Electron 与 Expo 交互](frontend/) · 12 张 · 1260 人分钟
- [运行时与工具](runtime/) · 26 张 · 2805 人分钟
- [并发控制与恢复](recovery/) · 25 张 · 2705 人分钟
- [来源、时钟与多端同步](sync/) · 23 张 · 2405 人分钟
- [联调、回归与验收](integration/) · 20 张 · 2225 人分钟

增补任务从 [extensions](extensions/) 查看，使用 `board.mjs list` 查询本地台账中的完整范围与后继。

## 接口交接

| 共享操作         | 输入与投影                  | 接入与验证                                                |
| ---------------- | --------------------------- | --------------------------------------------------------- |
| `goals.create`   | [E02](backend/TASK-0010.md) | [E10](backend/TASK-0073.md) → [E13](backend/TASK-0115.md) |
| `goals.get`      | [E05](backend/TASK-0025.md) | [E11](backend/TASK-0105.md) → [E13](backend/TASK-0115.md) |
| `goals.list`     | [E05](backend/TASK-0025.md) | [E11](backend/TASK-0105.md) → [E13](backend/TASK-0115.md) |
| `goals.history`  | [E05](backend/TASK-0025.md) | [E11](backend/TASK-0105.md) → [E13](backend/TASK-0115.md) |
| `goals.command`  | [E03](backend/TASK-0015.md) | [E12](backend/TASK-0110.md) → [E13](backend/TASK-0115.md) |
| `goals.revise`   | [E03](backend/TASK-0015.md) | [E12](backend/TASK-0110.md) → [E13](backend/TASK-0115.md) |
| `goals.answer`   | [E04](backend/TASK-0020.md) | [E17](backend/TASK-0145.md)                               |
| `goals.review`   | [E04](backend/TASK-0020.md) | [E18](backend/TASK-0149.md)                               |
| `goals.markRead` | [E04](backend/TASK-0020.md) | [E20](backend/TASK-0130.md)                               |

## 数据库与事务

| 任务书                                                          | 组内编号 | 阶段 | 分钟 | 前置                         |
| --------------------------------------------------------------- | -------- | ---- | ---- | ---------------------------- |
| [TASK-0008 保存私有目标和创建键](database/TASK-0008.md)         | A02      | G1   | 115  | A01                          |
| [TASK-0011 限制原成员的读取范围](database/TASK-0011.md)         | A03      | G1   | 110  | A02                          |
| [TASK-0016 追加不可覆盖的命令收据](database/TASK-0016.md)       | A04      | G1   | 115  | A03                          |
| [TASK-0021 绑定唯一的来源实例](database/TASK-0021.md)           | A05      | G1   | 110  | A04、A03                     |
| [TASK-0026 存储一次性跟进](database/TASK-0026.md)               | A06      | G1   | 110  | A05                          |
| [TASK-0031 限制每个目标的活跃批次](database/TASK-0031.md)       | A07      | G1   | 115  | A06                          |
| [TASK-0035 隔离重放与来源版本](database/TASK-0035.md)           | A08      | G1   | 115  | A07                          |
| [TASK-0039 锁内校验操作者](database/TASK-0039.md)               | A15      | G1   | 100  | A03                          |
| [TASK-0042 保留已完成的步骤](database/TASK-0042.md)             | A09      | G1   | 110  | A08                          |
| [TASK-0043 持久化绑定和换绑](database/TASK-0043.md)             | B05      | G1   | 110  | A05、A15、E02                |
| [TASK-0046 冻结动作和审批关系](database/TASK-0046.md)           | A10      | G1   | 115  | A09                          |
| [TASK-0047 保存首次收件与冲突处置](database/TASK-0047.md)       | B09      | G2   | 110  | B02、B04、A08、A15           |
| [TASK-0050 让命令重放返回原版本](database/TASK-0050.md)         | A16      | G1   | 110  | A04、A15                     |
| [TASK-0051 补齐缺口再推进游标](database/TASK-0051.md)           | B10      | G2   | 110  | B09、B05、A15、E09           |
| [TASK-0052 在真实消息生成后提供事务钩子](database/TASK-0052.md) | C23      | G5   | 100  | A10、C01                     |
| [TASK-0053 写入不可偷换的工具意图](database/TASK-0053.md)       | D14      | G4   | 110  | D13、A10                     |
| [TASK-0055 保护目标指令内容](database/TASK-0055.md)             | A17      | G1   | 110  | A03                          |
| [TASK-0057 原子开一个协调批次](database/TASK-0057.md)           | C09      | G3   | 115  | A07、A08、C03、C08、B10      |
| [TASK-0060 保存预算窗口](database/TASK-0060.md)                 | A11      | G1   | 110  | A10                          |
| [TASK-0065 同事务创建只读委托](database/TASK-0065.md)           | A18      | G1   | 115  | A01、A16、A17、B05、E02、A15 |
| [TASK-0068 锁内重新判定批准资格](database/TASK-0068.md)         | D16      | G4   | 115  | D15、A15、D01                |
| [TASK-0070 约束一次调用的预留](database/TASK-0070.md)           | A12      | G1   | 110  | A11                          |
| [TASK-0078 固定交付目的地](database/TASK-0078.md)               | A13      | G1   | 115  | A12                          |
| [TASK-0080 互斥建立预算窗口](database/TASK-0080.md)             | D07      | G4   | 110  | D06、A11                     |
| [TASK-0083 随收尾保存发件意图](database/TASK-0083.md)           | B20      | G6   | 110  | B19、A13、C09                |
| [TASK-0089 先占用再调用](database/TASK-0089.md)                 | D08      | G4   | 115  | D07、A12                     |
| [TASK-0091 收尾原子写入结果和进度](database/TASK-0091.md)       | C19      | G3   | 115  | C18、C10                     |
| [TASK-0096 把未知费用留在原窗口](database/TASK-0096.md)         | D09      | G4   | 110  | D08                          |
| [TASK-0099 让旧答复入口识别委托专属卡](database/TASK-0099.md)   | C25      | G5   | 110  | C24、A16                     |
| [TASK-0104 修复迟到用量的重复登记风险](database/TASK-0104.md)   | D10      | G4   | 115  | D09                          |
| [TASK-0108 把决策和续跑放入 T5](database/TASK-0108.md)          | C26      | G5   | 115  | C25、D16                     |
| [TASK-0119 按目标汇总费用真值](database/TASK-0119.md)           | D25      | G4   | 100  | D10、A28                     |
| [TASK-0127 保留人工核对结果](database/TASK-0127.md)             | B28      | G6   | 100  | B25                          |

## 共享契约与业务接口

| 任务书                                                         | 组内编号 | 阶段 | 分钟 | 前置                                        |
| -------------------------------------------------------------- | -------- | ---- | ---- | ------------------------------------------- |
| [TASK-0001 识别同一次创建意图](backend/TASK-0001.md)           | A01      | G0   | 85   | 无                                          |
| [TASK-0003 把委托触发与普通对话分开](backend/TASK-0003.md)     | C01      | G0   | 100  | 无                                          |
| [TASK-0004 计算代理能做的最小动作集合](backend/TASK-0004.md)   | D01      | G0   | 100  | 无                                          |
| [TASK-0009 冻结跨尝试业务动作键](backend/TASK-0009.md)         | D13      | G4   | 100  | D01                                         |
| [TASK-0010 界定创建意图与身份边界](backend/TASK-0010.md)       | E02      | G0   | 100  | E01                                         |
| [TASK-0014 计算可证明的单次费用上界](backend/TASK-0014.md)     | D06      | G4   | 100  | D01                                         |
| [TASK-0015 定义控制与修订命令](backend/TASK-0015.md)           | E03      | G0   | 100  | E02                                         |
| [TASK-0020 区分答复、核对与已读](backend/TASK-0020.md)         | E04      | G0   | 100  | E03                                         |
| [TASK-0025 设计安全的可见投影](backend/TASK-0025.md)           | E05      | G0   | 110  | E04                                         |
| [TASK-0029 电脑离线时等待指定设备](backend/TASK-0029.md)       | D23      | G4   | 100  | D01                                         |
| [TASK-0033 从公共活动列表移除私有运行](backend/TASK-0033.md)   | C06      | G0   | 100  | C01、C02                                    |
| [TASK-0034 定义九个独立的 RPC 操作](backend/TASK-0034.md)      | E06      | G0   | 100  | E05                                         |
| [TASK-0036 按接收人冻结交付键](backend/TASK-0036.md)           | B19      | G6   | 100  | B01                                         |
| [TASK-0037 默认禁止生产触发](backend/TASK-0037.md)             | C07      | G0   | 85   | C01                                         |
| [TASK-0040 给通知选择静默、延后或待发](backend/TASK-0040.md)   | B21      | G6   | 100  | B19                                         |
| [TASK-0058 生成可核对的批准预览](backend/TASK-0058.md)         | D15      | G4   | 100  | D14                                         |
| [TASK-0064 限制付费与外部能力的开放顺序](backend/TASK-0064.md) | E32      | G4   | 100  | D01、C07                                    |
| [TASK-0073 验证创建请求的身份与拒绝](backend/TASK-0073.md)     | E10      | G1   | 110  | E06、A18                                    |
| [TASK-0074 暂停时作废旧执行权](backend/TASK-0074.md)           | A22      | G1   | 110  | A16、A18                                    |
| [TASK-0082 恢复前检查不确定效果](backend/TASK-0082.md)         | A23      | G1   | 100  | A22、A10                                    |
| [TASK-0087 先重验再返回快照](backend/TASK-0087.md)             | A19      | G1   | 100  | A15、A18                                    |
| [TASK-0090 停止委托且保留结算](backend/TASK-0090.md)           | A24      | G1   | 115  | A23、A13                                    |
| [TASK-0093 稳定分页列出委托](backend/TASK-0093.md)             | A20      | G1   | 110  | A19                                         |
| [TASK-0097 回读授权范围内的历史](backend/TASK-0097.md)         | A21      | G1   | 100  | A16、A19                                    |
| [TASK-0101 修改范围时提升代数](backend/TASK-0101.md)           | A25      | G1   | 110  | A24、B05                                    |
| [TASK-0105 在查询中强制可见性](backend/TASK-0105.md)           | E11      | G1   | 110  | E06、A19、A20、A21                          |
| [TASK-0106 向 API 提供受限数据库入口](backend/TASK-0106.md)    | A26      | G1   | 100  | A19、A21、A25、A20、E05、B10、C09、B20、C10 |
| [TASK-0110 路由控制命令和冲突](backend/TASK-0110.md)           | E12      | G1   | 100  | E03、A24、A25、A26                          |
| [TASK-0115 让测试空间可创建和回读](backend/TASK-0115.md)       | E13      | G1   | 115  | E10、E11、E12、A26、C07                     |
| [TASK-0121 把已确认草稿变为可执行目标](backend/TASK-0121.md)   | A32      | G3   | 115  | A27、C12、B13、E13、E32                     |
| [TASK-0129 限制设备回执能改变的事实](backend/TASK-0129.md)     | D24      | G5   | 110  | D23、D19                                    |
| [TASK-0130 挂载已读命令](backend/TASK-0130.md)                 | E20      | G5   | 100  | E19、E13                                    |
| [TASK-0131 对齐交付与审计链](backend/TASK-0131.md)             | A30      | G6   | 110  | A21、A13、A12、B20、C26、D25                |
| [TASK-0141 删除正文时保留核对凭据](backend/TASK-0141.md)       | A28      | G6   | 110  | A14、A24、C30                               |
| [TASK-0145 提交准确的批准和拒绝](backend/TASK-0145.md)         | E17      | G5   | 110  | E20、C28                                    |
| [TASK-0149 把核对与重发分开](backend/TASK-0149.md)             | E18      | G6   | 100  | E17、B28                                    |

## Web、Electron 与 Expo 交互

| 任务书                                                        | 组内编号 | 阶段 | 分钟 | 前置               |
| ------------------------------------------------------------- | -------- | ---- | ---- | ------------------ |
| [TASK-0069 在提交前冻结用户看到的范围](frontend/TASK-0069.md) | E30      | G5   | 100  | E02、E25           |
| [TASK-0120 在现有活动入口显示委托](frontend/TASK-0120.md)     | E21      | G5   | 100  | E15、E05、E13      |
| [TASK-0125 把委托接入手机活动入口](frontend/TASK-0125.md)     | E22      | G5   | 100  | E16、E05、E13      |
| [TASK-0135 Web 和桌面可独立暂停或停止](frontend/TASK-0135.md) | E26      | G5   | 100  | E21、E25           |
| [TASK-0136 Web 与桌面确认创建范围](frontend/TASK-0136.md)     | A31      | G5   | 110  | E26、E30           |
| [TASK-0140 手机可独立暂停或停止](frontend/TASK-0140.md)       | E27      | G5   | 100  | E22、E25           |
| [TASK-0142 手机确认创建范围](frontend/TASK-0142.md)           | B31      | G5   | 110  | E27、E30           |
| [TASK-0147 按投影生成可核对的结果详情](frontend/TASK-0147.md) | C31      | G5   | 100  | E05、D25、E04      |
| [TASK-0153 Web 和桌面展示原批准范围](frontend/TASK-0153.md)   | E23      | G5   | 110  | E17、E26、A31      |
| [TASK-0156 Web 和桌面找回成果并核对](frontend/TASK-0156.md)   | D31      | G6   | 110  | E23、E18、E20、C31 |
| [TASK-0157 手机原生确认原操作](frontend/TASK-0157.md)         | E24      | G5   | 110  | E17、E27、B31      |
| [TASK-0161 在手机找回私有成果](frontend/TASK-0161.md)         | E31      | G6   | 110  | E24、E18、E20、C31 |

## 运行时与工具

| 任务书                                                             | 组内编号 | 阶段 | 分钟 | 前置                                   |
| ------------------------------------------------------------------ | -------- | ---- | ---- | -------------------------------------- |
| [TASK-0007 后台不占用聊天](runtime/TASK-0007.md)                   | C03      | G0   | 110  | C01                                    |
| [TASK-0013 选取有界的当前批次](runtime/TASK-0013.md)               | C08      | G3   | 100  | C01                                    |
| [TASK-0019 在检索前排除失效笔记](runtime/TASK-0019.md)             | D02      | G4   | 100  | D01                                    |
| [TASK-0023 隔离聊天与追加输入](runtime/TASK-0023.md)               | C02      | G0   | 100  | C01                                    |
| [TASK-0024 找不到依据时返回未知](runtime/TASK-0024.md)             | D03      | G4   | 100  | D02                                    |
| [TASK-0028 普通停止不误伤目标](runtime/TASK-0028.md)               | C04      | G0   | 100  | C03、C02                               |
| [TASK-0044 限制长期写入范围](runtime/TASK-0044.md)                 | D05      | G4   | 110  | D03、A15                               |
| [TASK-0063 在普通工具入口拦住旁路](runtime/TASK-0063.md)           | D17      | G4   | 110  | D14、D01                               |
| [TASK-0072 合并重复效果的不同状态](runtime/TASK-0072.md)           | D18      | G4   | 100  | D17                                    |
| [TASK-0076 在执行前最后一次核权](runtime/TASK-0076.md)             | D19      | G4   | 110  | D16、D18                               |
| [TASK-0079 恢复时按引用装配最小上下文](runtime/TASK-0079.md)       | C16      | G3   | 110  | C10、C14                               |
| [TASK-0085 分离动作认领和网络请求](runtime/TASK-0085.md)           | D20      | G4   | 115  | D19、B08                               |
| [TASK-0088 装配确定性只读执行](runtime/TASK-0088.md)               | C18      | G3   | 110  | C16、C17                               |
| [TASK-0094 领取前重验收件人](runtime/TASK-0094.md)                 | B22      | G6   | 115  | B20、B21、D19、C19                     |
| [TASK-0095 写入 T4 等待及截止保护](runtime/TASK-0095.md)           | C24      | G5   | 115  | C23、D15、B08、C10、C14                |
| [TASK-0098 把发送权交给已有消息队列](runtime/TASK-0098.md)         | B23      | G6   | 110  | B22                                    |
| [TASK-0103 接通 T1 收件和本进程首启](runtime/TASK-0103.md)         | C12      | G3   | 115  | C11、B11、C07、C04、C05、C06、C02      |
| [TASK-0109 把授权笔记接入上下文](runtime/TASK-0109.md)             | D04      | G4   | 110  | D03、C16、C18                          |
| [TASK-0114 把预算判定接到模型前](runtime/TASK-0114.md)             | D11      | G4   | 110  | D08、D10、C18                          |
| [TASK-0124 区分预算等待与可恢复错误](runtime/TASK-0124.md)         | D12      | G4   | 100  | D11                                    |
| [TASK-0132 封住完工镜像旁路](runtime/TASK-0132.md)                 | B26      | G6   | 100  | B23                                    |
| [TASK-0138 通过真实运行入口完成一次只读委托](runtime/TASK-0138.md) | C32      | G3   | 115  | B18、C20、A32、C30                     |
| [TASK-0143 让私有结果和交付意图一起生效](runtime/TASK-0143.md)     | C21      | G6   | 110  | C20、B20                               |
| [TASK-0144 在受限回合使用已有运行时](runtime/TASK-0144.md)         | D32      | G4   | 110  | D04、D05、D11、D17、C32、E32、D19、D25 |
| [TASK-0148 把已批准动作接回原工具](runtime/TASK-0148.md)           | D29      | G5   | 110  | C28、D20、D17、D32                     |
| [TASK-0154 接通提交后的唯一发送者](runtime/TASK-0154.md)           | B30      | G6   | 110  | B25、B26、B27、C21、B18、E32           |

## 并发控制与恢复

| 任务书                                                      | 组内编号 | 阶段 | 分钟 | 前置               |
| ----------------------------------------------------------- | -------- | ---- | ---- | ------------------ |
| [TASK-0018 隔离常规接管扫描](recovery/TASK-0018.md)         | C05      | G0   | 110  | C01                |
| [TASK-0022 统一恢复作业标识](recovery/TASK-0022.md)         | B06      | G2   | 100  | B03                |
| [TASK-0027 注册可识别的恢复作业](recovery/TASK-0027.md)     | B07      | G2   | 110  | B06                |
| [TASK-0032 在业务事务中保护下一步](recovery/TASK-0032.md)   | B08      | G2   | 110  | B07                |
| [TASK-0048 只追加有凭据的检查点](recovery/TASK-0048.md)     | C10      | G3   | 100  | A09                |
| [TASK-0061 创建并替换一次性闹钟](recovery/TASK-0061.md)     | B13      | G2   | 110  | B08、A06、B03      |
| [TASK-0062 把开批与接管备份绑在一起](recovery/TASK-0062.md) | C11      | G3   | 110  | C09、B08           |
| [TASK-0067 认领时校验目标和批次](recovery/TASK-0067.md)     | C13      | G3   | 115  | C11、C05、A15      |
| [TASK-0071 接管后中断旧尝试](recovery/TASK-0071.md)         | C14      | G3   | 110  | C13                |
| [TASK-0075 续租时顺延对应保护](recovery/TASK-0075.md)       | C15      | G3   | 100  | C13、B08           |
| [TASK-0084 到期备份先复核再认领](recovery/TASK-0084.md)     | C17      | G3   | 110  | C14、C15、C10      |
| [TASK-0092 按能力选择恢复路径](recovery/TASK-0092.md)       | D21      | G4   | 100  | D20                |
| [TASK-0100 接入工具核对与原始回执](recovery/TASK-0100.md)   | D22      | G4   | 110  | D21                |
| [TASK-0107 把到期时钟转成唯一事件](recovery/TASK-0107.md)   | B14      | G3   | 115  | B13、B09、C12      |
| [TASK-0113 让截止与批准互斥](recovery/TASK-0113.md)         | C27      | G5   | 115  | C26                |
| [TASK-0117 让两个运行入口都接管](recovery/TASK-0117.md)     | B18      | G3   | 110  | B07、B14、C17、B15 |
| [TASK-0118 区分可重试故障和等待](recovery/TASK-0118.md)     | C29      | G3   | 100  | C17                |
| [TASK-0122 丢回执后只按能力恢复](recovery/TASK-0122.md)     | B25      | G6   | 115  | B24、D22           |
| [TASK-0123 收尾检查迟到输入](recovery/TASK-0123.md)         | C20      | G3   | 115  | C19、C12           |
| [TASK-0126 找出无人接手的记录](recovery/TASK-0126.md)       | A29      | G3   | 100  | A14                |
| [TASK-0128 答复提交后立即恢复原 Run](recovery/TASK-0128.md) | C28      | G5   | 110  | C27、C14、E08、A32 |
| [TASK-0133 在关闭信号处安全让出](recovery/TASK-0133.md)     | C30      | G3   | 110  | C29、C18、A26      |
| [TASK-0134 记录接管与拒绝原因](recovery/TASK-0134.md)       | D26      | G4   | 100  | C13                |
| [TASK-0151 仅修复缺失的接管责任](recovery/TASK-0151.md)     | C22      | G6   | 110  | C17、A29           |
| [TASK-0160 识别保护丢失并通知运维](recovery/TASK-0160.md)   | D30      | G6   | 110  | D26、A29、C22      |

## 来源、时钟与多端同步

| 任务书                                                      | 组内编号 | 阶段 | 分钟 | 前置                         |
| ----------------------------------------------------------- | -------- | ---- | ---- | ---------------------------- |
| [TASK-0002 给来源事件分配可重放的键](sync/TASK-0002.md)     | B01      | G0   | 85   | 无                           |
| [TASK-0005 离线重连只采纳较新快照](sync/TASK-0005.md)       | E01      | G0   | 85   | 无                           |
| [TASK-0006 区分追加、快照和增量缺口](sync/TASK-0006.md)     | B02      | G2   | 100  | B01                          |
| [TASK-0012 确定一次跟进的实际时刻](sync/TASK-0012.md)       | B03      | G2   | 100  | B01                          |
| [TASK-0017 建立最小入站信封](sync/TASK-0017.md)             | B04      | G2   | 100  | B01                          |
| [TASK-0030 限定个人信号的订阅范围](sync/TASK-0030.md)       | E07      | G0   | 100  | E05                          |
| [TASK-0038 合并重连和变更后的回读](sync/TASK-0038.md)       | E14      | G5   | 100  | E07、E01                     |
| [TASK-0041 共享控制动作与断线重放](sync/TASK-0041.md)       | E25      | G5   | 100  | E03、E01                     |
| [TASK-0045 仅向当前授权人发布变更](sync/TASK-0045.md)       | E08      | G5   | 110  | E07、A15                     |
| [TASK-0049 把目标接到现有订阅](sync/TASK-0049.md)           | E09      | G5   | 110  | E08                          |
| [TASK-0054 Web 与 Electron 共用目标回读](sync/TASK-0054.md) | E15      | G5   | 110  | E09、E14                     |
| [TASK-0056 共享来源只确认完整页](sync/TASK-0056.md)         | B11      | G2   | 115  | B10、B08                     |
| [TASK-0059 Expo 回前台补读](sync/TASK-0059.md)              | E16      | G5   | 110  | E09、E14                     |
| [TASK-0077 桌面深链必须回读](sync/TASK-0077.md)             | E28      | G5   | 100  | E15                          |
| [TASK-0081 手机通知只负责定位](sync/TASK-0081.md)           | E29      | G5   | 100  | E16                          |
| [TASK-0086 已读位置单调递增](sync/TASK-0086.md)             | E19      | G5   | 100  | A13、E04                     |
| [TASK-0102 合并受理与送达回执](sync/TASK-0102.md)           | B24      | G6   | 110  | B23                          |
| [TASK-0112 消除周期的双触发](sync/TASK-0112.md)             | B15      | G3   | 115  | B10、B08、C12                |
| [TASK-0137 已读后撤下旧通知](sync/TASK-0137.md)             | B27      | G6   | 110  | B21、E20                     |
| [TASK-0146 拦下无变化检查](sync/TASK-0146.md)               | B16      | G3   | 110  | B15                          |
| [TASK-0150 暂停与重绑后安全补读](sync/TASK-0150.md)         | B17      | G2   | 110  | B11、A25                     |
| [TASK-0158 把控制命令接到闹钟](sync/TASK-0158.md)           | B32      | G3   | 110  | B14、B17、E12、A32、B18、C28 |
| [TASK-0166 接入已鉴权的 Webhook](sync/TASK-0166.md)         | B12      | G3   | 115  | B11、C12、A27、B18           |

## 联调、回归与验收

| 任务书                                                           | 组内编号 | 阶段 | 分钟 | 前置                                             |
| ---------------------------------------------------------------- | -------- | ---- | ---- | ------------------------------------------------ |
| [TASK-0066 按独立标签评估提醒](integration/TASK-0066.md)         | B29      | G6   | 100  | B21                                              |
| [TASK-0111 复查整套访问策略](integration/TASK-0111.md)           | A14      | G1   | 100  | A13                                              |
| [TASK-0116 验证滚动升级可读](integration/TASK-0116.md)           | A27      | G1   | 115  | A14、A26                                         |
| [TASK-0139 让记忆质量退化可见](integration/TASK-0139.md)         | D27      | G4   | 100  | D02、D03、D04                                    |
| [TASK-0152 对空闲成本做端到端计数](integration/TASK-0152.md)     | D28      | G4   | 115  | D12、B16、D32                                    |
| [TASK-0155 在检查点之后中断再竞争](integration/TASK-0155.md)     | C33      | G7   | 115  | C30、C32、C22、D32                               |
| [TASK-0159 验证按真实时间接管](integration/TASK-0159.md)         | C35      | G7   | 115  | C33、B18、B30、C32                               |
| [TASK-0162 切账号和清除旧材料](integration/TASK-0162.md)         | A34      | G7   | 115  | A28、D27、D31、E31、E28、E29、E09                |
| [TASK-0163 断连后的唯一有效外发](integration/TASK-0163.md)       | B34      | G7   | 115  | B30、D29、A30、D31、E31                          |
| [TASK-0164 竞争最后额度再结算](integration/TASK-0164.md)         | D33      | G7   | 115  | D25、D28、D32、D12                               |
| [TASK-0165 开卡不答，再在另一端续跑](integration/TASK-0165.md)   | E33      | G7   | 115  | E23、E24、C28、D29                               |
| [TASK-0167 停止后重放所有迟到项](integration/TASK-0167.md)       | C34      | G7   | 115  | A24、B32、D24、C33、B34                          |
| [TASK-0168 用真实入口重放审批变权](integration/TASK-0168.md)     | D34      | G7   | 115  | D29、D24、E33、E32                               |
| [TASK-0169 关闭客户端后的空闲与活性](integration/TASK-0169.md)   | E34      | G7   | 115  | B16、D28、C32、A32、B32                          |
| [TASK-0170 两端同键创建后回读](integration/TASK-0170.md)         | A33      | G7   | 115  | A31、B31、B12、B32、C32、E32、B16                |
| [TASK-0171 重放实际来源并制造版本缺口](integration/TASK-0171.md) | B33      | G7   | 115  | B12、B15、B16、B17、C32                          |
| [TASK-0172 让审计找出断链](integration/TASK-0172.md)             | D35      | G7   | 100  | D30、D33、D34、A30、B34                          |
| [TASK-0173 回档后先阻止重发](integration/TASK-0173.md)           | A35      | G7   | 115  | A34、C34、A27                                    |
| [TASK-0174 按标注样本验收通知](integration/TASK-0174.md)         | B35      | G7   | 100  | B29、B34                                         |
| [TASK-0175 验证关停与按能力回退](integration/TASK-0175.md)       | E35      | G7   | 115  | A33、A35、B33、B35、C35、D35、E34、C34、E33、D34 |
