# PoC-07 / PoC-08 补验　等待审批时终止 API

本页保留旧组四轮依据。首版默认 Pi 路线和新一轮批准、拒绝见[重启补验](../pi-first/README.md)。重放本页旧组时才为 launch.mjs 添加 `--legacy-mastra`。

**四轮均能从原登录恢复同一份审批和报告。** 在两轮允许和两轮拒绝中，负责 RPC 和 Pi 的 Node 进程均收到 SIGKILL 后退出。全新的进程只从受控客户端接收原账号的登录态和 botId，用相同本地存储目录及数据库重建服务。它必须自行读出原线程、Run、Message、审批效果号和附件。恢复等待期间未发出模型请求。验证限于等待用户答复这一故障点。

## 隔离环境和输入

[启动器](launch.mjs) 在每轮已有共享实例的一次性数据库执行真实迁移。Node 26.15.1、PostgreSQL 18.7、Mastra Core 1.91.0、MLX 0.32.5、mlx-lm 0.32.2。[问题和受限提示](team.prompt.ts)要求核对[三条合成变更](../assistant/sources.json)并在批准后添加一条演练备注。[服务装配](boot.mjs)使用实际 createApp、Pi、认证、附件、授权和 PostgreSQL。模型协议桥、CRM 收件方和计算机为测试实现。应用进程内唤醒驱动为 memory。合成 CRM 在重启前没有收到任何写入，试验不能证明外部提交后的实际持久性。

1. [模型端点和父控制器](restart-api.mjs)独立运行。每次真实模型提出读取分组，并对分支做选择和提取。协议桥把有界结果映射成真实工具调用。两个独立子 Run 各读指定材料。强制 C.json 首次读取失败，仅它重读。
2. [应用进程](api-host.mjs)创建三个同账号登录和独立异账号。相同 nonce 提交两次，断言返回同一 Run。等待两个独立的子 Task 和 Thread 返回，核验时间交集、文件内容和零备注。收到 pending 后，在数据库中确认原 Run 的状态。
3. 父进程先看到原进程以 SIGKILL 退出，再启动下一进程。新进程不接收任何目标执行游标、审批 ID、文件 ID 和计划。四份合成会话仅通过单次私有进程通道转交，不写到证据。服务重新读取、以原 nonce 重发、重新下载。控制器将新旧读出的全部引用对比相等后才交付决定。
4. 用其他账号和错误效果号各试一次。由原用户的另一会话提交决定，原 Web 会话立刻提交相反决定。最终对比五个 Run、读取次数、附件、同一审批已结及实际合成收件数量。未结束、重复效果、等待时调用模型、权限变化或文件字节变化均算失败。

| 原始执行                                     | 同时运行区间交集 | 待批、重启、答复后的尝试数 | 接收方效果 | 额外资料读取 |
| -------------------------------------------- | ---------------: | -------------------------- | ---------: | -----------: |
| [第一轮允许](evidence/api-first-allow.json)  |         10994 ms | 1、1、2                    |          1 |            0 |
| [第一轮拒绝](evidence/api-first-deny.json)   |          9455 ms | 1、1、2                    |          0 |            0 |
| [第二轮允许](evidence/api-second-allow.json) |          5066 ms | 1、1、2                    |          1 |            0 |
| [第二轮拒绝](evidence/api-second-deny.json)  |          8277 ms | 1、1、2                    |          0 |            0 |

四轮均从 waiting_input 恢复，原五个 Run 结束。每轮等待前 12 次协议请求，重建及重读期间 0 次，答复后 1 次。审批顺序对应 404、409、200、409。每轮中断前、重启后待审批、结束后三次分别校验同一报告 395 字节与摘要。所有者、命中缓存、异账号带正确缓存标签、匿名分别返回 200、304、404、401。[核对脚本](api-check.mjs)对 14 种篡改分别拒绝，详见 [结果](evidence/api-recovery.json)。没有把这四次无界面试验并入七次交互耗时。

## 如何重跑

首次复跑先完成 [原依赖准备](README.md)。默认为 archive 模式，后续命令逐轮实跑。失败时不得改动已归档证据。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/07-experiments
h="$p/handoff"
node "$h/api-check.mjs"
out=$(mktemp -d)
for i in 1 2; do
  node "$p/postgres/shared.mjs" A node "$h/launch.mjs" --fault --crash-api > "$out/allow-$i.json"
  node "$p/postgres/shared.mjs" A node "$h/launch.mjs" --fault --crash-api --deny > "$out/deny-$i.json"
done
node "$h/api-check.mjs" "$out/allow-1.json" "$out/deny-1.json" "$out/allow-2.json" "$out/deny-2.json"
```

## 结论及剩余缺口

等待点不需要另存客户端审批状态，也不需要恢复 Mastra 实例。用原身份重新取权威事实、复核效果、同一 Run 增加尝试即可。重启前后的会话密钥和工作区不变。没有同时停掉数据库、对象存储、模型服务或整组副本，没有运行外部供应商、真实移动安装包及跨物理主机切换。外部已受理时的故障另见 [Graphile 试验](../live/README.md)，首个分支提交中断另见 [并行汇合](evidence/restart.json)。
