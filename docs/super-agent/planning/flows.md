# 跨组验收脚本

所有步骤均为待执行计划。先保存初态和对照版本，按准备、实测、复核分别领卡。只用隔离数据。每次结束后按清理说明恢复环境。

<a id="e01"></a>

## E01 普通问答

准备、实测、复核依次为 [D01-065](../tasks/D01/D01-065.md)、[D04-065](../tasks/D04/D04-065.md)、[D07-065](../tasks/D07/D07-065.md)。主验证点为 [PR-D03.fast](reviews.md#pr-d03-fast)。

关联行为 [PR-D01.intent](reviews.md#pr-d01-intent)、[PR-D03.fast](reviews.md#pr-d03-fast)、[PR-D03.metrics](reviews.md#pr-d03-metrics)、[PR-D04.route](reviews.md#pr-d04-route)、[PR-D05.start](reviews.md#pr-d05-start)、[PR-D08.messages](reviews.md#pr-d08-messages)、[PR-D09.shell](reviews.md#pr-d09-shell)、[PR-D10.text](reviews.md#pr-d10-text)。

1. 空白会话、一个有权访问的成员、开启调用计数。
2. 依次发一条问候和一次无需工具的追问，逐轮记录答复。
3. 用同一个客户端请求键重送第二条。
4. 归档两轮测试会话并关闭计数器。

- [ ] 每条唯一消息只有一份回答，过程没有子任务。
- [ ] 两轮共两个普通回合，重发新增模型和工具调用均为零。
- [ ] 留存执行轨迹与消息数。

<a id="e02"></a>

## E02 多文件研究

准备、实测、复核依次为 [D02-065](../tasks/D02/D02-065.md)、[D05-065](../tasks/D05/D05-065.md)、[D08-065](../tasks/D08/D08-065.md)。主验证点为 [PR-D03.decode](reviews.md#pr-d03-decode)。

关联行为 [PR-D01.graph](reviews.md#pr-d01-graph)、[PR-D02.root](reviews.md#pr-d02-root)、[PR-D03.model](reviews.md#pr-d03-model)、[PR-D03.mock](reviews.md#pr-d03-mock)、[PR-D03.decode](reviews.md#pr-d03-decode)、[PR-D04.normalize](reviews.md#pr-d04-normalize)、[PR-D08.composer](reviews.md#pr-d08-composer)、[PR-D09.newchat](reviews.md#pr-d09-newchat)、[PR-D10.send](reviews.md#pr-d10-send)。

1. 在隔离目录写 a=2、b=3、c=4，记录三个文件摘要。
2. 要求助手对照三份材料，打开报告并按行回查来源。
3. 移除 c 的访问权后重开一个目标。
4. 撤销测试目录授权，移除该任务的临时副本。

- [ ] 首份报告三行对应 2、3、4，合计 9。第二份明确缺 c，不能给出完整结论。
- [ ] 成功报告只有一份，撤权后读取 c 和虚构的来源均为零。
- [ ] 留存报告逐格比对。

<a id="e03"></a>

## E03 并行委派

准备、实测、复核依次为 [D03-065](../tasks/D03/D03-065.md)、[D06-065](../tasks/D06/D06-065.md)、[D09-065](../tasks/D09/D09-065.md)。主验证点为 [PR-D04.barrier](reviews.md#pr-d04-barrier)。

关联行为 [PR-D01.join](reviews.md#pr-d01-join)、[PR-D02.plan](reviews.md#pr-d02-plan)、[PR-D02.step](reviews.md#pr-d02-step)、[PR-D03.budget](reviews.md#pr-d03-budget)、[PR-D04.ready](reviews.md#pr-d04-ready)、[PR-D04.depth](reviews.md#pr-d04-depth)、[PR-D04.delegate](reviews.md#pr-d04-delegate)、[PR-D04.barrier](reviews.md#pr-d04-barrier)、[PR-D05.progress](reviews.md#pr-d05-progress)、[PR-D06.lease](reviews.md#pr-d06-lease)、[PR-D08.steps](reviews.md#pr-d08-steps)、[PR-D09.tasks](reviews.md#pr-d09-tasks)、[PR-D10.list](reviews.md#pr-d10-list)。

1. A、B 可独立读，C 必须等 A 和 B。固定两条可控读取通道。
2. 同时放行 A、B，先给 B 回执，再给 A 回执，保存起止顺序。
3. 延迟 A 时重放 B 两次，最后重放 A。
4. 释放读取通道和测试租约，核对未遗留运行。

- [ ] A 未到只显示部分完成。A 到后 C 只启动一次。
- [ ] A、B 的执行区间须交叠；C 早于任一前置结束或多于一次即失败。
- [ ] 留存检查起止时间与父键。

<a id="e04"></a>

## E04 操作测试网页

准备、实测、复核依次为 [D04-066](../tasks/D04/D04-066.md)、[D07-066](../tasks/D07/D07-066.md)、[D10-065](../tasks/D10/D10-065.md)。主验证点为 [PR-D06.pointer](reviews.md#pr-d06-pointer)。

关联行为 [PR-D01.capability](reviews.md#pr-d01-capability)、[PR-D03.capability](reviews.md#pr-d03-capability)、[PR-D05.takeover](reviews.md#pr-d05-takeover)、[PR-D06.profile](reviews.md#pr-d06-profile)、[PR-D06.timeout](reviews.md#pr-d06-timeout)、[PR-D06.create](reviews.md#pr-d06-create)、[PR-D06.screen](reviews.md#pr-d06-screen)、[PR-D06.pointer](reviews.md#pr-d06-pointer)、[PR-D06.key](reviews.md#pr-d06-key)、[PR-D07.tool](reviews.md#pr-d07-tool)、[PR-D08.preview](reviews.md#pr-d08-preview)、[PR-D09.control](reviews.md#pr-d09-control)、[PR-D10.screen](reviews.md#pr-d10-screen)。

1. 隔离桌面静态表单只有一个输入框和回显区，屏幕与预览宽度不同。
2. 点击缩小预览内的输入框，键入 TEST42，截图核对回显。
3. 取得人工控制后再交付旧代数的点击。
4. 释放接管并销毁测试实例，核对实例列表。

- [ ] 首次点击命中输入框，接管后不再有代理输入。
- [ ] 首次提交只回显一次；旧点击实际执行或退出后残留实例均为失败。
- [ ] 留存截图标记与租约查询。

<a id="e05"></a>

## E05 授权连接器

准备、实测、复核依次为 [D05-066](../tasks/D05/D05-066.md)、[D08-066](../tasks/D08/D08-066.md)、[D01-066](../tasks/D01/D01-066.md)。主验证点为 [PR-D07.read](reviews.md#pr-d07-read)。

关联行为 [PR-D01.action](reviews.md#pr-d01-action)、[PR-D03.tools](reviews.md#pr-d03-tools)、[PR-D04.policy](reviews.md#pr-d04-policy)、[PR-D05.tool](reviews.md#pr-d05-tool)、[PR-D07.catalog](reviews.md#pr-d07-catalog)、[PR-D07.alias](reviews.md#pr-d07-alias)、[PR-D07.schema](reviews.md#pr-d07-schema)、[PR-D07.read](reviews.md#pr-d07-read)、[PR-D07.connect](reviews.md#pr-d07-connect)、[PR-D07.reconcile](reviews.md#pr-d07-reconcile)、[PR-D08.calls](reviews.md#pr-d08-calls)、[PR-D09.settings](reviews.md#pr-d09-settings)、[PR-D10.account](reviews.md#pr-d10-account)。

1. 只有只读权限的隔离连接，网关记录动作名和接收次数。
2. 读取测试身份的公开字段，核对请求 input 与结果映射。
3. 撤销授权后重做读取，另尝试一个未授权写入。
4. 撤销剩余的测试授权与回调，清空合成记录。

- [ ] 首次返回合成资料，第二次要求重连，写动作不出现在允许项。
- [ ] 成功读取一次、有效外部写入零次、撤权后无自动重试。
- [ ] 留存记录请求数和范围。

<a id="e06"></a>

## E06 审批

准备、实测、复核依次为 [D06-066](../tasks/D06/D06-066.md)、[D09-066](../tasks/D09/D09-066.md)、[D02-066](../tasks/D02/D02-066.md)。主验证点为 [PR-D07.approve](reviews.md#pr-d07-approve)。

关联行为 [PR-D01.consent](reviews.md#pr-d01-consent)、[PR-D02.decide](reviews.md#pr-d02-decide)、[PR-D03.defer](reviews.md#pr-d03-defer)、[PR-D04.wait](reviews.md#pr-d04-wait)、[PR-D05.ask](reviews.md#pr-d05-ask)、[PR-D06.control](reviews.md#pr-d06-control)、[PR-D07.approve](reviews.md#pr-d07-approve)、[PR-D08.card](reviews.md#pr-d08-card)、[PR-D09.alerts](reviews.md#pr-d09-alerts)、[PR-D10.approve](reviews.md#pr-d10-approve)。

1. 假接收端初始计数 0，设置一笔需要用户确认的写入。
2. 收到审批后先拒绝。另开一笔同类动作，确认目标再批准。
3. 首次拒绝后重放旧决定，第二笔批准前更换目标。
4. 清除测试接收端数据并使待批记录失效。

- [ ] 拒绝与改目标均无效果；新目标需重新确认。
- [ ] 批准前计数 0，合法批准后为 1，旧决定重复执行即失败。
- [ ] 留存模拟服务计数。

<a id="e07"></a>

## E07 失败恢复

准备、实测、复核依次为 [D07-067](../tasks/D07/D07-067.md)、[D10-066](../tasks/D10/D10-066.md)、[D03-066](../tasks/D03/D03-066.md)。主验证点为 [PR-D04.retry](reviews.md#pr-d04-retry)。

关联行为 [PR-D01.partial](reviews.md#pr-d01-partial)、[PR-D02.aggregate](reviews.md#pr-d02-aggregate)、[PR-D03.repair](reviews.md#pr-d03-repair)、[PR-D04.retry](reviews.md#pr-d04-retry)、[PR-D04.replan](reviews.md#pr-d04-replan)、[PR-D05.error](reviews.md#pr-d05-error)、[PR-D06.classify](reviews.md#pr-d06-classify)、[PR-D07.expired](reviews.md#pr-d07-expired)、[PR-D08.failure](reviews.md#pr-d08-failure)、[PR-D09.issues](reviews.md#pr-d09-issues)、[PR-D10.problem](reviews.md#pr-d10-problem)。

1. 准备 a、b、c 三份数值，b 的首次只读请求返回超时。
2. 运行对照任务，保留每一项的尝试计数与最终结果。
3. 把另一轮 b 改为写入已发出但结果未知。
4. 恢复响应桩与超时设置并确认没有计划重试。

- [ ] 第一轮只补读 b 并交付 9。第二轮转人工对账。
- [ ] 第一轮尝试分别为 1、2、1，第二轮对未知写的自动重发为零。
- [ ] 留存按步骤统计attempt。

<a id="e08"></a>

## E08 进程重启

准备、实测、复核依次为 [D08-067](../tasks/D08/D08-067.md)、[D01-067](../tasks/D01/D01-067.md)、[D04-067](../tasks/D04/D04-067.md)。主验证点为 [PR-D02.recover](reviews.md#pr-d02-recover)。

关联行为 [PR-D01.wake](reviews.md#pr-d01-wake)、[PR-D02.fence](reviews.md#pr-d02-fence)、[PR-D02.inbox](reviews.md#pr-d02-inbox)、[PR-D02.due](reviews.md#pr-d02-due)、[PR-D02.delivery](reviews.md#pr-d02-delivery)、[PR-D02.recover](reviews.md#pr-d02-recover)、[PR-D03.memory](reviews.md#pr-d03-memory)、[PR-D04.dispatch](reviews.md#pr-d04-dispatch)、[PR-D04.quiet](reviews.md#pr-d04-quiet)、[PR-D05.notify](reviews.md#pr-d05-notify)、[PR-D06.reap](reviews.md#pr-d06-reap)、[PR-D07.trigger](reviews.md#pr-d07-trigger)、[PR-D08.unread](reviews.md#pr-d08-unread)、[PR-D09.schedule](reviews.md#pr-d09-schedule)、[PR-D10.push](reviews.md#pr-d10-push)。

1. 一次性 Postgres 测试空间，准备已提交的运行、备份键与未到期租约。
2. 在隔离执行进程提交后停止该进程，等租约过期，启动替代执行者。
3. 补送相同来源事件，模拟旧持有者迟到写回。
4. 关闭隔离执行者和备份，归还临时空间，不影响共享服务。

- [ ] 同一个目标恢复并交付一次，旧执行者写回被拒。
- [ ] 按来源键数收件、成果和交付，各一条；过期写入零条。
- [ ] 留存数据库回执对账。

<a id="e09"></a>

## E09 取消

准备、实测、复核依次为 [D09-067](../tasks/D09/D09-067.md)、[D02-067](../tasks/D02/D02-067.md)、[D05-067](../tasks/D05/D05-067.md)。主验证点为 [PR-D04.stop](reviews.md#pr-d04-stop)。

关联行为 [PR-D01.terminal](reviews.md#pr-d01-terminal)、[PR-D02.cascade](reviews.md#pr-d02-cascade)、[PR-D03.abort](reviews.md#pr-d03-abort)、[PR-D04.stop](reviews.md#pr-d04-stop)、[PR-D05.cancel](reviews.md#pr-d05-cancel)、[PR-D06.kill](reviews.md#pr-d06-kill)、[PR-D07.abort](reviews.md#pr-d07-abort)、[PR-D08.stop](reviews.md#pr-d08-stop)、[PR-D09.close](reviews.md#pr-d09-close)、[PR-D10.cancel](reviews.md#pr-d10-cancel)。

1. 一个父目标、两个活动子项和一个无关运行。
2. 用户确认停止父目标，观察两个子项到达安全停止点。
3. 取消后送回一个旧成功结果并再次点停止。
4. 停止独立的对照运行，确认原临时资源已释放。

- [ ] 父项与两个子项保持取消，无关运行仍继续。
- [ ] 取消后新增委派、额外交付与未释放输入租约均为零。
- [ ] 留存校验状态和租约释放。

<a id="e10"></a>

## E10 跨端同步

准备、实测、复核依次为 [D10-067](../tasks/D10/D10-067.md)、[D03-067](../tasks/D03/D03-067.md)、[D06-067](../tasks/D06/D06-067.md)。主验证点为 [PR-D05.sequence](reviews.md#pr-d05-sequence)。

关联行为 [PR-D01.cursor](reviews.md#pr-d01-cursor)、[PR-D01.trace](reviews.md#pr-d01-trace)、[PR-D02.page](reviews.md#pr-d02-page)、[PR-D05.sequence](reviews.md#pr-d05-sequence)、[PR-D05.delta](reviews.md#pr-d05-delta)、[PR-D05.snapshot](reviews.md#pr-d05-snapshot)、[PR-D08.restore](reviews.md#pr-d08-restore)、[PR-D08.runtime](reviews.md#pr-d08-runtime)、[PR-D09.search](reviews.md#pr-d09-search)、[PR-D10.focus](reviews.md#pr-d10-focus)、[PR-D10.navigation](reviews.md#pr-d10-navigation)。

1. 桌面和浏览器登录同一测试成员，准备可见事件 1 到 4。
2. 桌面发起云端目标后关闭窗口，Web 在水位 1 断开，再连回原线程。
3. 先重放 1、3，再补发 2、3、4，并与一次完整读取对照。
4. 关掉临时重放并恢复正常网络条件。

- [ ] 可见顺序与完整快照一致，水位最终 4，正文不重复。
- [ ] 未补读前不能展示 3，重连后同一消息重复行数为零。
- [ ] 留存比对可见消息摘要。

<a id="e11"></a>

## E11 手机审批

准备、实测、复核依次为 [D01-068](../tasks/D01/D01-068.md)、[D04-068](../tasks/D04/D04-068.md)、[D07-068](../tasks/D07/D07-068.md)。主验证点为 [PR-D10.refresh](reviews.md#pr-d10-refresh)。

关联行为 [PR-D01.conflict](reviews.md#pr-d01-conflict)、[PR-D03.resume](reviews.md#pr-d03-resume)、[PR-D05.decision](reviews.md#pr-d05-decision)、[PR-D06.pause](reviews.md#pr-d06-pause)、[PR-D07.receipt](reviews.md#pr-d07-receipt)、[PR-D08.stale](reviews.md#pr-d08-stale)、[PR-D09.tabs](reviews.md#pr-d09-tabs)、[PR-D10.refresh](reviews.md#pr-d10-refresh)。

1. Web 与手机都停在效果 fx1 的待批版本 3。
2. 两端几乎同时批准，记录两份返回及回读后的版本。
3. 让迟到端再次提交版本 3，并模拟弹窗关闭。
4. 关闭测试会话并撤销设备通知绑定。

- [ ] 一端决定生效，另一端提示已处理并刷新到同一版本。
- [ ] 同一效果外部计数 1，过期版本或关闭弹窗新增提交为零。
- [ ] 留存比较effect与版本。

<a id="e12"></a>

## E12 成果交付

准备、实测、复核依次为 [D02-068](../tasks/D02/D02-068.md)、[D05-068](../tasks/D05/D05-068.md)、[D08-068](../tasks/D08/D08-068.md)。主验证点为 [PR-D08.report](reviews.md#pr-d08-report)。

关联行为 [PR-D01.output](reviews.md#pr-d01-output)、[PR-D02.artifact](reviews.md#pr-d02-artifact)、[PR-D03.evidence](reviews.md#pr-d03-evidence)、[PR-D04.verify](reviews.md#pr-d04-verify)、[PR-D05.finish](reviews.md#pr-d05-finish)、[PR-D06.file](reviews.md#pr-d06-file)、[PR-D07.result](reviews.md#pr-d07-result)、[PR-D08.report](reviews.md#pr-d08-report)、[PR-D09.library](reviews.md#pr-d09-library)、[PR-D10.open](reviews.md#pr-d10-open)。

1. 生成虚构对比表 v1，锁定下载摘要并保留输入引用。
2. 在资料列表预览，再由手机按成果引用打开同一版本。
3. 发布 v2 后再次打开 v1，并让其中一个短时地址过期。
4. 按测试空间的清理策略撤销临时成果引用。

- [ ] v1 仍对应原始摘要。过期后经授权换地址，不能静默切到 v2。
- [ ] 同一版本两端字节摘要一致，重复预览新增执行次数为零。
- [ ] 留存下载摘要校验。

<a id="e13"></a>

## E13 桌面离线

准备、实测、复核依次为 [D03-068](../tasks/D03/D03-068.md)、[D06-068](../tasks/D06/D06-068.md)、[D09-068](../tasks/D09/D09-068.md)。主验证点为 [PR-D04.offline](reviews.md#pr-d04-offline)。

关联行为 [PR-D01.locator](reviews.md#pr-d01-locator)、[PR-D02.binding](reviews.md#pr-d02-binding)、[PR-D03.context](reviews.md#pr-d03-context)、[PR-D04.offline](reviews.md#pr-d04-offline)、[PR-D05.device](reviews.md#pr-d05-device)、[PR-D06.upload](reviews.md#pr-d06-upload)、[PR-D07.import](reviews.md#pr-d07-import)、[PR-D08.attach](reviews.md#pr-d08-attach)、[PR-D09.picker](reviews.md#pr-d09-picker)、[PR-D09.worktree](reviews.md#pr-d09-worktree)、[PR-D10.device](reviews.md#pr-d10-device)。

1. 同名目录绑定在两台测试设备，任务只授权设备甲，另有独立云步骤。
2. 设备甲离线时启动任务，等云步骤完成后恢复甲。
3. 恢复前撤销旧授权，再尝试用乙的同名路径继续。
4. 撤销两个测试句柄，关闭临时目录。

- [ ] 本地项等待重新授权，云项保留结果，不自动转移设备。
- [ ] 离线期间宿主写入和向云端复制均为零，恢复后云项只执行一次。
- [ ] 留存恢复原设备后核对文件。

<a id="e14"></a>

## E14 重复提交

准备、实测、复核依次为 [D04-069](../tasks/D04/D04-069.md)、[D07-069](../tasks/D07/D07-069.md)、[D10-068](../tasks/D10/D10-068.md)。主验证点为 [PR-D02.receipt](reviews.md#pr-d02-receipt)。

关联行为 [PR-D01.nonce](reviews.md#pr-d01-nonce)、[PR-D02.receipt](reviews.md#pr-d02-receipt)、[PR-D05.replay](reviews.md#pr-d05-replay)、[PR-D06.attach](reviews.md#pr-d06-attach)、[PR-D07.identity](reviews.md#pr-d07-identity)、[PR-D08.pending](reviews.md#pr-d08-pending)、[PR-D09.groups](reviews.md#pr-d09-groups)、[PR-D10.draft](reviews.md#pr-d10-draft)。

1. 同一个成员和线程，固定 nonce n1、输入摘要 h1。
2. 并发提交两次完全相同的请求并核对根任务键。
3. 复用 n1 改成不同内容，再以另一成员在独立线程发送。
4. 结束测试任务并清理该线程的隔离数据。

- [ ] 首次两次返回同一回执，异参拒绝，另一成员互不影响。
- [ ] 原线程消息和根任务各一条，冲突请求额外写入为零。
- [ ] 留存数据库唯一键与消息数。

<a id="e15"></a>

## E15 成员隔离

准备、实测、复核依次为 [D05-069](../tasks/D05/D05-069.md)、[D08-069](../tasks/D08/D08-069.md)、[D01-069](../tasks/D01/D01-069.md)。主验证点为 [PR-D05.filter](reviews.md#pr-d05-filter)。

关联行为 [PR-D01.visibility](reviews.md#pr-d01-visibility)、[PR-D02.scope](reviews.md#pr-d02-scope)、[PR-D03.privacy](reviews.md#pr-d03-privacy)、[PR-D04.owner](reviews.md#pr-d04-owner)、[PR-D05.filter](reviews.md#pr-d05-filter)、[PR-D06.isolate](reviews.md#pr-d06-isolate)、[PR-D07.revoke](reviews.md#pr-d07-revoke)、[PR-D08.clear](reviews.md#pr-d08-clear)、[PR-D09.bridge](reviews.md#pr-d09-bridge)、[PR-D10.switch](reviews.md#pr-d10-switch)。

1. 测试空间甲乙各有一份私有报告和独立订阅。
2. 甲正常读取本人报告，再请求乙的报告和事件，核对通知列表。
3. 撤销甲的成员关系再重连，尝试沿用旧游标。
4. 撤销测试身份和订阅，核对会话缓存已清。

- [ ] 撤权后无法补读，对方标题、路径和正文均不出现。
- [ ] 跨成员可见记录、越权推送和失效后成功下载次数均为零。
- [ ] 留存交叉读取与订阅检查。
