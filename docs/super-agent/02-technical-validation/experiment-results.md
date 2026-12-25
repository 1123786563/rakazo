# 九项选型验证与十二组基础试验

**首版复验**　[Pi 原生路径](../07-experiments/pi-first/README.md)覆盖模型规划、两组并行、局部失败、等待审批中止 API 与恢复后交付。Mastra、工作流和厂商工具的早期实测继续作为[可选兼容证据](../05-contracts/enterprise.md)。复核首版不需要安装这些实验依赖。

以下是两个编号体系的对应清单。每行链接到实跑的代码、环境、输入、正常与失败判据和证据位置。生产签收条件见 [M0 与发布清单](../10-acceptance/release-checklist.md)。外部版本见 [精确包和补丁](dependency-versions.md)。最早的 [EXP-01 至 EXP-12](../07-experiments/index.md) 保留当时的结果。

| 编号                            | 核心问题和实际执行                                                                                                                                          | 已知事实与决策                                                                                                                                                              | 未验部分                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [PoC-01](assistant-ui-ag-ui.md) | 官方适配、增加顺序检查、external store 对比。Chrome 真实流与组件，重复、换会话、附件、多轮和审批                                                            | 原始路径复现不一致。受保护的外部状态符合现有所有权。见 [24 条逐例原迹](../07-experiments/transport/trace.jsonl)                                                             | 全量历史组件、企业自定义和正式弱网           |
| [PoC-02](mastra-runtime.md)     | 同模型、同三来源任务。Mastra 替换、Mastra 流程加 Pi、仅提案加 Pi。每路 12 次本地模型                                                                        | 三者都能交付。[补验 D](../07-experiments/pi-first/README.md) 取消额外 SDK 后仍能交付，首版采用 D。[对照源码](../07-experiments/alternatives/README.md)                                    | 真实供应商的并发额度、开放型任务分布         |
| [PoC-03](event-bridge.md)       | Mastra 结构化流经领域事件、AG-UI SSE 到 React，异常重排和历史恢复                                                                                           | 明确区分 runId、消息、工具和传输位置。已授权快照可重建，显示事件不能驱动业务终态。[复跑](../07-experiments/transport/README.md)                                             | 代理层断流和真实浏览器后台节流               |
| [PoC-04](cubesandbox.md)        | SDK、CubeAPI、真实客体和独立 Linux 桌面分段。补做 [抢占与孤儿](../07-experiments/contention/README.md)                                                      | 同资源只有一位写者，旧 PTY 可写及新文件 403 仍阻止放开能力                                                                                                                  | 同一 KVM 节点全程、生产模板、真实网络和计费  |
| [PoC-05](open-connector.md)     | 上游源码与 v1.13.0、真实 HTTP 网关、PG、OAuth 签发与回调、Mastra 工具                                                                                       | 无跨实例协调刷新两次，锁内重读一次。服务与 SDK 许可不同。[复跑](../07-experiments/connector/README.md)                                                                      | 真实 SaaS 颁发方、商业交付资格               |
| [PoC-06](astryx-stylex.md)      | Web、Electron 构建与交互，原生组件树。三栏、对话、详情、电脑、暗色、菜单和窄屏                                                                              | 插件关闭和宿主字号污染均可复现，纯 Web 组件无法原样装入 RN。[布局记录](../07-experiments/layout/README.md)                                                                  | 正式分发应用、设备级无障碍、手机真机         |
| [PoC-07](cross-platform.md)     | 桌面创建后退出，浏览器加入，第三会话决定后浏览器下载。另有 [本机离线](../07-experiments/handoff/evidence/offline.json)                                      | 三个独立登录共用同一目标与版本。移动证据为 RN 测试组件及 iOS 模拟器浏览器。电脑离线等待，源变化须重确认                                                                     | 两个独立实体设备和原生安装包、推送与深链     |
| [PoC-08](super-agent.md)        | 三份合成原文、真实 Pi 工具和 MLX，两个独立子 Task、Run 和受限工具，局部失败、汇合、附件、审批与 [进程中断](../07-experiments/handoff/evidence/restart.json) | 修正后七轮交付字节一致。原提示允许一组。[资料选择对照](../07-experiments/handoff/partition/README.md)另跑 72 次推理和三轮交付。[指标](../10-acceptance/agent-evaluation.md) | 同一正式服务链的全程重启、开放目标和生产效果 |
| [PoC-09](../07-experiments/a2ui/README.md) | Pi 提案、AG-UI 活动、A2UI 1.0、assistant-ui、桌面和原生目录 | 交错消息复现串卡，精确绑定修正。旧 RPC 经实测拒绝嵌套新请求 | 真机、生产答复并发和正式构建 |

## 怎样解释结果

阶段一的 EXP-01 建立聊天、恢复、权限与任务基线。EXP-02、03、07 支撑 PoC-01 至 03，EXP-04、05、06、11、12 补充编排、并发、恢复和交付，EXP-08 至 10 对应电脑、连接和界面。每个后续试验只增加其实际覆盖的条件。无法由“分别测过三个层”推导“这三个层在同一个已部署系统中已确认可用”。

旧的裸 Mastra 快照复跑导致两笔效果。新 A、B、C 路径共用单写端后均能做到一次。差异来自效果保护与检查点分工。这个对照支持由 Rakazo 保持唯一执行权的决策，不能用来评价框架本身绝对可靠与否。
