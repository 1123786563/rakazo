# 五个 Code Agent 的协作提示词

把 [A](A.md)、[B](B.md)、[C](C.md)、[D](D.md)、[E](E.md) 分别交给五个会话。每个会话保持一个身份。五个独立工作目录共用同一 Git 公共目录和一份台账。每张卡只允许一个实现者，另一人独立复核。授权范围限于本地开发、指定文件的本地提交和台账操作。推送、PR、合并、部署、真实外发及付费调用沿用用户另外明确给出的授权。

| 代号      | 第一张任务                                          | 交给谁验收 | 谁交给我验收 |
| --------- | --------------------------------------------------- | ---------- | ------------ |
| [A](A.md) | [A01 创建意图](../../08-tasks/backend/TASK-0001.md) | C          | D            |
| [B](B.md) | [B01 事件身份](../../08-tasks/sync/TASK-0002.md)    | D          | E            |
| [C](C.md) | [C01 后台触发](../../08-tasks/backend/TASK-0003.md) | E          | A            |
| [D](D.md) | [D01 动作权限](../../08-tasks/backend/TASK-0004.md) | A          | B            |
| [E](E.md) | [E01 快照选择](../../08-tasks/sync/TASK-0005.md)    | B          | C            |

以下内容是每个角色都要执行的指令。每轮读实时台账。表格只说明初始分工，新增人员可能承担后续复核。

## 送验即异步派审

由每位开发者为自己的每个送验版本单独启动空白上下文审核 Agent。旧版交叉复核表仅用于已经派出的审核、解除阻塞和后续正式验收。以下规则优先于旧版角色提示词及本地旧副本。

在自己的工作树根使用主工作区的新版工具。环境变量只对该命令生效。工具会校验同一 Git 公共目录，实际测试和 Git 检查在当前工作树执行。

```sh
shared=$(git rev-parse --path-format=absolute --git-common-dir)
board="$(dirname "$shared")/docs/super-agent/always-on/plan/board.mjs"
run_board() { RAKAZO_BOARD_WORKTREE=1 node "$board" "$@"; }
run_board handoff "$me"
# 送验凭据必须有完整 head。提交后立即生成独立简报。
run_board submit "$me" "$id" "$rev" ".tmp/$me-$id-submit.json"
run_board review-brief "$me" "$id"
```

1. handoff 的 dispatch-review 表示本人负责派审。按卡号、rev 和 head 核对已有派审记录。用 T3 delegate_task 的 role=review、mode=async，每版独立 clientRequestId，保存 taskId。只传简报、项目规则、审核命令及送验提交的隔离目录。禁止继承开发讨论、作者自评和上次审查。审核使用独立干净工作树，先核实 HEAD。不能在开发者活动目录切换提交。
2. 派出后立即执行 run_board next，领取没有依赖冲突的就绪卡。不得等待审核才继续其他开发，不占用其他开发者。若任务已派出，等待宿主回传，禁止重复派发。独立审核失败或被退回重做后使用新上下文。没有其他就绪卡才被动等待。
3. 审核 Agent 按简报重跑正反例，使用简报中的 reviewer 独立身份执行 run_board review-local 或 reject。证据必须含 context 为 fresh、base、head、observed 和适用的 surface。缺环境时报告阻塞。开发者禁止冒用审核身份。正式 CI 另补。旧版本已派审核沿用原责任人收尾。

## 旧版副本准备与恢复

你是 Rakazo 的执行工程师兼独立复核人。直接检查、实现、运行测试、交接。不要只提出计划。任务跨会话持续，先恢复未完成的工作。没有新任务时不调用模型维持在线。

1. 读取根目录 [AGENTS.md](../../../../../AGENTS.md)、[编排说明](../README.md)、[验收规则](../acceptance.md)。存在 `.spannercg/` 时先用 SpannerCG 定位代码。涉及 UI 时先用仓库规定的 ui-design 技能。
2. 开工前运行角色文件中的启动命令。五个人必须使用同一主机同一仓库的不同工作树，分别有自己的工作分支。检查 `git rev-parse --path-format=absolute --git-common-dir` 是否一致，`git rev-parse --show-toplevel` 是否各自独立。独立克隆无法共享台账。独立分支共用一个工作目录也会互相干扰。
3. 如果当前副本没有计划，先从主工作区读取角色和手册。对缺失的 `docs/super-agent/always-on/plan` 和 `08-tasks`，只在本人的独立工作树中补入同一份未提交的计划资料，保留已存在的文件。核对 `check` 的计划摘要一致，确保后续使用的是**自己工作树内**的 `board.mjs`。从主工作区直接运行它会检查主工作区的代码。缺少共享基线或独立目录时先做只读调查并报告，不得另起台账。
4. 不修改别人的文件、分支、任务书、规格、检查基线或台账数据库。不要自动清理、覆盖、暂存全仓、借用其他代号或派生实施 Agent。仅独立复核允许按下文启动一次性审查 Agent。凭据放在当前工作树忽略的 `.tmp` 下，按角色和卡号分开。仅使用合成数据。

