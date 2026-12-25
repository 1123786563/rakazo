# PoC-02　从三路执行对照到 Pi 原生提案

**首版采用 D。** [配对补验](../07-experiments/personal-agent/README.md)加入 Pi 提案、Rakazo 编排、Pi 执行的第四条路线。12 组同模型提案逐字一致，各 9 组达到目标。D 在两批真实模型交付中 12 次均通过，随后又通过[无 SDK 的主链与重启验证](../07-experiments/pi-first/README.md)。原三路实验都依赖同一个 Mastra 提案器，只能用于比较后续执行分工。选型按 [ADR-021](../08-decisions/ADR-021.md)。

[实验入口和重跑命令](../07-experiments/alternatives/README.md) · [六种控制路径](orchestration.md) · [核验脚本](../07-experiments/alternatives/check.mjs)

## 把调度和执行分开比较

所有路径都先调用同一个无工具 [Mastra Agent](../07-experiments/alternatives/proposal.mjs)。它从[同一条用户指令](../07-experiments/dynamic/goal.prompt.ts)提议范围和交付条件。后端独立校验提案，只允许读取甲、乙、丙，随后本地生成一份报告并写入一个合成收件箱。每个分支独立请求 `read_source`，再用真实工具返回的日期和更新生成结构化结果。分支无交付权限。

