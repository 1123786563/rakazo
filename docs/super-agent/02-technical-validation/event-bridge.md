# PoC-03　从 Mastra 流到可恢复的会话

**第一阶段增补**　卡片路径遵循 [ADR-022](../08-decisions/ADR-022.md) 与 [PoC-09](../07-experiments/a2ui/README.md)。普通文字和工具流保留原有守卫。受控活动先按消息身份匹配，禁止直接依赖相邻顺序。

[首版路径](../08-decisions/ADR-021.md)由 Pi 产生内部事件，Rakazo 记录与授权，再投影到 AG-UI 和 assistant-ui。本文用 Mastra 作协议输入的对照保留，前端协议不依赖该 SDK。

**保留 Rakazo 的领域事实，按需投影为 AG-UI。** 实测 Mastra 1.91.0 的错误流先发 `error`，随后还有 `step-finish` 和 `finish`。只认最后一个事件会把出错的半句当作成功。工具回执也可能早于正文完成。两者需要分开记录。

## 假设、候选和判据

假设是模型框架只要能给出调用、结果、文本和失败，就可以接入同一会话。候选一让 SDK 直接累计流。候选二在累加前检查服务端序号，丢弃同号同载的包。候选三在缺口、冲突、错域、截断或重新联网时，从独立的事实日志读取一次完整视图。实验把后两项合用于官方和 external store 两条路径。

判据是正常流能在结束前显示部分正文和未收回执的工具，工具号和结果一一对应，收到错误后仅有一个失败终态。中断不能产生工具执行。授权答复通过后只执行一次。断线时保留未完成提示，重连后只保留一份完整结果。若缺号仍拼接、错误后又宣布成功、恢复再次调用工具，或只靠回放旧 UI 缓存才能恢复，就判失败。

2026 年 12 月 25 日，上海。Rakazo 基线 `884741e882d84edc8deecb49c66a3de045816034`，另取磁盘上的[首轮设计](../README.md)。[首轮事件实验](../07-experiments/EXP-03.md)先收齐结果再向注入的 fetch 回放。[首轮构建实验](../07-experiments/fusion/README.md)确认消息部件可用。本轮复用了工具关联和按消息部件渲染的做法，改成边读真实 `Agent.stream().fullStream` 边写 HTTP。流程没有启动产品进程。

## 复现

在仓库根运行。需要本地桌面 Chrome，首次安装从公开 npm 取包。两组版本各跑两次，每次新建临时目录。第二条命令只核对归档。

```sh
node docs/super-agent/07-experiments/transport/repeat.mjs
node docs/super-agent/07-experiments/transport/check.mjs
```

[运行与版本](../07-experiments/transport/README.md) · [npm 来源与完整性](../07-experiments/transport/package-lock.json) · [版本对照](../07-experiments/transport/prior.json) · [四轮结果](../07-experiments/transport/results.json) · [逐场景记录](../07-experiments/transport/trace.jsonl)

Node 26.15.1、npm 11.21.3、`@mastra/core` 1.91.0、`@ag-ui/core`、`@ag-ui/client` 和 `@ag-ui/encoder` 1.0.7、RxJS 7.8.1、Zod 4.6.7、React 和 React DOM 19.3.1、`@assistant-ui/react` 0.16.0。Chrome 159.0.8154.113 经 Playwright 1.66.0 驱动。官方适配器 0.1.21 配 core 0.3.47，0.1.20 配 core 0.3.46。每轮 24 项，四轮观察一致。这是[PoC-01](assistant-ui-ag-ui.md)的同一批记录。

## 一条实际的消息路径

