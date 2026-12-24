# 生命周期与事务时序

这里给出提案的可检查条件。每张图只表示一种对象的状态或一次交接。短 Run 的完成、长期委托的存续、对方是否收到、用户是否已读可以同时不同。

## 系统边界

```mermaid
flowchart TB
  UI["Web · Electron · Expo"] -->|用户意图与回读| API["现有 API · 鉴权"]
  Source["回调 · 连接器 · 设备回报"] --> Verify["绑定验证与标准化"]
  Tick["周期时钟 · 跟进 · 截止"] --> Accept["收件与开批事务"]
  API --> Accept
  Verify --> Accept
  Accept --> DB[("PostgreSQL · 业务状态")]
  Accept -->|提交后本进程立即调用| Runtime["RunStarter · claimRun · Pi"]
  DB -. 同事务登记延迟备份 .-> Backup["Graphile Worker"]
  Backup -. 过期后复核 .-> Runtime
  Runtime -->|读引用和版本| Context["成员记忆 · 检查点 · Artifact"]
  Runtime --> Gate{"权限与预算"}
  Gate -->|批准或澄清| Wait["释放执行资源 · 保存待答"]
  Wait --> DB
  Gate -->|获准| Tools["工具 · 连接器 · 沙箱"]
  Tools --> Close["核销 · 收尾 · 下批交接"]
  Runtime -->|无需操作| Close
  Close --> DB
  Close -->|提交后| Send["通知决策与发件"]
  Send -->|回执| DB
  API -. 无内容变化信号 .-> UI
```

自托管最小环境为现有 API、可接管的 Worker、PostgreSQL 和持久内容存储。需要模型判断时使用已配置的本地或远程连接。Graphile 和业务表必须在同一数据库。外部连接器、消息服务、CubeSandbox、Mastra 规划器和推送均可不启用。AG-UI 只展示后端投影。没有可用模型时仍能接收事件、处理明确的控制命令、保留截止时间和交付已完成的私有成果。

## 委托

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> ready: 有已授权工作
    ready --> running: 认领成功
    running --> idle: 本批结束且无积压
    running --> ready: 原子开下批或安全让出
    running --> waiting_input: 已存问题和现场
    waiting_input --> ready: 回答或到期拒绝
    running --> waiting_resource: 资源不可用
    waiting_resource --> ready: 同一能力回报就绪
    running --> budget: 无法预留
    budget --> ready: 新窗口或有效提额且复核通过
    running --> review: 存在未知效果
    waiting_input --> review: 旧权限失效
    review --> ready: 核验证据后仍有可做工作
    review --> idle: 义务已结清
    running --> paused: 暂停并废止旧代数
    idle --> paused: 暂停
    paused --> idle: 复核无积压
    paused --> ready: 复核有积压
    idle --> stopped: 完结或停止
    running --> stopped: 用户或策略停止
    paused --> stopped: 用户停止
    stopped --> [*]
