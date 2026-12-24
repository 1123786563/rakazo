# 故障注入与预期观察

每次只破坏一个关键点，另有组合的撤权、重排、丢回执与重连。新建同一份合成输入，记录原阶段、提交位置、动作键、授权版本、已发请求、实际受理、附件摘要和用户可见状态。回滚故障后重跑干净版本。下表的“实测”只指链接中的层级。

| 注入位置与动作 | 必须成立的结果 | 证据与尚欠的环境 |
| --- | --- | --- |
| 计划包含重复键、孤边、环或超过上限 | 计划不激活，不消耗工具 | [M0](run.mjs)、[计划层次](../06-contracts/types.ts)，正式 API 另验 |
| 客户端关窗或失联 | 已提交委托继续，重连后一次重读，旧正文不覆盖新版 | [EXP-07](../07-experiments/EXP-07.md)模拟两端，真实服务关窗待验 |
| 文件保存后 SIGKILL | 一份文件，一次发送，读取无需重做 | [EXP-06](../07-experiments/EXP-06.md)实测子进程 |
| 接收方提交后丢弃回执，再重启 | 可查时查原动作，不可查时未知，新增写入为零 | [收件记录](../07-experiments/study/replay.json)，真实供应商另验 |
| 过期租约与两实例并发认领 | 同一意图一次胜出，旧围栏无法推进计划 | [三连接竞争](../07-experiments/postgres/README.md)，真实部署接管另验 |
| 用户撤销批准后重试 | 已到达的效果仍可独立核实，撤权后新请求为零 | [五路对照](../07-experiments/authority/result.json)，裸快照违反条件 |
| 用户改变目标，旧子运行迟到 | 旧内容不得写入新报告，已发生费用仍单独结算 | [版本试做](../09-tasks/calibration/trials.mjs)、[数据库](../07-experiments/postgres/result.json) |
| 模型超时、残缺结构或无进展 | 有上限重试，同一失败不无限消耗，缺条件追问 | [动态样本](../07-experiments/dynamic/result.json)实测结构错误。真实超时和调用费用待验 |
| 工具超时且可能已经写入 | 禁止从错误码推断没有效果，允许独立查单 | [网关反例](../07-experiments/EXP-09.md)，真实收费写需重验 |
| 连接过期或回调重放 | 当前绑定刷新，失效则等待重连。同号同载仅唤醒一次，异载隔离 | [刷新](../07-experiments/connector/evidence/refresh.json)、[回调](../07-experiments/connector/evidence/webhook.json)。双副本待验 |
| 沙箱丢失、旧 PTY 或查看者尝试输入 | 失效输入被拒，未知副作用核对，重建后只挂载可信文件 | [EXP-08](../07-experiments/EXP-08.md)旧 PTY 不满足，禁止默认启用 |
| 同一文本增量重复、跳号、乱序或跨域 | 去重或整段重读，消息不翻倍，跨域零内容 | [事件流](../07-experiments/bridge/exp-03-07.json) |
| 手机批准期间网页先答、服务端改版或撤销成员 | 只有首个有效答复生效，旧按钮和旧内存一并清理 | [界面](../07-experiments/surfaces/evidence/interactions.json)，真实双设备需复验 |
| 删除、篡改材料或替换附件 | 缺项部分完成，摘要错需核查，两者不通知为已完成 | [EXP-11](../07-experiments/EXP-11.md) |
| 目标到期、预算不足、暂停后事件重放 | 等待时模型调用数不增长，恢复需新合法唤醒 | 原有 [AO 研究](../always-on/experiments.md)及 M5 后续验收 |
| 数据库回档到受理前，外部渠道保留结果 | 新写保持关闭，独立对账后才逐项恢复 | [TASK-1030](../09-tasks/A/TASK-1030.md)、[TASK-1333](../09-tasks/D/TASK-1333.md)待实施 |

快速复核可运行 `node docs/super-agent/11-acceptance/run.mjs M5` 和 `node docs/super-agent/11-acceptance/run.mjs M7`。真实 PG 复跑执行 `python3 docs/super-agent/07-experiments/postgres/race.py`。对照中的错误分支故意触发重复受理，仅能在合成接收端执行。禁止在真实客户渠道练习异常写入。
