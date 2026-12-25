# EXP-08　接管电脑后还能否安全交付文件

**ISSUES**　2026-12-24。保留 CubeSandbox 作为默认关闭的远程电脑候选。SDK、真实 CubeAPI 和 Rust 客体服务可分段验证。受限容器中新建文件返回 403，断开终端后旧句柄仍能输入。微虚拟机和三端交付尚未整链验收。

## 假设与判据

同一个助手可在隔离电脑中运行命令，交出输入权，收回后继续，并把产物保存到独立的附件存储。比较仅有 SDK 与协议替身、SDK 直连上游组件、Rakazo 现有 Linux 桌面三条路径。

必须同时观察到命令真实退出、终端输入回显、控制权转换、旧令牌失效与文件内容一致。若只读端可写、撤权后仍能输入、回收后已提交文件消失、越权附件可读或网络限制未生效，候选不能默认开放。无真实网络策略执行证据也不开放出网。

## 环境与复跑

基线 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。共享目录随后出现 `b3ae000e75d603448b9a0e49301562c87bc6d3bc`。两个提交间的 `packages`、`infra`、`apps/api`、根包清单、锁文件和 Vitest 配置均无差异。主机 Darwin arm64、Node 26.15.1、Docker 29.8.2。客体 Linux arm64、Node 20.19.2，未暴露 `/dev/kvm`。旧镜像缺失，按仓库 Dockerfile 重建。[预检](computer/evidence/preflight.txt) · [版本、提交和哈希](computer/evidence/versions.json)

