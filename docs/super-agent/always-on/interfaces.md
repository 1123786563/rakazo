# 接口契约和三端恢复

以下是拟加入 `packages/contracts` 的共享契约。沿用 [RPC 上下文](../../../apps/api/src/routes/context.ts#L703) 和 [notifications.subscribe](../../../packages/contracts/src/threads/threads-rpc.ts#L323)。现有客户端不能直接调用这些拟议接口。可运行部分是 [Zod 命令校验与事务对照](lab/commands.mjs)、[SQL 收件](lab/inbox.mjs)、[审批](lab/approval.mjs)和[投递](lab/delivery.mjs)。

## 面向用户的操作

所有路由由登录上下文推导用户、当前服务器、组织和 Space。服务端再定位成员关系与私有锚点。输入按严格 schema 解析。禁止额外传入 ownerId、权限集、原始令牌、数据库状态、SQL、Graphile 作业或已结算费用。版本号使用非零十进制字符串，按有符号 64 位正数限制，游标不透明。绝对时间采用带时区偏移的 RFC 3339，存储 UTC，周期保留 IANA 时区。

| 拟议 RPC         | 输入与关键校验                                                                                                                            | 成功返回和重放含义                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `goals.create`   | commandId、botId、私聊上下文、instruction、sourceSelections、policySelection、budgetSelection、schedule。服务端验证指令可见性和可选能力。 | 返回新目标快照。`(space, owner, creationKey)` 的同键同意图返回原目标，内容不同拒绝。未明确授予的能力保持关闭。  |
| `goals.get`      | goalId，按需要带已知 revision                                                                                                             | 授权可见的 GoalView 或未变化标记。每次请求重验授权后才能返回未变化。                                            |
| `goals.list`     | filter、after、limit。限制页长和排序范围                                                                                                  | 返回 items、nextCursor。按待处理、需核对、运行中、其余最近更新排序。分页用稳定二级键，刷新首屏时去重。          |
| `goals.command`  | goalId、commandId、expectedRevision、op。op 为 pause、resume、stop                                                                        | 返回 applied 或 replayed 及本次写入的 revision、phase。恢复前先处理仍不明的旧效果。停止不可通过旧命令变为运行。 |
| `goals.revise`   | 相同命令头和明确指令、范围、时间、预算的变更。用字段缺省表达不改，清除必须显式                                                            | 返回新快照。内容、授权、来源或计划变化使相应代数递增。只改展示偏好不重做工作。                                  |
| `goals.answer`   | commandId、goalId、runId、messageId、actionId、approvalVersion、previewDigest 和 approve 或 deny。普通澄清走独立有界 answers              | 返回原 Run 的决定与最新待办版本。同键同参数可取原收据，第二个不同决定返回已处理。批准内容从服务端冻结记录解析。 |
| `goals.review`   | commandId、goalId、expectedRevision、actionId、resolution、可核实的 evidenceRef                                                           | 触发查单或提交人工证明。无法证明时维持未知，可关闭提醒但不伪造成功。重新发送必须作为新的显式授权操作。          |
| `goals.history`  | goalId、after、limit                                                                                                                      | 返回时间、步骤、理由类别、可见凭据与 nextCursor。无授权的正文、原始请求、内部日志对客户端不可见。               |
| `goals.markRead` | goalId、resultVersion、commandId                                                                                                          | 单调提高本人已读位置。只影响同版本通知，不能隐式审批、核销费用或确认对方已读。                                  |

示例是完整的控制命令，与[原型 schema](lab/commands.mjs#L15)一致。客户端为一次意图生成一个命令号并一直保留到获得收据。重复提交相同内容使用原号。过时请求必须回读并由用户重新发起。

```json
{
  "goalId": "41d65634-4d33-40d6-882b-e658beac56ec",
  "commandId": "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  "expectedRevision": "1",
  "op": "pause"
}
```

```json
{ "code": "applied", "revision": "2", "phase": "paused" }
```

即使目标后来已恢复为 revision 3，重放首个暂停命令也只返回 revision 2 的收据。客户端丢弃过时投影，比较十进制数值时按整数语义处理。[命令实验](results/commands.json)同时检验同键异载、冒用身份、越界版本和离线旧命令。

### 客户端可见投影

```ts
type Wait =
  | {
      kind: "approval";
      actionId: string;
      runId: string;
      messageId: string;
      approvalVersion: string;
      previewDigest: string;
      expiresAt: string;
      preview: string;
    }
  | { kind: "clarify"; runId: string; messageId: string; question: string }
  | { kind: "device" | "source" | "budget"; detail: string; retryAt: string | null }
  | { kind: "uncertain"; actionId: string; lastEvidence: string | null };

type GoalView = {
  id: string;
  revision: string;
  title: string;
  phase:
    | "idle"
    | "ready"
    | "running"
    | "waiting_input"
    | "waiting_resource"
    | "paused"
    | "budget"
    | "review"
    | "stopped";
  lastProgress: { summary: string; at: string } | null;
  upcoming: { at: string; timezone: string } | null;
  waiting: Wait[];
  latestResult: { version: string; title: string; artifactRef: string | null } | null;
  delivery:
    | "silent"
    | "pending"
    | "deferred"
    | "sending"
    | "accepted"
    | "confirmed"
    | "uncertain"
    | "failed"
    | "cancelled"
    | null;
  budget: { unit: string; cap: string; held: string; spent: string; unknownCalls: number };
  allowedCommands: Array<"pause" | "resume" | "stop" | "review" | "answer" | "revise">;
};
```

字段所含标识只供导航和写入校验。呈现给用户的是具体报告名称、操作对象、费用单位、截止与状态。`allowedCommands` 只指导界面，后端逐次裁决。原生权限不足时明确给出现有可用动作。审批预览必须显示准确目的地、影响范围、内容版本、可能的费用和是否可撤销。审批材料改变必须发新卡。

## 来源和运行时协议

外部 HTTP 请求不直接提交下面的内部信封。适配器先根据签名、订阅标识和服务器已有映射确定来源，随后才构造它。调用方不能指定目标身份。适配器失败在外部边界处理。

```ts
type Stream =
  | { mode: "append" }
  | { mode: "snapshot" | "delta"; sourceVersion: string; partition: string };

type Envelope = {
  schema: 1;
  goalId: string;
  sourceId: string;
  sourceEpoch: string;
  eventKey: string;
  kind:
    | "change"
    | "message"
    | "scheduled"
    | "followup"
    | "answer"
    | "child_result"
    | "device_result"
    | "receipt"
    | "source_invalid";
  receivedAt: string;
  occurredAt: string | null;
  payloadRef: string | null;
  payloadHash: string;
  stream: Stream;
  correlation?: { runId: string; actionId?: string; messageId?: string };
};
```

| 来源                   | 稳定键和顺序                                           | 特殊处置                                                                                          |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| 用户补充或回答         | 客户端意图号，回答附原 Run、消息、冻结版本             | 普通聊天沿用 steering。明确委托更新进入目标入口。答复在 T5 写入收据及已处置输入，不能再启动一轮。 |
| 连接器回调             | 绑定实例和投递号。无可靠 ID 的快照用可核验的资源版本。 | 验签失败不接收。不同目标共享同一件事时按授权绑定分别投递。不能假定收到时间就是业务顺序。          |
| 外部增量游标           | 分区与来源序号。无数字序号的令牌比较由适配器负责。     | token 与下一页的覆盖范围同提交。只拿到最新快照不能替代必须逐条处理的账目。                        |
| 周期和一次跟进         | 计划或跟进 ID、版本、scheduledFor UTC                  | 延迟、重复唤醒必须重读最新版本。只把实际到期事件交给运行时。                                      |
| 子工作、设备或对方回执 | 子操作号、回执对应的对象和版本                         | 验证父目标和目的端身份。过期角色可提交可信的历史证明，不能据此启动下一动作。                      |

收件成功提交后返回收据。允许协议使用 202，超时重投同键回原收据。协议强制 2xx 时，无法处理的内容须先完成持久隔离再响应。无法持久接收时返回可重试失败。缺认证、输入超限和内容冲突分别由协议映射拒绝。一个来源命中多个目标时，小规模在同一事务按稳定顺序收件。[共享游标对照](integration.md)验证了必须先保证每个目标都可恢复，才能确认整个来源页。超出可证明的事务上限时先保留可重放来源页或原始收据，分批确认。不支持可靠回放又不能原子保存时不得开放该入口。

| 服务端边界                    | 最少参数                                                  | 返回与约束                                                               |
| ----------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| `acceptIn`                    | 已验证 binding、Envelope、数据库事务                      | 返回稳定收据和可选立即执行的 Run。不得在事务里等模型。                   |
| `fireIn`                      | 计时器标识、版本、预定时刻                                | 返回 early、stale 或已接收。计划前移必须和收件提交在一起。               |
| `start / claim`               | goalId、batchId、runId、预期代数                          | 失效时无害退出。胜者取得短期执行权。App 不产生 worker 身份。             |
| `planStep`                    | 可执行步骤集合、授权上下文、预算余量、有效证据            | 返回有界候选，后端校验 schema、依赖闭环、工具能力、费用和行动权限。      |
| `reserve / settle`            | goalId、callId、定价版本、可证明上界或调用回执            | held、settled、unknown 或 blocked。相同键不同归属和单价不能静默覆盖。    |
| `checkpointIn / closeIn`      | 目标代数、Run 写凭据、expectedVersion、步骤证据、事件批号 | 返回新版本及待启动工作。条件不匹配时不得发送外部结果。                   |
| `claimAction / recordReceipt` | actionId、冻结摘要、尝试号、授权版本或来源证明            | 返回唯一领取权或已有结果。回执可能补足原动作，不可让旧尝试直接推进目标。 |
| `coverIn / recover`           | 阶段、业务对象、预期代数、到期时间                        | 同事务登记后备。处理时再次查库，拒绝过早、旧版和终态任务。               |

## 拒绝、并发与权限

调用者导致的拒绝扩展 `@rakazo/core` 的 `ClientError`，交给现有 RPC 层转换。下表是领域原因。HTTP 映射只适用于新外部适配器，已有 RPC 编码保持原约定。

| 情况                         | 语义                             | 客户端或服务端反应                                       |
| ---------------------------- | -------------------------------- | -------------------------------------------------------- |
| invalid / invalid_transition | 输入不符合契约或此阶段不可执行   | 展示允许的动作，不自动修改原请求                         |
| not_found                    | 无目标或当前主体无可见性         | 清除本地敏感投影，不区分另一个成员拥有的 ID              |
| idempotency_conflict         | 命令号或业务操作号复用且内容不同 | 阻止重放并审计。用户明确新意图才换号                     |
| stale / already_resolved     | 旧版本或另一端已回答             | 回读当前投影，不能用新版本自动重试旧批准                 |
| expired / invalidated        | 截止已过或授权条件已变化         | 保留未发送证明。需要时重新展示审批内容                   |
| budget / waiting_resource    | 上限、设备或连接制约             | 持久等待，显示原因与可选恢复，不开放客户端循环重试       |
| uncertain                    | 对外动作可能已经生效             | 仅查证或人工决定。不作为普通超时错误自动重发             |
| unavailable                  | 事务未确认或服务不可达           | 用原命令键查收据或安全重试。客户端不得假定服务器没有执行 |

权限顺序为主体及空间合法、目标仍有效、当前资源允许、冻结请求相符、满足强制人工批准、用户策略允许、预算充足、设备条件满足。任一硬拒绝不能靠审查模型或“永不询问”绕过。授权提交前核对实际业务内容和当前状态，参见 [OWASP 交易授权检查](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html)。生产实现应独立审查凭据代理、敏感日志和设备执行边界。

## 三端同步与降级

1. 服务端为授权用户和 Space 派生私有变化主题，新增一个 `goals` 类型。沿用 [SpaceChangeKind](../../../packages/contracts/src/spaces/space.ts#L157) 与 [订阅入口](../../../packages/contracts/src/threads/threads-rpc.ts#L323)。必须把这个类型从[一般空间分支](../../../apps/api/src/routes/account.ts#L581)排除，不能靠前端过滤。只发 `{ "type": "goals" }`，不带目标 ID、消息、权限或接收人。
2. 打开页面建立订阅并读一次快照。沿用 [followSpaceChanges](../../../packages/db/src/spaces/space-changes.ts#L44) 在订阅生效后主动发出的初始信号，补上快照与订阅间的变化。不能等待下一次业务写入才补读。变化期间最多合并成一次后续读取，保留读取中到来的失效标记。恢复前台、重新聚焦、重连和账户变更时回读。没有定时请求。[PostgreSQL NOTIFY](https://www.postgresql.org/docs/18/sql-notify.html) 的事务提交语义支撑实验，实际应用仍须使用现有提交后发布路径。
3. 所有缓存键包含服务器、登录身份、空间和目标。切换账号、退出或撤权时关闭旧订阅、清空旧内容并按会话代数丢弃在途响应。内容变化用 revision 判断，权限变化优先于 revision。异步重连和推送都只触发鉴权读取。
4. `threads.answer` 的[现有 Web 入口](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L410)和[移动入口](../../../apps/mobile/lib/thread/thread-answer.ts#L40)需要识别目标卡，并在服务端汇入 T5。旧客户端缺少必要的冻结信息时，展示只读状态和可用的已登录入口。不得从旧 answer 直接绕过新授权规则。服务端保留目标级待答，即使线程已读或卡片不在最近消息里。
5. 无网络时可以查看符合本地留存偏好的最后快照并明确标为过期。默认不缓存可执行授权。网络恢复后先比较最新待答和截止时间。上次提交未获收据时使用相同命令号查询，不生成另一笔决定。

| 表面        | 必须支持的体验                                                                                                                                                                                                 | 平台限制和安全降级                                                                                                                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web         | 共享目标列表、待批准详情、进度与凭据。聚焦刷新，深链回到当前有权查看的结果。                                                                                                                                   | 浏览器关闭不影响服务端。无通知授权则保留站内未决。纯 Web 不声明可执行宿主机操作。                                                                                                                                                                    |
| Electron    | 复用相同 Web 投影及命令。原生层处理已校验的深链、通知与明确授权的设备动作。                                                                                                                                    | [关闭应用后的推送支持](../../../apps/desktop/src/main/system/desktop-push.ts#L10)有平台差异。本机资源不可用就进入等待。不得把目标指令升级为宿主命令。                                                                                                |
| Expo Mobile | 原生导航、确认、系统权限和可访问操作。[前台恢复](../../../apps/mobile/lib/api/roster-signals.ts#L214)及[点击去重](../../../apps/mobile/lib/notifications/open-notification.ts#L81)后重新验证身份、空间与动作。 | [现有深链路由](../../../apps/mobile/lib/notifications/notification-open.ts#L53)需补目标定位。部分[设备读取要求 Android 前台](../../../apps/mobile/lib/devices/device-runtime.ts#L57)，不支持时说明可用设备或等待。手机后台执行不能作为可靠调度来源。 |

### 拟修改位置

- 共享 `packages/contracts` 定义输入、判别联合、拒绝原因和能力版本。`packages/core` 管理目标转换、策略和稳定操作键。修改 [Run 触发器枚举](../../../packages/contracts/src/runs/runs.ts#L41)、[历史与 steering](../../../packages/core/src/runs/run-state.ts#L214)、[聊天占用](../../../packages/db/src/runs/chat-holding-runs.ts#L7) 以及[恢复通道归类](../../../packages/adapters/src/runs/wakeups/run-wakeup.ts#L452)时必须一起验证。
- `packages/db` 负责事务和可见性。`packages/adapters` 组装执行与可选供应商。`apps/api` 处理认证、RPC 与来源入口。`apps/worker` 注册相同恢复处理器。模型与工具名称来自已有连接描述符。
- 两个界面栈共享业务投影、错误映射和失效策略。Web 和 Electron 复用现有界面。Expo 复用行为和契约，保留原生导航与系统控件。聊天展示协议不拥有执行权。
- 连接器、规划器和沙箱均通过已有能力接口接入。缺少连接时只关闭有关来源或工具。浏览器、本机与隔离电脑是不同授权范围。规划器不能同时拥有续跑、记忆与状态提交权。