| 路径                    | 在哪个位置做决定                                                                                 | 实际跑过的代码                                                                                                                                         | 需要维护的边界                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| A　Mastra 替代 Pi       | Mastra 建图、并行、重试与汇合。每个分支的模型与工具循环也由 Mastra 执行                          | [Workflow](../07-experiments/alternatives/workflow.mjs) 和 [Agent.generate、createTool](../07-experiments/alternatives/mastra-reader.mjs)，没有调用 Pi | 若替代产品运行时，需补齐已有事件、预算、上下文、检查点与中断语义          |
| B　Mastra 编排，Pi 执行 | Workflow 的 `parallel` 创建每个读取步骤，步骤失败由 SDK 重试，`then` 收集结果                    | 同一 Workflow 里调用 [PiAgentRuntime.run](../07-experiments/alternatives/pi-reader.mjs)，通过 `modelFetch` 返回本机模型结果                            | 要关联工作流步骤、Pi 子运行和本地已提交事实。两套恢复机制不能同时发起写入 |
| C　Mastra 仅提案        | 适配器返回结构化计划后退出。Rakazo 侧按 [layers](../06-contracts/types.ts#L202) 决定就绪项与补读 | [依赖图执行器](../07-experiments/alternatives/dag.mjs)启动与 B 相同的 Pi 分支，无 Workflow                                                             | 后端自己维护依赖展开、失败处理和汇合。只有一份执行进度需要恢复            |

A 与 B 只换分支执行器。B 与 C 只换派发和恢复机制。B 收到的修订计划只包含乙、丙时，真实 Workflow 只派两次 Pi 读取。C 的同一对照也只读这两份。两者都没有读甲或交付。该对照止于读分支，见[行为记录](../07-experiments/alternatives/evidence/faults1.jsonl)中的 `revised`。A 的测试进程也加载共享试验程序，无法由此计算去掉 Pi 后产品的启动时间或安装体积。

## 同一模型下用户等了多久

上海时间 2026 年 12 月 25 日。两批各预热三路一次，再各跑六轮交错排列。第二批重启 Node 和 Python，反转顺序。每路每种模式 12 个计时样本。以下单位为毫秒。每格为中位数，括号内是最小值至最大值。

| 路径 | 模型首片段              | 首次可见进度              | 首条核验事实                | 完成核验总时延              |
| ---- | ----------------------- | ------------------------- | --------------------------- | --------------------------- |
| A    | 480.8（234.0 至 897.5） | 1461.3（745.3 至 3586.3） | 6399.8（3638.2 至 12487.0） | 9802.6（5557.5 至 17453.5） |
| B    | 457.9（251.5 至 682.8） | 1435.8（877.8 至 1937.8） | 6037.9（3898.9 至 9649.9）  | 9259.2（5943.9 至 13341.2） |
| C    | 302.2（254.2 至 732.8） | 1259.2（857.9 至 2291.7） | 6282.6（4367.8 至 8972.9）  | 9910.0（6134.7 至 14092.3） |

[真实第一批](../07-experiments/alternatives/evidence/live1.jsonl)和[第二批](../07-experiments/alternatives/evidence/live2.jsonl)中，36 次计时请求全部得到 210 字节的[同一报告](../07-experiments/live/report.md)。每次三个引用、7 天和 8 天两个间隔，三个实际工具读取，一次收件请求，一次效果。三路的用户任务只有一道，不能用重复次数估计开放规划的成功率。

- [时钟](../07-experiments/alternatives/trial.mjs)从任务启动前计到终态事件消费完毕、重开文件和两库核验完成。已排除创建空库、复制输入、模块加载、权重加载和热身。`modelFirst` 为 Python 第一次吐出非空字符时 Node 收到的时刻，可能只有一个左花括号。
- [可见事件](../07-experiments/alternatives/visible.mjs)在提交之后经真实 AG-UI 编码、进程内 SSE 和 `HttpAgent.onEvent` 收到。首次进度是“正在核对 3 份资料。”首次事实来自通过核验且已提交的第一条来源。两者都与模型首片段分开。没有测公网、浏览器绘制或手机显示。
- [常驻 MLX](../07-experiments/alternatives/infer.py)串行处理模型请求。`service` 包括分词和推理，不含排队。按次相加除以总时延，A、B、C 的中位占比分别为 97.3%、97.7%、98.3%。同机 10 个逻辑核心，一分钟系统负载在 43.1 至 127.4 之间。不同代理同时使用机器，各路范围交叠，不能按中位数的微小差异给框架排序。

## 去掉推理后还剩多少工作

[第一批重放](../07-experiments/alternatives/evidence/replay1.jsonl)与[第二批重放](../07-experiments/alternatives/evidence/replay2.jsonl)逐次检查输入消息摘要。除模型返回值来自[录制](../07-experiments/alternatives/evidence/recording.json)，其余步骤照跑。下表前三项同样采用中位数与范围，单位为毫秒。

| 路径 | 首次可见进度        | 首条核验事实          | 完成核验总时延         | 快照提交次数 | 末次快照字节               |
| ---- | ------------------- | --------------------- | ---------------------- | ------------ | -------------------------- |
| A    | 9.3（5.8 至 19.3）  | 57.1（26.5 至 199.1） | 126.2（54.7 至 217.2） | 11           | 1405.0（1404.0 至 1406.0） |
| B    | 7.0（5.4 至 79.8）  | 45.4（20.8 至 203.9） | 76.4（37.5 至 228.7）  | 11           | 1405.0（1404.0 至 1406.0） |
| C    | 12.7（8.3 至 44.5） | 25.2（16.9 至 169.8） | 64.1（30.8 至 204.1）  | 0            | 0                          |

真机每个正常请求实际生成七次，一次计划、三次请求工具、三次根据工具结果提取事实。MLX 本机计数合计输入 461、输出 125 token。36 次正式计时共 252 次生成。每批另有 21 次热身生成和 8 次补充生成。重放没有新增推理，表中没有用 SDK 的预估 token 计费。固定模型输入使三路具有相同负载，无法回答原生长上下文、服务商缓存或工具定义会多花多少 token。

并行峰值取时间区间的实际交集。三路每次有三个未完成的分支。真实推理期间，各路工具回调峰值为 A 1、B 1、C 1。重放的工具峰值是 A 3、B 3、C 3。一个本地模型进程限制了推理并发。三个在途分支不能当成三倍吞吐。

A、B 的 `writes` 是自建适配器提交的 SDK 快照次数，`bytes` 是最后一份序列化快照长度。C 的零只代表无 SDK 快照。三路另有相同的任务表、事实表、文件和收件库。重放差额包含调度、存储、事件循环和协议处理，不能全部归给 Mastra，也不能从重放差额直接推算生产加速。

## 实现量与复用

[统计程序](../07-experiments/alternatives/check.mjs)按模块计算非空且非整行注释的行数。只比较调度与分支执行所需的试验模块。A 为 153 行，B 为 195 行，C 为 111 行。Workflow 模块含额外的暂停对照和自制快照适配器。Pi 模块含本机 SSE 转换。共同的提案、任务状态、模型、观测和验收未分摊。这些行数只反映试验实现量，无法换算为产品开发工时。

- A 的读取模块很短。若要替代 [AgentRuntime](../../../packages/adapter-kit/src/interfaces.ts#L469)，还需实现 [AgentRuntimeEvent](../../../packages/adapter-kit/src/agent-runtime.ts#L429) 的流、预算与中断约定，以及已有 [Pi 检查点](../../../packages/adapters/src/runtime/pi/pi-runtime-checkpoint.ts)的恢复或迁移。这里都没有完成。
- B、C 已实际调用[产品 Pi 运行时](../../../packages/adapters/src/runtime/pi/pi-runtime.ts#L101)。[执行器领取 Attempt](../../../packages/adapters/src/runs/executor/executor.ts#L106)、[工具门禁](../../../packages/adapters/src/runs/tools/run-tool-gate.ts#L569)和[外部效果记录](../../../packages/adapters/src/runs/lifecycle/run-effects.ts)是建议复用点。这次没有接入生产执行器、权限库或连接器。产品端的证据另见[真实消息与文件实验](../07-experiments/product/delivery.md)。
- B 需要额外处理“工作流成功、任务仍未交付”的时间窗。C 需要自己实现补读和依赖变化。对有现成业务依赖和完成条件的报告，C 更容易找到唯一的恢复入口。

## 哪些证据会改变选择

如果企业组织已有版本化的 Mastra 流程，按[企业工作流端口](../05-contracts/enterprise.md)单独评估 B。把权限收窄到本次 Attempt 的只读工作，收件仍交给 Rakazo。若 B 在相同权限与预算的独立任务集里减少漏证或错误交付，且跨进程恢复不增加写入，可扩大覆盖。

只有 A 在产品执行器上通过工具授权、流事件、用量、旧检查点、取消和丢回执对照，并在相同负载下证明有可重复的成本或维护收益，才考虑移除 Pi。速度裁决使用[事先写下的条件](../07-experiments/alternatives/README.md)。若固定依赖无需模型判断，允许跳过提案。该优化尚未计时。

## 环境与适用范围

基线 `884741e882d84edc8deecb49c66a3de045816034` 和未提交的首轮设计。见[锁文件](../07-experiments/bridge/package-lock.json)、[产品依赖](../../../packages/adapters/package.json)和[权重清单](../07-experiments/product/weights.json)。Node 26.15.1、SQLite 3.55.0、tsx 4.23.16、Mastra Core 1.91.0、Pi Agent Core 和 Pi AI 1.7.0、Zod 4.3.6、AG-UI 1.0.7。macOS 27.2.1 arm64，24 GiB。Python 3.14.10、MLX 0.32.5、mlx-lm 0.32.2、Transformers 5.27.1。Qwen3-4B-Instruct-2507-4bit 修订 `50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b`，温度零，关闭思考，每次上限 140 token。

单题、单模型和单机的结果不包含生产并发、外部调用、真实网络、在线计费与端侧耗时。没有比较不同规划模型的质量，也没有证明给每份结构化记录都开一个模型分支值得。
