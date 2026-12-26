# 十个 Code Agent 如何独立开发、派审和用库

此前的隔离演练使用十个独立工作树。正式接续须通过 [交接检查](../handoff.md)。十个 Code Agent 各自派出一名全新审核 Agent，D07 修正首审发现的缺陷后又发起一次。见[实测与失败记录](../../07-experiments/agents/README.md)、[脱敏审核回执](../../07-experiments/agents/reviews.json)和[唯一任务源](../backlog.json)。

## 每张卡由谁复核

卡片、JSON、CSV 和 Excel 中的复核开发者 `reviewer` 等于负责开发者 `owner`，表示由本人派审和跟进。以 [TASK-1801](../../09-tasks/D09/TASK-1801.md) 为例，D09 负责开发，D09 负责派审。每版新建一个不带开发历史的只读子 Agent。禁止由开发者本人或其他开发线出具审核结论。

这张卡的审核编号 `review_slot` 为 `R-TASK-1801`，每次请求再绑定版本和提交。实际回执中的 `review_agent_id` 取自本次新建子 Agent 的身份，不能用开发者编号、审核编号或请求编号代替。审核失败只退回原作者。角色、提交、证据与上下文要从受信的委派记录核对，不能仅凭回执自报通过。

## 谁可以继续工作

1. 主责只取依赖已签收、写权未被占用的一张卡。代码与测试落在自己的工作树中。上游映射永远不进入本批，交接前不提供正式候选。
2. 本人固定版本和提交，立即以全新任务发起异步审核。审核上下文仅包括卡片、允许文件、基线、待审提交与核验命令。排除开发者的讨论、实现自评、前次审核结论和会话历史。不得复用上一审核员。每张卡的 `R-TASK-…` 是逻辑标识，一次实际委派由该标识、版本与提交共同确定。
3. 审核启动即可释放开发者。优先处理同线已经就绪的另一张卡。保留待审提交和写权，后继和同文件写入等签收。审核超时或不可用时只冻结相应产物。复核失败只退给主责，修正后递增版本并重新派给另一个空白上下文。其他九线不承担代审。
4. 合并前检查回执的任务、版本、提交、审核者和验证证据，再过 CI。48 个高风险项另需技术负责人签收。审核通过不能直接放行产品。日历用 15 分钟单列审核容量，观察到的审核时长可与该预算不同。每小时最多预约四份负责人签收。
5. 十条线可以立即并行做隔离验证。本轮按此方式实跑。正式产品的先行链仍由 D02–D05 负责，双设备与重启证据通过后才放开其余产品卡。每条线只有一个编写中的工作，审核任务没有写权。

### 在仓库根生成派审说明

```sh
export PATH=/opt/homebrew/bin:$PATH
a=docs/super-agent/08-planning/agents
python3 -B "$a/dispatch.py"
python3 -B "$a/dispatch.py" --next D04 "$a/initial.json"
node docs/super-agent/08-planning/card.mjs TASK-3001 --describe
```

[派发检查器](dispatch.py) 的 `--next` 复用 [只读视图](board.mjs)。`initial.json` 没有固定交接基线，预期为空列表。接续时传入 [受信快照](../handoff.md)，支持人员 A–J 或 D01–D10。旧版 transferred 已停用。离线模拟在内存走完 422 张增量卡，逐一拒绝其余九线的 3,798 次越权派审。模拟不写台账或启动 Agent。

对真实单卡提交，在固定提交的开发工作树使用以下命令，基线和当前提交分别来自该卡已接收的起点和待审版本。

```sh
test -n "$CARD_BASE" && test -n "$CARD_OWNER" && test -n "$CARD_ID" && test -n "$CARD_REV" &&
python3 -B docs/super-agent/08-planning/agents/dispatch.py \
  --brief "$CARD_OWNER" "$CARD_ID" "$CARD_REV" "$CARD_BASE" "$(git rev-parse HEAD)"
```

