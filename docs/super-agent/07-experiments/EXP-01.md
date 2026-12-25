# EXP-01　当前 Rakazo 能不能承担短执行

## 判定方法

假设是先沿用现有 Run，用新增的目标和执行计划连接多次短执行。对照是把重试、历史、租约、审批和通知移到新框架。若现有链路不能认领同一 Run、冻结写入、隔离可见性或保留可读结果，就逐项缩小复用范围。检查每个生产入口和行为测试，不用测试数推算产品完成比例。

基线为 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。macOS arm64，Node 26.15.1，pnpm 12.18.0，Vitest 5.1.2。用[离线执行器](../always-on/lab/unit.mjs)从[样本清单](baseline/unit.json)取 53 个测试文件，关闭缓存，两个 worker，隔离 HOME 和 TMPDIR。要求实际执行全部断言、没有失败或跳过、逐文件数量匹配。历史结果校验另计。

```sh
node docs/super-agent/always-on/lab/unit.mjs > .tmp/sa-unit.json
diff -u docs/super-agent/07-experiments/baseline/unit.json .tmp/sa-unit.json
node docs/super-agent/always-on/lab/verify.mjs
```

## 实际结果

本轮离线运行 1,459 项通过，失败 0，挂起 0。逐字节相同的[原始计数](baseline/unit.json)列出文件与断言数。[源码追踪](../01-research/rakazo-codebase.md)解释触发、授权、运行和回读。[复用矩阵](../01-research/reuse-matrix.md)按产品行为给出缺口。Always-on 的 `verify.mjs` 通过了归档校验，显示 150 项数据库断言。这个命令本身只核验归档。下节另用独立运行器重新执行了全部 150 项。`wallRechecked`、`bridgeRechecked`、`matrixRechecked`、`journeyRechecked` 均为 false。

既有执行器有认领、续租、模型工具回合、停止和检查点。普通运行的动作键仍可能随 Run 改变。它不能独自证明重新规划后的跨运行去重。选择保留执行器并增加稳定意图、跨运行步骤和目标范围。只要目标无新增输入且没有到时或有效唤醒就不占用模型。此组不覆盖新计划、真实远端模型、三端联合运行、整库重启或生产部署。

## 失效对照

首次跑 `node docs/super-agent/always-on/lab/verify-controls.mjs` 在子进程 60 秒限制处中断，未计通过。相同 Node 和命令复跑，原样校验成功，九次分别篡改预算、恢复、审批、投递、时钟、旅程、桥接、检索或对照记录都被拒绝，还原后再通过。见[逐项结果](baseline/controls.json)。这是证据完整性测试，不能替代数据库故障实验。

## 同一清单在 PostgreSQL 上的三次完整执行

**PASS，限这 13 个文件。** 在既有本地 PostgreSQL 18.7 上，每次只分配独立的临时 A 库。迁移角色和应用角色分离，不新建或重启容器。[串行执行](baseline/serial.mjs)使用在研 runRegression，每项实际运行，13 个文件、150 项通过，0 跳过，与历史清单逐文件相符。[原始结果](baseline/serial.json)。再用[常规集成入口](baseline/db.mjs)调用 pnpm test:integration，保留原始应用角色和分库策略。两轮新库各 150/150，[程序计数](baseline/db.json)逐字节相同。三轮用的是相同测试，统计覆盖时只算 150 项。

第一次对照不能通过。在未禁用开发环境加载时，第一轮截断记录仅保留一条 FAIL 和末尾的 [4/4] 组号，第二轮明确保留五条 FAIL。第一轮用例数不能仅从分组推算。定向运行 eval-memory 与 memory-long 两个文件，Pi 和 scripted 各失败 5 项，表面是脚本模型步骤未消费。只在临时 Vitest 转换中读合成样本的 result.reason，五项均在模型前被计费访问条件拒绝。无分库、分库串行、分库并行及合成密钥、URL、运行参数组各 5/5，未支持“数据库拷贝导致”的推断。[去敏诊断记录](baseline/diagnosis.json)中 null 表示该轮未插桩。

[测试入口](../../../packages/testkit/src/cli/harness.ts#L15)会在创建测试子进程之前调用 [loadRootEnv](../../../packages/core/src/node/load-root-env.ts#L5)。仅在外层进程显式设置 RAKAZO_ENV_FILE=none 后，常规入口连续两轮通过。不读取本机环境文件内容，不推断是哪一个实际配置值。验证器和[实施卡命令](../09-tasks/run-card.mjs)在启动前固定隔离开关。这里没有调整产品权限、计费或测试断言。

在仓库根复跑，使用已经运行的[共享开发实例](postgres/shared.mjs)。无实例时留作未验证。指定的临时库由原运行器回收。

```sh
set -eu
mkdir -p .tmp
p=docs/super-agent/07-experiments
out=$(mktemp -d .tmp/sa-db.XXXXXXXX)
node "$p/postgres/shared.mjs" A node "$p/baseline/serial.mjs" > "$out/serial.json"
node "$p/verify-json.mjs" "$p/baseline/serial.json" "$out/serial.json"
node "$p/baseline/db.mjs" > "$out/db.json"
node "$p/verify-json.mjs" "$p/baseline/db.json" "$out/db.json"
```

## 产品接口的单独验证

[真实 RPC 联合试验](product/README.md)通过现有 createApp 注册合成用户，打开本地模型连接，每次向 threads.send 提交两遍相同的 nonce。两个独立数据库各三例，全部回到原 Run，threads.get 均只有一条非空回复。实模型的一次拒写判断错误由测试授权边界阻断。不能把这组三例追加到 150 项历史清单的覆盖数。
