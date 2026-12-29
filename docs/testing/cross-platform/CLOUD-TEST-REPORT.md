# Rakazo Cloud 桌面和移动端本机测试（历史批次）

> 本页保留早期执行当时的结论。后续已安装 Android 专用模拟器并重新签名构建 iOS Release，两端均已实际运行。当前验收以 [测试报告](TEST-REPORT.md) 和 [跨端实测](INTEROP-REPORT.md) 为准。

后续 Web、Electron 和 iOS 的截图与 Maestro 结果见 [发布验收报告](RELEASE-ACCEPTANCE.md)。

本轮将 “clund” 按仓库中的 Rakazo Cloud 处理，目标为 `https://app.rakazo.com`。在本机 Electron 和 iPhone 18 Pro 模拟器实际打开 Cloud。桌面重新构建和移动 Metro 源码基线为 `7e1b141820831fc208d046d6b44160a8230e1b5f`。公开健康和认证能力接口均返回 HTTP 200。原始截图与日志保存在 `.tmp/cloud-client-qa/`。

| 验证                | 结果                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron 连接 Cloud | 使用全新临时应用配置，在未登录状态打开 Cloud 注册页，切换到登录页并保存截图。                                                                                                                  |
| Electron 离线专项   | 重建后 4 项通过，另有 62 项配置与离线恢复单测通过。使用测试服务器验证 Cloud 默认选中、保存请求与重选、服务器会话隔离及跨站重定向处理。                                                         |
| Expo iOS 连接 Cloud | 已安装的开发客户端通过 Metro 加载当前源码，`EXPO_PUBLIC_API_URL` 指向 Cloud。展示 Google、Apple、邮箱及通行密钥选项。进入邮箱注册，再切到邮箱密码登录。重启后重新显示 Cloud 欢迎页和邮箱入口。 |
| Expo 移动配置回归   | 3 个套件共 77 项通过，覆盖 endpoint、服务器切换和构建配置。                                                                                                                                    |
| Expo Android        | 未执行。本机未配置 Android 模拟器。                                                                                                                                                            |

本轮只操作未登录界面与公开健康检查，未提交真实账号、注册请求、支付或 Always-on 动作。未验证 Google、Apple、通行密钥的完整登录，也未验证云账号和 Goals 跨端同步。iOS 使用开发客户端，未验证 App Store Release 包。Cloud 在线服务的部署提交未核实。
