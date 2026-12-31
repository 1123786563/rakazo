# 编排选型与复验

[工程入口](README.md) · [主控操作](workflow.md) · [迁移对账](migration.md) · [验收矩阵](testing.md)

每次用同版输入比较。先核实来源覆盖、编号、依赖、已交付证据、在途工作和恢复能力，再比较时间。任一签收记录丢失、允许重复写入或旧规则失效，都应停止切换。运行时数字保存在本机生成的报告和原始数据里。

## 引擎与目录

| 验证对象       | 怎么查                                                                                               | 采用的做法                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 沿用原生登记   | 对照已发布的原始清单和实际登记，分别运行原生交接与 `handoff`                                         | 原生工具能验证既有签收，历史清单无法独自覆盖后加的登记。保留原检查，先逐项核实增量和改号，再调用原生判定             |
| 单独使用新引擎 | 在临时 Git 仓库运行 `demo` 和 `rehearse`，查同一任务是否能双领、子项能否越界、过期令牌能否生效       | 新任务可以用一份结构化定义和公共事件台账完成全流程。它没有替老项目签收的权力                                         |
| 兼容接入       | 对同版旧快照运行 `migrate`，先改一个前置、路径或摘要做反例，再用原件复验。改动只用临时副本           | 当前采用这种接入方式。原生来源继续维护写权，项目入口和任务身份统一，旧工具转发到通用引擎。后续项目只增加定义和验收   |
| 合并或移动原文 | 以改造前提交运行 `inventory --base <提交>`，查引用、摘要固定点、已跟踪脚本与重新生成来源             | 迁移公用规则和阅读入口。已签名原文、历史交接依据、原生回放和产品材料按原路径保留。删除前先在临时目录试移并核实调用者 |
| 任务格式       | 比对旧 CSV、Markdown 正文、JSON 登记和实际前置，试用第四个项目的模板走完交付                         | 新项目使用版本化 JSON。说明、任务书、编号表和看板从同一份数据生成。补充内容显式标记来源，保留原文和反例              |
| 页面           | 用原生快照与新看板的分工、签收和待 CI 数量交叉检查。在无网络桌面和窄屏执行搜索、分段卡跳转与证据查验 | 原生组别直接投影。跨项目阅读使用同一页面，文件版可离线，持续查看使用本机事件通知后重读。浏览器不保存另一套进度       |

## 交付演练

```sh
pnpm test:orchestration
pnpm orchestrate validate
pnpm orchestrate demo
pnpm orchestrate rehearse
```

- `demo` 创建一次性 Git 仓库，使用收据模板，核对重复投递与金额冲突，分别运行开发、独立复核、集成后回归。输出应包含不同的开发与集成提交、签收事件和拆分成本。临时提交随仓库销毁。
- `rehearse` 让 20 个独立进程争同一卡，再领互不冲突的任务。首轮只能一人成功，次轮应得到 20 个不同任务。写入事务中途退出不得留下半条记录。过期人员不得交付，暂停后不得派工，同一席位不得自审。所有进程均为本地命令，没有调用模型。
- 测试还会改变前置、登记、任务书版本与集成提交，检查交接、回收、重开、分支移动和过期准备包。跨项目真实运行需另按[联合验收](testing.md)取证。

## 用真实进度复算

```sh
pnpm orchestrate status --live
pnpm orchestrate start --prepare
pnpm orchestrate report --live --samples 100
```

用输出目录中的 `plan.json` 复核每次分配的开始、结束、席位、任务和原始分钟数。不同情景使用相同的估时和任务集合，`active` 明示关闭 M3，`half` 与 `fast` 只用于评估实施速度变化。对照项目包含责任组、席位数、关键链优先、文件与目录互斥、复核人数、测试库容量和准备项的独立审核。测试库结果是容量敏感性分析，不能作为 PostgreSQL 吞吐量的实测值。

用 `reviewed` 核对 48 小时检查点。若总席时超过容量或最长依赖链超过目标，更多空闲席位无法独自解决串行瓶颈。查看关键链的第一张在办卡、相邻可复用复核和未解除的产品限制，再按[拆分预演](workflow.md#运行中拆分)估算。业务授权、实机凭据、外部 CI 和正式交接必须逐项满足。所有模拟时间都排除了无法从本机记录可靠估计的外部等待。

最后检查 `handoff`。无文本冲突、相同结果树、独立复核和正式联合验收各有不同的证据。未完成双线交接时，不启动统一分支上的后续任务。

## 旧入口的回归范围

```sh
node --test --test-concurrency=2 docs/super-agent/always-on/plan/*.test.mjs
python3 -B -m unittest discover -s docs/super-agent/always-on/plan/delivery
```

- [检出](../super-agent/always-on/plan/checkout.test.mjs)、[归集](../super-agent/always-on/plan/integrate.test.mjs)和[集成来源](../super-agent/always-on/plan/integrated-source.test.mjs)覆盖基线与交付范围。新检出的[依赖准备](../super-agent/always-on/plan/agents/deps.mjs)和[历史数据库模板](../super-agent/always-on/plan/agents/pg-prefix.mjs)仍按项目手册按需使用。
- [任务约束](../super-agent/always-on/plan/plan.test.mjs)、[运行回执](../super-agent/always-on/plan/run-report.test.mjs)、[来源重验](../super-agent/always-on/plan/source-revalidation.test.mjs)保障原始证据可复验。[旧双线测试入口](../super-agent/always-on/plan/delivery/test_delivery.py)转发到通用测试。
- [发件接管实验](../super-agent/always-on/lab/outbox-handoff/README.md)的[执行脚本](../super-agent/always-on/lab/outbox-handoff/run.mjs)需要专用 PostgreSQL 环境。界面回放的[样式输入](../super-agent/07-experiments/fusion/tailwind.css)和[入口](../super-agent/07-experiments/layout/e2e/main.tsx)在[重放脚本](../super-agent/07-experiments/layout/reproduce.sh)中复制到临时目录，不用原目录直接加载页面。
