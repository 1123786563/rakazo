# Rakazo 本机客户端测试（历史批次）

> 本页保留早期执行当时的结论。后续已安装 Android 专用模拟器并重新签名构建 iOS Release，两端均已实际运行。当前验收以 [测试报告](TEST-REPORT.md) 和 [跨端实测](INTEROP-REPORT.md) 为准。

目标是在同一台 Mac 上实际启动客户端，执行可观察的冒烟测试并保存证据。测试基线为 `33312b8409433877428d6ddbd4e209ac98e08fad`。本地工件位于 `.tmp/cross-platform-qa/local/`。本轮使用临时 PostgreSQL、本地 API 和合成账号。Web 套件退出后，测试启动器回收了 API 和数据库。

| 客户端         | 本机结果                                                                                                                                                     | 证据                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Web            | 浏览器连接本地 Vite，Rakazo 标题出现，页面内容为空。Playwright 认证套件执行 9 项，0 通过、9 失败。已保存 9 份 Trace。                                        | web-auth.png、web-browser-diagnostics.json、web-final.log、web-artifacts/                 |
| Electron macOS | 本机构建并运行 42 项，41 通过、1 失败。成功覆盖本地堆栈启动、连接已有实例、保存、恢复和隔离会话。                                                            | desktop-full.json、desktop.log、03-connected-instance.png、desktop-smoke.png              |
| Expo iOS       | iPhone 18 Pro 模拟器已启动。已安装的开发客户端通过 Metro 加载当前工作树 JavaScript，连接本地 API。验证了加载认证选项、从注册转到登录、拒绝不存在的合成账号。 | ios-signup.png、ios-signin.png、ios-negative-enter.png、ios-negative-enter.txt、metro.log |
| Expo Android   | 未执行。本机 Android SDK 仅有 platform-tools 和许可证目录，设备工具未发现可启动的 Android 模拟器。                                                           | android-inventory.txt                                                                     |

## 诊断

- Web 初次运行与用于预览的 Vite 实例冲突。关闭冲突进程后，Playwright 又发现锁定版本的 Chromium headless shell 缺失。安装正确版本后重跑。浏览器控制台报 `ReferenceError: process is not defined`，Playwright Trace 精确定位到 `packages/core/src/deployment/self-update.ts:6:54`。浏览器根节点没有渲染子元素。
- Electron 的 macOS preload 接口包含 `macApps`、`speech` 和 `tray`。冒烟用例在核对固定清单时失败，本机单独复跑与完整套件结果一致。
- iOS 初次打开时提示 `No script URL provided`。启动本机 Metro 后重开，进入注册界面。等本地 API 就绪后点击重试，注册表单加载。测试账号登录收到 API 401，界面显示 `Invalid email or password`。
- iOS 独立原生 Release 构建停在 SwiftPM 获取 OpenIAP，等待约十分钟后中止。已安装开发客户端的原生二进制提交未核实。本轮移动端结论覆盖当前 JavaScript 与已安装的原生壳。

## 范围

本轮验证客户端启动、桌面连接和安装流程、以及若干认证场景。跨端同账号状态同步、真实资金操作、Android 和 iOS Release 冒烟没有通过证据。产品源码和测试断言均保持原状。
