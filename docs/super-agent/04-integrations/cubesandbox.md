# CubeSandbox 接入

用户把一项工作交给主助手，在另一台设备接管浏览器，交还控制后仍能打开产物。建议把 TencentCloud/CubeSandbox 放在可选的远程 `SandboxProvider` 后面。默认关闭。未配置时使用已有电脑提供者，缺少对应能力时保留任务进度并明确告知需要电脑。[EXP-08](../07-experiments/EXP-08.md) 的判定为 **ISSUES**。

## 选型、维护和部署

2026-12-24 查得项目未归档，当日主分支有提交。服务端 `v0.9.1` 于 12 月 23 日发布。Node 包 `@cubesandbox/sdk@0.9.1` 的 `gitHead` 为 `0313a2b9`，服务端同号标签为 `b8cf6d32`。本轮将 SDK、CubeAPI、Rust 客体服务和代理测试统一固定在前者。部署时还要锁定模板镜像摘要、内核和节点架构。[版本原始记录](../07-experiments/computer/evidence/versions.json) · [发布页](https://github.com/TencentCloud/CubeSandbox/releases/tag/v0.9.1) · [Node 包源码](https://github.com/TencentCloud/CubeSandbox/tree/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node)

[主仓许可](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/LICENSE)为 Apache-2.0 并列出单独授权的第三方组件。Node 包声明 Apache-2.0。交付运行时镜像时逐项核对第三方许可、版权和声明。

可在支持 KVM 的 x86_64 或 aarch64 Linux 节点自托管。官方另提供 PVM 内核和 Kubernetes 部署路径。先用单节点验证模板，再验证跨节点。默认模板使用的 Go envd 与本次编译的可选 Rust `cube-envd` 是两套实现。使用哪一套取决于模板。[裸机](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/docs/guide/bare-metal-deploy.md) · [PVM](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/docs/guide/pvm-deploy.md) · [客体服务说明](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/README.md)

## 服务端适配

拟在 `packages/adapters/src/providers/computer/cubesandbox/` 内按配置动态加载 SDK。共享连接设置保存服务地址、认证引用和模板。能力由描述符声明。业务层持有 Rakazo 电脑 ID，适配器保存受空间和工作区版本约束的 `providerRef`。主助手沿用现有 Run、Attempt 和交付流程。

| 意图         | 上游接口与已知行为                                                                                                                                          | Rakazo 的责任                                                                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 开机与重连   | `Sandbox.create` 调用 `POST /sandboxes`。`Sandbox.connect` 调用 `POST /sandboxes/{id}/connect`，可恢复暂停实例。                                            | 创建前记录本次分配意图，未知结果先按已登记的实例或受控标签核对。重连前重验权限。只读查状态不能隐式恢复或续期。                                                                                                                                        |
| 命令与终端   | `commands.run` 和 `pty.create/connect/resize` 通过 Connect 流到客体 49983 端口。[实测](../07-experiments/computer/evidence/envd.json)断开后旧句柄仍可输入。 | 指定非 root 工作用户。区分退出码、超时和结果未知。每次输入都要校验当前租约。撤权时关闭已有通道，终止或隔离剩余会话并确认结果。                                                                                                                        |
| 屏幕与浏览器 | `getHost(port)` 只生成主机名。模板须运行图形服务和浏览器。                                                                                                  | 复用 [LinuxDesktopSandbox](../../../packages/adapters/src/computers/screens/linux-desktop.ts)、[桌面命令](../../../packages/core/src/node/desktop-runtime.ts#L1023)和[屏幕路由](../../../apps/api/src/routes/computer.ts)。CDP 限于客体回环。         |
| 工作区文件   | `files.write`、`files.read` 走 `/files`，支持字节和流。受限环境中写入新路径失败，已有文件可写。                                                             | 使用已有工作区路径约束，限制字节数，拒绝路径越界、链接逃逸和特殊文件。失败时保留原文件和明确错误。                                                                                                                                                    |
| 交付结果     | [实测](../07-experiments/computer/evidence/delivery.json)从命令生成的 CSV 到本地附件存储可读回相同内容。                                                    | 使用 [attach_file](../../../packages/adapters/src/runs/tools/run-tools-files.ts#L600) 与[附件版本事务](../../../packages/adapters/src/storage/thread-artifacts.ts#L44)。后台运行需另行提交目标结果和投递记录。不得把客体路径或临时 URL 当作最终交付。 |
| 续期与回收   | `setTimeout` 使用秒，命令超时选项为毫秒。`kill` 发出 `DELETE /sandboxes/{id}`。忙状态可能返回 503 和 `Retry-After`。                                        | 有效运行租约才能续期。先检查点再关机。删除未确认时保留引用与恢复任务，防止重复分配和遗留资源。                                                                                                                                                        |

依据 [Node 生命周期实现](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node/src/sandbox.ts#L515)、[PTY 接口](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node/src/pty.ts#L257)、[文件接口](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node/src/filesystem.ts#L109)与 [SandboxProvider](../../../packages/adapter-kit/src/interfaces.ts#L133)。

## 从观看到交还控制

1. 由 [Rakazo 电脑控制](../../../apps/api/src/computers/computer-control.ts)核对成员、空间、电脑、运行、显示和控制租约。模型输入和人工输入互斥。初次观看只发只读权限。
2. 接管时暂停助手对该显示的输入。事务更新持有者和世代后才签发短期能力。另一设备看到同一任务及接管状态。旧审批不得借接管扩大操作范围。
3. 到期、交还、换设备或成员失权时撤销旧能力，关闭旧 WebSocket 和终端。确认旧目标不可达后才复用显示槽。恢复助手前重读页面，已产生外部效果的动作进入查单。
4. Web 和 Electron 通过同一[屏幕代理](../../../apps/api/src/computers/screen-proxy.ts)获取视图与控制。Expo 使用受控屏幕视图和原生附件打开方式。移动端若无交互终端，只提供活动、暂停、审批和附件。禁用能力不能转成任意宿主命令。变更提交后用窄主题通知，前台和重连重新授权读取。

本地[真实浏览器按键结果](../07-experiments/computer/evidence/screens.json)与[双桌面测试](../07-experiments/computer/evidence/desktop.txt)只验证 Rakazo 容器。控制权的多端竞争和真机交接仍需联合验收。

## 网络和凭据

- CubeAPI 在无回调且未设 API 密钥时可放行。部署时开启管理鉴权并隔离管理端口。创建时显式传 `allowInternetAccess: false` 和 `network.allowPublicTraffic: false`。流量令牌限制代理入站。客体令牌另行验证。本轮真实 API 返回前者，未返回后者。[管理鉴权](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeAPI/src/middleware/auth.rs#L79) · [创建响应](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeAPI/src/services/sandboxes.rs#L1111)
- 仅服务端访问固定实例和允许的服务端口。管理、流量和客体令牌不进模型、客户端 URL 或日志。禁用宿主挂载、任意 metadata 和敏感环境注入。跨信任域使用独立实例。按模板限制 CPU、内存、根盘，并在应用层限制输出、归档和 PTY 缓冲。
- `updateNetwork` 使用 `PUT /sandboxes/{id}/network`，顶层传完整期望策略。传空对象会清除出站规则。应从授权重新计算所有字段，不能拼补丁。节点层放行项和 DNS 可能在关闭公网后仍然有效。[网络更新实现](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeAPI/src/services/sandboxes.rs#L1029) · [网络优先级](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/docs/guide/network-policy.md#L55)

## 恢复与启用条件

沿用[工作区恢复](../../computer-runtime.md#persistence)。暂停快照只做同提供者的恢复优化。暂停实例要独立清理。停机或迁移中的 503 按预算处理，状态未知时先查因。确认原实例不存在且有检查点后，按当前运行写权限和工作区版本切换到新实例。迟到的旧结果不能覆盖新工作区。无检查点时明确报告丢失内容，已提交的附件保持可访问。

正式启用前，在固定模板上复测真实创建、崩溃后认领、TTL、跨节点恢复、暂停清理、删除和无主实例回收。核实新路径写入、客体令牌、代理 WebSocket、旧通道断开、同节点隔离、DNS、IPv4 和 IPv6、重定向、管理网和元数据访问拒绝。最后在三端核对同一目标、控制权和附件摘要。任何一项未经验证的能力保持关闭。
