# 授权事件、刷新信号与 AG-UI

先分清消费者。写入由服务端事务决定，终端通过授权读取取得可显示的事实。订阅仅提醒终端重新读取。AG-UI 负责在当前连接内显示进度，不能推进计划、批准动作或证明送达。

| 数据                | 产生者与接收者                                                     | 顺序与恢复                                                                                       |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Thread Event        | 既有聊天事务写入，聊天端读取                                       | 在同一 Thread 和 historyCompactionGeneration 内按 seq 排序，清空历史后重新读取                   |
| Goal journal 与投影 | Always-on 决定命令收据，Event Store 将获准内容映射为 EventEnvelope | 在 server、login、space、goal 范围内用 BigInt 比 revision。按稳定 eventId 去重，同版允许多个事件 |
| 私有变更信号        | 事务提交后通知原成员的已授权订阅                                   | 摘要、正文、审批、凭据和 goalId 都不进入广播。接收后重新鉴权读快照                               |
| AG-UI 帧            | 适配器从可见事件生成，客户端消费                                   | metadata.seq 仅在同一授权连接的可见流内连续。断线或缺帧即丢弃暂态，回到授权读取                  |

## 两个格式不能混接

[在研 E08](../always-on/08-tasks/sync/TASK-0045.md)的 SpaceChange 路由标记是 `{"type":"goals"}`。[首轮 SignalBody](../06-contracts/types.ts)约束事件正文为 `{}`。前者用于现有通知通道的分类，后者表达无业务负载。[严格校验](schemas.ts)分别提供 `goalSignal` 和 `signalBody`。不得把二者拼成一个新包。`Change.topic` 和 `goalId` 是服务端选读范围的内部信息，不下发到公共空间分支。

