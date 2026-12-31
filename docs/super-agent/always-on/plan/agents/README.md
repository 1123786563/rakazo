# Always-on 原生协作与交接

[仓库编排规则](../../../../engineering/README.md)统一安排工作。Codex 主控统一管理 20 个 Claude 席位，审核、实现和测试共用名额。下表是原生身份和已有交接范围，不能据此自行新建会话。

| 提示词    | 优先组别 | 检查重点                         |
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

## 统一委派

按[团队设置](../../../../engineering/team.json)核实提供方及模型是否可用。由 Codex 主控用 T3 记录领取人、席位、任务版本和委派回执。Claude 仅执行本次分配，不再委派。已有派工先核实原线程和未提交成果，原审核记录保持有效。

## 送验即异步派审

实现者交回版本和简报，主控另分配空白上下文的独立复核。旧版交叉复核表仅用于已派出的审核、解除阻塞和后续正式验收。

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

1. `handoff` 的 `dispatch-review` 表示需提交给主控派审。按卡号、rev 和 head 核对已有派审记录。主控按[统一委派](#统一委派)使用 `role=review`、`mode=async`，每版独立 clientRequestId，保存 taskId。只传简报、项目规则、审核命令及送验提交的隔离目录。禁止继承开发讨论、作者自评和上次审查。审核使用独立干净工作树，先核实 HEAD。不能在开发者活动目录切换提交。审核遇到环境失败时先读 history 和原任务状态。只有确认原任务已结束且尚未写入结论，才为同一版创建新的尝试编号。
2. 主控确认有空位并分配下一项后运行 `run_board take "$me" --wait`，自动领下一张。不得等待审核才继续其他开发，不占用其他开发者。若任务已派出，等待宿主回传，禁止重复派发。独立审核失败或被退回重做后使用新上下文。没有其他就绪卡才被动等待。
3. 审核 Agent 按简报重跑正反例，使用简报中的 reviewer 独立身份执行 run_board review-local 或 reject。证据必须含 context 为 fresh、base、head、observed 和适用的 surface。缺环境时报告阻塞。开发者禁止冒用审核身份。正式 CI 另补。旧版本已派审核沿用原责任人收尾。

## 每一轮如何选择工作

恢复时先读 `run_board handoff "$me"`，检查当前分支、未提交改动、主控登记的审核及后台命令。已有 `take` 在等就沿用。本人已领卡时原地续做。旧记录的 `check` 仍由指定人员完成。遇到已解除的阻塞，先核实依据再由本人执行 `resume`。

空闲时从本人独立工作树运行一次下列命令。宿主支持后台命令时，用可以在结束后唤醒原会话的方式运行。若审核同时完成，先核对实际任务状态再决定是否继续。

```sh
run_board take "$me" --wait
```

- 收到 `implement` 时已经取得该卡。先读 `history`、`show` 和 `check`，核对 `rev`、`branch`、`base`、`start` 和 `swarm.inputs`。分支与任务不符时保留现场。新卡可能跨组，旧分工表只影响推荐顺序。
- `preparing` 只允许 `swarm.files` 里的文件，按 `swarm.scope` 验证。经独立审核封存后不占开发名额。待整卡前置通过，任一空闲开发者可领取集成。若有 `preparedHead`，核对 `preparedBy` 和移植结果，补齐完整任务书要求，再测试、送验和独立派审。
- 遇到 `review` 处理旧版复核。`resolve` 和 `skipped` 说明候选的代码冲突或缺少提交，按[异常恢复](../README.md#自动领卡)记录并报告。禁止清理他人的检出、改写分支或把中断当作通过。
- 每次送验成功将简报交给主控，按分配继续执行。收到 `development-complete` 才结束开发循环，待补 CI 的卡保留原状态。

服务重启或命令超时后，对照 `team.flow.standby` 和实际运行记录。本人确实空闲且原命令已结束时，从同一工作树重新执行一次。审核已结束且同一版本仍没有结论时，使用原提交和全新上下文单独重派。遇到 `refresh-plan` 先核对主工作区脚本和预做范围。

## 卡内并行执行

一次原生领取对应一个执行者。需要拆分时，交给主控核对基线、写入范围、隔离工作树和独立验收。可并行的只读调查由主控分配空席。前置未满足时，原生预做仍由 `take` 严格限制范围。主控核对各路证据后，由原持有人完成正式送验。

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

预做期间优先执行本卡范围检查、指定测试、故障对照、相关包类型检查和变更文件的 lint。宿主资源紧张时，错开全仓命令，已在同一提交跑完的检查保留结果。未跑的全仓项在送验凭据中明确列出，完整集成后补跑。每版仍须由主控安排独立审核，禁止用预做结论代替完整验收。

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
- 仅剩外部依赖时保留一个被动等待命令。宿主退出时保存卡号、版本和分支，恢复会话再接续。禁止用轮询或空转模型维持在线。
- 当本人没有在办、待复核、可领取和可解阻工作时，汇总已通过、待验、阻塞、实际耗时及优化建议。把任务号和可复现证据留给后续优化者，区分代码缺陷、流程摩擦和待产品决定的边界。

## 共享 PostgreSQL

在进入数据库包装器前准备好代码和依赖，优先复用本人已有且内容吻合的隔离工作树。对于没有安装依赖的全新检出，可以从主工作区执行 `node docs/super-agent/always-on/plan/agents/deps.mjs "$target"`。工具检查锁文件、工作区配置和各包依赖后，仅链接已安装的第三方包。各检出的工作区代码、相对链接、测试缓存与生成目录保持独立。切换 Prisma 模型后，在目标检出执行 `pnpm --filter @rakazo/db generate` 再查类型。

链接的第三方包按只读方式使用，不在此检出执行安装、更新或修改第三方代码的任务。需要修改所安装的依赖时，在同一 APFS 卷用 `cp -cRP` 准备独立依赖副本。大型复制、安装和清理错峰执行。多个故障对照复用本轮已迁移的临时库模板，每个测试仍按原规则隔离。

开发者和独立审核共用一个 Docker 容器 `rakazo-always-on-pg`，只绑定 `127.0.0.1:5541`。不要自行启动 PostgreSQL、Testcontainers 或 Compose。数据库卡第 10 节的命令必须在以下包装器内执行。缺少有效的临时库时台账拒绝复验。

从自己的工作树根运行。开发时 `pg_owner` 取本人代号。审核时取 `review-brief.pgOwner`，登记结论用简报里的 `reviewer`。每次调用 `run` 都有新的独立库，即使同一人同时开发和复验也不会共用测试数据。

共享容器默认同时执行 15 项 `run`，从建库到清理结束各占一个名额。其余命令在 PostgreSQL 排队。任一名额释放时通知队首，持有者异常断开而没有发出通知时，队首每 10 秒复查一次。不要反复重启。需要命令超时时，把超时放在 `run` 后面，避免把等待计入测试时长。包装器降低本地进程优先级，默认将 `VITEST_MAX_WORKERS`、`GOMAXPROCS` 和 `RAYON_NUM_THREADS` 设为 2，保留已指定的值。单个用例仍可使用多个并发连接。

默认 15 槽时，长批量故障对照先竞取 3 个批量许可之一，然后进入原有的 15 槽队列。第 4 批在独立队列等待。普通验证直接进入 15 槽队列。识别故障脚本时，包装器检查实际执行文件名，或常用解释器直接执行的脚本文件名，匹配由点、下划线或连字符分隔的 `fault`、`faults`、`mutant`、`mutants`、`mutation`、`mutations` 和 `sweep`。自编的多轮测试或经命令包装器启动的故障对照一律显式设置 `RAKAZO_BOARD_PG_BULK=1`。计时字段 `bulk` 标记批量调度，`bulkQueueMs` 和 `queueMs` 分别记录批量许可和全局名额的等待时间。

同一台 PostgreSQL 的执行槽数和可用数据库连接数分别计算。接管、停机、定时恢复、审批中断和回滚联测会同时保留多个连接池。默认 15 槽下，直接运行这些套件的 `pnpm test:integration` 或 `pnpm run test:integration`、未指定筛选条件的全量联测，以及 C33、C34、C35、E33、E35、X0198 的看板验证共用现有的 3 个批量许可。其他验证仍可进入全局队列。脚本嵌套多次启动这类联测时，在最外层 `pg.mjs` 前设置 `RAKAZO_BOARD_PG_BULK=1`。

可在共享容器已运行时执行 `node "$plan/agents/check-pg.mjs" --bulk-capacity` 验证两级排队和中断释放。探针只访问管理库，使用一组随机命名的锁，不创建测试库。

如需调整并发，各工作树统一设置 `RAKAZO_BOARD_PG_JOBS`。自定上限与默认 15 槽不同时，只执行原有的全局名额限制，显式设置 `RAKAZO_BOARD_PG_BULK=1` 也不会申请批量许可。降低上限前先让已有作业结束。`0` 关闭名额限制，供[多连接隔离实验](check-pg.mjs)同时到达屏障使用。

### 历史迁移模板

协调人从存放包装器的工作树根运行。每个控制器只管理自己 `.tmp` 下的一份记录。持续委托用 `ao`，计费用 `billing`。两份模板分别固定到 493 和 520 条历史迁移，之后的迁移仍由每轮测试执行。

```sh
plan="$PWD/docs/super-agent/always-on/plan"
line=ao
RAKAZO_BOARD_PG_FRESH=1 node "$plan/agents/pg.mjs" PlanTemplate run node "$plan/agents/pg-prefix.mjs" refresh "$line"
```

第一次使用和过期后重建都用 `refresh`。它只接受空库，核对迁移目录和执行记录，检查业务表为空后封存新模板。有效期为 12 小时，到期前拒绝覆盖。记录损坏或控制器身份不符时先排查，勿手动改时间或库名。结束时从原工作树运行 `node "$plan/agents/pg.mjs" PlanTemplate run node "$plan/agents/pg-prefix.mjs" clear`。旧工作区没有委托迁移时仍可用 `prepare` 建立整段模板。

直接运行 `pnpm test:integration`、`pnpm run test:integration` 和本计划的看板验证时，包装器先核对当前检出的历史。记录缺失、过期、历史变化或存在新增延迟迁移时使用空库。每次运行都保留独立临时库，清理完成后归还名额。检查 `.tmp/always-on-pg-timing.jsonl` 的 `template` 和 `cleanupResult` 可确认实际命中与清理情况。

- 用空库验证全新安装时设置 `RAKAZO_BOARD_PG_FRESH=1`。
- 故障对照脚本仅在同一检出先运行完整迁移时可显式设置 `RAKAZO_BOARD_PG_PREFIX=1`。脚本会改历史文件、切换目录或替换迁移来源时保留默认行为。
- 本地反复执行同一工作树的集成测试时，可在测试命令加 `--generate-cache`。生成输入和本地客户端文件全部匹配才复用，迁移照常执行。CI 和端到端测试禁止此选项。

### 运行单卡验证

```sh
shared=$(git rev-parse --path-format=absolute --git-common-dir)
plan="$(dirname "$shared")/docs/super-agent/always-on/plan"
pg_owner="$me"
run_pg() { RAKAZO_BOARD_WORKTREE=1 node "$plan/agents/pg.mjs" "$pg_owner" run "$@"; }
node "$plan/agents/pg.mjs" "$pg_owner" status
run_pg pnpm test:integration --spec="$spec"
RAKAZO_BOARD_PG_BULK=1 run_pg bash "$fault_script"
run_pg node "$plan/board.mjs" verify "$id"
run_pg node "$plan/board.mjs" submit "$me" "$id" "$rev" ".tmp/$me-$id-submit.json"
# 仅独立审核人在自己的干净审核工作树执行下行。先按简报重设 pg_owner、reviewer、id、rev。
run_pg node "$plan/board.mjs" review-local "$reviewer" "$id" "$rev" ".tmp/$reviewer-local.json"
```

新增人员也使用自己的完整代号。例如在台账登记 `join dev-next A,B` 后，使用 `pg.mjs dev-next run`。代号区分大小写。临时库名称统一为 41 个 ASCII 字节，给测试框架的副本后缀留 22 字节。A 至 J 沿用原前缀，其他代号转成固定长度的摘要。复核人按简报使用领取人的代号，不能用审核身份代替。

测试包装器通过 PGOPTIONS 将单次锁等待限制为 45 秒、事务内空闲限制为 90 秒。耗时查询和整个测试没有 90 秒总时限。遇到 `55P03` 或 `25P03` 时，先查探针是否一边持锁一边等待另一连接，确保异常路径回滚和断开，再独立复跑。不要终止其他任务的连接。可在独立临时库[复现实验](../experiments.md#共享模型与私有迁移分开验证)。

包装器同时设置 `CI_POSTGRES_URL` 和 `RAKAZO_BOARD_POSTGRES_URL`。进程正常退出或返回失败时，只清理本次随机库和测试框架派生的副本。机器断电、强杀、未释放的连接可能留下临时库。先查所属任务、连接和日志，不批量删库，不重置他人数据。不要删除容器或卷。

`env` 只给需要持久化的手工排错返回本人常驻库的 `DATABASE_URL`。常驻库不可用于台账复验。`reset` 会删除本人常驻库，仅在确认数据可丢弃且连接已退出时使用。库隔离用于可信开发者的合成测试，使用同一 PostgreSQL 管理账号，不提供租户安全隔离。
