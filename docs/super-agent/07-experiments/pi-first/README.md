# 首版无 Mastra 验证与企业接口兼容试验

2026 年 12 月 25 日，代码基线 `1c4d81f95d`。依据 [ADR-021](../../08-decisions/ADR-021.md) 检验三件事。只用 Pi 能否交付，Rakazo 在 API 重启后能否继续，企业平台是否可通过独立契约接入。三项试验都使用合成数据。真实产品放行仍须 [M0 双设备签收](../../10-acceptance/pilot.md)。

## 复核入口

在仓库根执行。只需工作区已有依赖，Node 26.15.1、tsx 4.23.16、Pi 1.7.0。主验证不加载隔离目录的 Mastra，也不要求 PostgreSQL 或模型。它会执行录制响应下的真实 Pi 调用、边界测试与任务示例，复核本机推理、重启及企业 SDK 的归档。

```sh
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/07-experiments
node "$p/pi-first/check.mjs"
node_modules/.bin/tsc -p docs/super-agent/05-contracts/tsconfig.json
```

[复核程序](check.mjs)核对工作区全部 26 份清单及根锁文件，要求 adapters 无法解析企业 SDK。在[独立主链](native.mjs)通过[模块解析保护](guard.mjs)拦截直接与间接加载。生产候选必须另外验证构建产物和真实运行时，不能仅凭源码无导入通过。

## 原生路径 D

用[三份更新](../assistant/sources.json)生成带来源的报告。Pi 选择资料，Rakazo 的[分配函数](../handoff/partition/assign.mjs)核验范围后生成 A、C 和 B 两组，按[依赖图](../alternatives/dag.mjs)并行执行。真实 Pi 的[读取回合](../alternatives/pi-reader.mjs)一次只可读一份已分配的文件。B 读取成功后、证据提交前注入一次失败。收齐后重复调用交付。缺项、越权读取、重复效果或加载额外 SDK 均判失败。

- [录制响应](native.json)与[本机 MLX](live.json)得到相同的三份证据、并发峰值 2 和 9 次模型调用。失败使 B 重读一次，A 和 C 都只读一次。这里是两个在途分组，模型服务可串行处理。
- [报告](../live/report.md)长 210 字节，复算相邻日期相差 7 天和 8 天。两次提交只产生 1 次合成收件请求与 1 次效果，未加载 Mastra。
- 状态保存在测试目录的 SQLite，进度经过 AG-UI 投影契约校验。没有实际发送外部通知。真实数据库与独立子运行另见下组。
- [六张卡的可执行例子](cards.mjs)从现行 backlog 读取样例并调用[参考函数](../../05-contracts/proposal.ts)，覆盖授权版本、候选、查单、对照和连接器参数。正式产品文件仍由各卡交付。

单独重跑本机推理要求 [固定模型](../product/weights.json) 已缓存，MLX 0.32.5、mlx-lm 0.32.2。命令禁用模型下载。

```sh
HF_HUB_OFFLINE=1 node --import tsx "$p/pi-first/native.mjs" --live
```

## 等待审批时终止并重建 API

[启动器](../handoff/launch.mjs)每轮使用已有共享 PostgreSQL 上的隔离临时库和真实迁移。真实 createApp、Pi、子 Task、子 Run、附件、审批及多次登录。模型协议由[试验路由](../handoff/start.mjs)控制，Pi 通过[本机适配](../handoff/planner.mjs)向两个 MLX 进程请求资料选择、读取和抽取。无外部服务，备注接收方、计算机和模型协议连接为测试实现。审批中的 SIGKILL 仅发给试验自建 API 子进程。

| 观察                                 | [批准记录](api-allow.json)                                    | [拒绝记录](api-deny.json) |
| ------------------------------------ | ------------------------------------------------------------- | ------------------------- |
| Pi 子运行与重叠时间                  | 2 个，4,567 ms                                                | 2 个，3,196 ms            |
| 文件读取                             | A、B 各一次，C 失败一次后补读                                 | 相同                      |
| 重启后                               | 恢复原审批与原附件，未重读                                    | 相同                      |
| 等待中模型请求                       | 0                                                             | 0                         |
| 其他人、过期动作、当前决定、重复答复 | 404、409、200、409                                            | 404、409、200、409        |
| 已写入合成备注                       | 1 条                                                          | 0 条                      |
| 取回的对比表                         | [395 字节，内容与摘要一致](../handoff/evidence/report.md.txt) | 同一份报告                |

这组要求对比表，所以文件与上一组纯列表字节不同。第一次跑两个分支时，纯 API 路径没有 UI 提供的起始时间，推理时刻为 null。已修改时钟起点，拒绝非数值时间，并在两个新库各重跑一次。表中只报告修正后的两轮。重叠值只证明并发，不能用于推算平均速度。当前实验验证等待时的恢复，未替代整机灾难恢复或实机签收。

```sh
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --crash-api --fault
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --crash-api --fault --deny
```

## 企业扩展只在独立实验加载

[调用契约](../../05-contracts/enterprise.md)复用原生版本和审批类型。[43 项边界记录](boundary.json)覆盖未配置、跨组织、授权和租约变更、篡改决定、超时、取消、晚到候选和未知结果。由[测试授权快照](fixture.mjs)与[负例](boundary.mjs)驱动。配置换版、加载途中禁用、跨请求重建同版绑定和写入后回传错槽均有单独反例。发送后未确认的动作不会切换执行方。

[可选适配器](optional.mjs)只在显式运行时从[独立锁文件](../bridge/package-lock.json)对应的目录加载 `@mastra/core@1.91.0`。实际运行 Agent.generate 和 Workflow 的创建、暂停、查询、恢复、取消。模型响应为替身，存储为 InMemoryStore。结果见[独立记录](optional.json)。在同一个工作流定义中先保留三个待审实例，再分别拒绝、取消、批准。拒绝后核对另一实例仍在等待，三项结束后逐项查回。两次独立进程的事件序列完全相同。批准只返回候选。拒绝时 SDK 的运行状态仍是 success，步骤值为 false，适配器保留拒绝。取消后查到 canceled，翻译为 cancelled。三者均不能直接认定父任务完成。

```sh
node --import tsx "$p/pi-first/boundary.mjs"
node --import tsx "$p/pi-first/cards.mjs"
# 仅在需要复现实装兼容性时执行以下命令
out=$(mktemp -d)
cp "$p/bridge/package.json" "$p/bridge/package-lock.json" "$out/"
npm ci --prefix "$out" --ignore-scripts --no-audit --no-fund
MASTRA_TELEMETRY_DISABLED=1 node --import tsx "$p/pi-first/optional.mjs" "$out"
```

企业真实授权目录、厂商托管端、跨进程实例持久化与生产网络重试均未接入。归档不作为企业生产签收或开放目标质量承诺。原始同模型对照见[个人与企业选择](../personal-agent/README.md)。
