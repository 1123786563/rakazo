# 在仓库根复核交付

当前任务与依赖使用 `python3 -B docs/super-agent/10-acceptance/verify.py --planning-only --fixtures`。它重建预算图和原生候选图，核对[排期结果](../08-planning/verified.json)、工作簿和[隔离回放](../08-planning/unified/evidence.json)。不发布任务，不读取真实台账，不生成产品签收。

下方的全套验收归档对应历史研究基线。研究采集器要求产品源码与 `1d0e1e05cf` 一致。当前仓库已有后续产品改动，须单独更新研究证据才能重新签发全套报告。规划校验保留这一限制。

[统一编排复核](../08-planning/unified/README.md)单独列出带台账快照的隔离实验。常规检查重建候选和传递路径，不需要在线台账。两个容器的实验计入历史证据。当前数据库由 Always-on 管理。

首版检查包括 [Pi 主链和企业接口反例](../07-experiments/pi-first/README.md)。默认只用工作区依赖回放，重读真实 MLX、重启和可选 SDK 的归档。复跑 SDK 兼容试验使用独立命令，禁止把厂商依赖装入产品。

首次检查需要工作区依赖、Git 历史包含 `884741e882` 和 `1c4d81f95d`，归档提交 `1d0e1e05cf`、上游规格至 X0234、Node 26、Python 3.11 以上和 pnpm。常规入口可在本机读取归档和运行本地断言，模拟服务只在回环地址启动。不执行产品 Web 与桌面 E2E，不使用私人账号。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent
pnpm db:generate
python3 -B "$p/10-acceptance/verify.py" --fixtures
```

[历史全套报告](verified.json)与[检查程序](verify.py)。只需复核预算来源和派生文件时用 `python3 -B docs/super-agent/08-planning/verify.py --mutations --fixtures`。[计划结果](../08-planning/verified.json)与活跃来源的摘要应相等。修改候选、工时或依赖后按[同源再生成](../08-planning/README.md)重算。切勿从 Excel 反向覆盖 JSON。

[十线验证](../07-experiments/agents/README.md)已并入检查。默认校验源码摘要、独立审核回执、数据库隔离与崩溃记录，只读复核历史派审证据，重新编译本次统一 DAG。重新创建演练临时库使用该页的独立命令。汇总中的 `--postgres` 仅用于已有的契约 SQL 实验。

## 只复核原型

首次在干净检出中复验时，先从仓库根执行 `pnpm db:generate` 生成电脑控制检查所需的 Prisma 客户端，再执行 `python3 -B docs/super-agent/10-acceptance/verify.py --prototypes-only`。此模式复用全量命令的同一组检查，不读实时账本，不启动产品客户端，不调用模型和外部系统。可单独复核[报告](../02-technical-validation/super-agent.md#补验报告本身)、[交付](../07-experiments/handoff/README.md)、[范围与回执](../07-experiments/authority/README.md)和[电脑控制](../02-technical-validation/cubesandbox.md)。结果保留 `production: NOT_VERIFIED`。此模式不检查排期、候选构建、设备或正式发布。

## 本地核对的证据

| 对象             | 实际检查                                                                                                     | 不能推导的结论                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| 工程与 Mira      | 复核 manifest、内部依赖、源码锚点、真实函数调用、公开页留档与合成报告的日期差                                | 没有重新操作手机 Mira，也没有窥探其内部                         |
| 三路方案和跨端   | 核对真实样本、重叠窗口、收据、模型计数、产物字节、补丁版本与截图摘要                                         | 没有重新签发外部授权或启动生产 KVM                              |
| 数据库和契约     | 严格编译端口、样例和断言，重开本机 Mock，检查 Prisma 增量、清理归档和迁移边                                  | 在研父表仍有替代表。旧 Bot 销毁须在迁移前联测                   |
| 里程碑与产品验收 | E01 至 E16 逐项和 M0 至 M10 成组复核。严格和生产模式分别退出 3 和 2。实机缺证退出 2                          | 程序退出 0 仅说明复核满足预期，包括正确拒绝的情况               |
| 排期             | 逐卡、逐边、写入冲突、复核、TL 预约、日容量、卡片、CSV、Excel 和人工校准标记                                 | 实际工期依赖交接与人员资源，不能依据校验结果承诺日期            |
| 历史             | [原计划复核](../11-acceptance/verify.py)以原提交的规格核验 916 张历史卡。新版核对全部上游规格与 462 张增量卡 | 旧 A 至 J 计划不适用于新派工。不要重复启动 Always-on 团队的工作 |

带 `--fixtures` 时每个样例单独执行一次，样例均保留 NOT_VERIFIED。省略时仍核对全计划、三种表格、文档、试做和变异。原型重跑与证据重读分离。首次真实 PostgreSQL 和 AG-UI 重跑先按 [契约说明](../05-contracts/api.md) 准备独立桥目录。只在已有的受控共享开发实例上执行以下命令，脚本使用专属临时库。

```sh
export PATH=/opt/homebrew/bin:$PATH
pnpm db:generate
python3 -B docs/super-agent/10-acceptance/verify.py --fixtures --postgres --bridge .tmp/sa-audit/bridge
```

真实模型、界面和故障运行分别在 [主链](../07-experiments/handoff/README.md)、[整进程退出](../07-experiments/handoff/api-restart.md)、[版本复测](../07-experiments/patch/README.md)、[集成试验](integration-tests.md)中给出。附加参数只重跑契约指定的 SQL 和桥编码器。

## 共享工作区的工程检查

[工程结果与逐个出错文件](engineering.json)和[隔离对照](control.json)记录本次实际环境。仓库 HEAD 为 `884741e882`，另有未合并的上游规划工作。以下命令分别执行并读取退出状态，任一失败不能作为整体放行。

```sh
export PATH=/opt/homebrew/bin:$PATH
pnpm check --concurrency=2
pnpm checks
pnpm lint
node scripts/checks/client-duplicates.mjs
node --test scripts/checks/import-boundaries.test.mjs
node docs/super-agent/10-acceptance/baseline.mjs
```

| 检查                   | 观察                       | 复核方式与责任边界                                                                                                                                                                                                                  |
| ---------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作区类型检查         | 25 个任务全部成功          | 含构建缓存命中。隔离契约、领域状态机、试做样例和适配器仍需上述设计校验单独覆盖                                                                                                                                                      |
| 仓库规则               | 417 项中 414 通过          | 其中两个失败都来自上游扩展规格引用的 `packages/core/src/goals/notification.ts` 尚未出现在这份检出。独立原始归档 30 项通过，仅替换 B35 后仍 30 项通过，加入 X0179 两个规格文件后剩 28 项通过。两次缺失路径相同。请随上游代码合入重测 |
| 导出清单               | 另一个失败报告两条陈旧记录 | 用 `16b0fdafb4` 的扫描器及当前扫描器分别分析该提交，结果相同。当前工作区排除本设计、包含本设计两组也返回相同集合。保留已有清单，避免借助文档文字制造引用                                                                            |
| 格式                   | 13 处错误                  | 10 份旧规格与原始提交逐字节相同。另外三份属于在研 TASK-0174 和 X0179。没有更改这些输入。较大的 JSON 不依赖格式工具读回，计划校验逐字段检查                                                                                          |
| 包边界和客户端重复逻辑 | 两条独立命令退出 0         | 初次检查发现隔离试验的跨包路径及格式问题，改用公开入口后重新执行契约实库与布局实验。结果仍受各自实验范围约束                                                                                                                        |

[可复现对照](baseline.mjs)需要两个历史 Git 对象。使用临时归档，仅覆盖归档内的 B35 调整和 X0179 规格，无须切换分支或变更工作树。退出 0 表示重现的差异符合对照条件。后续上游合入后，优先依据实际整仓检查判定，不把这个历史差异永久列为例外。

**Evals not run**。没有更改正式提示或工具说明，未执行产品提示对比套件。独立 MLX 对照、受控协议响应和拒签测试的分母分别列在 [模型观测](agent-evaluation.md) 和 [试点验收](pilot.md)。产品的 Web 和桌面端 E2E 按仓库约定留给 CI。

新增 [A2UI 检查](../07-experiments/a2ui/check.mjs)验证归属反例、46 项拒绝结果、重载、撤权及证据摘要。E16 当前属于受限观测。签收脚本继续拒绝仅凭存档发布。
