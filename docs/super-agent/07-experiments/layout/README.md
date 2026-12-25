# PoC-06 主助手三栏布局和三端复用

**结论为限域通过。** 同一份生产模式构建能在 Chrome 和 Electron 中操作。共享任务快照与答复逻辑也能驱动 React Native 组件。建议保留 Rakazo 的壳、消息与业务控件，按需接入 assistant-ui 摘要。Astryx 先用于独立页面。把它加载进已有文档会改变普通文字的排版，直接在无 DOM 的原生环境挂载 Web 按钮也会失败。

这是第二轮的布局实验，延续[首轮 EXP-10](../EXP-10.md)、[融合试验](../fusion/README.md)和[跨端试验](../surfaces/state.mjs)。不改变旧实验编号。以 `884741e882d84edc8deecb49c66a3de045816034` 和工作区中尚未提交的首轮材料为输入。复现需要保留这两部分。

![隔离生产构建的浅色页面。左侧是待处理会话与资料，中间是报告及唯一的答复入口，右侧是任务进度和核对记录。](evidence/screens/web-light.png)

[样式与选型依据](../../02-technical-validation/astryx-stylex.md) · [三端路由](../../04-platforms/routes.md) · [组件边界](../../04-platforms/shared-components.md) · [令牌数据](../../04-platforms/design-tokens.json)

## 假设与判据

1. 一个会话正文能在三栏和单栏间连续操作。缩放时保留批注和核算展开状态，任务与电脑互换，正文没有横向溢出，输入框仍在底部。切换明暗后前景和背景都变化，刷新保留显式选择。关闭菜单和确认框应归还焦点。
2. 只更换客户端可以得到相同结果。一个来源允许只保存一份，拒绝、取消、过期和失权均不能保存。已受理但查不到回执时显示待核对，不能重发。每个跨端场景要求两个 DOM 观察者都撤下过期按钮。
3. 同文档接入不得改变既有控件和普通排版。用宿主单独加载、后载 reset、去掉 reset、先声明层顺序、独立子文档五种方式在两套主题中测量。任一已采样属性改变即否决该方案的完全隔离假设。
4. 区分编译成功和可用。移除 StyleX 应暴露缺失的布局声明与运行时失败。原生直接复用 Web 按钮若遇到浏览器全局变量错误，改为共用数据和事件、保留原生控件。两个反例都需要稳定复现。

## 复跑

在仓库根目录执行。已有根目录和 Web、desktop 工作区依赖，Electron 包已安装对应二进制。需要能启动图形会话的 macOS、Bash、Node、npm 和本机 Chrome 或已缓存的 Playwright Chromium。npm 读取公开注册表或已有缓存。实验不读取产品账号、数据库或运行中的产品服务。

只核对已归档的记录和源文件可以离线运行前两条命令。后续命令在临时目录中各自安装隔离依赖、提取并严格编译中文、运行类型检查和无 DOM 挂载对照、生成启用与禁用 StyleX 的两份生产构建、执行 doctor 和交互验证。每个场景开新的回环服务与浏览器上下文，桌面按场景使用新用户目录。每轮日志的第一行是独立目录，最后一行是记录目录。

```bash
set -euo pipefail
lab=docs/super-agent/07-experiments/layout
node "$lab/tokens.mjs" --check
node "$lab/compare.mjs"
base=.tmp/sa-audit/phase2/layout
mkdir -p "$base"
logs=$(mktemp -d "$base/logs.XXXXXXXX")
bash "$lab/reproduce.sh" | tee "$logs/one"
bash "$lab/reproduce.sh" | tee "$logs/two"
one=$(head -n 1 "$logs/one")
two=$(head -n 1 "$logs/two")
node "$lab/compare.mjs" "$one/records" "$two/records"
```

[复跑脚本](reproduce.sh)只在临时目录写依赖、转译文件、独立浏览器配置和静态资源。排错先看该轮的 `npm.log`、`native.log`、`disabled.log`、`first.log` 和 `doctor-*.log`。要手动操作，执行 `(cd "$two/web" && node fixture.mjs)`，在本机回环地址的 41290 端口打开根页面。关闭进程即清除合成服务状态。不要把回环服务用于产品部署。

## 实际输入与版本

[三条合成记录](../surfaces/sources.json)的发布日期是 2026 年 12 月 1 日、8 日和 16 日，间隔依次为 7 天和 8 天。用户想比较更新并保存一份仅自己可见的报告。日期核算、本地批注和预览均可操作。审批版本在故障场景从 1 切到 2。一次只有一个合成目标、一个待批动作和一个发起者。没有吞吐量或延迟比较。

