# 十四个服务怎样并行开发

首版 `taskPlanner.propose` 由 Pi 提供候选，Rakazo 提交和执行。参见[提案版本与只读动作](proposal.ts)。[企业平台的两个类型](enterprise.ts)和[授权协议](enterprise.md)保留在后端，不进入这十四个基础服务的 HTTP 注册表。

**先选表里的一行。** 生产者实现该行的 `Services[K]`，消费者从同一行取 `Input<K>`、`Output<K>` 和实际样本。先用[本地调用步骤](api.md)与替身联调。做数据库的看[四张表](database.md)，做订阅或显示的看[事件顺序](events.md)。

本目录是设计期可执行契约。每项只选一个最容易跨团队误解的交接点。十四个名称代表职责，可以在同一进程内调用。没有新增产品接口、常驻服务或第二套 Goal 状态。合成的 `g1`、`t1`、`r1`、`r2` 分别表示目标、根 Task、根 Run 和子 Run。

## 契约的所有者

- [首轮类型](../06-contracts/types.ts)拥有 `PlanDraft`、`PlanView`、`ChildResult`、`Review`、`EffectResult` 和 `EventEnvelope`。这里的 [Zod 解析器](schemas.ts)用 `satisfies` 核对上游类型，图和十进制修订直接调用 `layers` 与 `revision`。收到未知数据时先解析，再交给处理器。
- [Always-on 接口](../always-on/interfaces.md)拥有用户命令、等待联合与 GoalView。[九个 RPC 的接入说明](../06-contracts/api.md)负责把用户动作送回原来那次运行。计划、计费、审批和投递不能各自启动一个调度器。
- [接口注册表](interfaces.ts)定义每行的输入、成功输出与业务键。[场景实现](scenario.ts)持有一份进程内状态。[三个替身](fakes.ts)分别实现仓库的 `AgentRuntime` 和首轮的 `ComputerPort`、`ConnectorPort`。运行时的 HTTP 样本只收集一次有限的输出流。
- [样本](samples.json)由[行为验证脚本](verify.ts)请求真实回环端口得到。每一行都包含成功、拒绝、取消、到期和原意重试。下表的“拒绝”列只列本行的主反例，通用故障与重试约束见 [API](api.md)。

## 逐项交接

所有写入键还要带上授权域和操作名。下表省略这一共同前缀。读操作重放时重新验权并重读，不写收据。每行名称链接到可编译的输入输出，末列链接到五种调用结果。

