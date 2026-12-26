# EXP-09　连接器写入丢回执后会不会重复执行

**ISSUES**　2026-12-24。自托管网关可作为默认关闭的连接器候选。优先开放经审查的读取。官方 SDK 默认重试在一次丢回执实验中产生了两次写入。网关同键去重有效，但回执过期后相同请求会再次执行。

## 假设与判据

同一个助手应能在一端发起任务，在另一端批准，使用同一连接和已冻结参数执行一次。比较 SDK 默认重试、关闭重试、稳定连接 ID 配合幂等键。另测 Mastra 工具能否只接收业务参数，以及回调能否仅启动一次工作。

以接收方的写入数、重放的 `executionId`、授权域内可见的连接、刷新请求数和收件表行数为准。跨租户可读写、旧批准可调用、重复效果、无效签名入库或将未知状态当成成功均判失败。网关返回成功本身不能证明只执行一次。

## 环境与复跑

基线 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。期间共享目录出现 `b3ae000e75d603448b9a0e49301562c87bc6d3bc`，所用 Rakazo 产品目录没有变化。Darwin arm64，Node 26.15.1，Vitest 5.1.2，Mastra Core 1.91.0，Zod 4.3.6。SDK [1.3.0](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L47) 对接 [Open Connector 源码](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/connector-runtime.ts#L138) `547ce63b`。该源码与发行标签 `v1.13.0` 的 `2427a2bb` 不同。[版本和维护快照](connector/evidence/versions.json)

按[准备说明](connector/README.md)安装独立依赖，从仓库根执行。

```sh
bash docs/super-agent/07-experiments/connector/replay.sh "$assets" "$bridge"
```

## 实测与原始证据

| 对照与输入                                                          | 观察                                                                                                                                                                                                                                                                                                                                                               | 证据                                                                                                                                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 独立 Node 进程、官方完整目录、文件 SQLite                           | 启动[上游服务入口](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/index.ts#L72)，只绑定回环。无令牌查应用和执行令牌访问管理端均为 401。未配置供应商账号时仍列出 36 个免认证公共服务。SDK 读到官方 `github.get_repository` 的读取类型与必填参数。服务退出再重启后原令牌有效，撤销后为 401，两轮退出码均为 0。 | [独立进程探针](connector/standalone.mjs) · [运行记录](connector/evidence/standalone.json)                                                              |
| 真实 SDK、headless `runtime.fetch`、本地 HTTP 和 SQLite             | 合成连接 A 只看到自己的账号。`catalog.search`、`actions`、`action` 返回 `fixture.record` 写操作和输入 schema。`executeRaw` 得到回执和执行号。未知操作 404，缺参数 400，无令牌 401。回环 HTTP 上健康检查和发现通过。                                                                                                                                                | [原探针](connector/probe.mjs) · [HTTP 探针](connector/http.mjs) · [原始结果](connector/observed.json)                                                  |
| 授权域与最小权限                                                    | A 指定白名单外 B 连接返回 403。B 不限具体连接时指定 A 仍返回 404。两次均无写入。不同 scope 可用同键，各用自己的凭据。只读令牌查到 1 条回执，尝试写入返回 400 `action_not_allowed`。撤销执行令牌后，同键重放返回 401。                                                                                                                                              | [拒绝和只读结果](connector/observed.json)                                                                                                              |
| 接收端已写入，传输层丢弃首次成功响应                                | SDK 默认路径再次发送，总计 2 次写入。设 `maxRetries: 0` 后尝试 1 次、写入 1 次，调用方只有网络错误。另一个样本在写入后由执行器抛错，网关两次均返回 500 `internal_error`，同键实际只写入 1 次。                                                                                                                                                                     | [丢回执注入](connector/probe.mjs) · [接收端计数](connector/observed.json)                                                                              |
| 固定 ID、同键、并发、重开数据库                                     | 首请求停在执行器，第二次返回 409 `idempotency_request_in_progress`。放行后只写入一次。网关关闭后在同进程重开文件型 SQLite，重放拿回相同执行号。改内容或换令牌返回 409。单独将临时库一条已完成记录的到期时间移至过去，再发同键产生新执行号，共 2 次写入。                                                                                                           | [构造和断言](connector/http.mjs) · [执行结果](connector/observed.json)                                                                                 |
| 真实 OAuth 刷新服务和 SQLite，令牌发行方为替身                      | 单个解析器的两次并发请求只刷新一次，写回轮换值并收窄到读权限。两个独立解析器共享同一连接时实际请求 2 次，只有 1 次写回。重连期间返回的旧刷新结果未覆盖新授权。`invalid_grant` 标记需重连，再读不重复请求。                                                                                                                                                         | [刷新探针](connector/refresh.mjs) · [计数](connector/evidence/refresh.json)                                                                            |
| 真实 GitHub Trigger 路由和验签，远端订阅 API 为替身                 | 合成原始字节、nonce 和签名通过。重复投递两次均产出事件，本地唯一键仅插入 1 行。同号更换内容并重新签名后，网关仍接受，本地摘要检出冲突。原签名加正文空格、缺 nonce、换订阅所有者、重建后使用旧回调均得到内层 404。无 Trigger 许可为外层 403，令牌撤销为外层 401。                                                                                                   | [回调探针](connector/webhook.mjs) · [核验结果](connector/evidence/webhook.json)                                                                        |
| 真实 Mastra `createTool`、`RequestContext`、Rakazo 注册表和审批分类 | 模型可见输入只有 `label`。注册表移除工具自称可信的读取标记。缺失已选账号时提供者调用数为 0。额外选择器、缺少主体、改变内容、版本变化及禁用绑定均未触发新写入。重放同一批准到达提供者两次，网关只写一次，仅返回状态与回执。                                                                                                                                         | [工具映射](connector/http.mjs) · [注册表](../../../packages/adapters/src/integrations/connector-registry.ts#L90) · [输出字段](connector/observed.json) |
| 上游回归                                                            | 4 份测试文件 98 项通过。覆盖刷新、幂等、Trigger 和 scope 隔离。                                                                                                                                                                                                                                                                                                    | [逐项日志](connector/evidence/upstream.txt)                                                                                                            |

## 证据边界与决策

**真实调用**包括 SDK、独立服务重启、Hono 回环监听、运行时鉴权和路由、SQLite 迁移与重开、Mastra 工具校验、Rakazo 注册表和审批分类、OAuth 刷新和 Trigger 处理。**替身**包括账号、令牌发行方、远端写入和订阅代理。**本地原型**包括批准记录、Provider 映射与收件唯一键，未运行 Rakazo 正式业务事务。过期样本修改临时记录，未等待 24 小时。双解析器测试在同一进程执行，未模拟完整分布式部署。

**推断**是采用[服务端受限调用](../04-integrations/open-connector.md)。明确选择稳定连接和批准版本，保留原幂等键、请求摘要、执行号与可独立核查的回执。写入超时后进入待核对。超过网关[去重窗口](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/actions/action-idempotency.ts)时，先按业务凭证查单。未确认原请求没有生效前不重发。回调按[已有来源信封](../always-on/interfaces.md)交给同一收件流程。

**尚未验证**包括真实 SaaS OAuth 同意和撤销、第三方签名投递、跨副本令牌轮换、生产 PostgreSQL 与容器部署、真实模型工具选择、三端同时批准的事务和用户可见回执。没有外发消息或创建 PostgreSQL 实例。

## 增补对照　两个进程和真实 PostgreSQL

**两轮结果一致。** [探针](connector/replicas.mjs)在两次独立临时库中执行上游 PostgreSQL 迁移，通过 PostgresRuntimeDatabase 各自打开连接池。两个 Node 子进程分别运行同一版本的 CredentialResolver 和 OAuthCredentialRefreshService，用同步点确保都已读到旧版本。颁发端响应是进程内替身，连接和授权数据均为合成。没有生产账号、外部令牌或真实 SaaS 轮换。

| 场景                                     | 观察                                                                                                  | 影响                                                                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 无资源协调                               | 两次刷新，一方成功，另一方收到 connection_not_found。新授权身份保持，权限缩窄到 read                  | 数据库防止了过时结果覆盖，但没有减少发给颁发端的两次请求                                                                       |
| 针对同一绑定加 PG 会话锁，并在拿锁后重读 | 两个消费者成功，刷新一次，缩窄后的权限仍正确                                                          | 只有所有刷新入口都经过该协调点才可采用。实验锁用常量代表唯一测试绑定，生产按租户和连接实例分开，在独立连接中限时持有，断开释放 |
| 两个池争同一动作                         | 一方 acquired，一方 in_progress。完成后相同输入为 completed，改变请求为 conflict，过期后再次 acquired | 确认网关时间窗以外仍需 Rakazo 的持久效果记录                                                                                   |

首次查回试验收据时因合成成功响应缺少 meta 被上游拒绝。补齐 success、message、data、meta 后才完成两轮。该项实际调用上游存储和刷新服务，没有启动两个完整 HTTP 网关或真实授权端。不能据此承诺生产多副本已安全。旧记录中的单 SQLite 服务、SDK 自动重试和生产授权缺口继续保留。[两轮原始计数](connector/evidence/replicas.json)。

准备 [connector 独立检出](connector/README.md)与既有本地 PostgreSQL 后，在仓库根执行。只使用一次性 H 库。

```sh
x=docs/super-agent/07-experiments
node "$x/postgres/shared.mjs" H node --import tsx "$x/connector/replicas.mjs" "$source_dir" > .tmp/sa-replicas.json
node "$x/verify-json.mjs" "$x/connector/evidence/replicas.json" .tmp/sa-replicas.json
```

## 双 HTTP 网关共享同一数据库

[源码](connector/gateways.mjs)和[两轮一致的结果](connector/evidence/gateways.json)。同一份上游检出、Node 26.15.1、PostgreSQL 18.7。两个独立 Node 子进程各自通过 createConnectorRuntime 实例化网关并用 Hono 提供回环 HTTP 入口。进程各有自己的数据目录和连接池，共用一次性迁移库、加密参数、运行凭据存储与动作记录。两个测试租户分别在不同进程注册连接和令牌。合成提供方只会通过 IPC 登记动作，不连外网。这里的关键判据是接收动作次数、身份和返回内容，不能以 HTTP 200 数量验收。

- 甲经一号网关写入，在提供方暂挂时二号返回 409 和 idempotency_request_in_progress。放行后首请求 200。换网关重放得到相同回执，没有新增效果。改变参数返回 409。
- 初次运行曾期望错误连接返回 403，却观察到 409。保留这个反例并拆成两种输入。沿用已用动作号且更换绑定时为 409。全新动作号配错误绑定才是 403。客户端不能根据 409 推断连接仍有权限。
- 乙以自己的连接和相同动作号独立执行成功。两位各生效一次。一号撤销甲的令牌，二号持旧令牌即使请求已有回执也返回 401。
- 两次全新启动结果一致。此处覆盖真实 HTTP 网关进程和本地 PostgreSQL，使用上游运行时 API 和测试接收者。上一组凭据轮换在独立解析器而非这两个 HTTP 请求内。尚缺真实 OAuth 服务、供应商回执、网络分区、数据库故障切换以及生产部署。SDK 自动重试和时间窗外的重复效果风险依旧存在。

```sh
set -eu
p=docs/super-agent/07-experiments
mkdir -p .tmp
out=$(mktemp -d .tmp/sa-gateway.XXXXXXXX)
node "$p/postgres/shared.mjs" H node --import tsx "$p/connector/gateways.mjs" "$source_dir" > "$out/result.json"
node "$p/verify-json.mjs" "$p/connector/evidence/gateways.json" "$out/result.json"
```

## 发布标签的独立复核

按[双版本命令](connector/README.md)将检出固定到 v1.13.0 的 2427a2bb，再次运行两轮。每轮四份上游测试文件 98 项成功。每轮独立服务、受限工具、刷新、Webhook、双进程 HTTP、双解析器均实际执行。两轮结果相同。与开发快照比较，仅独立服务公开应用数从 36 变为 35。SDK 默认重试的两次效果、过期后的可重做、未协调时的两次刷新和已撤销请求的 401 均复现。两个版本的 LICENSE.txt 内容相同。见[结果与指纹](connector/evidence/tag.json)及[服务记录](connector/evidence/tag-standalone.json)。

建议将下一次可复查部署固定到通过上述场景的发布标签及构建摘要。业务只按已审核的 actionId、schema 和 grant 配置能力。不把目录条目数量写成稳定契约。实测对象是标签的源代码编译和运行环境，未验证官方预构建二进制、生产镜像或第三方账号。该结果不解除写操作限制。

## 本地 OAuth 签发、撤销与再次授权

[真实协议服务补验](connector/issuer.md)使用上游 v1.13.0 和独立的本机颁发端。两轮实际交换、令牌轮换、撤销、重连一致。连接更新时省略或改变租户范围均被拒。生产 SaaS 和跨副本真实颁发端仍未验证。