| 来处                                                                                           | 实际参与的版本和用法                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [仓库 Web](../../../../apps/web/package.json) 和 [桌面](../../../../apps/desktop/package.json) | Vite 8.4.4、React 与 React DOM 19.3.1、plugin-react 6.3.1、Rolldown Babel 0.3.2、Lingui 6.13.0、Tailwind 4.3.5、ui-web 和 ui-tokens 0.1.0。Electron 45.7.0 内含 Chromium 156.0.8078.129                                                               |
| [首轮依赖](../surfaces/package.json) 和 [本轮补充](reproduce.sh)                               | Astryx Core、Neutral、CLI 均为 0.7.33，StyleX 和 unplugin 0.19.2，assistant-ui/react 0.16.0、assistant-ui/core 0.3.46、AG-UI Core 1.0.7、Zod 4.3.6。临时依赖目录还装有 Vite 8.4.6 和 plugin-react 6.4.0，[构建器](build.mjs)实际从仓库 Web 解析工具链 |
| [原生组件树](../surfaces/native/package.json)                                                  | Expo 58.1.2、React Native 0.88.2、React 19.3.1、Jest 30.5.2、jest-expo 58.0.18、RNTL 14.1.1                                                                                                                                                           |
| [运行环境](evidence/two/environment.json)                                                      | macOS arm64、Node 26.15.1、Playwright 1.66.0、Chrome 159.0.8154.113。依赖的精确版本、npm 直接包完整性、锁文件和输入文件的 SHA-256 均在记录中。临时 npm 锁文件未分发，未来传递依赖的版本可能改变                                                       |

[入口](e2e/main.tsx)读入 Rakazo 的真实样式和控件。[页面](e2e/workspace.tsx)用 Astryx 和 StyleX 组织三栏。[准备步骤](prepare.mjs)只在临时副本里把[原有摘要](../fusion/summary.tsx)的内置 fallback 改为已编译的 Lingui 字典，保留消息、协议校验与只读 runtime。共提取 70 个中文消息条目。两个客户端读取同一组静态资源，由[合成服务](../surfaces/fixture.mjs)承接真实的回环 HTTP 和 SSE。

## 两轮结果

每轮 10 个场景、24 次布局采样和 18 张 PNG。启用插件的两轮均完成交互校验，页面错误和警告列表为空。表内的写入数指[接收端](../surfaces/fixture.mjs)保存报告的份数，拒绝会更新审批状态。结果待核对的场景刻意区分服务器已保存和客户端能证明已保存。

| [场景](replay.mjs)             | 关键动作与观察                                                                                                                                                                     | 每轮保存份数 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: |
| wide-reject                    | 搜索命中和空状态，收放侧栏，切换电脑，键盘打开菜单，切深色后刷新，Tab 保持在确认框内。Escape 和取消均未发出答复，拒绝后刷新仍没有旧按钮                                            |            0 |
| responsive                     | 七档宽度往返。抽屉和全屏页内均能放大电脑预览再返回。批注草稿和展开状态保留，提交批注不发出审批                                                                                     |            0 |
| stale                          | 旧版本收到 409，重新核对后收到 200，接收端仅出现第 2 版                                                                                                                            |            1 |
| uncertain                      | 接收端已保存，客户端显示待核对，没有成功文案或二次答复入口                                                                                                                         |            1 |
| revoked                        | 同时打开电脑与确认框后撤权，重读返回 403。只剩拒绝访问说明，表格、摘要和控件均卸载                                                                                                 |            0 |
| cascade                        | [五种加载方式 × 两种主题](cascade.mjs)都重现了预期的冲突或隔离结果                                                                                                                 |            0 |
| electron-save、electron-reject | 真正的 BrowserWindow 从隐藏窗口渲染页面，点击批准和拒绝。网页同步收到无正文信号并重读。确认 sandbox、contextIsolation 已开，nodeIntegration 已关，renderer 没有 require 和 process |         1、0 |
| native-save、native-reject     | [RN 组件](../surfaces/native/host.probe.js)捕获 Alert 后运行原回调。真实 HTTP 写入唤醒 Chrome 和 Electron 两个观察者，三处结果一致                                                 |         1、0 |

[渲染器脚本](replay.mjs)在字体和布局稳定后读取边界框，按 CSS 像素取整。文档的 `scrollWidth - clientWidth` 在 24 个状态均为 0，局部边界允许 1 像素取整误差。七档正文实测如下。宽度是相邻栏之间的剩余空间，左右占位包含分隔线。

