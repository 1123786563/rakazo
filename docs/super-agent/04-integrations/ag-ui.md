# AG-UI 事件适配

AG-UI 可用于向同一前台会话或外部客户端投影运行事件。Rakazo 对外提供授权读取和操作命令。客户端把 AG-UI 消息增量当作临时呈现，跨设备状态以 Rakazo 已提交的授权读模型为准。先保留现有通知和读路径，首版可直接用现有 DTO。

实验使用 `@ag-ui/core`、`@ag-ui/client` 和 `@ag-ui/encoder` 的 `1.0.7`，发布包均为 MIT。脚本用 `EventSchema` 检查事件结构，`EventEncoder` 序列化 SSE，再通过真实 `HttpAgent` 读取故意切成 13 字节的 UTF-8 块。正常事件序列恢复了文本、工具参数、结果和运行终态。重复一个合法文本增量得到“更新更新完成”，交换两个合法增量得到“完成更新”。结构校验无法识别这两种语义错误。 [事件定义](https://docs.ag-ui.com/concepts/events) · [SDK 仓库](https://github.com/ag-ui-protocol/ag-ui) · [实验观察](../07-experiments/bridge/exp-03-07.json)

| Rakazo 输入 | AG-UI 投影 | 消费规则 |
| --- | --- | --- |
| 运行开始、运行终止 | `RUN_STARTED`、`RUN_FINISHED` 或 `RUN_ERROR` | 授权读模型决定运行和审批状态 |
| 允许展示的助手文本 | `TEXT_MESSAGE_START`、`TEXT_MESSAGE_CONTENT`、`TEXT_MESSAGE_END` | 临时更新当前运行，断线后按稳定消息 ID 用读模型覆盖 |
| 可展示的工具调用与回执 | `TOOL_CALL_START`、`TOOL_CALL_ARGS`、`TOOL_CALL_END`、`TOOL_CALL_RESULT` | 只投影已经脱敏和过滤的字段，工具参数与结果不授予权限 |
| 等待批准 | 从已有审批 DTO 映射可见状态，必要时另测协议 interrupt | 批准或拒绝提交给 Rakazo 命令，服务端重新鉴权 |

如果需要恢复正在显示的流，投影层须提供明确的事件标识和顺序契约。发现缺口、收到迟到包或断线时，丢弃临时视图并重新读取当前版本，避免在旧文本上继续拼接。已提交状态先发布窄主题的无内容信号，再由授权请求拉取。Web 与 Electron 复用 Web 的失效处理，移动端沿用本机恢复读取。客户端在重新连接、前台或获得焦点时补读一次。 [订阅入口](../../../apps/api/src/routes/account.ts) · [Web 会话同步](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts) · [移动端会话同步](../../../apps/mobile/lib/thread/thread-sync.ts)

实验消息来自本地内存 fixture，SSE 通过注入的 fetch 返回。未验证真实代理缓冲、并行流顺序、协议 interrupt 的安全映射或生产订阅的交付延迟。已有产品协议可以继续覆盖这些场景，并允许日后把 AG-UI 放在一个独立适配层。
