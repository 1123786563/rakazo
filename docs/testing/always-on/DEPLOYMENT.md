# Rakazo Always-on 部署配置手册

本手册用于 Linux 单机 Compose 部署。Always-on Goals 由现有 API、Worker 和 PostgreSQL 共同运行。使用同一验收提交构建三个应用服务与迁移任务。公开入口是 Caddy 的 HTTPS 域名。**普通部署没有开启通用 Goals 的配置入口。** 第 4 节列出了实际开通限制。跨端使用同一实例的方法见[客户端与部署手册](../cross-platform/DEPLOYMENT.md)。部署前检查本目录的验收报告，先在测试环境走完冒烟流程。

## 1. 确定交付版本和拓扑

- 记录交付提交 SHA，确认其包含所需 Always-on 集成。本轮测试基线为 main 的 `7d0661133c46cc9b96427547dddbb82ea9eb6c54` 加本地修复，已核对包含 `2014b3ed09`。早期报告中的 `33312b8409` 是历史基线。上游基线尚未包含本地补丁。
- 默认使用 `infra/compose/docker-compose.prod.yml` 和 E2B 沙箱。自托管 Docker 沙箱时，在每次 Compose 调用中追加 `infra/compose/docker-compose.prod.docker.yml`，并设置 `SANDBOX_PROVIDER=docker`。该模式会添加持有 Docker socket 的 supervisor。
- 准备公开域名、持久化卷和异地备份。公网网络配置、TLS、主机加固及独立运维账户按[生产部署指南](../../self-host-production.md)执行。在升级前先完成备份与恢复演练。参见[备份和恢复](../../self-host-backups.md)。

## 2. 配置运行环境

在部署目录以受限权限保存 `.env`。示例域名和地址需替换为部署值。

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
SANDBOX_PROVIDER=e2b
RAKAZO_WORKER_REPLICAS=1
SIGNUPS_ENABLED=true
SIGNUP_ALLOWLIST=owner@example.com
```

| 配置                                                          | 操作                                                                                                                              |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`、`POSTGRES_APP_PASSWORD`                  | 配置不同的 URL 安全随机值。Compose 给迁移任务使用数据库所有者身份，API 和 Worker 使用运行时角色。保持两个运行进程指向同一数据库。 |
| `BETTER_AUTH_SECRET`、`ENCRYPTION_KEY`、`SCREEN_PROXY_SECRET` | 分别配置独立秘密。升级与恢复时延续现有加密配置。只通过部署机的秘密管理流程写入。                                                  |
| `E2B_API_KEY`                                                 | 默认沙箱的供应商凭据。使用 Docker overlay 时改配 `SANDBOX_SUPERVISOR_TOKEN` 并启用对应拓扑。                                      |
| 模型连接                                                      | 在产品的连接设置中配置可供测试账号使用的模型，确认模型能正常完成一个普通对话。部署级模型设置沿用生产指南。                        |
| `WAKEUP_DRIVER`                                               | 生产 Compose 为 API、Worker 固定使用 `graphile`。持久任务依赖 Worker，进程内 `memory` 用于测试。                                  |
| `RAKAZO_GOAL_APPROVED_GROUP_TRIAL`                            | 普通部署留空。此项仅面向一条已经批准的组授权。启用前需核对目标绑定、授权代次及 API/Worker 支持的能力版本。                        |

初次注册后根据访问策略收紧允许名单或关闭注册。测试和生产使用各自的账号、连接和密钥，真实付费动作留到单独审批的验收。

## 3. 校验、构建和启动

在已切换到验收 SHA 的 Linux 部署仓库内，以 Bash 执行以下命令。Docker 沙箱部署把对应 overlay 追加到数组。

```bash
compose=(docker compose --env-file .env -f infra/compose/docker-compose.prod.yml)
# compose+=(-f infra/compose/docker-compose.prod.docker.yml)

"${compose[@]}" config --quiet
"${compose[@]}" config --services
"${compose[@]}" pull --ignore-buildable
"${compose[@]}" build --build-arg "GIT_SHA=$(git rev-parse HEAD)"
"${compose[@]}" up -d --wait --pull never
"${compose[@]}" ps --all
curl --fail --silent --show-error https://app.example.com/health
```

迁移是一次性服务。确认它退出码为 0，再检查 API、Worker、Web、Caddy 和数据库。若启动失败，在修改配置或重试之前保存对应服务日志。公开健康接口只验证存活，应用提交、沙箱与运行状态应在容器内确认。

```bash
"${compose[@]}" logs --tail=100 migrate api worker
"${compose[@]}" exec -T api node -e '
  fetch("http://127.0.0.1:3100/internal/health")
    .then(async (r) => { console.log(await r.text()); if (!r.ok) process.exitCode = 1; })
    .catch((e) => { console.error(e); process.exitCode = 1; });
'
```

