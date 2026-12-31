# Codex 主控操作手册

[工程入口](README.md) · [新项目与拆卡](templates/README.md) · [旧任务迁移](migration.md) · [团队配置](team.json)

Codex 持有写入编排台账的职责。每个 Claude 只处理当前交给它的任务。在途的原生任务以原台账和实际工作树为依据。先检查分支、未提交成果和仍存活的工作，避免从两个入口重派。

## 开始一轮

1. 确认本轮目标、可写范围及交付截止时间。用 `pnpm orchestrate validate` 核验规格，用 `status --live`、`history` 和 `handoff` 核验交接。只有仓库数据时使用 `status`，不推断旧项目进度。
2. 从 `report --live` 找到最长依赖链，检查本轮重点、在途工作、复核积压、写入冲突和外部条件。决定哪些任务应复用证据，哪些可拆为契约核对、对照样本和真实入口测试。
3. 先跑下面的一组预览。旧项目的准备包只可核实证据。通用项目从定义和提交建立领取范围。再次登记相同任务保留历史，修改过的任务定义不能覆盖原编号。
4. 核准后对相同命令加 `--apply`。预览中的 `requires=joint-handoff` 表示需完成联合验收。首次启用已完成双线交接的 `integration/unified` 时，另传 `--joint-proof <本地回执>`。回执包含 `head`、`status` 为 `passed`，以及 `checks` 对象，键是每个联合场景的编号，值是已复核的同版证据引用。台账保存交接提交和回执摘要，后续基线必须仍包含该提交。

```sh
pnpm orchestrate start --prepare
pnpm orchestrate start --project receipts
```

准备包按业务来源、基线、版本、依赖、目标和范围生成身份。原生工作变化后再运行准备登记，过时的未领取包会撤销。在途工作必须先核实并归还。过时的调查发现可保留在历史中，不赋予业务写权。

## 派工与收件

```sh
pnpm orchestrate dispatch --dry-run
pnpm orchestrate dispatch --limit 4
pnpm orchestrate take receipts/receipt-total --actor claude-01 --seat 1
```

批量分配和定向领取任选一种。`dispatch` 实际占用席位并输出 T3 请求，进程本身不启动模型。`take` 不写任务号时选下一项。相同执行者与席位可恢复未过期租约。令牌留在主控本机，不发送给子任务，不写进任务书或公共日志。

- 先确认平台可用的 Claude 实例和版本、剩余配额、主线程提交，以及当前实际运行的外部任务。对仍在运行的原生 Claude 逐人执行 `reserve --seat 3 --note "$source"`，使调度器扣除相应席位。确认已结束后使用 `vacate --seat 3 --note "$evidence"`。在途状态本身不能证明有活跃的模型实例。
- 只把返回值的 `delegate` 对象交给 T3 的 `delegate_task`。实现和独立复核使用隔离工作树。T3 创建的检出以主线程提交为基础，委派前确认任务基线及待审提交可达。无法提供准确版本时保留原成果并暂停该卡。只读核查在指定版本读取文件，不检出或复用他人的工作树。
- 在 `bind` 中记录平台返回的任务编号。网络中断时先根据 `clientRequestId` 核对是否已创建，避免重复启动。Claude 不可用时记录原因并归还未启动的席位。重试沿用已确认的配置。
- 每当有完成通知，取回对应结果，核实工作树、版本、真实命令与证据。提交、驳回或归集后立即补位，无需等同批任务。平台显示的完成状态只代表子任务结束。

以下命令中的变量来自本次领取。租约为 30 分钟，主控根据实际运行进度续期。正式提交和复核前必须绑定 T3 任务号，已绑定的任务号不可跨轮复用。Claude 不得自行创建下一层代理。写命令仅从主检出执行。共享操作系统账号的本地进程仍属于同一信任边界，席位、命令限制和绑定记录只能防误操作。主控要核实平台返回的任务和运行结果。

```sh
pnpm orchestrate bind "$id" --actor "$actor" --token "$token" --note "$taskId"
pnpm orchestrate renew "$id" --actor "$actor" --token "$token"
pnpm orchestrate submit "$id" --actor "$actor" --token "$token" --head "$sha" --proof "$proof"
```

只读工作使用 `submit … --note "$finding"`，写明核对的提交、复现方法、缺口和结论。提交代码时交回完整提交号和[测试回执](templates/proof.json)。实施与独立复核阶段需要任务号、提交、命令、运行引用、正例结果、反例结果及通过状态。主控检查原始日志，工具核对字段、版本和范围。回执是证据引用，无法替代实际测试或凭据真实性核查。

## 复核、归集与签收

`dispatch` 优先分配等待复核的任务。复核人另领自己的身份和令牌，核对实际 diff、职责、生产入口、授权与故障恢复，在独立环境重跑正反例。不得自审、复用作者测试运行或将“无现成环境”记为通过。退回时写清可复现差异和期望结果。

