# Rakazo Super Agent 设计

这份目录定义一个以 Rakazo 为长期任务所有者、以 Mira 为交互参考的 Super Agent。用户只需要向一个协调助手交代目标，助手负责拆分、委派、跟进、请求确认、恢复和交付结果。

## 研究边界

- **Measured**　Rakazo 的现有 Run、Attempt、电脑运行、通知和移动端路由来自代码和探针，入口包括 `packages/adapters/src/runs/lifecycle/run-attempt.ts`、`packages/adapters/src/runs/executor/executor.ts`、`packages/adapter-kit/src/notifications.ts`、`apps/mobile/app/_layout.tsx`。
- **Measured**　本地 Mira `0.0.919` 已通过原生可访问性树完成登录后导航、工作区选择、只读运行停止、成员、事项、自动化、全景、应用、插件和模型设置观察。没有提交外部消息、连接外部服务或保存自动化。结果见 [`mira-product-analysis.md`](01-research/mira-product-analysis.md)。
- **Inferred**　Mira 的单一协调助手、侧栏、聊天区、可收起详情区适合作为 Rakazo 的产品布局。
- **Unverified**　Mira 的真实调度实现、手机端内部协议和生产数据模型没有被读取，也没有被当作事实复制。

## 设计原则

1. PostgreSQL 是 Goal、Batch、Task、Run、Attempt、Action 和 Outbox 的权威来源。
2. Mastra 只在一次 Run 中生成受限候选计划或工具调用。它不拥有持久恢复状态。
3. AG-UI 传输事件，assistant-ui 负责对话呈现，Web、Electron 和 Expo 读取同一投影。
4. 连接器和 CubeSandbox 都默认关闭。写操作需要审批、稳定 actionId、回执和查单。
5. 客户端不轮询。收到不含正文的变更信号后，重新授权读取最新投影。
6. 移动端优先使用原生导航、按钮、菜单、Alert、Picker 和 Switch。

## 目录

- [`02-product`](02-product/product-definition.md)　产品边界、行为和用户故事
- [`03-architecture`](03-architecture/overview.md)　运行时、编排、恢复、安全和可观测性
- [`04-integrations`](04-integrations/mastra.md)　Mastra、AG-UI、assistant-ui、CubeSandbox、Open Connector 的实测
- [`05-platforms`](05-platforms/web.md)　三端实现策略
- [`06-contracts`](06-contracts/database.md)　数据库、API、事件、类型和错误
- [`07-experiments`](07-experiments/assistant/results.json)　探针、样本和结果
- [`08-decisions`](08-decisions/index.md)　架构决策记录
- [`09-tasks`](09-tasks/index.md)　158 张一小时任务卡
- [`10-plan`](10-plan/schedule.md)　十人排期、依赖、关键路径和风险
- [`11-acceptance`](11-acceptance/overview.md)　联合验收旅程
- [`12-open-decisions`](12-open-decisions/product-decisions.md)　仍需产品决策的项目

## Poteto 原则的落地

Foundational Thinking 先确定六个核心实体，Model the Domain 用状态机替代散落布尔值，Boundary Discipline 在模型、连接器、沙箱和客户端边界解析权限，Make Operations Idempotent 依赖稳定 actionId 和查单，Build the Lever 使用实验探针与校验器，Prove It Works 统计接收端副作用，Sequence Work into Verifiable Units 先做契约和夹具再做 UI，Experience First 保持单一协调助手和可收起详情区域。

## 当前验证快照

- `node docs/super-agent/09-tasks/validate-tasks.mjs`　158 张任务、10 条开发线、8 个里程碑通过。
- `node docs/super-agent/always-on/lab/verify.mjs`　150 项数据库回归、1,459 项离线基线通过。
- `node docs/super-agent/always-on/lab/verify-controls.mjs`　9 组 mutation control 全部拒绝错误变体并恢复通过。
- Mastra、AG-UI、assistant-ui bridge 在隔离安装目录复跑通过。
- CubeSandbox 本地容器探针通过命令、PTY、二进制文件和过期引用四项检查。
- Open Connector probe 通过权限隔离、稳定幂等键和撤销令牌检查，并复现 SDK 默认重试造成两次写入。

`pnpm checks` 当前还有两个与本次文档无关的基线状态问题。动态 import 规则已修复，剩余是仓库既有未引用导出基线需要由维护者决定是否运行 `node scripts/checks/no-unreferenced-exports.mjs --tighten`。本次没有改动该基线。