| 视口宽度 | 320 | 390 | 759 | 760 | 1159 | 1160 | 1440 |
| -------- | --: | --: | --: | --: | ---: | ---: | ---: |
| 正文宽度 | 320 | 390 | 759 | 512 |  911 |  552 |  832 |
| 常驻栏数 |   1 |   1 |   1 |   2 |    2 |    3 |    3 |

### 看界面

- **Chrome**　[三栏浅色](evidence/screens/web-light.png)、[深色](evidence/screens/web-dark.png)、[外观菜单](evidence/screens/web-menu.png)、[电脑预览](evidence/screens/web-computer.png)、[审批](evidence/screens/web-dialog.png)。视口 1440 × 900，输出 2880 × 1800。
- **Electron**　[跟随系统深色](evidence/screens/electron-dark.png)、[切到浅色](evidence/screens/electron-light.png)、[电脑预览](evidence/screens/electron-computer.png)、[审批](evidence/screens/electron-dialog.png)。本机内容区 1280 × 801，输出 2560 × 1602。截图取自窗口的网页内容区。
- **窄屏 Web**　[聊天与草稿](evidence/screens/width-390.png)、[深色](evidence/screens/narrow-dark.png)、[任务页](evidence/screens/narrow-task.png)、[电脑页](evidence/screens/computer-390.png)、[中屏抽屉](evidence/screens/tablet-drawer.png)、[中屏电脑](evidence/screens/computer-760.png)。仅调整浏览器宽度。
- **宿主对照**　[原控件](evidence/screens/host-alone.png)、[后载 reset](evidence/screens/host-late.png)、[预声明层](evidence/screens/host-ordered.png)。截取同一组控件。

### 反例与限制

- [禁用 StyleX](negative.mjs)后 Vite 仍成功退出。打开页面时出现 `Unexpected 'stylex.create' call at runtime`，答复入口为零。启用后布局声明出现在 CSS。首轮正常构建中最大脚本为 845134 字节，Node gzip 为 254787 字节，触发 Vite 500 kB 提醒。只测整块实验脚本，不能推断产品增量。
- 两种主题下，后载 reset 让输入上边框从 1 像素变为 0，主按钮背景变透明。预声明层后，抽检的控件恢复，段落仍从 16 像素缩为 14。独立文档才使所有采样属性保持一致。Astryx 的产物检查 15 项通过，源码检查另报一项混用警告，涉及样式 7 处、组件 8 处和图标 23 处。宿主探针和现有组件特意保留。
- [无 DOM 对照](../surfaces/native/dom.probe.js)两轮均命中 `document is not defined`。RN 端复用[状态逻辑](../surfaces/state.mjs)，没有运行模拟器、真机或真实系统 Alert。未验证推送、系统深链、手势、真实键盘或读屏。
- 电脑画面来自合成表格，没有远程帧或控制权。没有调用产品 Web、桌面端到端套件或用户账号。没有生产数据库、真实授权、第三方写入、远程模型、重连恢复或多用户负载。独立生产模式构建不覆盖整站 PWA、签名应用、完整 Electron preload 或所有业务路由。

### 原始记录

| 内容                                               | 第一轮                                                                  | 第二轮                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 输入、工具版本、原生负对照、doctor 摘要和图片指纹  | [environment](evidence/one/environment.json)                            | [environment](evidence/two/environment.json)                            |
| 交互、几何、消息、信号、客户端结果和服务端接收记录 | [interactions](evidence/one/interactions.json)                          | [interactions](evidence/two/interactions.json)                          |
| 控件与文本的逐项样式                               | [cascade](evidence/one/cascade.json)                                    | [cascade](evidence/two/cascade.json)                                    |
| 启用编译器的模块、资源字节和摘要                   | [first](evidence/one/first.json)                                        | [first](evidence/two/first.json)                                        |
| 移除编译器与浏览器错误                             | [构建](evidence/one/disabled.json) · [异常](evidence/one/negative.json) | [构建](evidence/two/disabled.json) · [异常](evidence/two/negative.json) |

[归档程序](evidence.mjs)提取每轮实际环境。[对比程序](compare.mjs)拒绝同一目录或相同采集时间，检查两轮的源文件、客户端版本、场景、答复序列、接收记录、样式和布局。截图逐张核对尺寸与 SHA-256。两轮 18 张中有 17 张逐字节相同，归档只放一份。[首轮审批](evidence/one/web-dialog.png)与[第二轮审批](evidence/screens/web-dialog.png)保留各自原图。两轮对话框位置及大小一致，不要求两次栅格化后每个像素相同。脚本输出 PASS 表示已复现上述预期，也包含会失败的接入方式。
