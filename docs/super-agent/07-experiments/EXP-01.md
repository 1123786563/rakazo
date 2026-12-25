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

本轮离线运行 1,459 项通过，失败 0，挂起 0。逐字节相同的[原始计数](baseline/unit.json)列出文件与断言数。[源码追踪](../01-research/rakazo-codebase.md)解释触发、授权、运行和回读。[复用矩阵](../01-research/reuse-matrix.md)按产品行为给出缺口。Always-on 的 `verify.mjs` 通过了归档校验，显示 150 项数据库断言。该数来自归档，不能记作本轮重新执行 150 项。`wallRechecked`、`bridgeRechecked`、`matrixRechecked`、`journeyRechecked` 均为 false。

既有执行器有认领、续租、模型工具回合、停止和检查点。普通运行的动作键仍可能随 Run 改变。它不能独自证明重新规划后的跨运行去重。选择保留执行器并增加稳定意图、跨运行步骤和目标范围。只要目标无新增输入且没有到时或有效唤醒就不占用模型。此组不覆盖新计划、真实远端模型、三端联合运行、整库重启或生产部署。

## 失效对照

首次跑 `node docs/super-agent/always-on/lab/verify-controls.mjs` 在子进程 60 秒限制处中断，未计通过。相同 Node 和命令复跑，原样校验成功，九次分别篡改预算、恢复、审批、投递、时钟、旅程、桥接、检索或对照记录都被拒绝，还原后再通过。见[逐项结果](baseline/controls.json)。这是证据完整性测试，不能替代数据库故障实验。