1. 用户先问“需要什么材料？”。[本地模型替身](../07-experiments/transport/mastra.mjs#L10)只实现 v3 流协议。真实 Mastra Agent 把两个文本增量交给桥接层。浏览器显示“请提供”后服务端才放行“三个日期。”。
2. 用户发送“核对相邻日期”，附上三行 CSV，依次为 2026-12-01、2026-12-08、2026-12-16。浏览器上传 33 字节。AG-UI 请求只携带文件引用和名称。[工作流](../07-experiments/transport/mastra.mjs#L60)执行 `suspend`，将待答投影到 interrupt。刷新可取回未答状态。
3. 用户点击允许读取。客户端发送 `resume`，包含待答号、resolved、决定和版本。官方设为 `resumeTranscript: "appended"`，自建路径发送相同的空消息列表。服务端从日志重建上下文，用同一个工作流运行号调用 `resume`。版本错误和已经答复的请求均在运行前返回 409。
4. [真实工具](../07-experiments/transport/mastra.mjs#L92)按文件字节计算间隔，得到 7、8。Mastra 把结果带入下一步，替身从工具结果读取摘要并分段输出。调用、结果、文本、错误全部取自 Mastra 输出。结构状态和 CUSTOM 是桥接层从结果派生的展示信息。
5. [映射器](../07-experiments/transport/events.mjs#L63)逐个构造并验证协议帧。[回环服务](../07-experiments/transport/server.mjs)使用 EventEncoder 和 `text/event-stream; charset=utf-8`，Chrome 中的 HttpAgent 实际 POST 并消费 SSE。[浏览器验收](../07-experiments/transport/run.mjs#L349)另取完整响应体，逐帧对照发送内容。硬断流的那条响应只能对照断线前 SDK 交付的片段。
6. [页面](../07-experiments/transport/client.jsx)通过 ThreadPrimitive、MessagePrimitive、工具部件和数据部件渲染。首次结果和重新打开后各点击一次下载，均得到 24 字节的“相隔 7 天和 8 天。”。此前访问成果返回 404。

## 哪些事实可以在断线后重建

[文件日志](../07-experiments/transport/events.mjs#L16)每次从磁盘重新读取事实。实验在单进程内顺序追加 JSON 行，不提供数据库事务保证。下表是 `dialog` 的实际边界。生产接入应沿用[既有消息、待办、运行与效果](../06-contracts/events.md)，无需再建一套 AG-UI 历史库。

| 领域事件                   | 本次落盘内容                     | 输出给授权流的帧                                            |
| -------------------------- | -------------------------------- | ----------------------------------------------------------- |
| asked                      | 问题、文件引用与名称             | 无。发送端已有用户消息                                      |
| started                    | 无                               | RUN_STARTED、STATE_SNAPSHOT                                 |
| paused、approved           | 冻结的待答和已答引用             | 暂停时发 RUN_FINISHED，outcome 为 interrupt。批准后开启新流 |
| called                     | 带运行前缀的调用号、工具名和标题 | TOOL_CALL_START、ARGS、END。只公开标题，不发模型原始参数    |
| returned                   | 同一调用号、回执、行数和实际摘要 | TOOL_CALL_RESULT、CUSTOM、STATE_DELTA。结果只带回执与行数   |
| writing、fragment、written | 无                               | TEXT_MESSAGE_START、CONTENT、END                            |
| answered、failed           | 完整答复，或失败码与可见的半句   | RUN_FINISHED 的 success，或 RUN_ERROR。只允许一个终态       |

正常的三个 POST 各收到 7、3、13 帧。最后一段的第 6、7、8 帧共用修订 `9007199254740999`，依次携带回执、证据文件名和已检查行数。按 revision 去重会丢后两项。每帧有独立 `eventId` 和递增的十进制 `seq`。本实验只在同一 thread 与 run 内比较，序号从 1 开始。调用号 `r3/c1` 在实时呈现与历史重建中一致。

## 失败与修复证据

- **掉线时工具已经执行。** [记录](../07-experiments/transport/trace.jsonl)第 4 至 6 行的 `rejoin` 从附件起步，先在暂停时刷新。批准后第 10 帧只显示“相隔 ”，服务端销毁连接。Chrome 报 `ERR_INCOMPLETE_CHUNKED_ENCODING`。服务端继续完成日志，浏览器离线再联网触发一次 GET，修订从 `9007199254740994` 到 `9007199254740998`，页面恢复全文、一个回执和一个文件。工具执行记录仍只有一条。
- **错误不能被 finish 覆盖。** 第 7 至 9 行的 `mastra` 尾部是 error、step-finish、finish，最后一个 reason 为 error。[消费逻辑](../07-experiments/transport/mastra.mjs#L92)记录这些来源事件，首次失败后不再发布。线上只到第 5 帧 RUN_ERROR，错误码为 MODEL_FAILED。重载后仍保留半句和失败状态。
- **传输可损坏合法正文。** 第 10 至 24 行分别复制、交换、改写同号内容、混入异域、截去终态。[中间件](../07-experiments/transport/store.mjs#L7)先挡住异常，正常结束时发现损坏就补读。无中间件的官方路径前四项仍标记完成。原文与恢复对照见[适配器报告](assistant-ui-ag-ui.md)。
- **观测器也可能出错。** 初次未声明字符集，页面能显示中文，Playwright 读取的响应体却出现乱码，逐帧比对失败。补上 UTF-8 后重做四轮，完整响应均与发送帧一致。这个现象只涉及本次浏览器观察方式。

## 实施建议与未验证范围

**恢复前先核对归属。** 补验将同一份报告保持在旧读取中，先切换身份或空间，再送达旧通知、旧读取和新快照。旧订阅在进入重读函数前即应失效。响应回来后再次核对订阅代、登录、空间、成员实例和线程。即使版本相同也不能复用旧权限。旧快照不得覆盖新结果，撤权后的正文和动作要同时清空。见[同摘要换身份](../07-experiments/authority/README.md)。

assistant-ui 在外部状态适配层只把活动挂到唯一拥有它的助手消息。缺失或有多个候选时隐藏并重新读取。普通格式选择沿用[受限 A2UI 答复](../07-experiments/a2ui/README.md)，不能从 AG-UI 帧、文字或补全触发写入或电脑接管。两类敏感操作分别使用受信批准和电脑控制入口。

在受限流入口先鉴权，按运行和持久事件键分配稳定子序号。前端发现缺口时停止采纳此连接，重新鉴权读取。窄主题通知只带变更信号。工作完成、用户可见、附件可下载各自判定。已经有工具回执的动作要按业务动作号查收据，不能因页面断线重复调用。

本次把工作流检查点放在 Mastra InMemoryStore，文件和工作流都未跨服务进程重启。回环服务是单会话合成夹具，没有接入 Rakazo 登录、真实模型、生产对象存储或数据库。审批只验证顺序提交与版本，未证明并发去重。没有测代理缓冲、跨实例游标、长流内存上限、令牌级断点续传或网络耗时。真实并行同名工具仅有[首轮证据](../07-experiments/EXP-03.md)。[故障恢复设计](../03-architecture/recovery.md)中的权限变更、跨进程接管和效果不明仍需产品级试验。
