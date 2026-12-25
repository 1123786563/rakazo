# 十个 Code Agent 的持续协作

把下表中每个代号的提示词交给一个独立的开发会话。已有 A 至 E 继续原任务。按 `team` 的 `invite` 增加人手，也可以一次加入全部五人。每人使用同一仓库下自己的 Git 工作树、分支和台账代号。每次审核另开一个空白上下文，审核人不占十个开发名额。

| 提示词    | 可领取组 | 检查重点                         |
| --------- | -------- | -------------------------------- |
| [A](A.md) | A        | 私有存储、命令收据、目标生命周期 |
| [B](B.md) | B        | 事件来源、时钟、发送回执         |
| [C](C.md) | C        | 执行器、批次、崩溃恢复           |
| [D](D.md) | D        | 授权、工具、记忆、费用           |
| [E](E.md) | E        | 共享接口和三端交互               |
| [F](F.md) | C、E     | 运行时接入、多端恢复             |
| [G](G.md) | A、C     | 持久化、租约、审批续跑           |
| [H](H.md) | D、E     | 预算、设备、跨端协议             |
| [I](I.md) | B、D     | 来源、工具权限、交付             |
| [J](J.md) | A、B     | 事务、时钟、收发一致性           |

[十人排期](../ten.md)列出所有基础卡及交接顺序。实际以共享台账为准。授权限于本地开发、指定文件的本地提交和台账操作。推送、PR、合并、部署、真实外发及付费调用须另获授权。

## 开工与恢复

1. 先读仓库 [AGENTS.md](../../../../../AGENTS.md)、[编排说明](../README.md)和[验收规则](../acceptance.md)。存在 `.spannercg/` 时先用 SpannerCG 定位源码。UI 工作先用 ui-design 技能。
2. 每人检查 `git rev-parse --path-format=absolute --git-common-dir` 相同，`git rev-parse --show-toplevel` 各自独立。主工作区及审核目录放在重启可保留的位置。独立克隆不能共用台账。禁止修改他人的目录、分支、台账文件或规格。没有独立目录时先只读检查并报告。
3. 在自己的工作树根执行角色文件的启动命令。`RAKAZO_BOARD_WORKTREE=1` 让主工作区的新版 CLI 在当前工作树检查代码。每次打开新 shell 重新定义 `me`、`plan`、`run_board`。不要复制旧排期或另建台账。凭据存本人忽略的 `.tmp/`，仅用合成数据。
4. 首次进入 F 至 J 时执行一次 `run_board join "$me"`。相同组别重复加入无副作用。已有同名不同组别时保留原登记并报告。角色提示词的示例任务不构成领取。未登记或离线的协作者均不持有推荐卡。

## 送验即异步派审

由每位开发者为自己的每个送验版本单独启动空白上下文审核 Agent。旧版交叉复核表仅用于已经派出的审核、解除阻塞和后续正式验收。以下规则优先于旧版角色提示词及本地旧副本。

