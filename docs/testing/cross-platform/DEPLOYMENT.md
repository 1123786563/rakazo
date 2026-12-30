# Rakazo 跨端部署配置手册

目标是在浏览器、Electron、Android 和 iOS 上访问同一套账号、空间、Bot 和会话。这里给出运维配置和验收步骤。本轮只启动隔离测试栈，并离线解析生产 Compose。没有修改线上服务、签发分发证书或产生支付。

## 选择服务

| 使用场景              | Web                             | Electron                                           | Android 与 iOS                                                               |
| --------------------- | ------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| 已托管的 Rakazo Cloud | 打开 `https://app.rakazo.com`   | 选择 **Rakazo Cloud**                              | 使用默认服务器，进入服务器设置确认是 `https://app.rakazo.com`                |
| 团队自建服务          | 打开 `https://app.example.com`  | 选择 **Existing instance**，输入同一 HTTPS 地址    | 登录页选择 **使用自定义服务器**，填写同一地址并保存                          |
| 复现本轮验收          | Chrome 使用 Testkit 的 Web 端口 | 脚本用临时用户目录和 `RAKAZO_WEB_URL` 指向本轮 Web | 两个专用模拟器通过应用入口选本机 API。Android 由脚本建立可撤销的反向端口映射 |

同名账号只在同一个后端上共享数据。先逐端确认域名、组织及空间，再检查登录邮箱。桌面 **This computer** 有独立数据。更换服务器用菜单 **Change Rakazo Server…**，macOS 快捷键为 Cmd+Shift+K。每个客户端独立登录，不复制会话。手机切换前保存未发送内容。手机真机上的 `127.0.0.1` 指向手机本身。

若使用已有托管服务，完成客户端选择后直接执行下文的上线验收。自建服务参考[生产说明](../../self-host-production.md)、[客户端配置](../../self-host-clients.md)和[桌面应用说明](../../desktop-app.md)。

## 自建单机环境

1. 使用能运行 Docker Compose 的 Linux 主机。绑定正式域名，按仓库的生产指南准备 DNS、TLS、卷、权限、监控和异地备份。为预发布和生产分别配置存储、密钥、外部连接与域名。
2. 选择已验收的提交。记录 `git rev-parse HEAD` 和镜像摘要。使用同一提交构建服务端、迁移任务和 Web。本机未提交的修复不会出现在已有远端镜像中。
3. 在实际部署目录创建受限的 `.env`，文件权限设为 600，避免把配置或解析后的 Compose 全量输出放进工件。先根据下表配齐必需项。以下为示例域名和普通配置，缺少密钥，不能原样上线。

```dotenv
NODE_ENV=production
RAKAZO_HOST=app.example.com
BETTER_AUTH_URL=https://app.example.com
WEB_ORIGIN=https://app.example.com
API_URL=https://app.example.com
RAKAZO_DEPLOY_DIR=/srv/rakazo
RAKAZO_IMAGE_TAG=local
DATA_DIR=/data
AGENT_RUNTIME=pi
WAKEUP_DRIVER=graphile
RAKAZO_WORKER_REPLICAS=1
SANDBOX_PROVIDER=docker
SIGNUPS_ENABLED=true
SIGNUP_ALLOWLIST=owner@example.com
```

