# EXP-08 · 沙箱终端、文件与桌面

2026-12-24 在 Rakazo 基线 a29605e413 上运行。宿主为 Darwin arm64，Docker 为 Linux arm64。镜像 rakazo/computer:local 的 ID 为 sha256:5e42d68eaf91cb98cc0ce9962e1ceaed28808415ac95056fe1209376bedf11f2。仓库测试用 Node 26.15.1，镜像内探针用 Node 20.19.2。

## 复现

在仓库根目录运行。首次安装需要访问 npm registry，锁文件校验包完整性，安装跳过依赖脚本。运行阶段仅使用现有镜像，容器禁用网络，以 UID 1000 启动。容器内的 HTTP 测试服务只绑定回环地址，挂载的探针目录为只读。

~~~sh
experiment=docs/super-agent/07-experiments/computer
stage=.tmp/super-agent-design/computer/probe
mkdir -p "$stage"
cp "$experiment"/package.json "$experiment"/package-lock.json "$experiment"/probe.mjs "$stage"/
npm ci --prefix "$stage" --ignore-scripts --no-audit --no-fund
docker run --rm --pull=never --network=none --user=1000:1000 \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=256m --cpus=1 \
  --mount "type=bind,source=$PWD/$stage,target=/probe,readonly" \
  --entrypoint=/usr/bin/env rakazo/computer:local -u LD_PRELOAD timeout 30s node /probe/probe.mjs
~~~

继续运行仓库已有桌面与接口测试。桌面测试在隔离的 Docker 容器中启动本地网页和浏览器。运行前确认 PATH 使用项目要求的 Node 版本。

~~~sh
VERIFY_DOCKER_TEAM_SCREENS=1 RAKAZO_COMPUTER_IMAGE=rakazo/computer:local \
  pnpm exec vitest run infra/sandboxes/supervisor/src/team-desktops.docker.test.ts

pnpm exec vitest run \
  packages/core/src/node/screen-capability.test.ts \
  apps/api/src/computers/screen-proxy.test.ts \
  packages/adapters/src/storage/workspace-archive.test.ts \
  packages/adapters/src/computers/sandbox/sandbox-conformance.test.ts
~~~

## 观察

| 路径 | 本次观测 |
|---|---|
| 官方 Node SDK 的命令接口 | 真实 bash 返回退出码 7，stdout 和 stderr 分别通过 Connect 帧返回，两个输出均逐字比较。 |
| 官方 Node SDK 的 PTY 接口 | 测试服务启动 Linux PTY，检查 stdin 是终端。SDK 收到 READY 后发送一行输入，读取 ACK 后确认退出码为 0。 |
| 官方 Node SDK 的文件接口 | 测试服务把含非 UTF-8 字节的内容写到容器的临时文件。SDK 重连后用流下载，逐字节相等。读取缺失文件失败，缺少测试令牌返回 403。 |
| 官方 Node SDK 的控制接口 | 测试服务检查创建参数里的公网入站与互联网出站关闭标志，检查更新 TTL 请求。删除后旧引用重连得到 SandboxNotFoundError。 |
| Rakazo Linux 桌面 | 现有测试两条均通过。两个 Chromium 实例访问本地网页，浏览器状态相互隔离，浏览器配置在释放后保留，回收显示槽前撤销旧的 view/control 能力。 |
| Rakazo 接口回归 | 四个测试文件通过。136 条通过，6 条按原有条件跳过。覆盖屏幕能力、代理、工作区归档和现有沙箱提供者契约。 |

SDK 固定为 @cubesandbox/sdk@0.9.1，对应 node-sdk-v0.9.1 的提交 0313a2b9c4af114e8f3492b0d87ef76618145883。SDK 发出真实请求。控制面、envd 和代理路由由容器内测试服务按固定数据响应。命令、PTY 和文件落盘发生在同一个 Docker 容器内。删除和超时用例只覆盖 SDK 请求及错误映射。文件探针覆盖原始工作区文件的读取，跨端产品附件交付由后续部署验收验证。

本机探针容器中没有 /dev/kvm。真实微虚拟机、模板启动、CubeProxy WebSocket、跨节点恢复、过期行为、出站策略和三端真机仍待部署验证。环境与接入边界见 [CubeSandbox 接入](../../04-integrations/cubesandbox.md)。