核对返回的 `revision` 与验收 SHA 相同。公开浏览器、桌面应用和移动端的自定义服务器均使用同一个 HTTPS 入口。

## 4. 启用限制与试点准入

**这份提交的标准 Compose 可以部署服务，但不会打开新 Goals 的试点入口。** 生产 API 入口用 `loadEnv()` 启动 `createApp`，当前环境配置并未注入 `goalTrial`。Goals 创建入口要求指定试点 Space，同时要求生产者、API 消费者和 Worker 消费者都报告兼容的契约版本。缺少试点配置、缺少 Worker 能力或版本不匹配时，bootstrap 返回 `goalsEnabled: false`。`RAKAZO_GOAL_APPROVED_GROUP_TRIAL` 只针对既有组授权，不能开启通用创建。

在当前提交验收试点门禁，可运行真实 PostgreSQL 下的仓库用例：

```bash
env -i PATH="$PATH" HOME="$HOME" CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none \
  pnpm test:integration --spec=/goals/trial-bootstrap.postgres.test.ts
```

在本地复核客户端门禁时，按[跨端运行手册](../cross-platform/RUNBOOK.md#always-on-各端试点入口)准备隔离安装。仅测 Chrome 和 Electron 可直接执行以下命令。

```bash
env -u INTEROP_IOS -u INTEROP_ANDROID bash docs/testing/always-on/run-goal-clients.sh
```

检查本次输出目录的 `results.json` 和截图。普通配置和缺少 Worker 报告时应关闭入口，兼容试点的共享聊天也应隐藏入口。受准入的私聊可打开新建目标界面，但未授权数据源时每个客户端只能收到一次空许可，数据库新增目标为零。测试器在一次性数据库上向 `createApp` 传入兼容报告，运行结束后销毁实例。这项检查不代表线上进程已经登记或外部投递成功。

进入下一步需要有经过审查的试点启动配置，把授权范围与各进程的契约报告接入实际部署，并验证其他 Space 保持关闭。当前提交缺少从标准部署开启新目标的配置入口。以此作为上线放行条件，不通过改数据库记录或开放测试注入路径绕过门禁。参见[仓库放行顺序](../../super-agent/always-on/rollout.md)。

## 5. 在已接线的试点环境验收 Always-on

| 检查        | 通过条件                                                                                       | 保存证据                              |
| ----------- | ---------------------------------------------------------------------------------------------- | ------------------------------------- |
| 创建和读取  | 以受限测试账号创建一个低预算目标。打开活动列表，读到预期状态。重新登录后目标仍可读。           | 创建、详情与重新登录截图，提交 SHA    |
| 持久唤醒    | 为测试目标配置允许的定时触发。关闭客户端，等到执行窗口后重新登录。相同触发只呈现一个预期结果。 | 实际触发时间、目标状态和 Worker 日志  |
| 审批与隔离  | 用另一测试账号检查其无法读取或执行该目标。遇到审批动作时先拒绝，确认不会发生对应外部副作用。   | 两个账号的错误与结果证据              |
| 暂停和恢复  | 暂停目标后触发一次，确认没有新执行。恢复后等待下一次合法触发。                                 | 暂停前后的状态、执行记录              |
| Worker 恢复 | 在测试环境原样重启 Worker，检查已登记的待执行工作恢复，结果没有重复。                          | 重启前后时间戳、Worker 日志和目标结果 |
| 跨端        | 在 Web 建立会话，使用桌面和移动端连接同一测试实例，核对目标状态、结果和重连后显示。            | 每端客户端版本和截图                  |

在报告中去掉账号标识、凭据、私人数据和目标正文。每个验收结论要对应实际结果。健康接口和 Compose 校验不能替代目标运行。

## 6. 排障与回退

- Web 白屏时先保存浏览器控制台与 Trace。本轮基线本机 Vite 已出现 `process is not defined`，上线前需要通过同 SHA 的测试环境应用镜像复验。
- API 存活但目标不推进时，检查 Worker 健康、API/Worker 是否指向同一库、迁移是否成功，以及任务是否正处于授权、预算、计划或重试等待状态。保留任务记录和运行日志。
- 执行结果不明时先核查投递回执和目标状态。避免人工重复触发造成二次外发。
- 升级时记录旧镜像标识、备份及数据库迁移状态。回滚应用镜像前核对迁移向后兼容性，使用同一版本的一组应用服务。涉及数据库恢复时按[仓库恢复流程](../../self-host-backups.md)执行并先用隔离实例演练。保留原有卷和加密密钥。
