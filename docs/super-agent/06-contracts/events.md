# 事件与投影

**三个顺序域。** 线程序号只比较同一个 Thread 和历史代数。目标 revision 只比较同一个已登录授权域。AG-UI 的文本增量只在同一段有效连接内有意义。重新打开应用不要求重放所有 token。

## 事件模式

[类型定义](types.ts)中 EventEnvelope 是授权读取或受限流上的投影。事件号取持久 journal 键与子序号组成的服务端稳定标识。一次修订可有多个事件，游标必须包含稳定次序。禁止以 revision 独立去重同版的多项合法更新。

```json
{
  "schema": 1,
  "eventId": "evt-72",
  "goalId": "g1",
  "revision": "10",
  "cursor": "opaque-72",
  "at": "2026-12-24T12:00:00Z",
  "runId": "r1",
  "stepKey": "compare",
  "event": { "kind": "progress", "label": "已核对两份材料", "completed": 2, "total": 3 }
}
```

`notifications.subscribe` 的订阅键由服务端校验并按目标或本人列表隔离，消息正文为 `{}`。不可把上面的 envelope 放进变更广播。用户撤权时中止现有流、使缓存失效并拒绝旧响应。

| 授权事实       | 可省略的 AG-UI 增量                         | assistant-ui 或 Expo                                                 |
| -------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| 本轮开启       | RUN_STARTED                                 | 当前运行指示，按 threadId 和 runId 建临时区                          |
| Message 追加   | TEXT_MESSAGE_START、CONTENT、END            | 以 messageId 替换同一乐观项。按事件序号追加，缺口回读                |
| 单步或子运行   | STEP_STARTED、STEP_FINISHED 或已过滤 CUSTOM | stepKey 与 runId 共同定位。详情默认折叠，仅主助手可发表最终答复      |
| 工具和证据     | TOOL_CALL_START、ARGS、END、RESULT          | 以 runId、toolCallId 组成唯一键。ARGS 仅可作展示，不能提交为权威参数 |
| 待批准或澄清   | RUN_FINISHED 的中断结果或待办快照           | 以冻结版本的卡片呈现，按钮调用 goals.answer                          |
| 错误或本轮终结 | RUN_ERROR、RUN_FINISHED                     | 不由流结束决定 Goal 终态。取消明确区分，随后回读 outcome 和 delivery |

精确枚举、SSE 编码和断线对照见 [AG-UI 适配](../04-integrations/ag-ui.md)、[真实编解码](../07-experiments/bridge/ag-ui.mjs)。初始连接先设定 scope 和本地连接代数，建立订阅并读取快照。若首读期间有信号，标 dirty，读完立即合并再读一次。若先读后订阅，订阅成立后补一次读以封闭空窗。多次信号可合并，避免并发风暴。重连、聚焦、回到前台均同理。无定时轮询。

## 版本与错误恢复

对同 scope 比较 BigInt 版本，旧投影丢弃。相同版本拒绝重复替换但允许本地补完对应临时文本。新快照到达用持久消息覆盖暂态，不把两侧正文拼接。游标过期、历史清除、连接号改变、解码失败、乱序或不认识的 schema 立即丢弃暂态并重新鉴权。断线时本地草稿可保留，审批按钮不可离线排队。换账号先清缓存再注册新订阅。

## 同一账号的实际双会话

[生产代码入口补验](../07-experiments/product/delivery.md)经真实通知订阅、两次提交及文件读回。已有聊天完成提醒允许携带标题与预览，不含 runId。第二会话用 threadId 定位，授权重读后才确认为同一 Run 的附件，换账号下载返回 404。设计新增的目标变更只送无正文信号，避免沿用聊天提醒的内容负载。