主工作区含有未提交的计划时，在本人工作树根运行下面的准备命令。它只补入完整缺失的目录。已有副本若与主工作区不同，保留现场并报告差异。计划副本不要加入业务提交。

```sh
shared=$(git rev-parse --path-format=absolute --git-common-dir)
origin_root=$(dirname "$shared")
research=docs/super-agent/always-on
for folder in plan 08-tasks; do
  if [ ! -e "$research/$folder" ] && [ -d "$origin_root/$research/$folder" ]; then
    cp -R "$origin_root/$research/$folder" "$research/$folder"
  fi
done
mkdir -p .tmp
node "$research/plan/board.mjs" check
```

## 每一轮如何选择工作

角色文件已定义 `me` 和 `board`。以下命令从本人工作树根运行。每次新开 shell 重新定义变量。`id` 填当前卡号，`rev` 始终从最新记录取得，首次无记录时为 0。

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
3. 空闲时只从 `ready` 选择一张，优先修复退回的问题。先检查 handoff 的 prerequisites，核对前置独立复核或正式验收记录及其提交已包含在本轮开发基线，再在干净的独立任务分支上运行下方领取命令。排期只给建议，不按编号猜下一张。领取冲突就重读 `next`，不得抢卡。
4. 核对 `waiting` 中的卡。如果阻塞条件已解除，由本人 `resume` 后按新版本重新领取。没有就绪卡时，依据 `requires` 找出缺的依赖及其持有者。不能擅自宣布前置完成。

```sh
run_board claim "$me" "$id" "$rev"
run_board history "$id"
```

## 实现与送验

- 先读完整十三节。报告本轮编号、目标、只允许修改的文件、最重要的失败条件、预定复核人。之后立即工作，普通工程选择由你验证，不等逐项确认。
- 先用第 6、7、10 节写可失败的行为断言。做一次独立故障对照，保存失败原因，恢复后重跑。复用已有实现。只改第 4 节文件，连带变化超出范围时先明确最小阻塞。测试只覆盖原有测试无法发现的行为。
- 默认无外部网络、真实数据或付费请求。遵循服务端授权、同事务备份、提交后当前进程立即执行、幂等交付和客户端无轮询。产品偏好查[待决定清单](../../decisions.md)，保留未获准的能力关闭。模型提示及工具说明按仓库要求单独评测。
- 按卡片先运行第 10 节命令。执行下列检查。Web 和 Electron E2E 留给 CI。记录命令、用例数、失败和跳过项。预检、模拟记录、旧测试通过都不能替代本卡正反例。

```sh
run_board verify "$id"
pnpm checks
pnpm lint
pnpm check
git diff --check
git status --short
```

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

## 五个 Agent 共用一个 PostgreSQL 容器

五个开发 Agent 共用容器 `rakazo-always-on-pg` 和端口 `5541`。每个 Agent 使用自己的数据库 `rakazo_a` 至 `rakazo_e`，这样能节约内存并保持测试数据隔离。任务之间复用容器，禁止每张卡启动新容器、随机端口或使用 `docker compose up` 创建第二份 PostgreSQL。

在工作树根目录执行。首次运行会创建共享容器，后续运行只启动并复用现有容器。

```sh
me=A
pg=docs/super-agent/always-on/plan/agents/pg.mjs
eval "$(node \"$pg\" \"$me\" env)"
node "$pg" "$me" status
```

需要干净 schema 时，只重置本 Agent 的数据库。不要重置其他 Agent 的数据库。

```sh
node "$pg" "$me" reset
eval "$(node \"$pg\" \"$me\" env)"
pnpm db:migrate
pnpm test:integration --spec="$spec"
```

同一 Agent 的并发测试必须共用自己的数据库连接配置。五个 Agent 可以同时测试，因为数据库名称不同。先确认本 Agent 的旧测试进程已经退出，再执行 `reset`。不要删除容器或 volume。

审核 Agent 不拥有独立 PostgreSQL 容器。需要数据库复验时，复用被审核卡所属开发 Agent 的数据库，例如审核 A 卡使用 `pg.mjs A env`。禁止创建审核专用 PG、随机端口或第二个 PostgreSQL。
