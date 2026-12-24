# CubeSandbox 接入

把 TencentCloud/CubeSandbox 接成可选的远程 SandboxProvider。Rakazo 保有助手运行、权限、接管和文件交付。未配置 CubeSandbox 的部署继续使用现有计算提供者。首轮证据支持编写适配器，启用条件见下文。[EXP-08 复现记录](../07-experiments/computer/README.md)

## 产品与部署

选型对象是 TencentCloud/CubeSandbox 开源项目。npm 包 @cubesandbox/sdk 的仓库字段和发布标签都指向该项目。CubeSandbox 采用 RustVMM 与 KVM 提供 Linux 微虚拟机。Node SDK 及主项目采用 Apache-2.0。主仓 LICENSE 另列第三方组件，包括 kata-containers 和 cloud-hypervisor。镜像分发时随构建物核对第三方许可证及声明。[主仓](https://github.com/TencentCloud/CubeSandbox) · [许可证](https://github.com/TencentCloud/CubeSandbox/blob/node-sdk-v0.9.1/LICENSE) · [SDK 发布源码](https://github.com/TencentCloud/CubeSandbox/tree/node-sdk-v0.9.1/sdk/node)

SDK 容器探针固定 Node 包 0.9.1，对应提交 0313a2b9c4af114e8f3492b0d87ef76618145883。首次部署同时固定服务端发行版、模板镜像 digest 和节点架构。官方提供有 KVM 的 x86_64 与 AArch64 Linux 安装路径。PVM 是 x86_64 Linux 的另一条路径，需要切换到具有 PVM 支持的内核。部署可使用自管 Linux 机器，扩容可用官方 Kubernetes 方案。当前 Darwin arm64 的探针容器未暴露 /dev/kvm。[裸机部署](https://cubesandbox.com/guide/bare-metal-deploy) · [PVM 部署](https://cubesandbox.com/guide/pvm-deploy) · [Kubernetes 部署](https://cubesandbox.com/guide/kubernetes)

## 适配边界

| 操作 | Rakazo 接入 |
|---|---|
| 创建、重连、删除 | 由 packages/adapters/src/providers/computer/cubesandbox/ 中的适配器封装 Sandbox.create、Sandbox.connect、Sandbox.kill。通过共享连接设置提供端点、凭证、模板与能力，配置后动态加载 SDK。将实例 ID 存为带提供者类型的 opaque providerRef。 |
| 命令和终端 | 复用 SandboxProvider.execute 与 LinuxDesktopSandbox。明确指定模板内非 root 工作区用户。SDK 的命令和 PTY 用 Connect 流。提供者能力验证后，仍由 Rakazo 的 computer.terminalUrl 和控制租约授予人类终端。 |
| 文件与交付 | 文件流经 SandboxProvider 传输。工作区路径和归档走现有校验，运行产物由 attach_file 进入 Rakazo 附件接口。三端凭业务权限读取附件，API 校验文件大小并保留同一附件 ID。 |
| 浏览器和画面 | 用来自同一构建的 Rakazo Linux 镜像制作 Cube OCI 模板，先验证 init、envd、工作目录、端口就绪和 Chrome profile。官方桌面模板示范了 noVNC 的 HTTP 和 WebSocket，Rakazo 继续用共享桌面运行时来分配显示、抓图和接管，CDP 只监听客体回环。 |
| 桌面和移动客户端 | Web 和 Electron 复用 Rakazo 的屏幕代理和现有终端界面。Expo 用现有 WebView 读取屏幕和进行接管，文件走原生预览和下载。移动端先交付有界的命令活动与附件，交互 PTY 只在具备对应界面的客户端开放。 |

复用 [SandboxProvider](../../../packages/adapter-kit/src/interfaces.ts)、[LinuxDesktopSandbox](../../../packages/adapters/src/computers/screens/linux-desktop.ts)、[现有屏幕和终端路由](../../../apps/api/src/routes/computer.ts) 与 [attach_file 工具](../../../packages/adapters/src/runs/tools/run-tools-files.ts)。官方接口见 [Node SDK](https://cubesandbox.com/guide/tutorials/sdk/nodejs) · [OCI 模板](https://cubesandbox.com/guide/tutorials/template-from-image) · [桌面模板](https://cubesandbox.com/guide/integrations/ubuntu-desktop)。

## 接管、权限和资源限制

- Rakazo 的 Postgres 控制记录决定谁可以输入。模型或用户每次取得控制时绑定当前 computer、bot、run、输出显示和租约世代。人类输入只由活跃控制租约授权。切换、释放或到期时，服务端撤销旧能力并终止现有控制 WebSocket 和 PTY。旧帧以旧世代拒绝，显示槽复用前确认旧通道已关闭。只读观看可使用独立凭据。接管前暂停相应代理输入，释放后检查当前页面再续跑，避免重复执行结果不明的动作。[控制处理](../../../apps/api/src/computers/computer-control.ts) · [接管事务](../../../packages/db/src/threads/thread-takeover.ts)
- Cube 入站默认可凭沙箱地址访问。创建时明确设置 network.allowPublicTraffic=false。Cube 凭据、流量令牌和 envd 令牌保留在服务端。屏幕代理只连接当前实例对应且已授权的固定服务端口，使用 Rakazo 的可撤销能力处理 HTTP 与 WebSocket。重连使用当前租约和短期能力。浏览器地址、客户端和日志不包含提供者访问令牌。[公网访问控制](https://cubesandbox.com/guide/restrict-public-access) · [Rakazo 屏幕能力](../../../packages/core/src/node/screen-capability.ts)
- 默认关闭互联网出站。需要出网时，由 Rakazo 根据任务许可下发完整规则，限制批准的目标、协议和端口。Cube 的 updateNetwork 是全量替换，省略 allowInternetAccess 或 denyOut 会清除相应限制。验收覆盖 DNS、重定向、IPv4/IPv6、同节点沙箱和节点私网访问，以及撤销后旧连接的行为。禁止元数据、内部管理服务、宿主挂载与密钥注入。跨信任域用户使用独立微虚拟机，Team Computer 屏幕租约只协调已经共享工作区的进程。[出站策略](https://cubesandbox.com/guide/network-policy)
- 通过已验证的模板限制 vCPU、内存、可写根盘以及可用的进程限制，并按部署限制活跃电脑和屏幕数量。Rakazo 另外限制单次命令时长、日志与 PTY 缓冲、文件与归档体积及条目数。超过上限返回明确的失败状态。归档拒绝越界路径、软链接和特殊文件。保存通过 AgentHomeStore，任务和客户端只读取已授权的附件元数据和内容。[资源设置](https://cubesandbox.com/guide/dynamic-cpu-memory-resize) · [工作区持久化](../../computer-runtime.md#persistence)

## 过期与恢复

Cube 的 TTL 和 Rakazo 的 run／控制租约独立。SDK 创建和 setTimeout 使用秒，命令超时参数使用毫秒。Rakazo 只在持有效运行租约时续 TTL，读取状态不续期。先存 Rakazo 工作区，再由 Rakazo 决定停机。默认限时使用，首轮关闭来流量自动唤醒。Cube 暂停快照用于同提供者的快速恢复。长时间暂停实例仍需显式清理，不能把 TTL 当作已暂停实例的清理机制。[生命周期](https://cubesandbox.com/guide/lifecycle)

恢复时先检查实例和工作区版本。暂停或迁移期间的 503 按 Retry-After 有界重试，unknown 需读取故障原因。已确认的 404 才将原引用视为消失。存在可用检查点时，启动隔离的新实例，恢复和核对版本，再通过当前 fence 切换 providerRef。旧实例返回的结果不得覆盖新工作区。对执行结果不明的外部写操作，先确认状态再行动。若唯一工作区丢失且没有检查点，明确告知用户文件不可恢复。用户在任务尚未完成时仍能访问已提交的附件。[Rakazo 的工作区恢复约定](../../computer-runtime.md#persistence)

## 启用前验证

1. 在独立 KVM Linux 节点部署固定版本。用同一 OCI 模板验证未授权的入站被拒绝、服务端代理可升级 WebSocket、屏幕与终端可在浏览器和真机连接、CDP 未发布、禁止目标不可达。
2. 用本地合成网页触发可核对的变更。用 shell 生成二进制文件，走真实 attach_file，在 Web、Electron 和 Expo 上读取并比对内容。删除临时机器后从检查点恢复，再核对文件版本。
3. 两客户端争用控制时只接受当前租约。释放或到期后，已建立的旧屏幕输入和 PTY 必须停止。旧令牌、跨租户附件、路径越界、超配额输出和失效的实例引用均须失败。
4. 注入停止、节点不可达和 TTL 到期。记录冷启、恢复和附件到达的耗时。核对确认过的外部动作没有被重复执行，并检查过期及未被数据库引用的机器是否清理。

EXP-08 已通过 SDK 线协议探针和现有 Rakazo Docker 桌面测试。上述 CubeSandbox 部署路径留待具备 KVM 的环境验证。
