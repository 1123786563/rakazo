# Astryx 与 StyleX 的适用范围

**建议保留为 Web 和 Electron 的可选呈现方案。** 首版让用户在已有会话中查看进度、批准操作和找回结果。优先复用 [Rakazo 消息卡](../../../apps/web/src/pages/shell/chat/message-cards.tsx#L57)、[ui-web](../../../packages/ui-web/package.json) 和[语义色](../../../packages/ui-tokens/src/index.ts#L274)。Expo 使用原生组件。实验没有改产品依赖。

[EXP-10](../07-experiments/EXP-10.md) 证明同一份 Astryx 页面能在 Chrome 和 Electron 中工作。把 Astryx 的 Web 按钮直接交给无 DOM 的 React Native 组件环境，Metro 可以打包，挂载按钮时却访问了缺失的 `document`。跨平台复用的对象应是服务端投影、操作语义和可访问文案。详见[三端矩阵](../05-platforms/shared-ui.md)。

## 上游和许可证

2026 年 12 月 24 日按 npm 发布元数据和 GitHub 仓库 API 核对。[版本、发布时间、依赖范围和维护快照](../07-experiments/surfaces/evidence/registry.json)保留了复核字段。[实装清单](../07-experiments/surfaces/evidence/build.json)来自隔离目录。下表中日期按 UTC 计，维护信号只说明此次取样前有推送，不能推定维护承诺。

| 组件                | 实测版本和来源                                                                                                                                                                | 许可证与维护信号                                                                                                                                                                          | 依赖边界                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Astryx Core         | [0.7.33](https://registry.npmjs.org/@astryxdesign%2Fcore/0.7.33)，12 月 22 日发布                                                                                             | MIT。[meta/astryx](https://github.com/meta/astryx) 未归档，12 月 24 日有推送                                                                                                              | React 和 React DOM 均要求 19 或更高版本，StyleX 要求 `^0.19.0`。该版本未列出原生入口           |
| CLI 与中性主题      | [CLI 0.7.33](https://registry.npmjs.org/@astryxdesign%2Fcli/0.7.33)、[theme-neutral 0.7.33](https://registry.npmjs.org/@astryxdesign%2Ftheme-neutral/0.7.33)，12 月 22 日发布 | 均为 MIT，同一仓库                                                                                                                                                                        | 主题精确依赖 Core 0.7.33。实验固定三者同版。查询时 npm 的 `latest` 均为 0.7.34，未将它计入实测 |
| StyleX 与 Vite 插件 | [stylex 0.19.2](https://registry.npmjs.org/@stylexjs%2Fstylex/0.19.2)、[unplugin 0.19.2](https://registry.npmjs.org/@stylexjs%2Funplugin/0.19.2)，11 月 12 日发布             | 均为 MIT。[meta/stylex](https://github.com/meta/stylex) 未归档，12 月 23 日有推送。两包标记同一[源码提交](https://github.com/meta/stylex/commit/d7e6174c5384c64b87bc5fde1f57eedd7c11c5aa) | 构建期编译布局，插件声明 `unplugin ^2.3.11`。未验证在 Rakazo 现有构建配置内与其他变换共存      |

若分发代码，保留对应的 MIT 版权与许可文本。主题打包的字体和其他传递依赖需分别核对，表中结论仅覆盖所列包。实验使用 [Electron](https://github.com/electron/electron)、[Expo](https://github.com/expo/expo) 和 [React Native](https://github.com/facebook/react-native) 进行对照，版本和各自包声明在实装清单中。

## 实际调用

| 层         | 本次调用                                                                                                                                                                                                                | 约束                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 设计与诊断 | 独立目录执行 `astryx init`、`astryx build`、`astryx template ai-chat`、`astryx component`、`astryx docs layout`、`astryx docs theme`                                                                                    | 先核对组件属性，再调整已有样例。CLI 只用于研发。分别检查产物和源码，单看产物会跳过 JSX               |
| 页面和主题 | [main.tsx](../07-experiments/surfaces/main.tsx) 引入 reset、组件 CSS、主题 CSS、字体和 `neutralTheme`。用 `Theme mode="system"`、`LayoutContent`、`ChatMessageList`、`ChatMessage`、`Card`、`Button label` 和 `onClick` | 中性主题只在实验中生效。产品需要将用户外观偏好与已有主题令牌对齐，不能向现有应用全局注入第二套 reset |
| 布局编译   | [Vite 配置](../07-experiments/surfaces/vite.config.mjs) 调用 `stylex.vite()` 和 `react()`。在栈组件上通过 `xstyle` 应用 `stylex.create` 的宽度、伸缩和居中规则                                                          | 源码检查提示优先用组件属性。保留这处声明用于验证 StyleX 编译。尚未证明新布局需要替换现有控件         |
| 投影和交付 | [同一读写逻辑](../07-experiments/surfaces/state.mjs) 分别接收浏览器事件和原生前台事件。[本机服务](../07-experiments/surfaces/fixture.mjs) 只传 `goal.changed`，客户端重读                                               | 服务、权限开关、接收方和静态报告是替身。Astryx、StyleX 和聊天渲染器均不决定授权、重试或交付成功      |
| 原生对照   | [RN 页面](../07-experiments/surfaces/native/index.js) 使用 `Button.onPress`、`Alert.alert`、`AppState` 和平台色。[反例](../07-experiments/surfaces/native/dom.probe.js) 直接挂载 Astryx Web 按钮                        | 不能把可打包、名称带 Mobile 或浏览器窄屏当作原生支持。未评估 WebView 方案                            |

## 自托管、替换与退出

依赖安装和上游核对需要联网或本地缓存。Vite 构建把组件、样式、主题和字体放进本地静态资源。实际读取在回环地址完成，Chrome 探针会将跨源资源请求计为错误。两端共用同一份构建，未配置厂商账号、授权服务、托管接口或 CDN。未验证所有开发工具在完全断网机器上的首次安装。

生产接入前，先在已有会话入口重做同一组批准、拒绝、过期、撤权和回执未知场景。若采用 Astryx，仅让一个独立页面负责映射和呈现。与 [assistant-ui](assistant-ui.md) 同时评估时只保留一个消息树和一条提交路径。回退时替换视图并移除该页的主题和构建插件，继续使用原投影和答复入口。实验未覆盖混合样式冲突、产品包增量、真实权限、系统辅助功能和设备外观。

## 补验后的采用条件

[锁定版本对照](../07-experiments/fusion/README.md)在同一个渲染器内实际运行了 assistant-ui 0.16.0、AG-UI 文本 schema、Astryx 0.7.33 和仓库 Vite 8.4.4 的四类转换。StyleX 放在最前或最后都通过了七个场景，禁用插件后布局声明缺失。此前的插件共存疑问已缩小到整站配置、CSS reset 影响和产物成本。页面初次接入仅按路由懒加载，禁止把全局 reset 重复应用于既有页面。正式产品切换仍由产品负责人决定。

## 套件补丁对照

2026 年 12 月 25 日将 Astryx 核心、CLI 和主题在隔离目录锁到 0.7.34。两轮各执行插件链前后两种启用方式和移除 StyleX 对照，四组各 7 个场景的交互记录与 0.7.33 一致。[结果和包摘要](../07-experiments/fusion/patch.json)。因 0.7.33 有更广的独立组件与原生负例覆盖，实施基线继续用 0.7.33。未测补丁版原生挂载或正式页面。
