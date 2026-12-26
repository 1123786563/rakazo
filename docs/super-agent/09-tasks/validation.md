# 计划校验和更新

在仓库根目录，使用满足工程要求的 Node 与 Python 3.11 以上。只读验证不安装任何第三方包，也不写入原台账。

```sh
node docs/super-agent/09-tasks/validate-tasks.mjs
python3 -B docs/super-agent/09-tasks/test_plan.py
node docs/super-agent/11-acceptance/run.mjs all
node docs/super-agent/09-tasks/run-card.mjs TASK-1115 --describe
```

[数据源](tasks.json)保留完整任务字段、43 个验收要求、20 个模块、8 个流程、旧规格映射、两个工作量情形各两套日历、每卡开始、完成、复核和可合并时间。tasks[].logicalDeps 是正式先后，fileDeps 是排定的独占写顺序，deps 为并集。allocation 存资源时段，schedule 存按工作日历展开的时间。复核开发者 reviewer 必须等于 owner，独立审核编号 review_slot 绑定卡号。主责每版新开空白上下文子 Agent 异步审核。验收结论来自子 Agent，禁止自行放行。开发与审核工时分开计算。每张卡的可并行清单取全量同段，条件模式以对应日历为准。相对路径均以仓库根为基准。

[校验器](plan.py)逐项检查编号、存在性、图环、工时和拆分、复核、验证命令、验收标准、前置结束、同人和同文件区间、共享文件可达顺序、真实阅读符号与行号、上下游、产品覆盖、里程碑、版本、日历和关键路径。重新渲染每张卡、任务索引、映射、故事与计划表，逐字节对照。有任何差异即失败。[变异脚本](test_plan.py)只修改内存副本，按预期错误类别核验，再读取正确版本。首轮发现删除负责人会直接引发 KeyError，已改成明确的负责人报错。[35 种反例结果](mutations.json)。

## 避免把排程顺序误当成验收

本轮先用旧计划测试新约束。旧版有 11 个未接到任何业务验收的实现，其中包括历史分页、澄清、停止与手机草稿。另有 7 项需求列出了验收，但其前置链没有覆盖该需求全部实现。已为挂载、权限和用户操作增加 14 张独立卡。校验时只沿 logicalDeps 反向追踪，fileDeps 只用于独占写入。

- 增量实施和契约卡必须进入至少一个增量验收场景。
- 每项需求的所有实现必须真正在它列出的验收场景前置闭包中。一个需求可以跨几个验收，取这些场景的并集。
- 最终收件验收 [TASK-1534](F/TASK-1534.md) 必须经业务依赖覆盖其他 915 张卡。上游已交付时，其 550 张条件卡只作为已核验前提。图完整只表示任务有相应验收安排，不能据此签发产品验收。

反例覆盖伪装成文件顺序的工具展示依赖、错接旧消息验收的实现、跳过最终核对的里程碑。检查顺序为破坏单一条件、断言具体错误、重新检查正确版本。见[挂载路径](../10-plan/wiring.md)。

## 修改源和再生

仅调整文字时修改 tasks.json，执行下列第一条。涉及写集、工期或依赖时，修改 logicalDeps、minutes 与 parts 等事实，重新求解到独立文件，确认范围后再执行最后一条。任务源的初级卡上限为 60 分钟，当前时段模板只容纳 45 分钟，超出时应拆分。求解器在隔离目录使用 OR-Tools 9.15.6755 和 Python 3.13，普通验证不依赖它。不同求解运行可产生等价排法，最终按保存的具体时段重建全部日历。

```sh
p=docs/super-agent/09-tasks
node "$p/validate-tasks.mjs" --write
mkdir -p .tmp
uv run --no-project --python 3.13 --with ortools==9.15.6755 python "$p/optimize.py" "$p/tasks.json" .tmp/sa-schedule.json --seconds 65
node "$p/validate-tasks.mjs" --write --from-json .tmp/sa-schedule.json
```

## 实施卡的验证命令

[运行器](run-card.mjs)用精确编号读取指定交付，默认调用 `pnpm exec vitest run --maxWorkers=2` 加测试路径。数据库卡使用 `pnpm test:integration --spec=...`，先确认原开发 PostgreSQL 已在回环端口 5541 提供服务，再由[统一入口](../07-experiments/postgres/shared.mjs)调用在研 [pg.mjs](../always-on/plan/agents/pg.mjs) 的 run 模式，按卡片负责人分配一次性库，用 CI_POSTGRES_URL 传入现有 harness，结束后由原运行器清理本次库和拷贝。不会创建、重启或停止容器。Prisma 卡单跑 validate，未挂载的端口跑所属包 check。缺交付文件直接失败。预置红例只证明缺口，合入前同一原卡须跑绿。提交证据必须包含本卡新增用例名和实际结果，整套既有用例绿不能替代新增行为。外部环境的验收卡需要实际记录，本地替身通过不会签发上线许可。

研究期间运行的是上述计划检查、变异、代表卡试做及原型演练。没有运行尚未开发的全部正式产品测试。

## 原团队还在做时

[开工表](../10-plan/ready.md)仅列出不需要原团队交接、也不与上游写入同一文件的增量工作。[计算器](ready.py)读取同一份 tasks.json，按 DAG 传播未交接项，复用原有复核窗口。变动任务后执行 `python3 -B docs/super-agent/09-tasks/ready.py --write` 再运行总校验。未知、重复、缺少前置的交接均须失败。合入前需要原团队提供证据。表中日期只表示独立工作的保守位置。
