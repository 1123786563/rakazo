# 技术预研实验索引

[总览](../README.md) · [全部验收项](../12-test-and-acceptance.md) · [脱敏观察值摘录](observations.md) · [代码检索索引](source-map.md)

2026-12-28 在临时目录运行独立样本，仓库仅保留 Markdown。网关和数据库容器无外网、无宿主端口，模拟上游与网关共享隔离的回环网络。外部访问只用于查证公开资料、核验文档链接和获取依赖。未连接现有业务数据库、真实模型或支付账户。实验以参考版本为准，不把最新在线文档的功能倒推到该版本。

| 项目        | 参考环境与可核对标识                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rakazo      | `27b867fdb1691b2fffa8e71cfcd0d85a8368d05f`；集成差异 `edb82de8e063ae2b6e870c7ab3c3a4b1b153b115`                                                                                                                                                                                                                          |
| Bifrost OSS | `maximhq/bifrost:v2.4.0`，镜像摘要 `sha256:a1c90607dcfd13c1fb2f9476ceb3bb24407a50ade7fdf3e61a59fb42b09e5c57`。容器 `GET /api/version` 返回 `v2.4.0`                                                                                                                                                                      |
| 源码        | [transports/v2.4.0](https://github.com/maximhq/bifrost/tree/transports/v2.4.0/transports)，[配置 Schema](https://raw.githubusercontent.com/maximhq/bifrost/refs/tags/transports/v2.4.0/transports/config.schema.json) SHA-256 `ddba31b734b4427a25f73340ae9abd3516cf4035bbe48eaa97c49b48d0825844`，与 Go 模块包内副本相符 |
| 依赖版本    | 参考 [go.mod](https://raw.githubusercontent.com/maximhq/bifrost/refs/tags/transports/v2.4.0/transports/go.mod)，core v1.14.1、framework v1.11.1、logging 和 governance v1.11.1                                                                                                                                           |
| 数据库      | PostgreSQL 18.7，`postgres:18-alpine`，镜像摘要 `sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5`。psql、pgbench，独立临时库                                                                                                                                                                     |
| 执行环境    | Linux arm64 容器，模拟上游 Node 24.24.0，离线 SDK 实验 Node 26.13.1、Go 1.27.4，数值实验 Python 3.14.10，摘取的纯函数在 Bun 1.5.0 下运行                                                                                                                                                                                 |

## 如何复查

- [网关 EXP-01 至 07、14](gateway.md) 给出上游响应约定、请求参数、目录字段、调用标识、重启方法和实际观察。可在隔离环境按相同顺序重新构造。版本变化后重验 Header、VK 作用域、字段优先级、别名继承和日志持久性。
- [金额与账本 EXP-08、09、11 至 13、15](money-ledger.md) 给出固定种子、事务次序、pgbench 参数、回放查询与核对值。数据库实验用迁移节选和研究用 SQL，未运行生产 Prisma 入口。
- [支付 EXP-10 及故障补充](payments.md) 记录两个官方 SDK、临时签名数据、负例、跨渠道竞态以及两笔从通知到结算和部分退款的串联结果。没有任何真实商户凭据。
- [脱敏观察值](observations.md) 保留聚焦结果、原始字段拼写和数字。当前任务只交付方案及实验记录，未将临时服务、样本脚本、密钥、容器卷或生成的依赖放入项目。复现说明不是一键运行套件。

**证据分级。** 网关 HTTP 实验与离线 SDK 是已运行的软件。收费换算、账本、回放、协议状态为独立原型。仓库现有流程由源码确定。未来正式服务、真实供应商与收单产品、生产高可用能力仍需验收。