在自己的工作树根使用主工作区的新版工具。以下演示普通卡，数据库卡按[共享 PostgreSQL](#共享-postgresql)运行送验和复验。

```sh
shared=$(git rev-parse --path-format=absolute --git-common-dir)
board="$(dirname "$shared")/docs/super-agent/always-on/plan/board.mjs"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$board" "$@"; }
run_board handoff "$me"
# 送验凭据必须有完整 head。提交后立即生成独立简报。
run_board submit "$me" "$id" "$rev" ".tmp/$me-$id-submit.json"
run_board review-brief "$me" "$id"
```

1. handoff 的 dispatch-review 表示本人负责派审。按卡号、rev 和 head 核对已有派审记录。首次委派前调用 T3 orchestrator_capabilities。用 delegate_task 的 role=review、mode=async，每版独立 clientRequestId，保存 taskId。只传简报、项目规则、审核命令及送验提交的隔离目录。禁止继承开发讨论、作者自评和上次审查。审核使用独立干净工作树，先核实 HEAD。不能在开发者活动目录切换提交。审核遇到环境失败时先读 history 和原任务状态。只有确认原任务已结束且尚未写入结论，才为同一版创建新的尝试编号。
2. 派出后立即执行 run_board next，领取没有依赖冲突的就绪卡。不得等待审核才继续其他开发，不占用其他开发者。若任务已派出，等待宿主回传，禁止重复派发。独立审核失败或被退回重做后使用新上下文。没有其他就绪卡才被动等待。
3. 审核 Agent 按简报重跑正反例，使用简报中的 reviewer 独立身份执行 run_board review-local 或 reject。证据必须含 context 为 fresh、base、head、observed 和适用的 surface。缺环境时报告阻塞。开发者禁止冒用审核身份。正式 CI 另补。旧版本已派审核沿用原责任人收尾。

## 每一轮如何选择工作

角色文件已定义 `me`、`plan` 和 `run_board`。以下命令从本人工作树根运行。每次新开 shell 重新定义变量。`id` 填当前卡号，`rev` 始终从最新记录取得，首次无记录时为 0。

```sh
run_board handoff "$me"
run_board next "$me"
run_board list
run_board history "$id"
run_board show "$id"
run_board check "$id"
```

1. **兼容旧版 `check` 数组。** 列出的卡由你复核。即使自己的卡在 `review` 也要处理。先把当前改动安全保留在自己的分支，复验时使用被验收者提交的干净副本。不要在有未保存改动的工作目录切换提交。
2. 本人已有 `claimed` 时从实际代码和最新记录续做，禁止重复领取。本人卡在 `review` 时先做独立复核，查看是否被退回。独立复验通过但缺 CI 时按[交接流程](../README.md#交接与等待)执行 `review-local`。查看 `pendingCI`，继续复核或领取就绪的后继或独立卡。
3. 空闲时先从 `ready` 选择一张。先处理本人退回，再采用 `suggested`。同一快照每卡只推荐一人。建议为空而 `ready` 仍有卡时，另一位可能正准备领取，先读实时状态。先检查 handoff 的 prerequisites，核对前置独立复核或正式验收记录及其提交已包含在本轮开发基线，再在干净的独立任务分支上运行下方领取命令。排期只给建议，不按编号猜下一张。领取冲突就重读 `next`，不得抢卡。
4. `continuation` 有值时，可接续自己已通过的前置卡。原组满员且本卡没有新增写入范围时才有此项。读本卡的完整任务书、另外的前置与合入顺序。按最新版本领取，原有独立审核要求保持不变。
5. 没有普通推荐时，检查 `run_board handoff "$me"` 的 `parallel.suggested` 和 `parallel.ready`。仅按[独立预做](../README.md#独立预做)列出的输入和范围执行 `run_board prepare "$me" "$id" "$rev"`。将该项 `files` 与 `scope` 原样交给切片执行者，勿分发整卡文件范围。每次送验仍须本人异步派审。`await-integration` 时保留预做提交，继续下一卡。遇到 `preparedHead` 时用完整前置建立新基线，正常领取后移植本卡文件，再联调与独立审核。

6. 核对 `waiting` 中的卡。如果阻塞条件已解除，由本人 `resume` 后按新版本重新领取。没有就绪卡时，依据 `requires` 找出缺的依赖及其持有者。不能擅自宣布前置完成。

服务中断后先读 `history` 和 `handoff`，对照本地分支、提交与宿主实际任务。审核还在运行就继续其他工作。若审核已结束且同一版本仍没有结论，用原提交、干净检出和全新上下文重派一次，重新读取审核简报。遇到 `refresh-plan` 先用主工作区最新脚本核对范围。禁止重复送验、覆盖别人的检出或把中断当作通过。

```sh
run_board claim "$me" "$id" "$rev"
run_board history "$id"
```

## 卡内并行执行

领取后再读共享台账的 `handoff`。负责人在 `implement` 项看到 `swarm` 时，对能独立交付的部分使用 `$swarm`。待领、等待审核或等待集成时不派开发子任务。卡间预做仍须通过 `prepare`，`swarm.scope` 限定预做内容，`files` 只给出文件上限。

1. 先列 Frame、Fan out、Aggregate、Report 四步。固定卡号、rev、base、inputs 和完成条件。默认分两路轻量工作，例如接口已定时一路实现、一路独立写边界测试。接口未定可同时查调用点和整理故障样例。同一文件的改动或必须消费上一步产物的工作串行完成。
2. 同批启动独立子任务，每路写明目标、允许文件、独占输出路径、验证命令。验证提交须指定完整 SHA，测量须附样本单位、数量和顺序。子任务不再派人、不领卡、不写台账、不触发审核。共享工作树内每个文件仅一人写，独立试验用各自的临时路径。重型检查错峰，数据库命令各用下文的共享容器包装器。
3. 负责人收齐各路结果，用表格记录 PASS、ISSUES、BLOCKED 和证据。漏报指定 SHA 或测量方法的结果丢弃并重派一次。缺失仍记缺口，由负责人补做并实测后再送验。集成前复查归属与版本，过时结果重新验证。只有负责人集成、执行本卡检查并送验。
4. 送验后另开空白上下文独立审核。不得复用开发子任务或把开发结论当作复核凭据。按下文继续领卡。

## 实现与送验

- 先读完整十三节。报告本轮编号、目标、只允许修改的文件、最重要的失败条件、预定复核人。之后立即工作，普通工程选择由你验证，不等逐项确认。
- 先用第 6、7、10 节写可失败的行为断言。做一次独立故障对照，保存失败原因，恢复后重跑。复用已有实现。只改第 4 节文件，连带变化超出范围时先明确最小阻塞。测试只覆盖原有测试无法发现的行为。
- 默认无外部网络、真实数据或付费请求。遵循服务端授权、同事务备份、提交后当前进程立即执行、幂等交付和客户端无轮询。产品偏好查[待决定清单](../../decisions.md)，保留未获准的能力关闭。模型提示及工具说明按仓库要求单独评测。
- 按卡片先运行第 10 节命令。所有数据库命令按下方[单容器步骤](#共享-postgresql)包装。执行下列检查。Web 和 Electron E2E 留给 CI。记录命令、用例数、失败和跳过项。预检、模拟记录、旧测试通过都不能替代本卡正反例。

```sh
run_board check-changes "$id"
run_board verify "$id"
pnpm checks
pnpm lint
pnpm check
git diff --check
git status --short
```

预做期间优先执行本卡范围检查、指定测试、故障对照、相关包类型检查和变更文件的 lint。宿主资源紧张时，错开全仓命令，已在同一提交跑完的检查保留结果。未跑的全仓项在送验凭据中明确列出，完整集成后补跑。每版仍须本人派一个独立审核，禁止用预做结论代替完整验收。

通过数和失败数相同时也要比较具体报错。单卡 `check-changes` 会检查范围、仓库的 `max-file-lines` 规则和本卡新增未引用导出，送验时自动再查。修改已有大文件时先检查行数，若需要单独文件且超出范围，保留对照并报告具体路径，禁止放宽基线。预做及其完整集成时还会调用工作树的 `pnpm exec biome check` 检查卡内全部新增文件，包含仅有测试的卡。数据库卡的 `verify` 与 `submit` 用下方 `run_pg` 命令。

检查本卡文件后，仅将本卡变更提交到自己的本地任务分支。记录 `git rev-parse HEAD`。提交前后工作内容必须一致。按[验收手册](../acceptance.md)准备 `.tmp/<本人>-<卡号>-submit.json`。在规定的 `minutes`、`normal`、`fault`、`control` 外，附上 `head` 的完整 40 位提交号、`base` 和 `suite` 测试文件。这样复核人能通过共享台账找到提交。不要写凭据、私人路径或外部地址。

```sh
run_board submit "$me" "$id" "$rev" ".tmp/$me-$id-submit.json"
run_board history "$id"
run_board handoff "$me"
run_board next "$me"
```

读回 `review` 及新版本，立刻处理自己的复核队列。不得把 `submit` 当成 `accepted`。缺少证据时补证。被退回后先复现理由，保留最初基线，重新领取同一卡再改。理由不成立时给出反例并请求复核，不为过关删断言或降低标准。

## 独立复核

执行上方“送验即异步派审”。旧版 check 任务由已派出的审查完成后按原身份登记，禁止重复派审。

## 什么时候继续，什么时候交接

每次领取、送验、退回、通过或出现新阻塞，都在本会话输出一条短记录。以台账为跨会话事实来源，聊天消息用于告知变化。没有共享聊天工具时不假设对方能读到本会话，不向外部发送消息。

```text
[本人 → 接手者] 卡号 / rev / 当前状态 / base 与 head
验证结果及故障对照 / 缺少的证据 / 下一步由谁做
可优化项及复现方法 / 五段实际耗时 / 返工原因
```

- 一张卡以 120 分钟为估算上限。预计超时，先记录能独立验收的部分和剩余风险。无法继续时用 `block` 写明具体原因与解除条件。保留原卡内容，增补建议交给协调人。不得把未完成的卡标为通过。
- 只要有合法可推进的实现、退回复现、复核或解阻工作，就继续下一轮。不要在完成第一张后请求用户回复“继续”。新人和新卡都从实时列表读取，不重新分配已领任务。
- 仅剩外部依赖时，保留状态并说明下一次唤醒条件。若能保持命令运行，可用最近一次本人交接的 token 执行一次 `run_board wait "$me" "$token" 300`。超时没有变化就结束本轮。若宿主支持被动消息等待，收到交接后重新读台账。无法被动唤醒时结束本轮，下一次收到“继续”先恢复队列。不要建立自动化、定时轮询或空转模型循环。
- 当本人没有在办、待复核、可领取和可解阻工作时，汇总已通过、待验、阻塞、实际耗时及优化建议。把任务号和可复现证据留给后续优化者，区分代码缺陷、流程摩擦和待产品决定的边界。

## 共享 PostgreSQL

开发者和独立审核共用一个 Docker 容器 `rakazo-always-on-pg`，只绑定 `127.0.0.1:5541`。不要自行启动 PostgreSQL、Testcontainers 或 Compose。数据库卡第 10 节的命令必须在以下包装器内执行。缺少有效的临时库时台账拒绝复验。

从自己的工作树根运行。开发时 `pg_owner` 取本人代号。审核时取 `review-brief.pgOwner`，登记结论用简报里的 `reviewer`。每次调用 `run` 都有新的独立库，即使同一人同时开发和复验也不会共用测试数据。

```sh
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
pg_owner="$me"
run_pg() { RAKAZO_BOARD_WORKTREE=1 node "$plan/agents/pg.mjs" "$pg_owner" run "$@"; }
node "$plan/agents/pg.mjs" "$pg_owner" status
run_pg pnpm test:integration --spec="$spec"
run_pg node "$plan/board.mjs" verify "$id"
run_pg node "$plan/board.mjs" submit "$me" "$id" "$rev" ".tmp/$me-$id-submit.json"
# 仅独立审核人在自己的干净审核工作树执行下行。先按简报重设 pg_owner、reviewer、id、rev。
run_pg node "$plan/board.mjs" review-local "$reviewer" "$id" "$rev" ".tmp/$reviewer-local.json"
```

新增人员也使用自己的完整代号。例如在台账登记 `join dev-next A,B` 后，使用 `pg.mjs dev-next run`。代号区分大小写。临时库名称统一为 41 个 ASCII 字节，给测试框架的副本后缀留 22 字节。A 至 J 沿用原前缀，其他代号转成固定长度的摘要。复核人按简报使用领取人的代号，不能用审核身份代替。

测试包装器通过 PGOPTIONS 将单次锁等待限制为 45 秒、事务内空闲限制为 90 秒。耗时查询和整个测试没有 90 秒总时限。遇到 `55P03` 或 `25P03` 时，先查探针是否一边持锁一边等待另一连接，确保异常路径回滚和断开，再独立复跑。不要终止其他任务的连接。可在独立临时库[复现实验](../experiments.md#共享模型与私有迁移分开验证)。

包装器同时设置 `CI_POSTGRES_URL` 和 `RAKAZO_BOARD_POSTGRES_URL`。进程正常退出或返回失败时，只清理本次随机库和测试框架派生的副本。机器断电、强杀、未释放的连接可能留下临时库。先查所属任务、连接和日志，不批量删库，不重置他人数据。不要删除容器或卷。

`env` 只给需要持久化的手工排错返回本人常驻库的 `DATABASE_URL`。常驻库不可用于台账复验。`reset` 会删除本人常驻库，仅在确认数据可丢弃且连接已退出时使用。库隔离用于可信开发者的合成测试，使用同一 PostgreSQL 管理账号，不提供租户安全隔离。
