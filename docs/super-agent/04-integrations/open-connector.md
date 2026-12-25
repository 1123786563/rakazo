# Open Connector 接入

主助手在一台设备上提出操作，用户可在另一台设备确认同一账号和内容，所有设备都能看到最终回执。建议把 Open Connector 作为**默认关闭**的自托管连接网关。Rakazo 持有授权、批准、外部效果和交付状态。网关保管供应商凭据，刷新授权并执行受限调用。[EXP-09](../07-experiments/EXP-09.md) 判定为 **ISSUES**。首批只开放审查过的读取。写操作逐项验证查单和恢复能力后再启用。

## 版本、维护与自托管

2026-12-24 核对时，两个上游仓库均未归档。运行时主分支当日有提交，SDK 主分支最近提交在 11 月 13 日。[版本、标签、包完整性和维护记录](../07-experiments/connector/evidence/versions.json)

| 组件                                                                                                                     | 本轮使用                                           | 发布与许可                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Open Connector 运行时](https://github.com/oomol-lab/open-connector/tree/547ce63b89c22b91f08e98742d0bb8e3e7278e1b)       | 源码 `547ce63b`，包清单为开发版本                  | 12 月 23 日发布的 `v1.13.0` 指向 `2427a2bb`。[发布标签源码](../07-experiments/connector/evidence/tag.json)独立两轮通过 98 项，未验证预构建二进制。适用[附加条件的 Apache 2.0](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/LICENSE.txt)。 |
| [自托管客户端](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L47) | `@oomol-lab/connector@1.3.0`，使用 `OpenConnector` | 11 月 11 日发布，标签和 npm `gitHead` 均为 `a0733bdf`。[MIT](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/LICENSE)。                                                                                                                       |

运行时许可允许组织自用、为客户内部使用部署，以及嵌入以其他功能为主要价值的产品。以连接网关能力为主要价值向第三方提供托管服务，需取得 OOMOL 书面商业授权。`v1.9.4` 及更早版本保留原 Apache 2.0。发布前按最终服务形态复核条款。

上游支持[独立服务](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/index.ts#L72)、[无监听器的运行库](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docs/headless.md)和 [Docker Compose](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docker-compose.yml)。本轮真实启动了独立 Node 进程，使用临时 SQLite、回环监听、显式管理与运行鉴权和合成加密密钥。重启后原令牌可读官方目录，撤销后返回 401。[独立服务记录](../07-experiments/connector/evidence/standalone.json)

拟用独立服务和固定构建摘要部署。配置 HTTPS 回调地址、管理与运行令牌、凭据加密和受限出网。上游入口允许在缺少配置时关闭部分保护，启用前须核验匿名访问被拒。单实例使用持久卷 SQLite 或经迁移的 PostgreSQL。凭据库和密钥分别备份，限制日志、临时文件和回执保留时间。未验证容器部署、真实 OAuth、生产数据库与多副本可用性。

## 中性 Provider、Pi 提案与企业适配

[首版连接器任务](../09-tasks/D07/TASK-1715.md)只校验候选业务参数，父运行持有授权和执行权。下表中 Mastra 工具只用于历史兼容对照。

按现有[共享连接设置](../../../packages/adapters/src/integrations/integration-provider-settings.ts)配置网关。拟在 `packages/adapters/src/providers/integration/open-connector/` 内动态加载 SDK。复用 [ManagedConnectorProvider](../../../packages/adapter-kit/src/interfaces.ts#L345)、[ConnectorProvider](../../../packages/adapter-kit/src/connectors.ts#L130) 和 [ConnectorRegistry](../../../packages/adapters/src/integrations/connector-registry.ts#L19)。

| 步骤 | 网关接口                                                                                                                                                                                                                                                                                                         | Rakazo 边界                                                                                                                                                                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 发现 | `catalog.search` 找候选，`catalog.action` 读取权限、输入输出 schema、操作类型和异步生命周期，`apps.list` 读取连接。                                                                                                                                                                                              | `discoverTools` 只返回已审查动作与授权账号的交集。固定动作、schema 摘要和连接版本。`resolveCall` 在批准前重查。服务端 `route` 固定连接器、动作和本地连接 ID，禁止回落到默认账号。                                                                                                                       |
| 授权 | `POST /v1/connections/:service/connect` 发起 OAuth，`GET /v1/connection-requests/:connectionRequestId` 查结果。重连按 `/v1/connections/by-id/:appId/connect` 选择。[连接路由](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/api/connection-routes.ts#L35) | `begin/complete/revoke` 绑定发起者、空间、过期时间和尝试号。服务端核验回跳与账号状态，保存本地连接到网关实例、scope、远端稳定 ID 和版本的映射。                                                                                                                                                         |
| 执行 | `POST /v1/actions/:actionId` 携带 `{input}`、`x-oo-connector-app-id` 和写入所需的 `Idempotency-Key`。                                                                                                                                                                                                            | 在 [审批决策](../../../packages/core/src/runs/action-approval.ts#L165)和已批准效果领取后调用 `execute(call, context)`。按已存绑定重读账号，严格解析响应，保留网关执行号和外部业务回执，输出脱敏的 `ConnectorEvent`。                                                                                    |
| 工具 | SDK `executeRaw` 能读执行号。标准选项只提供别名、超时、取消和重试，未提供稳定 ID 与幂等键。[SDK 执行实现](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L256)                                                                                             | Pi 候选严格限制业务参数。主体和连接由后端注入。外部适配器只能使用同样的只读候选。稳定账号调用走固定地址的受限 HTTP 适配器。禁止暴露通用 proxy、任意 URL、令牌管理和[通用 MCP 执行器](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/mcp.ts#L158)。 |

发现有两处易误判。空白凭据库中 `apps.list` 仍返回 36 个 `no_auth` 公共条目，须区分公共能力和已授权账号。[上游过滤逻辑](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/api/runtime-app-routes.ts#L14)另将免认证服务排除在 `apps.authenticated` 之外。运行时返回的 [`operationType`](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/core/types.ts#L230) 可为 `read`、`write` 或 `destructive`，SDK 的 [`OpenActionMetadata`](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L86) 未声明该字段。按外部数据解析，缺失、漂移或未知时关闭该动作。只有经过独立审查的描述符才可声明 `vetsToolEffects`。

[本地映射实验](../07-experiments/connector/http.mjs)使用了真实 Mastra、注册表和写操作审批分类。注册表移除未受信任的只读声明，移除已选账号后调用在到达提供者前被拒。批准记录和提供者由实验实现，正式事务与模型选择尚待验证。

## 授权、刷新与撤销

- scope 由服务端按授权域生成，令牌签发后不能更换 scope。管理、授权连接、执行、Trigger 分开授予。连接令牌用 `allowConnect` 限于本域。持久执行令牌的 `allowedActions`、`allowedConnections` 留空会放宽范围。代理和 Trigger 要单独授权。只订阅事件时阻止全部 Action。[令牌记录](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/storage/runtime-token-service.ts#L17) · [策略实现](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/core/action-policy.ts#L124)
- [凭据解析器](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/credential-resolver.ts#L48)合并同一实例的刷新请求，按版本保护写回。[实测](../07-experiments/connector/evidence/refresh.json)中两个解析器仍向令牌替身发出两次请求，只有一次落库。普通连接首发限单实例，扩容前复验多副本与旋转令牌。共享 OAuth grant 的领取流程另行验证。`invalid_grant` 要求重连，权限收窄后重算能力。
- 账号替换、权限变化、成员失权或用户停止目标时，撤销原绑定，取消未发动作。已发请求可尝试中止，仍须核对外部结果。运行令牌撤销不代表供应商已经撤销 OAuth，也不会撤回已生效写入。

## 写入丢回执后的处理

[SDK 默认最多重试两次](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L381)。[丢弃首次响应的对照](../07-experiments/connector/observed.json)实际写入两次。明确设置 `maxRetries: 0`，由 Rakazo 决定下一步。写入前冻结账号、授权版本、业务参数及摘要，为同一效果持久保存一个随机幂等键。

上游按 scope 隔离键，把动作、连接别名、稳定 ID、规范化输入和持久令牌 ID 纳入请求指纹。初次领取有效 24 小时，完成时重新计算 24 小时。成功和已完成的错误都可重放。SQLite 在下次领取时清除到期记录。实验把一条记录置为过期后，同键再次产生外部效果。[指纹和时限](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/actions/action-idempotency.ts#L7) · [领取与完成](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/api/runtime-execution-routes.ts#L168) · [SQLite 存储](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/storage/sqlite/runtime-store.ts#L936)

| 返回或异常                  | 处理                                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400、401、403、404          | 核对 `errorCode`。只读令牌试写为 400 `action_not_allowed`，白名单拒绝为 403，跨域不可见为 404，撤销令牌后为 401。区分输入错误、禁止、失效和需重连。 |
| 409                         | `idempotency_key_conflict` 表示指纹变化，换令牌也可能触发。`idempotency_request_in_progress` 表示尚有在途请求。保留原效果，禁止换键重发。           |
| 429                         | 只有确认投递前拒绝，或操作可安全重放时，才按 `Retry-After` 和预算恢复。                                                                             |
| 5xx、超时、断网、发送后取消 | 进入待核对。实测接收方已写入，网关却缓存 500。使用受限只读动作按业务标识查单或请用户核实。未证明原动作未生效前不重发。                              |

## Webhook 与跨端交付

由后端按订阅绑定调用 [Trigger 执行接口](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docs/runtime-api.md#provider-triggers) `POST /v1/providers/:service/triggers/:triggerId/execute`。`reconcile` 管理订阅，`receive` 传入原始字节、必要请求头和查询参数。核对外层 HTTP 和内层结果，仅处理当前所有者、有效绑定和通过验签的事件。[GitHub 实现](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/providers/github/trigger-on-repo-event.ts#L27)取投递号为去重键，缺失时可能没有键。没有稳定键或可核验资源版本时隔离事件。

[回调实测](../07-experiments/connector/evidence/webhook.json)中重复投递均通过验签，同号换内容且重新签名也产生事件。本地收件原型保存一行并检出内容冲突。正式系统按[共享契约](../always-on/interfaces.md#来源和运行时协议)从服务端映射 `goalId/sourceId/sourceEpoch`，以绑定和投递号去重，保存摘要。相同内容回原收据，冲突隔离。持久收件和恢复任务提交后才确认接收并启动目标处理。

Web、Electron 和 Expo 展示同一待批准版本与预览摘要。另一端已答复时回读现有决定。后端用 `claimAction / recordReceipt` 记录动作和回执，交付另记已送达和已读。通知只携带窄主题变化信号，重连和前台恢复时重新鉴权读取。客户端不使用 SDK 的 `waitForConnection` 轮询。真实 SaaS 授权、真实签名投递和三端并发批准仍需联合验收。

## 多进程刷新边界

[双进程存储实验](../07-experiments/EXP-09.md#增补对照两个进程和真实-postgresql)实测，两个不同连接池的刷新竞争可产生两次上游请求。对同一绑定串行化且锁内重新读取后仅刷新一次，两个消费者均得到结果。锁只保护该连接的刷新，不得限制无关连接或持有普通业务写事务等待网络。锁等待超时则保留可恢复状态。重新读取后仍要核对原授权身份、账号版本和 scope。租约丢失后不得覆盖新连接。此结论只覆盖存储和解析器，启用多副本还需验证真实 HTTP 入口、令牌轮换、单点退化和直接绕过入口的配置均受控。

[双 HTTP 网关实测](../07-experiments/connector/evidence/gateways.json)中，同一动作并发遇到处理中冲突，完成后能跨进程回读。更换绑定却复用同一键也可能先返回冲突。网关返回 409 时读取结构化 errorCode，禁止将其一律映射为处理中或自动换键。新键错误绑定返回 403，另一网关能立即拒绝已撤销令牌。测试提供方与授权服务均为合成，生产高可用性待实测。

## 有作用域的真实签发试验

[本机颁发端与正式标签](../07-experiments/connector/issuer.md)验证授权码与 PKCE，回调回放没有第二次令牌交换。凭证落库必须传服务端绑定的原始作用域。首次撤销后刷新被拒并持久标记重连，后续不能再次尝试。颁发端在回环使用测试材料，供应商生产验收仍独立进行。
