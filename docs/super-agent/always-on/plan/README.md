# Always-on 任务领取与扩编

等前置超过五分钟，按[拆分、并行与草稿交接](sprint.md)推进下一项，领取和解锁以共享台账为准。

新版送验由开发者本人异步派出空白上下文审核 Agent。按[派审协议](agents/README.md#送验即异步派审)执行。本文原有跨人复核示例仅用于旧记录和正式验收。

从[全部任务书](../08-tasks/index.md)选题。开发者看第 4 至 10 节，复核者看第 10 至 13 节。每张卡都是一份能单独交接的 Markdown。初始五个人可以各取一张。后续按已复核的依赖领取，不必等同批其他人。

在办卡保持原归属。新增 [F](agents/F.md)、[G](agents/G.md)、[H](agents/H.md)、[I](agents/I.md)、[J](agents/J.md) 可以逐个上线。每人有[独立启动提示词](agents/README.md)，共用[一个 PostgreSQL 容器](agents/README.md#共享-postgresql)。

[十人逐卡分工](ten.md)保留原任务编号、依赖、工时与文件范围。下表的复核人负责旧记录及后续正式验收。新卡由作者另派空白上下文审核。

[五人排期与共享文件](schedule.md) · [验收手册](acceptance.md) · [对照实验](experiments.md) · [研究总览](../README.md) · [产品待决项](../decisions.md)

## 自动领卡

A 至 J 和后续登记的开发者共用 Git 公共目录里的 `always-on-plan.sqlite`。每人一个持久的关联工作树，代码可以处于完全不同的分支。所有人调用主工作区的同一份 [board.mjs](board.mjs)。独立克隆或另一台主机有自己的对象库，此命令只支持同一台主机、同一个 Git 公共目录。

在本人开发工作树根运行。下例使用代号 B，其他成员按自己的[启动指令](agents/README.md)执行。新成员先登记一次。查看团队和个人交接只读，最后一条命令可以领取并切换本人的任务分支。

```sh
me=B
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" "$@"; }
run_board team
run_board handoff "$me"
run_board take "$me" --wait
```

- [领取入口](take.mjs)每次最多交出一张卡。已有在办卡时续做。完整任务优先于预做，每类先看本人返工、可接续的本人工作、推荐、其余全队候选。推荐人离线不占卡。未完成的返工留给原作者，正式交还需指定复核人执行 `release`。
- 空闲时 `--wait` 监听台账文件的变更，先注册监听再回读防漏信号。无任务时不调用模型。省略 `--wait` 会尝试一次，没拿到任务就返回 `idle`。开发者每次拿到 `implement` 后直接按卡执行，送验成功并异步派审后再挂一次等待。独立审核与开发可以同时运行。
- `team.flow.standby` 只列登记了存活等待进程的空闲成员。命令退出、宿主超时或重启后，需由原会话恢复。用 `team` 和宿主实际进程交叉核对，不用模型定时轮询。没有等待进程时，台账不会自行启动已关闭的会话。
- [领取事务](ledger.mjs)写入前重新读取人员、版本、文件范围、依赖和审核身份。同卡同版本只成功一次。同一人或工作树已有在办卡时，拒绝第二次占用。失去竞争的进程重读队列并尝试下一张。若开发者正好是指定复核人，改用已登记的独立同组复核人。独立审核通过才解锁，正式验收仍需真实 CI。
- [工作树交接](checkout.mjs)从本地 `main` 和台账中已审核的前置 SHA 建基线，先在 Git 对象库合成，成功取得卡后才在本人目录建立 `always-on/pool-代号-卡号-r版本`。不会移动主分支、切换别人的工作树、推送、强制清理或自动暂存。旧任务分支保留。既有任务的退回重领保留原始验收基线并恢复上次送验提交。
- [增补依赖](plan.mjs)在实时图中给 E15、E16 补上 X0180，给 A18 补上 X0181，给 E26、E27 补上 X0182。旧记录按实际基线祖先核对。完整前置通过后，空闲者可跨人接手已独立复核的预做结果。程序从干净基线只移植已批准的卡内补丁，返回 `preparedBy`、`preparedHead` 和 `start`。保留原预做分支，整卡仍需重新验证和独立审核。

| 观察                               | 恢复方式                                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `implement`                        | 确认 `history`、`show`、`branch`、`base` 和 `swarm.files`，按卡执行。无需再次 `claim` 或 `prepare`               |
| `skipped` 或 `resolve`             | 前置对象缺失、同名分支或 Git 冲突会跳过该候选。全部无法安全领取时报告卡号和原因，先核实上游 SHA 或交由协调人处理 |
| 领取成功后进程退出                 | 回原工作树重跑 `take`。原分支和 HEAD 未变时完成切换。已经在目标分支时保留本地编辑，不重复领卡                    |
| 工作树脏、正在变基、切换途中有改动 | 先确认本人的在办卡并保留改动。不要强制切换、重置或替别人释放任务                                                 |
| 等待进程退出                       | 实际领取记录保留。核实没有旧进程后重跑一次 `take --wait`                                                         |
| `development-complete`             | 开发门槛均已通过。单独查看 `pendingCI` 和 `accepted`                                                             |

[并发与恢复实验](experiments.md#共享任务池实测)覆盖同一卡竞争、多卡重选、审核唤醒、冲突、崩溃恢复和跨工作树集成。

## 首批五人

| 默认代号 | 优先工作组       | 首张任务书                                                               | 独立复核 | 预计总分钟 |
| -------- | ---------------- | ------------------------------------------------------------------------ | -------- | ---------- |
| A        | 私有存储与控制   | [TASK-0001 识别同一次创建意图](../08-tasks/backend/TASK-0001.md)         | C        | 85         |
| B        | 来源与交付       | [TASK-0002 给来源事件分配可重放的键](../08-tasks/sync/TASK-0002.md)      | D        | 85         |
| C        | 执行与恢复       | [TASK-0003 把委托触发与普通对话分开](../08-tasks/backend/TASK-0003.md)   | E        | 100        |
| D        | 授权、记忆与费用 | [TASK-0004 计算代理能做的最小动作集合](../08-tasks/backend/TASK-0004.md) | A        | 100        |
| E        | 共享协议与多端   | [TASK-0005 离线重连只采纳较新快照](../08-tasks/sync/TASK-0005.md)        | B        | 85         |

A 至 E 是初始成员的代号，也分别是五种工作组的名字。新成员可以加入多个工作组。模块目录用于找代码，工作组影响推荐和指定复核。空闲开发者可以跨组领取。全局号 `TASK-0008` 和组内号 `A02` 指向[同一张数据库任务书](../08-tasks/database/TASK-0008.md)。顺序只作建议。优先处理本人收到的复核请求，再领取已解锁且不与他人冲突的工作。

## 第一次查看

在仓库根执行。使用项目指定的 Node 和 pnpm。预检及状态读取无需模型密钥、数据库服务或真实账户。实现测试需安装项目依赖，数据库卡还要有 Docker。先读 [AGENTS.md](../../../../AGENTS.md)。

```sh
board=docs/super-agent/always-on/plan/board.mjs
node "$board" check
node "$board" status
node "$board" team
node "$board" team remaining
node "$board" next A
node "$board" show TASK-0001
node "$board" check A01
```

- `team` 只读同一个台账快照。`suggested` 给已登记成员各推荐至多一张卡，互不重复。`projected` 模拟新增成员，`extra` 是当前可多开的卡数，`invite` 只列能增加当前并行量的代号。已登记人数不代表在线人数。命令不启动会话，也不占卡。
- `ready` 是本人现在可选的编号。先取本人返工，再取 `suggested`。多人可能都能领同一张卡，只有成功的 `claim` 才取得写入资格。推荐人离线时，其他合格成员仍可领取空闲卡。
- `attention` 按入账时间从早到晚显示待复核、阻塞和返工。按 `sinceUTC` 核对等待时间，`occupiedBy` 表示原作者手中的另一张在办卡，`waitingOnlyOnThis` 只列恰好缺这个前置的直接后继。依赖变化时以新快照为准。此处不会推断审核进程已退出，也不自动派审。
- `flow.waiting` 统计缺前置的待办，每张仅计一次。先查 `flow.bottlenecks`，按受影响待办数量排序。多条链可能共用后继，不能将各项 `affected` 相加。真正只差一项的看 `waitingOnlyOnThis`。预做不能直接放行这些任务。`free` 只表示没有领开发卡，`unassigned` 还要求没有普通和预做推荐。两者都不表示线程已停止。
- `flow.uncovered` 列出满足领取条件但尚未匹配到人的任务，区分完整领取和预做。每项给出合格成员当前所做或已获推荐的卡。原作者保留的返工只显示该作者。预做仍属于等待完整前置的任务，不能把两个数字相加。
- `continuations` 列出可以接续同一文件的上游作者。常规人员已在办或已推荐其他正式开发卡，仍有未分配卡时，才尝试这一项。要求本卡无人领过、直接前置已通过、测试路径相同且全部修改文件都在该前置范围内。限定未分配的前置作者，排除本卡默认复核人。个人 `handoff.continuation` 给出前置卡号，领取时重新核对条件。不会新增工作组资格或让其他人接管返工。
- `card` 优先返回本人在办卡。空闲时返回本人的推荐卡，`requires` 提示仍缺的前置。已阻塞卡列在 `waiting`。
- `check` 字段列出本人待复核的任务。命令 `check` 检查计划、任务书、样本、来源和交接。它不会运行未来的产品测试。
- `list` 显示全部任务、缺少的前置、直接后继、当前版本与负责人。需要查一张卡的前后记录时用 `history`。

## 独立预做

下列 `claim`、`prepare` 示例用于手动核对与恢复。正常工作统一执行 `take`，领取成功后直接开发。

同一端接续时，下一项预做优先推荐给已送审或已封存直接前置的空闲原作者。例如先送审手机列表时，优先接手机控制组件。原作者忙时仍允许其他合格成员领取。此建议只影响分配顺序，不能读取未通过的产出作为输入。

先处理返工与完整就绪卡。推荐时将完整卡排在预做之前。如果一名多组成员可做另一组的预做，台账可以把其完整卡推荐给同样合格的空闲成员。已领取的卡和返工归属都保留。`team.parallel.suggested` 给出预做建议，`handoff` 的 `parallel.ready` 列出本人可预做的文件、输入提交和仍需联调的前置。普通 `claim` 始终要求完整依赖。

1. 从本人独立工作树读取 `handoff`，核对 `prerequisites` 所列真实提交已经进入干净基线。按 `scope` 和 `files` 做能独立验证的部分。缺少上游接口时禁止造假实现。禁止启动外部动作或启用生产入口。
2. 用 `prepare` 和最新版本领取，仍然一人一卡。按原规则自测、交故障对照、送验并异步派出空白上下文审核。预做退回由原作者重领。期间前置发生变化时停止送验，重读台账核实提交。
3. 审核通过后标为 `await-integration`，保存预做提交与复验记录，释放开发者。可继续下一卡。此时不算待补 CI，不给后继提供已审核提交。已通过预做的卡在 `team.parallel.prepared` 可查。即使联调前置在审核期间到齐，也要完成下一步。
4. 完整前置通过后，空闲开发者在 `handoff.ready` 看到 `preparedHead`。优先使用 `take` 自动领取并移植。手动处理时在包含全部前置的干净新基线上 `claim`，再从保留分支移植实现，补齐任务书中暂缓的接入点，核对真实接口，重跑测试、提交并重新独立审核。新版本通过才可解锁后继。正式验收仍须所有前置正式通过和真实 CI。

```sh
node "$board" team
node "$board" handoff D
# 仅在本人的 parallel.ready 中查到该卡并核对输入后执行
node "$board" prepare D D27 "$rev"
node "$board" history D27
```

可预做范围由[逐卡配置](preparations.json)声明，按[文件及输入限制](parallel.mjs)校验。新增规则须说明暂缓的接入点，补充控制组与反例，再生成任务书。只消费已通过的上游输入。原始依赖图、卡号和规格摘要保持不变。领取、派工、送验和复核共用同一份文件范围。

新领取或送验时会记录预做规则的摘要，覆盖输入编号、文件和范围说明。旧记录先核对输入编号。运行中的看板遇到无法识别或摘要不符的预做时，只将对应项标为 `refresh-plan`，不给出派工文件。先用主工作区最新脚本复查这张卡的 `handoff`，若仍不匹配，保留分支并让协调者核对范围，按退回或解除占用的流程重新领取。过期规则不能送验或通过本地复核。

| 任务               | 此时可改                                                           | 完整前置通过后再做                                           |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| C16、D26 及原七项  | 卡内独立的新文件和测试                                             | 接上真实接口并复验                                           |
| B16                | 只新增 goal-watch.ts 及同名测试，保留既有检查入口                  | B15 通过后接入 routine-watch.ts 并复跑文件行数限制           |
| E21、E22           | 各自新建的 GoalList 和组件测试                                     | E13 通过后再改活动入口、查询和导航                           |
| E26、E27           | 仅新增 GoalControls 和测试，使用 E05 投影与 E25 命令策略，不发请求 | 对应列表完整通过后再改 GoalList，复验跨端交互                |
| A09、A10、A11、A13 | 各自新建的迁移 SQL 与 PostgreSQL 测试，使用真实上游表并验证权限    | 依原顺序登记共享 Prisma 模型与行权限，再跑完整迁移和集成测试 |

新增的运行时、审批和回执预做以 `sprint 卡号` 与任务书列出的范围为准。既有文件须确保当前只有一个写入人，整卡复验前核对基线变化。

数据库卡使用 `agents/pg.mjs <作者> run`。测试只在独立临时库中运行。改动 SQL 时应覆盖外键、越权、回滚、并发和历史部署兼容性。不得为了提前测试而造缺失的上游表。

部分文件可以预做的卡，完整送验必须包含任务书要求的接入文件。即使预做被退回、解除占用后直接领取整卡，仍会检查这些文件和本卡的 Biome 结果。

## 已经开工后怎样分给十人

`team remaining` 使用当前台账，只预排尚未完成或需要返工的卡，包含新增加的任务。按 `people` 查每个代号的顺序、预计分钟和是否已登记。已登记角色保留实际组别。仍可加入的 F 至 J 使用预设组别。原有人数超过五人且另有自定义代号时，模拟会保留这些成员。

- `pinned` 统计已通过及已有负责人在做或在审的卡。预排假设 `assumePass` 列出的在办和待审卡都能按当前版通过，未替任何人登记结果。
- `stops` 列出已阻塞或基线失效的卡。`withheld` 还包含它们的后继，解除前不预排。在办卡与下游如果已有错误输入，先按[恢复办法](#临时开发放行)处理。
- `people[].ids` 只列各自剩余工作。被退回或恢复的卡继续交给原作者。每张卡只计入 `pinned`、`withheld`、剩余工作之一。只有实时 `handoff.ready` 才能用来申请领取。

协调人可用同一条命令被动等待全队的任意一次进度变化。使用当前 `team` 输出中的 `token`，不要用某个人的 token。等待期间不占写锁，超时或收到事件都会重新读取全队快照。等待本身不会新建会话、写台账或反复调用模型。

```sh
node "$board" team wait "$token" 300
```

## 完成一轮

以下命令展示没有退回的一轮。执行前先确认当前版本，示例数字不是永久令牌。多位开发者用各自的分支和干净工作目录，保留本卡开始时的 Git 基线。领取人和验收人都要使用同一个共享台账。

```sh
node "$board" claim A A01 0
node "$board" history A01
```

领取后记录 `saved.base` 与 `saved.rev`。完成任务书里的文件和测试，跑第 10 节的正反例，留存独立对照。在工作目录之外准备[提交和验收凭据](acceptance.md)。以下用仓库忽略的本地临时目录示意。

```sh
node "$board" verify A01
pnpm checks
pnpm lint
pnpm check
node "$board" submit A A01 1 .tmp/goal-submit.json
node "$board" review-brief A A01
node "$board" next A
```

开发者按仓库流程提交本卡变更并取得真实 CI 记录。复核人在同一提交上检查范围、观察结果和 CI 证据，按自己的版本提交验收。工作树内如有其他跟踪变更，使用干净副本复验。

```sh
node "$board" accept C A01 "$rev" .tmp/goal-review.json
node "$board" history A01
node "$board" next A
```

当前开发阶段允许独立新上下文复核通过后领取后继，待补 CI 仍在 pendingCI。开下游之前须把前置验收的提交纳入当前 HEAD。已绑定 head 的提交须原样纳入下游历史。压缩或改写提交后应重新送验。不要用空提交代替通过证据。

## 退回、暂停和失联

```mermaid
stateDiagram-v2
    [*] --> waiting
    waiting --> ready: 全部前置验收
    ready --> claimed: 领取并记录基线与复核人
    claimed --> blocked: 本人说明原因
    blocked --> ready: 本人解除阻塞
    claimed --> ready: 复核人交还
    blocked --> ready: 复核人交还
    claimed --> review: 真实测试通过并提交证据
    review --> ready: 独立退回
    review --> review: review-local 独立复验通过，等待 CI
    review --> accepted: 同版本复验及 CI 凭据通过
    accepted --> [*]
```

`waiting` 由依赖推算。台账仅追加实际操作。下列各行是独立例子，使用前读 `history` 取得正确版本。

```sh
node "$board" block A A01 1 "缺少可验证的来源版本，暂不能核对"
node "$board" resume A A01 2 "已有可重放的合成来源样本"
node "$board" release C A01 1 "开发人员已交还，未合并改动另有记录"
node "$board" reject C A01 2 "遗漏更换私聊后的冲突断言，需补反例"
```

阻塞会释放本人在办名额。退回和恢复的卡由原作者重新领取，保留最初基线。需要换人时由指定交接人明确执行 `release`，新接手者从干净基线领取。超过两小时不会自动抢走他人的工作。每人最多一张在实现，送验或等待 CI 均不占用这个名额。复核人暂时失联时，由团队协调其完成交接。不要修改 SQLite 或借用别人的代号。

## 随时加人

A 至 E 无需登记，F 至 J 在各自会话使用 `join` 的预设组别。原五人无需停工。按 [十人分工](ten.md) 查任务，按 `team` 查看此刻还需要哪些人。只需在真实成员上线时登记一次。

```sh
node "$board" team
# 以下以 F 本人上线为例
node "$board" join F
node "$board" handoff F
node "$board" next F
# 其他自定义代号须列出工作组
node "$board" join K A,B
```

相同代号和相同工作组重复登记无副作用。相同代号换工作组会被拒绝。不会更改已领任务的开发者、复核者、版本、基线和凭据。新人从空闲卡中选择，领取时最后一个可选参数指定符合复核组的另一人。若五张首卡都在做，暂时没有其他就绪项，新人可以补充独立测试或等依赖验收，工具不会擅自拆走原卡。

## 随时加任务

先看[增补样本](addition-example.json)。它是独立的已存在函数回归案例，仅用于说明怎样写规格，未登记进真实计划。可用 `template` 从任何基础卡提取无编号草稿。根据交付目的逐项替换，尤其是 `writes`、`test`、`input`、`method`、`mutation` 和 `deps`。只将公开的合成材料放进仓库。

```sh
mkdir -p .tmp
node "$board" template TASK-0008 > .tmp/goal-proposal.json
```

1. `module` 选任务索引中的目录名，`lane` 选可接手的工作组。用 `stage`、`mechanism`、`journey` 连接实施阶段、设计和验收旅程。
2. `costs` 依次填读码、实现、测试、调试、交接分钟，均为正整数，合计最多 120。列出现有源码、真实符号和原始证据，给出一份能复用的合成输入。
3. `deps` 填组内编号或增补编号。新增写入文件加 `+`，修改路径加 `=`。测试文件单独写到 `test`。仅新增行为回归时 `writes` 可为空。没有修改命令的自由文本入口。
4. 若与其他卡写同一个文件，必须依赖该文件已有写入链的末端。不能把新工作插进已发布依赖之间。可先补一份独立测试，再安排有前置的接入卡。需要扩大发布范围时，用新卡共同依赖原验收和新工作，明确新的放行条件。

准备好规格后在负责计划的工作目录执行。下面假设首次增补获得 `X0176`，以实际返回为准。

```sh
node "$board" add .tmp/goal-proposal.json
node "$board" check X0176
node "$board" list
node "$board" claim A X0176 0
```

添加时在事务内分配永久编号，拒绝同号覆盖、缺依赖和并行写同文件。相同规格重复提交会回到同一编号。编号不随完成顺序或人数改变。只写新目录中的规格和独立任务书。旧任务的新增后继可在 `list` 或 `show` 查到。新增目录提交前按仓库要求格式化并检查。

```sh
pnpm exec biome format --write docs/super-agent/always-on/08-tasks/extensions/X0176
node "$board" check
pnpm checks
```

## 哪些信息可以共享

- [基础规格](specs/)决定首版卡片。更正尚未开工的规格后，用 `node "$board" schedule` 同步派生文档，再用 Biome 格式化 [08-tasks](../08-tasks/) 和 [十人排期](ten.md)。**正常加人或加卡不需要重新生成首版。** 在办或已验收的工作保留原定义，新增需求另起一张卡。
- SQLite 台账在 Git 公共目录下的 `always-on-plan.sqlite`，由同一仓库的本地工作树共享。每次修改用事务和版本号串行裁决。进程重启后读原文件。备份时使用 SQLite 一致性备份或在无人写入时复制，恢复前先核对历史。
- 新任务写入台账后导出到 [extensions](../08-tasks/extensions/)。文件缺失时用 `node "$board" export X0176` 恢复，内容冲突拒绝覆盖。新副本收到任务文件后用 `node "$board" sync` 幂等导入，**只同步任务定义**。不要把人员、凭据和工作状态提交到公共仓库。
- 多台独立机器各有自己的 Git 目录。团队应在同一受控主机的仓库执行领卡与验收，开发者可从其他机器提交代码供该主机复验。不要把 SQLite 放在网络共享盘或多端各领一遍。这里的代号和 CI 记录由团队核实。服务端身份认证、自动查询远程 CI 和跨主机强一致派工仍需另行接入。

[任务拆解方法](brief.md) · [五进程隔离演练](rehearse.mjs) · [原始结果](rehearsal.json)

## 交接与等待

在本人工作树根运行。省略 handoff 的人员代号可一次查看所有人的队列。先看 check，再看 items、ready 和 depends。待验收的提交由实现者和复核人共同看到，汇总时按卡号去重。

```sh
board=docs/super-agent/always-on/plan/board.mjs
node "$board" handoff A
# token 取自上一次 handoff A。只有没有其他可做的工作时才等待一次。
node "$board" wait A "$token" 300
# 仅由独立审核在 A01 的干净送验提交运行。reviewer 和 rev 取自简报。
node "$board" review-local "$reviewer" A01 "$rev" ".tmp/$reviewer-local.json"
```

等待命令先注册文件监听再读取快照，只有个人队列发生变化才提前返回。超时前重读，changed 为 false 时结束本轮。等待范围 1 到 3600 秒。监听不订阅远端 CI，也不会重启已退出的会话。重启后重新读 handoff。

本地复核保留 review，版本加一。双方看到 pendingCI，开发者可领已解锁的后继或独立卡。缺陷用 reject 退回。真实 CI 通过后，指定复核人读取最新 rev，用 accept 在同一提交重新验证。正式验收按依赖顺序补齐，前置须先 accepted。若已有完整证据可直接 accept。

## 临时开发放行

新版由作者运行 `node "$board" review-brief A A01`，将输出作为[全新审查上下文](agents/README.md#独立复核)的任务输入。命令只生成材料。宿主负责创建隔离上下文，CLI 校验 fresh 声明和提交证据，无法独立认证模型的上下文。开发阶段以 review-local 放行，保留 CI 欠项，禁止据此合并、部署或开启功能。

领取前把 handoff.ready 中 prerequisites 的提交纳入独立开发分支，再 claim。领取时台账在事务中核对前置提交。若上游退回或换提交，暂停相关下游。已送验的卡由复核人退回，已领取的卡先保留改动，再由指定复核人 release，基于修复后的前置重新领取、移植改动并重验。不得覆盖原工作。若要恢复严格模式，将 ledger.mjs 中 developmentHead 的本地放行分支移除，更新对应测试并统一工作树版本。

升级兼容旧记录。没有 inputs 的旧版独立本地复核，若有 localRun 且复验与送验提交一致，可继续开发。该记录不证明使用过全新上下文。所有新版 review-local 写入必须声明独立新上下文。

## 来源变化的重新核定

只对 [integrated-source.mjs](integrated-source.mjs) 中明确登记的历史来源开放：卡片当前版本是通过独立本地复核、尚待正式 CI 的完整版本，登记的原始来源文件在集成分支上已被后续提交改动，并且完整祖先集合中每个带历史来源的前置都已对当前 tip 重新校验通过。没有登记来源、切片预做、已验收、前置或输入失效、规格已变、前置来源失效或尚未核定均不开放。未重新核定的记录保持原行为，来源文件变化时归集继续失败。

```sh
# 只读：列出原来源差量、已变化来源路径、比对基线到当前集成提交的差异、写权、测试、pgOwner 与新复核身份
node "$board" source-brief B31 16
# 在新上下文、干净且停在简报 head 的独立检出里只读复核后登记
node "$board" review-source review-B31-source-r17 B31 16 .tmp/review-source.json
```

- 前置门禁：`source-brief`、`review-source`（含直接调用）、事务写入前与后续正式 `accept` 共用 `integrate` 的单卡来源校验（`sourceConflict`），逐个核对带历史来源前置的原始有效规格、输入绑定、真实提交可达、登记来源与当前 tip；任一失效即拒绝并列出卡号，只检查不归集、不清理其他卡。集成分支的占用判定同样复用 `integrate`。
- 简报包含 `head`（未检出的 `always-on/integration` 精确 SHA）、`expected`（比对基线：首次为旧审核头，再次核定时为最近一次核定提交）、`base`（旧审核头）、`originalHead`（原送验头）、`source`（登记来源范围）、`changed`（相对基线已变化的受保护来源文件）、`range.commits`、`original`、`files`（写权）、`test`、`command`、`companionSuites`、`pgOwner` 和唯一的新身份 `reviewer`。`original` 只保留客观事实：原独立复核的 `rev`、`actor`（原生身份 `review-卡号-r<送审版本>`）、`base`、`head` 与原测试回执的命令、用例数、文件与输出摘要；旧结论和自评（`observed` 等）不进入新复核。`source-brief` 以只读方式打开台账，不运行测试也不写事件。
- 复核者在不检出集成分支的独立检出中切到简报的精确 `head`，保持工作树干净，按 `original` 与原来源差量核对变化，独立设计正反例和真实故障对照，并复跑指定测试及全部配套套件。凭据 JSON 只能包含 `context`（必须为 `fresh`）、`head`、`changed`、`observed`、`normal`、`fault`、`control` 以及本卡需要的 `surface`；不得提交 `run`、`ci` 或来源字段。
- `review-source` 先核对原始 fresh 审核：历史 `review-local` 事件的身份与版本、`local` 和 `localRun` 与当前记录一致，`local`、`localRun` 与送验 `run` 都是各自固定提交上的回执（旧记录允许没有 `execution`）。随后调用原生 `verify`/`validateRun`（新运行必须带 `execution`）并复用 `verifyRevision`，要求复跑的卡内文件、主套件和全部伴随、回归摘要与核定提交的固定 Git 对象完全一致；`git status` 看不出的改动（如 `assume-unchanged`）同样拒绝。事务写入前再次核对规格、HEAD、来源范围、前置与集成分支 tip；任一变化或竞争均拒绝。
- 核定只追加一条 `review-source` 原生事件，保留原 `owner`、`reviewer`、`proof`、`local`、`run`、`localRun`、`inputs`、`claimBranch` 与原开发头，不签收 CI，不改变后继依赖的输入。`sourceReview` 保存核定提交、`expected`、已变化的来源路径、来源文件摘要、复核结论、新运行和 `previous`（上一次核定的版本、提交与原复核身份）。已核定的同一提交，或相对最近一次核定没有变化的提交，都按重放拒绝；再漂移（包括恢复为原始内容）以最近一次核定提交为基线重新开放，不会无解。写入成功后立即单卡核对归集结果，不归集其他卡。
- 归集与后续 `accept` 仍校验原始来源链、最新有效核定、原始回执和全部受保护文件；只有核定提交在目标历史内且当前来源文件与核定版本摘要一致时解除该来源差异。再漂移继续阻断，须重新执行 `source-brief` 与 `review-source`。`B31` 的补充提交规则保持不变。
- 正式验收必须在重新核定的精确 HEAD 上用原生 `verify`/`validateRun`/`verifyRevision` 重跑，并核对前置、文件与实际 CI 提交；旧提交的 CI 或运行、缺失或不符的 `execution`、文件摘要、来源、前置一律拒绝。签收后原交付身份不变：`proof.head`、原 `run`、`localRun`、原来源、`inputs` 与开发头仍是原送验提交，后继输入和规划交接继续一致；核定 SHA、真实 CI 提交与记录以及本次验收重跑保存在独立的 `sourceReview.acceptance`（`rev`、`actor`、`ci`、`run`）。
- 竞争失败、测试失败或检出被改动时事件不会写入。重新检出干净的精确 `head` 后重跑即可；漂移后重新读简报，不要手改台账或事件。历史回执不需要迁移。

## 实时任务看板

从仓库根目录运行：

```sh
node docs/super-agent/always-on/plan/live-board.mjs
```

打开命令输出的本机地址。看板只读共享台账，在领卡、送验、阻塞或审核登记后推送更新。先看影响后续的任务，点击后查看只差该卡的后继、预做范围和完整前置。成员一栏可展开已通过预做、等待集成的任务。已送审只代表台账已收到提交，审核是否在跑需核对宿主会话。

需要离线分享时，使用 `node docs/super-agent/always-on/plan/live-board.mjs --snapshot > board-snapshot.html` 导出当前快照。

### 本地归集与清理

在主工作区创建一次 `git branch always-on/integration main`，保持集成分支未检出。所有成员使用主工作区的 `board.mjs`。完整卡通过独立审核或正式验收后，台账先保存，再检查前置并仅归集本卡差异，保留分支与工作树。预做不触发归集。查看返回的 `integration.conflicts`，有冲突时保留原提交，其他独立卡继续。用 `node docs/super-agent/always-on/plan/board.mjs integrate 卡号` 预览单卡，追加 `--apply` 仅重试该卡。归集不代表 CI 通过。

运行 `node docs/super-agent/always-on/plan/board.mjs integrate` 预览，追加 `--apply` 补跑。仅删除指向已归集过审提交且未检出的同名任务分支。主工作树保留，切走旧分支后下轮回收。相邻 rakazo-worktrees 目录下按卡号命名的独立审核工作树，过审一小时后检查干净状态、锁和忽略文件，先将 .tmp 留存于 Git 公共目录的 always-on-review-archive，再无强制参数移除。其他临时目录留给作者核实。