```sh
pnpm orchestrate reject "$id" --actor "$reviewer" --token "$reviewToken" --note "$reason"
pnpm orchestrate approve "$id" --actor "$reviewer" --token "$reviewToken" --proof "$reviewProof" --note "$verdict"
```

上面两个结论互斥。只读调查的审核不需要代码回执，审核通过仅关闭调查。开发任务通过后进入 `approved`。主控对单卡先预演，复核返回的文件清单、结果树和目标旧提交。确定有权更新时，传入刚才预演返回的 `tip`。

```sh
pnpm orchestrate integrate "$id"
pnpm orchestrate integrate "$id" --apply "$tip"
pnpm orchestrate verify "$id" --proof "$afterMerge"
```

- 仅允许专用的本地 `integration/*` 分支。检查提交与父提交的每次变更，禁止夹带合并、撤回越界写入或移入无关内容。目标不能被其他工作树占用。分支移动时重新预演。工具不推送、不操作正式线上服务。
- 合入后在集成提交上独立回归。回执使用新的 `run`，补齐 `regression`、`acceptance` 以及每种 `checks` 证据。Web 与 Electron 端到端测试交 CI。真实设备、支付和外部发送只在真实条件齐备后签收。
- 只有已验收的前置提交仍在当前基线上，后继才可开始。若旧项目交接仍在等待，查[原生交接章节](../super-agent/always-on/plan/README.md)及[计费约束](../projects/billing-cny/handoff.md)，不通过通用项目代签。

## 运行中拆分

当一个独立卡点阻塞较多后继时，先核实原作者停止修改，估算节省的关键链时间，再从在办任务拆出[子项](templates/parts.json)。每项有独立目标，默认只读。代码子项的 `paths` 必须来自原范围且互斥，可提供单独的 `test`。已有提交不能因拆分遗失。

```sh
pnpm orchestrate split "$id" --parts "$parts" --dry-run
pnpm orchestrate split "$id" --actor "$actor" --token "$token" --parts "$parts"
pnpm orchestrate collapse "$id" --note "$reason"
```

预演不需要领取。对尚未登记的原生任务，传入项目限定编号和 `--live` 读取本机记录。结果只用于评估，原卡写权仍由原主控核准。每项可给 `minutes` 估算净开发时间，全部省略则把父卡估时均摊给各子项和父项。只读准备包按 15 分钟起算。尽量显式估算，已做过的工作不用重算。

`savedMinutes` 为此卡局部可节省的墙钟分钟，`addedSeatMinutes` 为额外占用的席位分钟。每个子项按 5 分钟阅读、15 分钟独立审核，写入项再加 3 分钟归集和 15 分钟回归。父项另加 5 分钟汇总。共享独占资源的子项依次排入。预演假设空闲席位足够，不预测项目整体一定提前。运行中分配前应复核是否位于关键路径和实际席位占用。建议保留整卡时仍可按已确认的故障边界拆分。

拆分后释放父席位。只有子项全未领取时才可以合回。每个子项独立复核，代码子项还要归集和重新验证。全部完成后主卡重新排队，汇总子项结果，只能修改剩余范围。没有剩余文件时对固定基线做整体验证。最终复核通过前保持后继关闭。

## 中断与恢复

| 现场                        | 主控操作                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 需要停止派工                | `pause --note "$reason"` 暂停新领取与新归集，保留在途证据。需终止代理时通过平台取消并确认终止，再释放席位。恢复用 `resume`                                 |
| 交还或卡住                  | 当前执行者参数加 `release "$id" --note "$reason"` 或 `block "$id" --note "$reason"`。阻塞保留占用范围。解除条件已验证后 `unblock "$id" --note "$evidence"` |
| 会话退出或超时              | 查 `history`、原任务和实际工作树。未过期可用相同身份恢复。过期后确认原执行者停止，再用 `recover "$id" --note "$evidence"`。旧令牌失效                      |
| 审核不通过                  | `reject` 返回开发并保留意见。持续失败时重现最小问题、拆开有分歧的接口或专门建修复卡，保留原反例                                                            |
| 更新了引用但主控退出        | 重新运行 `integrate`，核对已在目标分支的提交、结果树和当前版本后恢复登记，不重复合并                                                                       |
| 集成冲突、CI 缺失、回归失败 | 保留已审核或已集成状态，后继不放行。修复前用 `reopen "$id" --note "$reason"` 记录原因，已有完成后继时按逆依赖顺序处理。撤销已入线代码要单独审核反向提交    |
| 发布后                      | 保存版本与回执摘要、仍未满足的条件、验证失败和改进项。不要重写历史或用旧快照恢复分支                                                                       |