由主责把输出交给 `delegate_task`，使用 `role=review`、`mode=async` 和独立工作树，审核员先核对提交可达。调度工具会创建工作树。工作树若无该提交或测试入口，报告证据缺失。演练中的源码尚未提交，空白审核员只读本人工作树中的单文件，在执行前后核对 SHA-256，每次使用新的审核库。工作树共享和会话历史共享互相独立。

## 每五条线共用一个 Docker PostgreSQL

| 容器                     | Code Agent 与其审核员   | 回环端口 | 边界                                                   |
| ------------------------ | ----------------------- | -------- | ------------------------------------------------------ |
| `rakazo-always-on-pg`    | D01、D02、D03、D04、D05 | 5541     | 复用既有 PG1，保留既有配置和其他工作的库               |
| `rakazo-super-agent-pg2` | D06、D07、D08、D09、D10 | 5542     | PG2 上限 512 MiB、2 CPU，32 MiB 共享缓存，最多 48 连接 |

Always-on 运行时维持其现有分组。交接后先查状态，只有主控在缺少 PG2 时才运行 `prepare`。PG1 已是本仓库开发环境，缺失、标签错误或端口不符合预期都会拒绝。若 PG2 尚不存在，使用 PG1 同一镜像和独立命名卷创建一个。已有实例停机直接报错，不会重启，不拉取镜像。执行者与审核者不能各自新建容器。每次调用注册一个随机登录角色和专用库，开发与审核的库名不同。管理员操作通过本机 Docker 进行，测试只取得专属登录信息。用完回收，异常也执行清理。SIGKILL 后按以下方式只回收持有本机登记、原进程已退出且无活动连接的专属库。没有定时清库服务。

```sh
export PATH=/opt/homebrew/bin:$PATH
a=docs/super-agent/08-planning/agents
e=docs/super-agent/07-experiments/agents
node "$a/pg.mjs" status
node "$a/pg.mjs" D04 code "$e/D04.mjs"
node "$a/pg.mjs" D04 review "$e/D04.mjs"
node "$a/pg.mjs" recover D04
```

[分组包装器](pg.mjs) 对普通校验账号限制为 4 连接。每个集成套件使用新的迁移账号和运行账号。运行账号另设上限 8，不能建库、建角色或绕过 RLS。平台共用一组数据库内核资源，端口只开放到本机。共享服务器里的管理员、可执行 Docker 的人员与开发机均须受信。测试对象仅允许合成数据。已有数据库、全局运行组和其他工作树不在清理范围内。

### 生产代码计划的测试入口

所有活动任务从 [card.mjs](../card.mjs) 进入。`--fixture` 与 `--describe` 只解析样本。交付文件已经存在后才运行不带选项的命令，审核者再加 `--review`。增量计划含 77 张 PostgreSQL 卡，PG1 有 63 张，PG2 有 14 张。原有 325 个数据库相关分片只读。其余卡按原类型执行，不额外占用数据库。

[集成入口](integration.mjs) 一次只接受一个现存的 `*.postgres.test.ts`，执行真实 `pnpm db:migrate`，确认 PostgreSQL 运行账号、RLS 身份和连接授权后，直接运行该文件。复用仓库已生成的 Prisma Client。`packages/testkit/src/cli/harness.ts` 的常规入口让各测试文件克隆模板，`packages/testkit/src/pin-test-env.ts` 会为此执行建库操作。这里每个文件一开始就有新库，不启用复制。不给测试角色建库权限，未配置时不回退到 Testcontainers。不要用历史 A–J 卡片目录、新开容器或手工拼接连接串运行新计划。

多套重型测试同时接近连接或内存上限时，只延后该组的数据库验证。主责仍可处理就绪卡和纯单元测试。数据库不可用、权限或内存不足均作为基础设施失败处理。此时禁止把预置失败卡判为有效，禁止无条件升权或扩容。
