# 一条委托如何跨三端执行

[第一阶段 A2UI 设计](generative-ui.md)将报告进度、获准来源与普通格式选择投影到唯一的原助手消息。服务器保有授权、任务、问题及答复。卡片无独立业务状态，AG-UI 不执行操作。

**已选架构 D**　[Pi 提案与模型工具循环](agent-runtime.md)接入 Rakazo 的计划、依赖、调度及持久恢复。首版无 Mastra 依赖。[企业 Agent 与工作流](../05-contracts/enterprise.md)只为将来显式授权的专业任务预留，业务状态、客户端协议和权限边界保持一致。

用户始终在同一段私聊中交代工作。简短问答沿用 Thread 和 Run。涉及持续目标的操作绑定有权限的 Goal 成员。一次收件形成一个 Batch，一次计划决定一组 Step。只有确实需要独立上下文、权限或预算的步骤才获得自己的 Task 与 Run。详见 [领域模型](domain-model.md)、[状态所有权](state-ownership.md)、[数据库](../05-contracts/database.md) 和 [事务反例](../07-migration/migration-plan.md)。

## 图与实现的对照

[正式图集](diagrams.md) 01 和 02 分别为上下文和容器，03 和 04 分解组件与依赖，05 为 ER，06 和 07 为 Agent、Goal 和 Task 生命周期，08 至 10 覆盖消息与单、多运行，11 至 13 追踪电脑、外部调用和审批，14 至 17 覆盖恢复、跨端、部署和信任边界。下列图细化多端断线和编排。[工作区包依赖图](../01-research/evidence/workspace.mmd) 直接从 manifest 提取，另有[按行查依赖的矩阵](../01-research/evidence/workspace.svg)。[步骤状态机](task-state-machine.md) 中对应边由代码逐一核查。

| 边界             | 从哪里读                                                                                                                                   | 必须保持的约束                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 交互和意图       | [行为](../02-product/assistant-behavior.md)、[主助手规则](overview.md)                                                                     | 追问只为解除阻塞。用户修改目标使未开始的旧计划失效                                 |
| 计划、授权、委派 | [编排](orchestration.md)、[规划](planning.md)、[委派](delegation.md)、[运行](agent-runtime.md)                                             | 模型产生结构化意图，后端确定是否有权执行、是否有预算和是否已经完成                 |
| 信息边界         | [上下文](context-management.md)、[记忆](memory.md)、[安全](security.md)                                                                    | 在每次读取和执行前校验。子运行只能取得被委派的资料，模型的保存建议不能替代用户授权 |
| 电脑与外部工具   | [电脑](../04-integrations/cubesandbox.md)、[连接](../04-integrations/open-connector.md)、[契约](../05-contracts/interfaces.md)             | 分开查看票与输入权。凭证引用在服务端解析。结果未知时先查接收方                     |
| 交付和重启       | [后台](background-execution.md)、[恢复](recovery.md)、[日志](observability.md)                                                             | 业务动作号在换 Run 后保持稳定。终态取决于相关证据，不能由一条 UI 帧触发            |
| 工作区和文件     | [平台边界](../04-platforms/README.md)、[文件装配](../07-migration/target-structure.md)、[取件结果](../07-experiments/product/delivery.md)  | 目录授权、版本、字节和可见性分别核对。命中缓存前重验成员权限                       |
| 上线与迁移       | [部署现状](../01-research/rakazo-architecture.md)、[分批切换](../07-migration/migration-plan.md)、[撤回](../07-migration/rollback-plan.md) | 保留一个长期调度与状态写入边界。先兼容清理，再放开写入                             |

## 主助手如何作决定

方形节点是后端执行的确定性检查，圆角节点是模型建议，菱形节点标出分支条件。操作权限和是否达到完成条件永远由服务端复核。

