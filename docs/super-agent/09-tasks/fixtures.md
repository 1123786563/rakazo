# 从单张卡启动，不等另一个模块

在项目根运行首行即可拿到单卡场景，无需安装第三方 SDK、启用连接、启动数据库或加载开发者配置。第二行打印未来生产代码落地后的验证命令，不执行。第三行检查全部样本的可读性，随后将已有八个可运行行为与卡上的样本对照。

```sh
p=docs/super-agent/09-tasks
node "$p/run-card.mjs" TASK-1318 --fixture
node "$p/run-card.mjs" TASK-1318 --describe
node "$p/check-fixtures.mjs"
```

## 读取样本

[任务源](tasks.json)中的增量卡都有 sample.given、sample.then。given 给出输入与试验条件。单次输入按签名取同名参数。复数键代表多次调用或输入序列，repeat、parallel、events 等是测试驱动参数，不能原样交给业务方法。then 是需要核对的返回值、可见字段子集、页面行为或接收端计数。没有写出的字段仍需符合[公共类型](../06-contracts/types.ts)和数据隔离规则。即使预期为空也必须显式给出 null。上游条件卡保留原始合成输入和文字判据，按相同命令提取。卡内还有专属反例、明确允许的写集和仓库阅读入口。

1. 把参数放入当前卡指定的测试文件，复用该包已有的夹具工具。使用正式产品依赖时引用公共包。禁止产品包导入文档目录，禁止复制待测函数产生预期数据。若代码尚未实现，先用卡内反例观察具体缺口。
2. 从 given 提取输入。以 [TASK-1318](D02/TASK-1318.md) 为例，把 order 和 reply 传给 checkChild。按 then 验证 accept。分别只改 childRunId、sourceDigest 或 grantEpoch 中的一项，应收到隔离结果。未经主服务核验的 reply 只是候选。
3. 按上游契约换成实际实现，使用同一组输入重新运行。只交卡内列出的文件和新增断言。由本人另开空白上下文子 Agent，只读核对同一提交并独立复现。生产条件未具备时保留未验证状态。所有样本命令均输出 production=NOT_VERIFIED。

## 类型、单位和替身的边界

方法签名表示单次行为。涉及数据库、网络、组件和系统回调时输出表示 await 后的业务值或可观察结果。Tx 为接入包的事务句柄，测试运行器注入。时间字符串使用带时区的 ISO 时间，日历日期使用 YYYY-MM-DD，数字 now、timeout、margin 为毫秒，ttlSeconds 为秒。大版本和金额均以十进制字符串跨 JSON，比较或计算后再序列化，计划版号是受限整数。字节数组恢复为 Uint8Array。文件位置是临时目录中的相对引用。示例中 64 个 a 是占位摘要，涉及真正的字节校验时用测试输入重新计算并破坏一位做对照。

| 线  | 契约与具体起步点                                                                                                                 | 缺上游时的执行范围                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A   | [计划行、步骤行、边和证据键](../06-contracts/plan.sql)，PlanRow、StepRow 对应列名的 camelCase 表示，MemberScope 绑定同一成员实例 | 以[视图夹具](../06-contracts/fixtures.ts)测试可见字段和非法引用。真实事务只在一次性库               |
| B   | [规划](../03-architecture/planning.md)使用有向图、所选引用和完成条件。Criteria.required 与 optional 互斥                         | 重放固定三份材料与日期。核对缺项、依赖层、冲突边，不让模型直接定完成                                |
| C   | [委派与回传](../03-architecture/delegation.md)中的 Delegation 和 ChildResult。模型返回值先视为 unknown                           | [已录提案](../07-experiments/dynamic/README.md)与合成工具清单。上下文中插入其他来源标记检测意外泄露 |
| D   | [持久化](../03-architecture/background-execution.md)把 RootRef 和 Epochs 绑定为一次认领。Claim 包含尝试号与租约到期时刻          | [独立收件者](../06-contracts/fixtures.ts)支持模拟提交后丢响应。事务与进程测试另跑                   |
| E   | [事件](../06-contracts/events.md)中的 Frame 取受限 EventEnvelope，Scope 与服务端授权读取分离                                     | 向读取器投递重复、截断、乱序帧，模拟重连与前台通知，无轮询                                          |
| F   | [Web 对话](../04-integrations/assistant-ui.md)外部存储接收消息、审批和结果，Draft 使用同一个 clientNonce                         | 用静态消息和可记录命令的提交端口，重放两次，计数按可见行和实际提交分开                              |
| G   | [计算机票据](../04-integrations/cubesandbox.md)区分会话、租约、控制权和客体。ProviderRef 只能在服务端解析                        | 固定二进制样本、模拟状态和拒绝，真实节点结果须另交节点记录                                          |
| H   | [连接](../04-integrations/open-connector.md)中的 Settings 只允许固定实例、来源、凭据引用和受限能力。Binding 包含连接版本与主体   | 先用回环网关和两份合成授权。禁止使用真实令牌、未审批写动作或将合成收件当真实收件                    |
| I   | [网页](../05-platforms/web.md)与[桌面](../05-platforms/electron.md)共用视图，宿主方法由白名单决定                                | 用宽度和主题输入检查选择，用假的窗口句柄验证取消与清理。打包复测另交证据                            |
| J   | [原生端](../05-platforms/mobile.md)仅接受经授权重读的路由和用户手势，身份键由完整 Scope 编码                                     | AppState 事件、缓存与组件树可独立运行。模拟结果不能作为系统推送或实体设备证据                       |

[可执行样本对照](check-fixtures.mjs)的 decoded 表示可读数量，executed 只列出实际经过试做函数的卡号。其余卡的给定值和预期是开发契约。详情见[试做计时](calibration.md)和[实施校验](validation.md)。