| 配置项                                                        | 要求                                                                                                                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`、`POSTGRES_APP_PASSWORD`                  | 按仓库部署指南生成不同的 URL 安全随机值。迁移使用所有者身份。API 与 Worker 使用 `rakazo_app` 连接同一 PostgreSQL 18 库。                                                    |
| `BETTER_AUTH_SECRET`、`ENCRYPTION_KEY`、`SCREEN_PROXY_SECRET` | 分别配置独立的高熵值。用原加密材料恢复既有数据。加密材料和备份分开保管。                                                                                                    |
| `RAKAZO_DEPLOY_DIR`                                           | 主机和 Docker 守护进程能访问的同一个绝对路径。                                                                                                                              |
| `SANDBOX_PROVIDER=docker`                                     | 追加下方 Docker overlay，按[自托管电脑](../../self-host-docker-computers.md)配置 `SANDBOX_SUPERVISOR_TOKEN` 和所需镜像。只给受信环境启用能使用宿主机 Docker 的 supervisor。 |
| 使用默认基础配置                                              | 若选仓库默认的外部沙箱，移除 Docker overlay，修改 `SANDBOX_PROVIDER` 并按[沙箱文档](../../self-host-sandbox-providers.md)配置对应连接。此项可能产生费用，本轮未调用。       |
| 注册、模型和支付                                              | 首个账号由允许名单限制，初始化后按组织要求收紧注册。模型通过[连接设置](../../self-host-models.md)选择。未配置的支付和可选服务保持关闭。测试环境只用合成数据和离线提供者。   |

Caddy 的 `/health`、`/api/*`、`/rpc/*` 交给 API，其余请求转给 Web。额外的入口代理应保留原主机和协议，支持 WebSocket Upgrade 与流式响应，避免缓存认证和订阅响应。对应实现见 [Caddyfile.prod](../../../infra/compose/Caddyfile.prod)。上传与下载还依赖[存储配置](../../self-host-storage.md)。

## 校验、启动与监控

只检查仓库模板时，可以在开发机执行下列命令。它使用临时占位值，不拉镜像、不连接真实库、不启动容器。

```bash
bash docs/testing/cross-platform/check-deployment.sh
```

该命令分别解析基础版及 Docker overlay，断言公开地址一致、API 与 Worker 共用运行库、迁移使用独立角色、Graphile 和沙箱拓扑正确。本轮两种配置均已通过，记录见 `.tmp/interop-qa/logs/compose-1.log`。它不能验证真实密钥、证书、镜像拉取和付费服务可用性。

以下命令用于已配好实际值的部署主机。变更已有服务前，先按[备份与恢复](../../self-host-backups.md)记录当前镜像与数据版本，在隔离环境完成恢复演练。

```bash
cd /srv/rakazo
compose=(docker compose --env-file .env -f infra/compose/docker-compose.prod.yml)
compose+=(-f infra/compose/docker-compose.prod.docker.yml)
"${compose[@]}" config --quiet
"${compose[@]}" config --services
"${compose[@]}" pull --ignore-buildable
"${compose[@]}" build --build-arg "GIT_SHA=$(git rev-parse HEAD)"
"${compose[@]}" up -d --wait --pull never
"${compose[@]}" ps --all
curl --fail --silent --show-error https://app.example.com/health
"${compose[@]}" exec -T api node --input-type=module -e '
  const r = await fetch("http://127.0.0.1:3100/internal/health")
  if (!r.ok) process.exit(1)
  console.log((await r.json()).revision)
'
```

使用基础版时省略第二条 `compose+=` 命令。确认迁移成功退出，数据库、API、Worker、Web 及入口处于预期状态。容器内返回的 `revision` 应匹配部署 SHA。失败时在受限终端使用 `"${compose[@]}" logs --tail=100 migrate api worker` 排查，归档前移除凭据、个人数据和请求正文。

## 上线验收与回退

| 观察点           | 预期结果                                                                                               | 异常时核对                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 公开入口与登录   | 四端域名、账号、组织和空间一致                                                                         | DNS、证书、三个公开 URL、允许名单、客户端保留的旧服务器           |
| 同账号互通       | Web 创建的 Bot 出现在桌面和手机。各端发出唯一标记，其他端看到相同消息及回复                            | API 与 Worker 的数据库、订阅流、原生设备连接、前台恢复            |
| 断线、重启和权限 | 离线期间写入能补齐。应用重启保留历史。退出任意客户端不影响其他会话。撤权后共享内容消失，个人空间仍可用 | 区分会话失效和空间成员变更。检查权限、订阅重连和缓存清理          |
| 附件             | 用无敏感内容的小文件比对下载字节及预览内容                                                             | 存储卷、对象存储、反向代理和上传限制                              |
| Always-on        | 核对启用范围、生产者和 API/Worker 的契约版本，验证接管、停止、回执和预算                               | 标准入口缺少通用 Goals 试点接线。禁止把健康检查成功当作功能已启用 |

使用受控测试账号执行预发布验收，保留版本、步骤耗时和经过检查的截图。[本机复跑手册](RUNBOOK.md)只接受隔离 Testkit，不接受生产 URL。发布包另按[桌面签名](../../desktop-release.md)与[移动分发](../../mobile-release.md)验证。Always-on 的配置限制和试点放行详见[部署附录](../always-on/DEPLOYMENT.md)与[测试记录](../always-on/TEST-REPORT.md)。

回退时先停止新流量和可能重复投递的操作，保留失败记录，确认数据库迁移向前一版兼容，再按[升级与回退](../../self-host-upgrading.md)切回上次通过的镜像。涉及数据恢复时先确认恢复点、密钥、对象存储及任务回执，再按备份说明在隔离库演练。恢复后重做上表检查，核实未知状态的外部动作后再恢复调度。

## 停机恢复演练

在独立测试机的干净检出目录执行。使用 Docker 的项目级临时卷、本地回环端口和仓库的脚本模型。测试构建从包仓库下载构建依赖，不需要业务凭据。应确保 Docker 可用、磁盘空间充足，没有同名镜像正在被其他工作使用。此演练会启动有权调用 Docker API 的独立 supervisor。

```bash
env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 \
  RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 COMPOSE_DISABLE_ENV_FILE=1 \
  TOPOLOGY_APP_IMAGE=rakazo-qa-app:local \
  TOPOLOGY_COMPUTER_IMAGE=rakazo-qa-computer:local \
  pnpm test:topology
```

复用本轮检出内容构建的已验证镜像时，在命令最后追加 `--skip-build`。测试脚本使用自己的 Compose 项目。不要把其中的明文示例密码、开放注册、开发端口或 `AGENT_RUNTIME=scripted` 复制到正式服务。

在测试拓扑中，PostgreSQL 健康后由 migrate 单独执行数据库迁移并配置运行角色，退出码为 0 后才启动 API。若启动失败，先区分迁移错误和服务就绪错误。

检查输出中的两个任务 ID。第一条应在 Worker 停止时由 API 执行，重启后仍能读出 `notes/result.txt`。第二条开始后停止 API，此时 Worker 也处于停止状态。应看到任务已重新排队、租约已释放。只启动 Worker，确认同一任务在 API 仍关闭时完成，租约代次递增。最后恢复 API，通过登录态查询历史并核实桌面连接。执行记录见 [D02 执行结果](TEST-REPORT.md)。演练只证明该部署拓扑的恢复行为，正式环境仍需核对映像版本、域名、TLS、备份和试点资格。