```

图中省略所有非终态到 `paused` 和 `stopped` 的同类控制边。`phase` 描述协调者下一步能做什么。发件记录与动作仍可在停止后补入已发生的回执，禁止发起新效果。恢复暂停先检查旧批、未决作用和来源授权，存在未知就进入 review。已有等待不能被一次普通变化覆盖。一次性委托只能在必要交付已完成、明确放弃或转交用户后完结。

| 字段                             | 在什么情况下变化               | 旧值还能做什么                                 |
| -------------------------------- | ------------------------------ | ---------------------------------------------- |
| revision                         | 每次可见业务变化               | 旧响应仅能作为历史收据，不能覆盖新状态         |
| generation                       | 改变委托语义、暂停、恢复、终止 | 旧工作停止，原始证据可读，重新安排必须按新限制 |
| grantEpoch                       | 撤销、重授、范围变化           | 即使最终范围相同，旧批准也不能重用             |
| source.epoch                     | 换连接、重建订阅或重设版本语义 | 旧回调不推进新流，已接收未执行项重验           |
| checkpointVersion                | 一个安全点成功提交             | 同一版本只允许一个后继，缺失版本停止推断       |
| Run.leaseFence                   | 同 Run 每次胜出认领            | 旧尝试失去所有业务写权限，迟到证据交给独立核对 |
| action.attempt 与 outbox.attempt | 外部动作或渠道派发新尝试       | 旧回执按操作号匹配，不能回退已确认终态         |

## 收件与执行

```mermaid
stateDiagram-v2
    [*] --> received
    received --> gap: 增量跳号
    gap --> ready: 补读到连续版本
    received --> obsolete: 旧快照
    received --> ready: 当前可处理
    received --> held: 暂无处理资格
    held --> ready: 重新授权
    ready --> obsolete: 被未开批的新快照取代
    ready --> attached: 绑定唯一批次
    attached --> attached: 同一 Run 的租约接管
    attached --> applied: 证据和收尾已提交
    attached --> held: 终止旧批并等待复核
    held --> quarantined: 明确隔离
    gap --> quarantined: 无法恢复并记录缺口
    applied --> [*]
    obsolete --> [*]
    quarantined --> [*]
```

`received` 是入口处理中的逻辑判断点。数据库只保存判断后的状态。同键同摘要重投返回原记录，同键不同内容保留第一次事实并另记冲突。不能仅凭 `max(seq)` 表示已完成，增量缺口与独立来源可交错。失败批若要另起工作，只能显式解绑可安全重做的输入并保存历史归属。已提交副作用的业务键保持不变。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> leased: 现有认领
    queued --> running: 首轮用户消息快捷路径
    leased --> running: 复核持有者
    running --> leased: 过期接管并增加 fence
    running --> waiting_input: 等人
    waiting_input --> queued: 决议写回
    running --> waiting_takeover: 已进入电脑接管
    waiting_takeover --> queued: 交还
    running --> queued: 资源重试或让出
    running --> completed
    running --> failed
    running --> cancelled
    waiting_input --> cancelled
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

上图抽取与委托相关的 [Run 认领路径](../../../packages/adapters/src/runs/lifecycle/run-lifecycle.ts#L556) 和 [等待恢复](../../../packages/db/src/threads/thread-ask.ts#L386)，不是对所有现有触发器的穷举。`ready`、`review`、`budget` 是委托状态。不会增加同名 Run 状态。电脑接管可能仍需[保留独占资源](../../../packages/adapters/src/runs/turn/run-turn-pause.ts#L129)，普通审批不应强占该资源。

## 外部动作与交付

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> denied: 明确拒绝
    pending --> expired: 超时
    pending --> invalidated: 授权或对象变化
    pending --> approved: 有效裁决
    approved --> invalidated: 派发前复核失败
    approved --> sending: 认领并冻结请求
    sending --> confirmed: 得到生效凭据
    sending --> failed: 确认未生效
    sending --> uncertain: 失联或进程退出
    uncertain --> confirmed: 查到原操作
    uncertain --> sending: 协议仍保证同键幂等
    uncertain --> failed: 收到明确的未执行凭据
```

直接允许的动作从 approved 开始。审批拒绝、过期、内容失效需要新的用户决定才可能产生新授权。`uncertain` 不是自动重试指令。查单未命中可能是最终一致性延迟。数据库租约只约束本地执行者，不能撤销已经离开进程的请求。

| 交付状态           | 进入条件                 | 可继续的动作                             |
| ------------------ | ------------------------ | ---------------------------------------- |
| silent             | 策略决定不提醒，仅存处置 | 最新结果仍可查。没有发件行               |
| pending / deferred | 需要交付或等待静默结束   | 到期重新判断已读、权限、旧版替换和频控   |
| sending            | 取得派发代数和过期时间   | 等回执。超时有歧义时先转 uncertain       |
| accepted           | 已取得服务方接受凭据     | 可继续查询设备级确认，不能当作已读       |
| confirmed          | 渠道提供明确目的端证明   | 用户是否已读仍由独立证据决定             |
| failed / cancelled | 明确未发送或发送前被取消 | 仅明确可重试的失败按限额退避，取消不重发 |
| uncertain          | 发送途中断连，无法判定   | 查单、同键安全重试或请求人工核对         |

