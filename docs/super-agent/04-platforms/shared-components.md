# 主助手三端组件复用边界

**Web 与 Electron 可以复用同一份页面。Expo 可以共用任务投影、答复语义和令牌名。** 保留 Rakazo 私聊、现有发送入口、文件授权和原生控件。首版无需为所有会话加载另一套主题。判断依据是 [PoC-06 的隔离生产构建](../07-experiments/layout/README.md)和[首轮原生试验](../07-experiments/EXP-10.md)。下表对应[路由清单](routes.md)中的目标流程。

## 每个部件由谁负责

| 部件              | Web 与 Electron                                                                                                                                                                                      | Expo                                                                                                                                                | 本轮证据与实施边界                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar           | [ShellSidebar](../../../apps/web/src/pages/shell/sidebar/shell-sidebar.tsx) 继续管理空间与会话。按待处理优先增加目标分组                                                                             | 首页原生列表，进入私聊或详情                                                                                                                        | 原型的 [Sidebar](../07-experiments/layout/e2e/workspace.tsx) 使用真实 Rakazo Button、Input 和 LogoAvatar。只能筛选三份合成资料，没有换空间或搜索生产会话                   |
| Chat Content      | [消息视图](../../../apps/web/src/pages/shell/chat/message-view.tsx)、[业务卡片](../../../apps/web/src/pages/shell/chat/message-cards.tsx)和现有 composer 持有线程。assistant-ui 可按需渲染授权消息   | [Thread](../../../apps/mobile/components/thread/thread-screen.tsx) 和原生消息行，键盘与附件交给宿主                                                 | [Summary](../07-experiments/fusion/summary.tsx) 实际消费一个 AG-UI 文本片段并渲染一条消息。其余是 Astryx Chat 组件。批注只留在内存，未调用产品发送、模型或第二个运行时     |
| Task Detail       | 扩展[右栏状态](../../../apps/web/src/pages/shell/right-panel-state.ts)，步骤与成果使用当前授权快照                                                                                                   | 原生详情或 sheet。长历史独立打开                                                                                                                    | 原型使用 LayoutPanel、Drawer、全屏 Dialog，展示固定步骤和来自快照的三条资料。进度没有连接真实执行器                                                                        |
| Computer Panel    | 接回[现有电脑面板](../../../apps/web/src/pages/shell/computers/computer-panel.tsx)前分开授权只读和输入。Electron 不能从远程票据推导本机权限                                                          | 复用[电脑页](../../../apps/mobile/app/computer.tsx)的可见状态和释放逻辑，单设不会启动电脑的查看入口                                                 | 原型可以查看、放大、关闭和返回。画面是按合成数据绘制的表格，不能输入。没有取远程帧、接管、操作宿主机或启动沙箱                                                             |
| Dialog 与答复     | 首选 [ui-web Dialog](../../../packages/ui-web/src/components/ui/dialog.tsx) 和已有[答复入口](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts)。每次确认绑定当前审批版本和预览摘要 | [answerThreadMessage](../../../apps/mobile/lib/thread/thread-answer.ts) 配合系统确认框                                                              | PoC 用真实 Astryx Dialog 展示具体版本、受众、成本和可移除性。取消或 Escape 不产生写请求。原生仅用组件树捕获 Alert 按钮，再调用原回调                                       |
| Dropdown 与 Theme | 优先采用 [ui-web 菜单](../../../packages/ui-web/src/components/ui/dropdown-menu.tsx)和现有外观偏好。Astryx Theme 接收已解析的明暗值                                                                  | 系统菜单和 [Appearance](../../../apps/mobile/lib/appearance/appearance.ts)，原生颜色、字号与手势独立适配                                            | Astryx DropdownMenu 和单选组实际切换并保存外观。Electron 清除自动化媒体覆盖后再观测宿主主题。没有改产品设置                                                                |
| 信号、恢复与失效  | 复用[会话订阅](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts)，每个页面只保留一个当前登录代的读写者                                                                                      | [线程同步](../../../apps/mobile/lib/thread/thread-sync.ts)、前台恢复、[通知点击](../../../apps/mobile/lib/notifications/open-notification.ts)后重读 | [同一个 hook](../07-experiments/surfaces/state.mjs) 在浏览器与 RN 使用不同监听器。原生端发起答复时，浏览器和 Electron 收到同一无正文信号并撤下旧入口。尚未验证移动后台接收 |