正式实现由服务端按已登录的成员实例和空间派生私有主题。核对原成员和私聊后再读具体目标。沿用[已有订阅](../../../packages/contracts/src/threads/threads-rpc.ts#L323)和[订阅生效后的初始补读](../../../packages/db/src/spaces/space-changes.ts#L44)。本地场景只记录无正文信号，未连产品订阅总线。

## 可见事件和分页

[EventEnvelope](../06-contracts/types.ts)固定 `schema: 1`。eventId、goalId、revision、cursor、at、event 必填，runId 和 stepKey 可选。时间必须有时区。cursor 为服务端不透明标识，客户端只能原样回传。[读取样本](samples.json#L621)用 `after: null` 从头开始。limit 为 1 至 100，nextCursor 为 null 表示本次已经读完。

| event.kind | 严格允许的业务字段                                             | 显示与权限                                                                                                          |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| progress   | label、completed、total                                        | 总数为正整数，完成数在 0 和总数之间。仅代表该项进度                                                                 |
| approval   | messageId、actionId、previewDigest、approvalVersion、expiresAt | 历史里出现的卡片可以已经失效。当前可答状态取最新 GoalView.waiting，提交时由原 Run 再核权                            |
| result     | outcome、artifactRef 或 null                                   | verified、partial、failed、cancelled、uncertain 分开显示。打开文件前另行鉴权                                        |
| delivery   | state                                                          | silent、pending、deferred、sending、accepted、confirmed、uncertain、failed、cancelled。接受、确认、本人已读分别判断 |

一次修订的多个事件共享 revision。生产 eventId 由持久 journal 键和子序号派生，cursor 还须绑定授权域与稳定排序键。联调器使用短名。实测先以 limit 为 1 读到 e1，再用 cursor-e1 读到同版 e2。两个终端竞争审批后只多出 e3，重排再产生 e4。下表直接对应[原始顺序](samples.json#L1420)。

| 顺序 | 目标 revision | 含义                                                                                  |
| ---- | ------------- | ------------------------------------------------------------------------------------- |
| e1   | `"10"`        | 初始进度                                                                              |
| e2   | `"10"`        | 同版待答卡。只按 revision 去重会丢失这一项                                            |
| e3   | `"11"`        | 首个有效决定。审批没有改图，计划 version 仍为 `"10"`                                  |
| e4   | `"12"`        | 新图已提交，计划 revision 为整数 2，version 为 `"11"`。过时的子回传和步骤认领均被拒绝 |

## AG-UI 适配与断线

[本地适配器](interfaces.ts#L112)只接收与当前可见记录一致的帧。它以 `CUSTOM` 和名称 `rakazo.goal` 传送白名单值。metadata 带 scope、runId、eventId 与十进制 seq。这些是应用自己的关联字段。样本的 scope 是合成线程名，授权由单成员实例隔离。正式流要绑定当前授权连接，不能从该字符串推断权限。

```json
{
  "type": "CUSTOM",
  "name": "rakazo.goal",
  "metadata": { "scope": "thread1", "runId": "r1", "eventId": "e1", "seq": "1" },
  "value": { "kind": "progress", "label": "已核对一份材料", "completed": 1, "total": 3 }
}
```

完整输入与输出见[实测样本](samples.json#L726)。其他运行增量继续使用[首轮映射](../04-integrations/ag-ui.md)。`RUN_STARTED` 开启临时显示，文本按 messageId 追加，工具结果按 runId 与 toolCallId 关联。`RUN_FINISHED` 表示本轮结束。中断、取消和失败保留具体原因。工具参数、模型推理、内部检查点和原始供应方响应不进入投影。

1. 建立当前账号和空间的私有订阅，同时读一次快照。读期间若出现变化，完成后合并为一次补读。先读后订阅时，订阅成立后主动补读一次。
2. 只接收同一连接代数的连续帧。同号同载丢弃，同号异载、缺口、过期游标、未知 schema 或解码失败都回到鉴权读取。持久消息覆盖临时文本，禁止拼接两份结果。
3. 重连、聚焦和回到前台都重新读取。换账号或撤权先关闭旧流、清空缓存并丢弃在途响应。无网络时禁用审批。没有轮询。关闭展示流不会取消业务动作。

## 编解码对照

实验要回答业务投影能否原样通过现有 AG-UI 编解码，以及 SDK 能否独自拦截内部数据。使用[锁定的依赖](../07-experiments/bridge/package-lock.json)中 `@ag-ui/core`、`@ag-ui/encoder`、`@ag-ui/client` 各 1.0.7。[检查器](check.mjs)取回环 HTTP 实测的那一帧，交给[首轮 decode](../07-experiments/bridge/ag-ui.mjs)的 EventEncoder 与 HttpAgent。传输由注入的 fetch 分成 13 字节小块。

两轮[结果](verification.json)都读回 RUN_STARTED、CUSTOM、RUN_FINISHED，编码共 357 字节。SDK 接受额外的 `rawEvent`，本地严格输出 schema 拒绝它。故授权筛选和解析放在编码之前。帧缺失、顺序改变、值不一致、额外字段被本地接受均算失败。复跑用[完整检查命令](api.md)。本轮未测真实长连接、代理缓冲、跨节点序号分配、Expo 网络恢复或产品身份失效。

## 受控报告活动

外层仍校验可见流的授权范围、eventId 与 seq。内层 profile 为 rk-report-1，按 [SurfaceScope](surface.ts) 比对。服务端要在正文宿主存在后发活动，读取器在通用消息转换前拦截专属类型，避免二次渲染。

| 帧                     | 数据                                                                                                                          | 行为                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ACTIVITY_SNAPSHOT      | activityType 为 a2ui-surface，messageId 为 surfaceId，metadata.messageId 为所属助手行，content.a2ui_operations 为两条完整操作 | 先验证受众和模板，再替换该行唯一 report 数据块                     |
| ACTIVITY_DELTA         | 同一目标且版本连续，patch 只含一条 replace /a2ui_operations                                                                   | 同版同文忽略，跨版本或异文清除并回读，禁止通用路径写入             |
| 无权、版本不支持、断线 | 无业务事件写入                                                                                                                | 失权清除旧范围，其他情形保留获准正文并使用原问题。拒绝恢复陈旧控件 |

[完整消息样本](../07-experiments/a2ui/evidence/mobile.json)记录通过 SDK 的实际字段。样本聚焦活动层，不包含生产连接的连续序号检查。[架构和回读](../03-architecture/generative-ui.md)。
