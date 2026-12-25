# 可执行 TypeScript 契约

[types.ts](types.ts)是设计期最小协议。`PlanDraft` 是内部经过严格解析的候选。`Scope` 是 server、login、space、goal 四元组，服务端另核对当前 membershipId 和私聊锚点。`Snapshot` 只用于计划视图，完整 GoalView 与等待联合来自 [Always-on](../always-on/interfaces.md)。`Review` 是视图到审批命令的内部适配对象，按上游 schema 生成 wire input。`AuthorizedCall` 和 `ComputerTicket` 仅在服务端可见。外部未知输入不能用 TypeScript 断言替代解析。

```sh
node_modules/.bin/tsc --ignoreConfig --noEmit --strict --target es2023 --module nodenext --skipLibCheck docs/super-agent/06-contracts/types.ts
node docs/super-agent/07-experiments/dynamic/replay.mjs
```

`layers` 只接受已解析的有界图，拒绝重复节点、空键、缺前置、重复边和环。输出分层用于诊断，生产执行器按实际就绪集合立即开始，无须等待同层无关分支。`revision` 返回 bigint，不在 JSON 中传输 bigint。见[物理数据](database.md)、[API](api.md)、[事件](events.md)和[错误](errors.md)。

## 局部输入的命名

[主会话提交](../09-tasks/D08/TASK-1508.md)的 ThreadSubmission 取当前线程、clientNonce 和用户输入，附件使用原有引用类型。与各端本地存储的草稿分开。[分支归并](../09-tasks/D04/TASK-1129.md)的 VerifiedSource 取通过边界检查的来源引用、日期、观察时间与摘要。子运行的完整回传先通过 ChildResult 校验，不能将原回传直接当成已核验事实。
