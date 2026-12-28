# PoC-06 可以共享三栏页面，不能直接混用全局样式

**建议复用 Rakazo 的会话壳、控件和外观偏好。** Web 与 Electron 可以从同一份构建渲染主助手的三栏页面。Astryx 适合继续在独立页面验证。若业务只需要任务卡和详情栏，使用现有组件可以避免修改全站层叠顺序。Expo 共用投影和操作语义，保留原生导航与确认。

[原型和复跑命令](../07-experiments/layout/README.md) · [三端入口](../04-platforms/routes.md) · [组件归属](../04-platforms/shared-components.md) · [语义令牌](../04-platforms/design-tokens.json)

## 哪些代码在工作

| 边界                   | 已验证                                                                                                                                                                                                                                               | 不应由它承担                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Rakazo                 | [Web 样式](../../../apps/web/src/styles.css)、[ui-web](../../../packages/ui-web/src/index.ts) 的 Button、Input、SectionHeading、LogoAvatar 和 [ui-tokens](../../../packages/ui-tokens/src/index.ts) 进入隔离构建。真实搜索框能筛资料，按钮能打开面板 | 本轮没有挂载 Shell 或生产身份系统。保留既有线程、消息卡、业务写入、上传和受控下载                     |
| assistant-ui 与 AG-UI  | [首轮摘要](../07-experiments/fusion/summary.tsx)在临时副本接入已编译中文词典。EventSchema 校验合成文本，useExternalStoreRuntime 接收一条只读消息，MessagePrimitive.Parts 调用 Astryx Text                                                            | 仅一条摘要走此路径。没有第二个发送入口、远程模型或真实 AG-UI 流。工具权限、待批状态和结果来自授权投影 |
| Astryx Core 与 Neutral | [页面](../07-experiments/layout/e2e/workspace.tsx)组合 Layout、LayoutPanel、ChatLayout、ChatComposer、Dialog、Drawer、DropdownMenu 和 Theme。主题单选读取用户偏好，跟随系统时读取宿主明暗值                                                          | 主题不拥有用户偏好。根 Theme 的作用不能靠组件树边界推断。中性主题的排版与 Rakazo 有差异               |
| StyleX                 | [构建器](../07-experiments/layout/build.mjs) 使用 `stylex.vite()` 编译布局，保留仓库的 React、Lingui Babel 宏、Lingui 和 Tailwind 链。断点从令牌提案读取                                                                                             | StyleX 没有隔离全局 CSS。公共控件尺寸仍由 size 确定。CSS 静态提取不能证明浏览器交互正确               |
| React Native           | 原生组件和两个 DOM 渲染器使用同一个 [useProjection](../07-experiments/surfaces/state.mjs)。Jest Expo 在无 DOM 的组件树调用真实回环 HTTP                                                                                                              | Alert 由测试接收，未测系统呈现。Web 按钮挂载依赖 document，窄屏浏览器不能证明原生可用                 |

## 同页加载的反例

[入口](../07-experiments/layout/e2e/main.tsx)先渲染或加载宿主所需模块。[探针](../07-experiments/layout/cascade.mjs)在每次重新导航后的新文档测量宿主的普通标题、段落、两个 Rakazo 按钮和输入框。应用外观分别为浅色和深色。等字体加载完毕后逐项读 `getComputedStyle`。下面给出浅色读数，尺寸单位为 CSS 像素。字号与行高用斜线分隔。段落行高按一位小数显示。

| 查询参数 `controls`                                                   | 组合                                      | 输入上边框 | 主按钮左内边距与背景 | 普通 h2 | 普通 p |
| --------------------------------------------------------------------- | ----------------------------------------- | ---------: | -------------------- | ------- | ------ |
| [alone](../07-experiments/layout/evidence/screens/host-alone.png)     | 只有宿主控件                              |          1 | 10，墨色             | 16/24   | 16/24  |
| [late](../07-experiments/layout/evidence/screens/host-late.png)       | Tailwind 先确定层级，后载 Astryx 和 reset |          0 | 0，透明              | 20/28   | 14/20  |
| no-reset                                                              | 同一加载顺序，移除 reset                  |          1 | 10，墨色             | 20/28   | 14/20  |
| [ordered](../07-experiments/layout/evidence/screens/host-ordered.png) | 先声明层顺序，保留 reset                  |          1 | 10，墨色             | 16/22.4 | 14/20  |
| frame                                                                 | 宿主不加载 Astryx，子文档加载完整实验页   |          1 | 10，墨色             | 16/24   | 16/24  |