```mermaid
flowchart TD
    Intent([解释意图和限制]) --> Access[核对身份、既有目标、权限和上下文]
    Access --> Need{缺少必要输入}
    Need -->|是| Wait[持久化等待，提示用户]
    Wait -->|用户补充| Intent
    Need -->|否| Simple{一次回答能否完成}
    Simple -->|能| Direct[沿用 Pi 对话，不建长期计划]
    Simple -->|不能| Proposal([Pi 提出步骤、来源与依赖])
    Proposal --> Check[校验版本、覆盖、预算、无环和执行范围]
    Check -->|不能执行| Repair{可安全调整且仍有预算}
    Repair -->|是| Proposal
    Repair -->|否| Explain[说明部分成果、缺口或失败]
    Check -->|可执行| Ready[事务领取依赖满足的步骤并登记后备]
    Ready --> Split{需要独立上下文或工具权限}
    Split -->|是| Child[建立受限子 Task 和 Run]
    Split -->|否| Inline[当前运行或确定性函数]
    Child --> Permit[复核权限、资源和业务动作号]
    Inline --> Permit
    Permit -->|等待审批或接管| Hold[保存原因，释放运行资源]
    Hold -->|恢复前重验| Permit
    Permit -->|准许| Work[执行并核对收据]
    Permit -->|拒绝| Repair
    Work -->|结果未知| Inquiry[先查外部事实，未决则保持等待]
    Inquiry -->|查明| Join[按版本和步骤接收结果]
    Work -->|已知| Join
    Join -->|仍有未完成的可运行步骤| Ready
    Join -->|资料变化或硬失败| Repair
    Join -->|必要分支已汇合| Verify[校验来源、计算、产物、可读性和请求效果]
    Verify -->|不足| Repair
    Verify -->|满足| Commit[提交结果和通知意图，单助手交付]
```

审批拒绝要留下终态收据。外发属于可选项时，报告仍可交付并明确外发未执行。不可更换动作号再次申请同一权限。新输入、取消、资源失效和授权撤销会改变版本，旧持有者无法通过最后一道写入检查。可执行的契约、错误和输出样例在 [端口说明](../05-contracts/interfaces.md)。

## 断线恢复与重放

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as 任一已登录终端
    participant N as notifications.subscribe
    participant A as 有权读取的 RPC
    participant D as PostgreSQL
    participant P as AG-UI 与展示层
    U->>C: 打开委托或返回前台
    C->>N: 以当前成员和空间建立订阅
    C->>A: 读快照与最近游标
    A->>D: 校验成员、私聊、目标和可见事件
    D-->>A: Thread 代数与 seq、目标版本、可见证据
    A-->>C: 首屏和不透明游标
    N-->>C: 订阅就绪后的补读通知
    C->>A: 合并重复信号，按原授权再次读取
    C->>P: 替换已提交状态，建立本连接临时序号
    Note over C,P: 连接断开，销毁暂态并保留最后确认的游标
    D->>D: 后台步骤提交，审批在另一端已被消费
    C->>N: 恢复网络后重新订阅
    C->>A: 携原游标授权重读
    alt 成员被移除或组织已切换
        A-->>C: 拒绝访问
        C->>P: 清缓存、文件票、审批入口与电脑预览
    else 历史换代或游标失效
        A-->>C: 完整快照
        C->>P: 替换旧代，清除失效按钮
    else 同一读范围
        A-->>C: 获准增量和当前等待原因
        C->>P: 用 eventId 去重，同版多事件均保留
    end
```

通知、会话序号、目标版本和传输序号不能互换。首读与订阅同时建立，订阅就绪再补读。授权读取过程中若有新信号，标记一次待重读，当前请求返回后补齐。切账号令旧请求的返回失效。职责与测试对照见 [事件协议](../05-contracts/events.md) 和 [事件试验](../02-technical-validation/event-bridge.md)。

## 三端依赖与资源离线

```mermaid
flowchart LR
    Web[Web 浏览器] --> DOM[共享聊天组件和页面]
    Electron[Electron 渲染进程] --> DOM
    Electron --> Bridge[窄 IPC 接口]
    Bridge --> Local[主进程的本地授权与通知]
    Expo[Expo 原生导航和控件] --> Shared[共享契约、命令、投影与语义令牌]
    DOM --> Shared
    Shared --> Read[授权读取和提交意图]
    Read --> API[Rakazo API]
    API --> DB[(PostgreSQL)]
    API --> Assets[授权工作区与对象存储]
    API --> Runner[当前执行进程与持久后备]
    Runner --> LocalRoute{资源归属}
    LocalRoute -->|云端| Remote[受限远程 Computer]
    LocalRoute -->|必须访问此设备| Host{原设备授权仍可用}
    Host -->|否| Wait[等待原设备恢复，或由用户改为上传副本]
    Host -->|是| Local
    API --> Signal[提交后无正文通知]
    Signal --> Shared
```

图中的本地路径需要原设备主动建立的授权通道，服务端不能直接寻址桌面文件。离线前已经封存并校验的副本可在云端继续。需要回写原目录时仍需等原设备和原授权恢复。详见 [离线对照](../02-technical-validation/cross-platform.md)。