| 服务与实现方                                               | 谁调用，传什么                                                                | 成功后交给谁，谁能写                                                               | 业务键或只读语义                                            | 拒绝样本                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| [Agent Runtime](interfaces.ts#L66) · 运行适配层            | RunExecutor 传 botId、threadId、runId、prompt。模型、工具、历史由后端装配     | `turn`、`text`、`done` 交回 RunExecutor。模型无权结算目标                          | 本地按 runId。生产按已认领 Attempt 和检查点恢复             | [其他私聊](samples.json#L3)       |
| [Task Service](interfaces.ts#L67) · 计划仓库               | 协调器传 taskId、goalId、batchId、generation、expectedVersion、draft          | 单一事务提交 PlanView。提交后才允许领取新图                                        | taskId、generation、expectedVersion                         | [陈旧版本](samples.json#L91)      |
| [Task Planner](interfaces.ts#L79) · 规划器                 | 主助手传 Intent，含指令、允许的来源和限制                                     | `Planner.propose` 可返回 unknown。经解析的 PlanDraft 交给 Task Service。提案不派发 | 只读。相同材料可重新提案，不能借此换业务动作号              | [未选来源](samples.json#L293)     |
| [Task Executor](interfaces.ts#L80) · 执行器                | 协调器传 taskId、逻辑步 key、sourceDigest、四项执行版本                       | 校验前置与当前执行权，登记 running、runId、attemptNo。仅派发获准的就绪步           | taskId、planRevision、key、fence                            | [旧执行权](samples.json#L450)     |
| [Agent Delegation](interfaces.ts#L92) · 父运行归并器       | 已认证子运行传 ChildResult。父方读取冻结的 Delegation，逐项比对               | 只收候选证据，返回 evidenceKeys 和 joined、partial 或 failed。核验器保留最终决定   | childRunId。同号不同回传拒绝，过时代只留审计                | [输入被替换](samples.json#L533)   |
| [Event Store](interfaces.ts#L101) · 授权读模型             | 历史读取传 goalId、after、limit                                               | 返回 items 和 nextCursor。持久事件仍由 Thread 事务和 Goal journal 产生             | 只读。按可见序列翻页                                        | [旧游标](samples.json#L621)       |
| [AG-UI Adapter](interfaces.ts#L112) · 事件适配层           | 从授权事件流接收 EventEnvelope                                                | 输出受限 `CUSTOM` 帧。消费端只替换临时显示                                         | 只读。以可见事件号定位，不能据帧执行工具                    | [夹带原始数据](samples.json#L726) |
| [Computer Provider](interfaces.ts#L113) · 电脑适配器       | 工具闸门传当前 ComputerTicket 与已批准的 AuthorizedCall                       | 只有当值代理能输入。把 EffectResult 交还动作收据层                                 | actionId。每次操作先核对控制代数                            | [旧票](samples.json#L832)         |
| [Connector Provider](interfaces.ts#L116) · 集成适配器      | 工具闸门传冻结请求摘要、绑定、动作、负载引用和授权版本                        | 返回受理、确认、明确失败或未知。未知只可按独立权限查单                             | actionId，接收端另以 idempotencyKey 和 requestHash 判重     | [连接过期](samples.json#L926)     |
| [Tool Registry](interfaces.ts#L117) · 工具装配             | 运行时传 runId 和请求的能力名                                                 | 返回描述符与当前授权的交集。实际执行再核权                                         | 只读。能力发现不授予写入权                                  | [交集为空](samples.json#L1003)    |
| [Approval Service](interfaces.ts#L124) · 原 Run 的答复事务 | 在研 goals.answer 适配为 Review，核对目标、Run、卡、动作、版本与预览          | 返回冻结决定。只恢复原 Run。批准和对端生效各有收据                                 | goalId、commandId。不同命令竞争同一张卡时仅首个有效决定生效 | [预览被替换](samples.json#L1093)  |
| [Workspace Service](interfaces.ts#L134) · 工作目录         | 工具仅传 workspaceRef、entryRef、maxBytes                                     | 返回获准条目的 UTF-8 文本、字节数及摘要。生产大文件走受限流                        | 只读。句柄必须属于当前电脑和授权范围                        | [其他条目](samples.json#L1173)    |
| [Artifact Service](interfaces.ts#L147) · 文件服务          | 核验器传 runId、resultVersion、entryRef、expectedDigest                       | 写不可变字节并回读，返回 artifactRef、摘要与大小。通知另由 Outbox 决定             | 当前目标的 resultVersion                                    | [错误摘要](samples.json#L1248)    |
| [Memory Service](interfaces.ts#L162) · 成员记忆            | 后端传 documentRef、expectedRevision、proposalRef，由服务端找出来源与同意记录 | 只更新原成员的已确认偏好，返回新修订。任务进度走检查点，外部建议待确认             | 当前成员的 documentRef、proposalRef                         | [外部建议](samples.json#L1324)    |

## 替换其中一个实现

以下代码放在同目录的调用方即可使用相同的输入输出类型。`signal` 是进程内参数，不随 JSON 发送。服务端对请求和返回值都按注册表校验。每个开发者可以只实现自己负责的键。

```ts
import { services, type Services } from "./interfaces.ts";

type ReadWorkspace = Services["workspaceService.read"];

export async function inspect(read: ReadWorkspace, raw: unknown, signal: AbortSignal) {
  const spec = services["workspaceService.read"];
  const input = spec.input.parse(raw);
  return spec.output.parse(await read(input, signal));
}
```

[既有运行接口](../../../packages/adapter-kit/src/interfaces.ts#L469)仍按 AsyncIterable 推送事件，`abort(runId)` 中止当前尝试。生产编排器按 [AgentRunRequest](../../../packages/adapter-kit/src/agent-runtime.ts#L173)补足内部字段。工作目录句柄与 Space 不可互换。文件发布适配[原 ArtifactStore](../../../packages/adapter-kit/src/interfaces.ts#L676)。成员偏好沿用[写入分流](../always-on/08-tasks/runtime/TASK-0044.md)。

### 哪些版本必须一起检查

例如[原始委托缩到甲丙](../07-experiments/authority/scope.json)后，乙的旧读取即使成功也不能提交。甲保留在新范围内，仍须复验内容摘要和当前权限。更换成员后即便文件字节与预览摘要都相同，也要重新取得答复资格。实验中的 `gen`、`epoch` 只用于记录这两个失效维度，不增加线上协议字段。

| 输入                                  | 比较对象                            | 不匹配如何处理                                                                                                                       |
| ------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `generation` 与 `grantEpoch`          | 当前 Goal 执行代与授权代            | 拒绝旧执行或旧权限，已发生效果另行记账                                                                                               |
| `planRevision` 与 `fence`             | 当前 Task 的整数图版与 Run 的认领号 | 拒绝迟到结果，不能因重新派发而接收旧回传                                                                                             |
| `expectedVersion`                     | PlanView.version                    | 新命令用当前可见修改版本做条件更新。计划卡片中的 `expected` 是[样本简写](../09-tasks/D01/TASK-1022.md)，传输只接受 `expectedVersion` |
| `approvalVersion`、`previewDigest`    | 待答动作和冻结预览                  | 旧卡要求重读。改变目标、材料、内容或费用后重新批准                                                                                   |
| `connectionVersion` 与 `controlEpoch` | 当前连接实例与电脑控制权            | 连接失效重新授权，接管后撤销原输入权                                                                                                 |

`revision` 类字符串是 1 到 9223372036854775807 的十进制正数。使用 BigInt 比较。图版与 attemptNo 是正的 32 位整数，数据库中未尝试的 attempt_no 可为零。图含 1 至 32 步，每个 key 最多 96 个字符。重复节点、缺前置、重复边和环均拒绝。摘要是 64 位小写十六进制文本。时间带时区。联调句柄限制为 192 个 ASCII 字符，真实 RPC 沿用原字段格式。

## 实验依据和局限

本轮于 2026 年 12 月 25 日按上海时间执行。产品基线为 `884741e882d84edc8deecb49c66a3de045816034`。读入磁盘上的[首轮总览](../README.md)、[类型说明](../06-contracts/types.md)和[事件说明](../06-contracts/events.md)，包括当时未提交的改动。首轮报告自述的旧基线与本轮分开。上游按 [Always-on 在研规格](../always-on/interfaces.md)取接口，未把待验收卡当作已合入。

验证假设是共用上游类型与单一 Zod 注册表就能独立实现这十四个交接点。单独维护十四份 JSON 样例容易把同一个版本写成不同类型。这里以 TypeScript 严格检查、实发请求、响应解析和状态回读为准。两轮中任一服务缺行、异常先写入、重放重复生效、越权读取成功或对照结果不同都算失败。见[运行证据](verification.json)和[重跑步骤](api.md)。

复查基线时在仓库根目录执行以下命令。`types.ts` 与 `plan.sql` 的 SHA-256 前 12 位分别是 `11bb35bd69dd` 和 `cf362807441a`。首轮 `types.md` 与 `events.md` 分别是 `ea69f8030add` 和 `22aca455a9c8`。

```sh
git rev-parse HEAD
git diff --name-only -- docs/super-agent/README.md docs/super-agent/06-contracts
shasum -a 256 docs/super-agent/06-contracts/{types.ts,plan.sql,types.md,events.md}
```

## A2UI 扩展

[SurfacePort、SurfaceRequest 与 LayoutProposal](surface.ts)仅依赖现有 Zod 入口，任务事实和普通问题仍由原服务拥有。参考[线协议示例](api.md)、[事件约束](events.md)及[兼容测试](../07-experiments/a2ui/compat.mjs)。
