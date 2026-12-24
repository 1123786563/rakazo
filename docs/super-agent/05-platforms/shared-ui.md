# 一个助手，三端接续同一份委托

用户在电脑交代目标，离开后用手机批准保存，回到电脑应能看到同一版报告和保存结果。三端共用会话、目标、待批动作和交付凭据的含义。Web 和 Electron 复用页面，Expo 用原生控件。首版沿用 Rakazo 的消息和卡片入口。Astryx 与 StyleX 的可用范围见[集成判断](../04-integrations/astryx-stylex.md)。

## 三端矩阵

下表是接入方案。最后一列限定了 [EXP-10](../07-experiments/EXP-10.md) 能证明的部分。

| 用户动作 | Web | Electron | Expo / React Native | 本次证据 |
| --- | --- | --- | --- | --- |
| 打开同一委托 | 保留会话和目标标题。宽屏并排查看会话、报告，窄屏从报告返回会话 | 复用同一 Web 包。宿主校验深链后定位，页面重新鉴权 | 原生导航进入会话，详情单独打开。返回时保留展开状态 | Chrome、Electron 实际渲染。RN 在测试组件树中切换报告、返回。深链未测 |
| 切换外观 | 读取应用主题，使用 Web 语义色 | 宿主首帧与 Web 背景一致，允许应用偏好覆盖系统 | 系统色与移动主题，系统组件遵循系统外观 | Chrome 和 Electron 看到浅、深两套画面。原生只验证了编译 |
| 查看进度 | 折叠过程，只在展开后显示有依据的步骤 | 复用相同进度内容，关闭窗口不替用户确认 | 保持简短，长历史单独导航 | 三套渲染路径都能展开预设步骤。没有运行模型和工具 |
| 核对并答复 | 展示目的地、具体版本、谁可见、费用、能否撤销。允许和拒绝分开 | 同一命令，不新增宿主命令通道 | 先看报告，再用原生确认框选择批准、拒绝或取消 | Web 和 Electron 真点击。RN 测试替身捕获系统弹窗参数并触发回调 |
| 找回交付 | 在会话内重开报告。收到保存凭据后才显示已保存 | 重新打开仍按当前权限取同一结果 | 返回前台或打开通知时回读。缺少本机能力时保留可读结果 | 桌面和浏览器重载后读回。RN 组件提交后，两个真实渲染器各自回读。没有系统通知或真实资料库 |
| 收到过期卡、失权或缺回执 | 过期先回读再确认。失权清掉正文和操作。未知只给核对入口 | 同一规则，关闭窗口不推断成功或失败 | 原生页撤下旧操作，取消保持未决。无权访问时清理本地缓存 | Chrome 实测旧版、403 与未知。其余端的完整故障矩阵待验 |

## 一次答复如何同步

1. 从当前登录上下文重新读取允许展示的投影。首屏以报告名、版本、作用范围和可用操作为准。内部标识、授权令牌、策略版本和调试信息不进正文、通知或无障碍标签。
2. 客户端只提交用户选择和服务端先前签发的引用。沿用 [Always-on 的答复契约](../always-on/interfaces.md#接口契约和三端恢复)，携带稳定命令号、动作号、审批版本和预览摘要。服务端重新验证身份、目的地、有效期、预算和冻结内容。取消只关闭确认框。拒绝只结束该操作，保留有权查看的站内成果。
3. 后端提交后通过 [notifications.subscribe](../../../packages/contracts/src/threads/threads-rpc.ts#L323) 发窄范围的无正文变化信号。客户端重读并只接纳同一权限范围内的新版本。切换账号、空间或失权时清空旧数据。重连、重新聚焦、回到前台时补读，无定时轮询。AG-UI 增量可用于流式呈现，审批资格和交付结果必须来自授权读取。
4. 批准、接收方受理和交付可核实是不同事实。缺凭据时显示待核对，禁止自动重发。已读、关闭通知、退出客户端都不代替审批。对方已经答复时撤下旧卡。版本或目标改变时，展示新预览并重新取得同意。

## 代码入口和在研边界

| 共享面 | 现有入口 | 沿用的在研工作 |
| --- | --- | --- |
| 主题和外观 | [Web 与原生调色板](../../../packages/ui-tokens/src/index.ts#L274)、[Web 控件](../../../packages/ui-web/src/components/ui/button.tsx)、[移动外观](../../../apps/mobile/lib/appearance/appearance.ts#L49) | 使用原有语义色和 Lingui 文案键。实验用固定中文和中性主题，不新增产品主题开关 |
| 消息和答复 | [Web 消息卡](../../../apps/web/src/pages/shell/chat/message-cards.tsx#L57)、[Web 答复](../../../apps/web/src/pages/shell/composer/use-composer-actions.ts#L410)、[移动答复](../../../apps/mobile/lib/thread/thread-answer.ts#L19) | [Web 与桌面审批](../always-on/08-tasks/frontend/TASK-0153.md)、[手机审批](../always-on/08-tasks/frontend/TASK-0157.md)。新增页面只消费同一份待办，禁止另存审批状态 |
| 同步和恢复 | [桌面窗口权限](../../../apps/desktop/src/main/windows/app-window.ts#L548)、[Expo 根布局](../../../apps/mobile/app/_layout.tsx#L451)、[移动变更订阅](../../../apps/mobile/lib/api/roster-signals.ts#L214) | [版本接纳](../always-on/08-tasks/sync/TASK-0005.md)、[目标通知](../always-on/08-tasks/sync/TASK-0049.md)、[桌面深链](../always-on/08-tasks/sync/TASK-0077.md)。复用各端现有订阅 |
| 找回成果 | [会话同步](../../../apps/mobile/lib/thread/thread-sync.ts#L40)、[消息呈现](../../../apps/web/src/pages/shell/chat/message-view.tsx) | [Web 和桌面找回](../always-on/08-tasks/frontend/TASK-0156.md)、[手机找回](../always-on/08-tasks/frontend/TASK-0161.md)、[三端联验](../always-on/08-tasks/integration/TASK-0165.md) |

这些任务书描述接入责任。它们的完成度不能由样例推定。产品联验还要覆盖双端同时答复、移动端离线后被撤权、旧通知、真实接收方丢回执、原生读屏和大字号。若缺少当前版本或权限，客户端只提示重新读取，禁止沿用旧批准。