## 时序一，变化到结果

```mermaid
sequenceDiagram
    participant S as 来源
    participant A as API 或到期进程
    participant P as PostgreSQL
    participant R as 现有执行器
    participant D as 发件服务
    S->>A: 已签名的版本变化
    A->>P: T1 验绑定并收件，空闲时建批与备份
    P-->>A: 已提交
    A-->>S: 稳定收据
    A->>R: 直接启动已就绪的 Run
    R->>P: T2 认领并读当前授权和检查点
    alt 无有效变化
        R->>P: T6 记录静默、确认事件、复查积压
    else 需要分析
        R->>P: T3 预留费用
        R->>R: 按需调用模型和工具
        R->>P: 保存回执和版本化检查点
        R->>P: T6 提交结果、发件意图、备份和下批
        P-->>R: 已提交
        R->>D: 启动本次交付
        D->>P: T7 校验收件人、静默时段和投递代数
        D->>D: 发送已授权内容
        D->>P: T8 记录回执并清理精确备份
    end
```

T1 已能确定无变化的来源在事务内写明理由并返回，不需要创建 Run。图中的无变化分支表示必须进一步读取才知道的情况。接收确认与提交后的本地唤醒都不等待模型。

## 时序二，用户离线后跨端批准

```mermaid
sequenceDiagram
    participant R as 运行进程
    participant P as PostgreSQL
    participant M as Expo
    participant W as Web 或 Electron
    participant A as 授权服务
    R->>P: T4 冻结动作和卡片，登记到期，释放租约
    Note over P,W: 客户端可全部关闭，等待期间无模型循环
    M->>A: 重连订阅并读私有待办
    W->>A: 读取相同版本
    M->>A: 批准指定内容与接收者
    A->>P: T5 以当前授权和锁后时间裁决
    P-->>A: 胜者获得收据，原 Run 已就绪
    A->>R: 提交后直接续跑
    W->>A: 迟到的另一决定
    A-->>W: 已处理，重读
    R->>P: T3 再核验实际请求与最新权限
    alt 已撤权或已换绑
        R->>P: 作废旧批准，记录未发送
    else 允许派发
        R->>P: 领取动作，增加尝试代数
        R->>R: 调用适配器并收集回执
    end
```

这条路径的数据库部分见[批准后断点实验](experiments.md#批准后退出再交付)。T5 还须将原截止备份替换为续跑备份。答复提交后进程退出，仍能走下图的接管路径。客户端操作是拟议交互，本实验未运行三端应用。

## 时序三，提交后失去工作进程

```mermaid
sequenceDiagram
    participant A as 原进程
    participant P as PostgreSQL
    participant G as Graphile 恢复任务
    participant B as 接管进程
    participant X as 外部服务
    A->>P: 同一事务保存进度、动作意图、备份
    A->>X: 发送固定操作号
    X--xA: 已处理，回执丢失
    Note over A,P: 原进程退出，不能推断远端未生效
    G->>P: 备份到期，查当前批、租约与下一步
    P-->>G: 仍然需要恢复
    G->>B: 直接调用恢复入口
    B->>P: 认领同一 Run，递增 fence，更新备份
    alt 可查回执
        B->>X: 查询原操作号
        X-->>B: 原结果或暂时未知
    else 仅支持有效期内同键重试
        B->>X: 输入不变且权限仍有效，同键提交
    else 无证明能力
        B->>P: 记录 uncertain 并请求核对
    end
    B->>P: 仅按证据推进，拒绝旧持有者写入
```

真实丢回执窗口见[外发实验](results/delivery.json)。整库崩溃试验见[重启结果](results/databaseRestart.json)。上图是两类机制的生产组合，未运行真实云供应商的全链路恢复。