使用 [Node SDK 0.9.1](https://github.com/TencentCloud/CubeSandbox/tree/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node)、[CubeAPI](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeAPI/src/services/sandboxes.rs#L452) 和 [Rust cube-envd](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/README.md)。三者均固定在 SDK 对应提交 `0313a2b9`。服务端发行标签 `v0.9.1` 指向 `b8cf6d32`，本次未运行该发行包。

按[构建和复跑说明](computer/README.md)准备资产后，从仓库根执行。每次使用独立目录和断网容器。本次已确认容器数为零并[移除临时镜像](computer/evidence/cleanup.txt)。

```sh
bash docs/super-agent/07-experiments/computer/replay.sh "$assets" "$image"
```

## 实测与原始证据

| 层次                                 | 输入与观察                                                                                                                                                                                                                                                                                                                         | 证据                                                                                                                                                                                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真实 SDK，控制面与数据面替身         | bash 输出两个流并退出 7。PTY 收到输入后回复。5 字节二进制流可重连读回。无流量令牌返回 403，旧引用失效。                                                                                                                                                                                                                            | [协议探针](computer/probe.mjs) · [记录](computer/evidence/wire.txt)                                                                                                                                                                                       |
| 真实 SDK 和 CubeAPI，CubeMaster 替身 | 未带密钥返回 401。创建传递 60 秒和两个关闭标志。重连后 `setTimeout(89.5)` 到调度层为 90 秒。首次删除收到模拟状态 130490，真实 API 返回 503、`Retry-After: 2`。第二次删除传 `sync=true`。失效引用映射为 `SandboxNotFoundError`。                                                                                                    | [控制面](computer/api.mjs) · [原始请求摘要](computer/evidence/api.json)                                                                                                                                                                                   |
| 网络配置和代理单测                   | 只给允许域名且未默认拒绝，SDK 和 API 均拒绝。发送空更新时，调度层看不到之前的限制字段。随后重发完整禁用规则。CubeAPI 上游 416 项通过。五份 Lua 用例通过，含无令牌无法唤醒、恢复后旧令牌 403、新令牌可路由。测试替代了 Nginx、Redis 或外部依赖。                                                                                    | [Rust 测试](computer/evidence/api-tests.txt) · [Lua 测试](computer/evidence/policy.txt) · [代理断言](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeProxy/tests/sandbox_backend_route_cache_test.lua#L263) |
| 真实 Rust 客体服务，直连回环         | `/health` 和 `/init` 均为 204。命令读到 UID 1000、stderr 与退出码 7。终端从 24×80 调成 31×97。只有回环接口，无默认路由。                                                                                                                                                                                                           | [客体探针](computer/envd.mjs) · [实测](computer/evidence/envd.json)                                                                                                                                                                                       |
| 终端断开、重连与终止                 | 断流后 `kill -0` 仍成功。用旧句柄发送命令，新连接读到 `continued:1000`。去掉容器内 `KILL` 权限时，终止返回 500，进程仍活着，须主动输入 `exit`。加回后可终止。两次均在进程退出后拒绝旧输入。                                                                                                                                        | [无 KILL](computer/evidence/no-kill.json) · [有 KILL](computer/evidence/envd.json) · [SDK 的两个独立方法](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node/src/pty.ts#L257)                             |
| 文件传输与交付                       | 未提供或错误客体令牌均返回 401。直接上传新路径返回 403。覆盖预建文件再由命令追加，读回 7 字节完全相同。命令另建 `delivery.csv`，SDK 读出 19 字节。容器退出后将这些字节交给真实后台 `attach_file` 和 `LocalArtifactStore`。重开存储内容和摘要一致，另一空间读不到，越界和超限未增加记录。数据库、事件和沙箱读取适配层使用本地替身。 | [传输](computer/evidence/envd.json) · [附件探针](computer/delivery.mjs) · [结果](computer/evidence/delivery.json)                                                                                                                                         |
| Rakazo 桌面与浏览器                  | 真实 Chromium 打开合成页面。通过 WebSocket 建立 RFB 会话。观看者输入 x、y，控制者先后输入 a、b，页面标题依次为 `readya`、`readyab`。撤权时旧套接字关闭，旧令牌不能重新握手。两种显示分配模式均通过并行浏览器、Cookie 隔离、配置保留和显示槽复用检查。                                                                              | [按键实测](computer/screens.py) · [标题和撤权](computer/evidence/screens.json) · [桌面回归](computer/evidence/desktop.txt)                                                                                                                                |
| Rakazo 离线回归                      | 8 个文件 205 项通过，6 项按现有提供者条件跳过。覆盖屏幕代理和租约、失败停机、归档、路径和附件拒绝。                                                                                                                                                                                                                                | [逐项结果](computer/evidence/rakazo.txt)                                                                                                                                                                                                                  |

## 问题、推断和决策

- 真实 API 本次返回流量令牌，未返回 `envdAccessToken`。客体实验独立调用 `/init` 配置了合成令牌。[创建响应代码](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/CubeAPI/src/services/sandboxes.rs#L1111)与观测相符。协议替身同时返回两种令牌的结果不能用于推断模板安全性。
- 撤权时要在服务端逐次核验输入租约，切断已建立的控制通道并确认旧进程状态。两组容器都保留 `SETUID`、`SETGID` 和 `CHOWN`。增加 `KILL` 能终止其他 UID 的 PTY。
- 原始上传新路径返回 403，[SDK 回退为 multipart](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/sdk/node/src/filesystem.ts#L179)后也未创建文件。上游[仅对新路径调用](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/src/filesystem/upload.rs#L271)的[创建逻辑](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/src/filesystem/mod.rs#L745)先执行 `unshare(CLONE_FS)`。同容器同权限的[独立进程](computer/guest.sh)实测该调用返回 `EPERM`，与上游[权限错误](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/src/filesystem/mod.rs#L1279)到 [403](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/cube-envd/src/error.rs#L50) 的映射一致。这是对受限环境的推断，未跟踪守护进程内部系统调用，不能外推到微虚拟机。
- Docker 断网只能证明本次实验没有默认路由。上游[出网策略](https://github.com/TencentCloud/CubeSandbox/blob/0313a2b9c4af114e8f3492b0d87ef76618145883/docs/guide/network-policy.md#L55)还受节点放行项和 DNS 影响。网络为空时禁止推断所有流量都被拒绝。
- 后台 `tickets` 路径能保存附件但不发聊天消息。正式交付仍需把持久附件关联到目标结果，并按 [Always-on 交付契约](../always-on/interfaces.md)独立记录交付和已读。

## 待验证

按 [CubeSandbox 接入条件](../04-integrations/cubesandbox.md)在有 KVM 的独立节点核对真实创建、销毁和 TTL，实测跨节点恢复、模板内默认 Go envd、CubeProxy 长连接撤权、网络包拦截。再让 Web、Electron、Expo 分别接管并打开同一已授权附件。当前没有证明这些行为，也没有把 Docker 回环、合成审批或本地存储当作真机交付。

## 再次完整复跑

重新构建断网试验用的桌面镜像，第一次在 SDK 上传新文件时收到 EPIPE，原探针只接受带 Failed to write 的异常，失败退出并清理镜像。原始 HTTP 已返回 403。修正判据后仅在原始请求明确被拒、两条新路径均不存在且预建文件随后可逐字节读写时接受该传输错误。第二次复跑的无 KILL 组再次观察到 [EPIPE](computer/evidence/transport.json)，有 KILL 组为 SDK 写失败。不能用其中任何一种情况证明上传能力可用。

同次复跑，原有 8 份文件中 205 项通过，6 项跳过，独立团队桌面 2 项通过。实际浏览器标题分别为 readya 和 readyab。生成屏幕用的配置与前次配置逐字节一致，浏览器的观察结果另与 screens 记录比较。19 字节 CSV 可在客体退出后回读，未改变先前判定。CubeAPI 和策略脚本在这次复跑读取先前构建测试输出，不重复计算测试数量。