[两轮原始读数之一](../07-experiments/layout/evidence/one/cascade.json) · [第二轮](../07-experiments/layout/evidence/two/cascade.json)

后载 reset 让已有按钮丢失背景和内边距，输入框失去边框。只移除 reset 仍会改变普通标题和段落。按 Astryx 0.7.33 的 `astryx docs styling-libraries/tailwind` 先加载[层顺序](../07-experiments/layout/layers.css)，保留宿主原来的 Tailwind 变量，不引入 `tailwind-theme.css`。两个主题下三个控件的采样值都恢复了，但 h2 的行高和文字颜色、p 的字号和字体仍然变化。

这组结果否决了“按路由懒加载就能避免污染”的假设。选中路由后，样式仍属于整个文档。若要采用 Astryx，先验证独立文档或实测能隔离排版的方案。对照中的同源 iframe 只用于区分 CSS 作用域，不提供跨账号隔离，也没有验证嵌套键盘导航、访问控制或产品内容安全策略。

## 复跑时怎样比较包体

同一报告卡分别使用 Node 26.13.1 和 26.15.1，交叉使用已有安装与锁文件新安装，每种组合重建两次。固定安装切换 Node 时，基线 3 个、共存 15 个未压缩资源的摘要都相同，逐文件 gzip 后大小却有差异。固定 Node 更换安装目录时，共存资源只有 10/15 摘要相同，无法把差异归因于某一个包。

四组中共存版本相对基线的 gzip 增量范围是 JS 105,590–105,988 字节、CSS 59,278–59,452 字节、字体 70,608–70,611 字节。这是隔离卡片构建，不等于整站流量。在同版本同安装下核对未压缩摘要，再比较压缩增量。宿主正文由 16 px 变为 14 px 属于可见回归，即便体积达标也要阻止全局样式进入共享界面。

## 编译、交互与退出

- **编译。** [禁用样本](../07-experiments/layout/evidence/two/disabled.json)也能生成静态文件。它缺少本页的 StyleX 宽度声明。Chrome 打开后[运行时报错](../07-experiments/layout/evidence/two/negative.json)，答复按钮为零。[启用样本](../07-experiments/layout/evidence/two/first.json)同时保留主题、宏译文、宿主工具类与消息组件。插件位置沿用[首轮两种顺序对照](../07-experiments/fusion/README.md)，本轮只需前置和移除两种构建。
- **工作区。** [Mira 的脱敏观察](../01-research/mira-product-analysis.md)提供稳定导航、单一联系人和可关闭辅助区的依据。原型保留一个聊天正文。电脑与任务详情互换，打开预览不会多出第四栏。选择 248 和 360 作为左右栏宽度，三栏起点 1160 时正文剩 552。降到 1159 时详情改抽屉，正文变为 911。降到 759 时导航也转入单独视图。实际触发和截图见[两轮记录](../07-experiments/layout/README.md)。
- **退出。** 用已有消息卡和右栏替换实验页，撤下该页的 Astryx 主题和 StyleX 编译入口。若只移除插件却继续执行 `stylex.create`，会重现上述启动失败。保留授权读取和命令入口。已经处理的审批不得在切换实现时重新出现。
- **上线前缺口。** 未验证整站 PWA、其他路由的输入控件与排版、真实身份和目标 RPC、宿主权限、输入法、大字号、读屏或设备安全区。构建包含超过 Vite 默认告警阈值的独立脚本。它的大小不等于产品新增下载量。依赖许可和字体分发沿用[首轮核对范围](../04-integrations/astryx-stylex.md)，本次没有重新审计传递依赖。
