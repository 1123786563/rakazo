# 终端实现分工

先阅读 [三端能力矩阵与降级方式](../05-platforms/shared-ui.md)，再查 [页面和路由](routes.md)、[共享组件](shared-components.md) 与 [设计令牌](design-tokens.json)。以 [真实 Mira 的功能对照](../01-research/feature-comparison.md) 区分实测行为和本项目建议。

| 平台     | 阅读路径                                                                                          | 实施约束与验证                                                                         |
| -------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Web      | [页面设计](../05-platforms/web.md)、[聊天协议](../02-technical-validation/assistant-ui-ag-ui.md)  | 按会话和授权代数隔离消息，窄屏详情可返回。浏览器没有桌面目录能力时只用主动上传         |
| Electron | [桌面设计](../05-platforms/electron.md)、[跨端试验](../02-technical-validation/cross-platform.md) | 渲染器复用 Web，主进程负责受限目录票和通知。关窗口、退出进程、丢失本地资源分别处理     |
| Expo     | [移动设计](../05-platforms/mobile.md)、[组件试验](../02-technical-validation/astryx-stylex.md)    | 原生导航、列表、文件和确认，复用命令、状态与语义令牌。推送只作唤醒，重新确认授权再显示 |
| 跨端     | [流程图](../03-architecture/system-overview.md)、[验收](../10-acceptance/scenarios.md)            | E10、E11、E12 和 E13 分别检查登录、移动审批、文件、离线设备。无真机时保留 PARTIAL      |

## 三个界面需要呈现同一件事

从原私聊查看最近一句摘要、当前等待原因、可执行操作和交付物。计划与分支只在用户打开详情时展开。桌面宽屏保留左侧导航、中间私聊和右侧任务详情，电脑预览与详情共用一个区域。手机按系统导航逐页进入，收到推送不自动执行审批。正式 UI 卡先复用已有组件，只有 [宿主隔离试验](../07-experiments/patch/README.md) 通过的独立页面才逐步引入 Astryx。

第一阶段的[报告卡片](../03-architecture/generative-ui.md)覆盖三端。Web 与桌面共用渲染逻辑，移动端只接原生目录。[E16 验收](../10-acceptance/scenarios.md)单列真机和并发条件。