## 一次批准只有一个写入者

1. 领域层提供当前可见的消息、版本、步骤、等待原因、允许动作和结果。页面持有筛选词、草稿、展开状态、焦点和主题偏好。不得从“步骤已完成”推断“已交付”。
2. 业务层用同一提交入口冻结并校验目标、运行、动作、审批版本和摘要。菜单、对话框、通知、快捷键均不直接执行工具。生产契约见 [goals.answer](../always-on/interfaces.md#L16)。原型的 `decision + expectedRevision` 只覆盖单报告内存接收端。
3. 回执未知时禁止乐观显示成功或自动重发。收到 409 先重读，让用户核对新版。另一端已处理时撤下确认框。403 撤掉正文和操作，切换账号、服务器或空间时清空作用域缓存，丢弃迟到结果。生产需要持久业务动作号和授权复验。
4. 如果不用 assistant-ui，原消息卡继续消费同一投影。停用 Astryx 时连同独立页面的主题、reset 和 StyleX 编译入口一起移除。回退不改服务端目标、审批和收据。

## 共享令牌的读法

[design-tokens.json](design-tokens.json) 是可校验的快照。源数据仍在 [ui-tokens](../../../packages/ui-tokens/src/index.ts)、[尺寸表](../../../packages/ui-tokens/src/layout.ts)和 [Web 字阶](../../../packages/ui-web/src/styles.css)。从仓库根目录运行 `node docs/super-agent/07-experiments/layout/tokens.mjs --check`。去掉 `--check` 可将重新计算的 JSON 打到标准输出。

| 字段                             | 解释                                                                         | 使用约束                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `appearance` 与 `colorOrder`     | 系统、浅色、深色是偏好，颜色数组按浅、深两项排序                             | 系统值解析后再选色。不要按数组下标把 system 当作第三套颜色                                                                            |
| `colors.*`                       | 21 个语义槽。每项给出 CSS 变量名、Web 与 Electron 的合并色、移动色           | 以 `background`、`sidebar`、`border`、`primary` 等角色取值。保留透明度和平台差异，不向原生传 CSS。Astryx Neutral 仍有独立字体和调色板 |
| `sizes`、`webElectron`、`mobile` | 控件尺寸、行高、圆角、字体和原生最大缩放。Web 正文为 14/20，移动正文为 17/22 | Web 按钮用 size，移动保留系统命中区域和动态字号。44 是已有触控目标值，窄屏截图没有验证真实触控                                        |
| `proposal`                       | 仅用于原型的 248 与 360 两栏宽度、760 与 1160 两个断点，单位为 CSS 像素      | 低于 760 时只显示当前页，760 至 1159 保留导航并按需开抽屉，从 1160 开始并排。应根据实际可用容器和大字号复核                           |

**不建议全局导入第二套样式。** [层顺序对照](../02-technical-validation/astryx-stylex.md)显示，预声明层能恢复样本控件，普通标题和段落的字体仍受影响。独立文档保护了本轮采样的宿主样式，尚未证明嵌入方式满足正式 CSP、焦点、辅助技术或登录隔离要求。

## 受控报告卡

Web 与 Electron 共用 assistant-ui 数据块、动态加载的 A2uiSurface 和现有语义令牌。Expo 使用 View、Text、Pressable 与原生无障碍标签。三端共用目标比对、内容校验、普通答复、撤权和回读策略。未协商或禁用时回到原消息和原问题。[三端实测](../07-experiments/a2ui/README.md) · [任务日历](../08-planning/a2ui.md)。
