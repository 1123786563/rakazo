# 增量文件与依赖方向

本轮只写设计、隔离原型、契约候选与开发计划。下列路径为开发目标。已有与拟建的精确区分见 [81 个装配关系](../08-planning/coverage.md) 的源数据 [mounts.atBaseline](../08-planning/backlog.json) 和 [文件写入顺序](../08-planning/file-ownership.md)。装配关系允许同一路径对应不同工作，不能把关系数当作文件数。

## 目标目录

```text
packages/
  contracts/src/super-agent/             计划与证据结构、可见事件、客户端解析
  core/src/super-agent/                  有界图、决策、去重、核验与错误分类
  db/
    prisma/                              四张增量表、约束、索引和 RLS
    src/super-agent/                     同事务版本、计划、步骤、证据与删除资格
  adapter-kit/src/                       中性端口，沿用现有类型和执行上下文
  adapters/src/
    runs/assembly/                       将主助手挂在现有 Run 组装处
    runs/turn/                           透传许可、取消与上下文预算
    super-agent/                         协调、派发、恢复与提案翻译
    providers/computer/cubesandbox/      SDK、租约和受限输入
    providers/integration/open-connector/ 工具发现、授权、刷新和查单
  chat-ui/src/                           已授权消息与交付视图的共享状态
  ui-web/src/                            Web 组件
  ui-tokens/src/                         跨平台语义令牌
  testkit/src/super-agent/               试点、替身和场景验证
apps/
  api/src/                               原有 RPC、身份、订阅和电脑网关
  worker/src/                            原有后备作业注册
  web/src/pages/shell/                   对话入口和任务面板
  desktop/src/                           受限主进程桥与本地文件句柄
  mobile/                                Expo 路由与原生动作
```

**新增工作区包为零。** 共享契约与纯逻辑已有独立边界，业务执行、供应商适配、组件、数据和测试也均有归宿。现有 `apps/cli`、`apps/chrome` 沿用现有客户端能力。`apps/exact` 保持 alpha，营销站、认证主流程、基础模型目录和其他 Provider 保持原样。后续若出现独立发布、安全隔离或构建目标的实际冲突，重新写 ADR。可自托管连接器和沙箱部署在独立进程或节点，不要求本仓新增第二个执行服务。

## 需要改动的现有边界

| 挂载点                                                                                                                                                                                                                                 | 具体责任                                                  | 保持兼容的方法                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------- |
| [router](../../../apps/api/src/router.ts) 与 [app](../../../apps/api/src/app.ts)                                                                                                                                                       | 注册目标读取、命令、依赖注入和受控订阅                    | 对话继续 threads.send。旧端读到完整文本和原附件          |
| [run-assembly](../../../packages/adapters/src/runs/assembly/run-assembly.ts)、[run-runtime](../../../packages/adapters/src/runs/assembly/run-runtime.ts)、[run-model-turn](../../../packages/adapters/src/runs/turn/run-model-turn.ts) | 在现有 Pi 入口加入受限提案、上下文和工具许可              | 普通会话零额外规划调用。关闭提案器仍可完成已有任务       |
| [记忆工具](../../../packages/adapters/src/runs/tools/run-tools-memory.ts)                                                                                                                                                              | 写入口重验明确授权，禁止子分支自行记忆                    | 原用户范围不扩大，模型文字不作授权凭据                   |
| [后备作业](../../../packages/adapters/src/runs/wakeups/background-job-handlers.ts)                                                                                                                                                     | 登记按键恢复处理器                                        | 沿用已有 Graphile，禁止客户端和工作者新增周期查询        |
| [Prisma](../../../packages/db/prisma/schema.prisma)、[RLS](../../../packages/db/src/database/row-security.ts)、[销毁机器人](../../../packages/adapters/src/bots/child-bots.ts#L430)                                                    | 先准备兼容清理，再开始写入计划表                          | 混合版本期保持旧读写，条件外键测试必须通过               |
| [电脑注册](../../../packages/adapters/src/computers/computer-providers.ts)、[输入](../../../apps/api/src/computers/computer-control.ts)、[画面](../../../apps/api/src/computers/screen-proxy.ts)                                       | 读写分权，资源控制代次，每次使用重新核验                  | 无配置不宣告能力，拒绝只影响需要电脑的步骤               |
| [连接设置](../../../packages/adapters/src/integrations/integration-provider-settings.ts)                                                                                                                                               | 在统一配置登记已审查的 Provider、权限和能力               | 供应商包按配置动态加载，密钥只保存在受控秘密后端         |
| [Shell](../../../apps/web/src/pages/Shell.tsx)、[输入](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts)、[Vite](../../../apps/web/vite.config.ts)                                                                   | 入口切换、单一提交、受控样式编译                          | 原消息、路由和草稿保留。新视图失败时回到现有渲染         |
| [平台清单](../04-platforms/routes.md)                                                                                                                                                                                                  | Electron 重用 Web，移动端使用独立导航、文件预览与原生批准 | 同一命令和权限。无适配能力时只允许获权查看或回到另一设备 |

## 禁止的边

- Web、Electron renderer、Mobile 不得导入 db、adapters 实现或供应商 SDK，也不得从 UI 发布可改变业务终态的事件。
- contracts 不得依赖 ORM、Mastra、AG-UI、React。core 只操作领域值。db 不依赖 UI 和模型适配。业务用例只通过端口访问外部。
- 供应商实现不能导入受信入口替自己签署批准，不能维护第二份 Goal 或后台队列。共享视图不可引入 DOM 或 Electron 至原生 bundle。
- 包清单、入口、共享 schema 和锁文件纳入同一文件串行写入图。未写入正式基线的候选实验依赖只存在各实验目录。

## 首版与企业版目录边界

D03 把提案范围、回传校验和只读候选放在 `packages/adapters/src/super-agent/`，复用 Pi 和原有工具入口。D04 在原生任务域建设编排。D07 向同一入口注册连接器能力。首版不创建厂商 Agent 或流程目录，不为它们修改 manifest 与锁文件。企业版的适配位置、可选加载与权限检查详见[端口设计](../05-contracts/enterprise.md)。

## A2UI 装配

不新增工作区包。contracts 公开纯数据校验，core 从证据计算进度，adapters 的原 Pi 回合给出候选，API visible 与 stream 按授权装配，db 的原答复事务核对冲突。chat-ui 的 Web 子路径才可导入 A2UI SDK，原生只依赖共享动作和数据类型。apps/mobile/lib/assistant 放原生视图。[按卡逐项列出路径](../08-planning/a2ui.md)。
