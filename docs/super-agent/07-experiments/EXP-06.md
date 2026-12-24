# EXP-06　进程退出后从哪里继续

假设以持久检查点加接收方回执恢复，能避免重做已完成的读和盲发已受理的写。比较保存后退出、收件后退出可查单、收件后退出不可查单，再与正常 Worker 路径对照。Node 26.15.1、macOS arm64、两个独立 SQLite 文件、合成产品记录。父进程在每个样本新建临时库，子进程真正接收 SIGKILL，父进程验证信号后重启执行器。没有杀宿主数据库。

```sh
node docs/super-agent/07-experiments/assistant/run.mjs
```

[源码](assistant/run.mjs)检查退出、读取次数和回执。[子进程](assistant/execute.mjs)先临时写文件再改名，通过摘要验收后登记发送。[事件记录](study/replay.json)中 `save` 只保存一次且收到一次。`receipt` 只有一次发送和一次查单，仍判 delivered。`unqueryable` 接收端实际一条，发送端判 uncertain。再次重启均无第二次发送。若状态未经查证变成 delivered、出现重复效果、恢复重新执行三次读取或丢失文件，就判失败。

选择生产环境用既有 PostgreSQL Run 认领、进度和事务内备份。恢复前验证原目标修订和文件，区分未知与失败。此探针由父进程重启子进程，没有运行 Graphile 定时接管。另见[已归档的真实时钟接管](../always-on/results/wall-clock.json)。不能用归档替代本轮整库停机演练。

## 追加证伪

见[撤权与重试的五路对照](authority/README.md)和[PostgreSQL 双连接竞争](postgres/README.md)。分开统计重复请求、实际效果和撤权后请求。这两组实验分别复跑两轮。

## 真实模型联合补验

[一次委托到一次收件](live/README.md)把本地 MLX、Mastra、Pi 工具、独立子上下文、Rakazo 附件、PG 通知、真实 Graphile 后备、AG-UI 和 assistant-ui 放入同一轮执行。两次重建测试库均得到相同报告和一条收件。桥接策略与测试授权固定，未验证开放式工具选择和生产部署。
