# Open Connector 接入

Open Connector 作为可选的自托管连接网关。Rakazo API 持有运行状态、用户与空间授权、审批和外部效果收据。Open Connector 保存供应商的 OAuth 凭证、刷新令牌，并执行已获授权的 Action。Mastra 的工具通过 Rakazo 的调用入口提交请求。首次上线只开放已审查的读取 Action。每个写入 Action 在校验、审批和结果核对通过后单独开放。[EXP-09](../07-experiments/connector/README.md)

## Rakazo 与网关的边界

| 环节 | 落点 |
| --- | --- |
| 配置 | 在共享连接设置中配置网关地址。由 `packages/adapters/src/providers/<family>/open-connector/` 下的连接网关适配器按需加载 SDK。上层使用 Rakazo 连接 ID 和能力 ID。网关的 scope、稳定连接 ID、Action ID、令牌引用留在服务端适配器。沿用 `ManagedConnectorProvider` 的配置边界。 |
| 发现 | 用 `catalog.search` 找候选，读取 `catalog.action` 的 JSON Schema、权限、操作类型和异步生命周期，再与 Rakazo 已允许的能力及 `apps.list` 的已授权连接相交。搜索结果只用于发现。固定启用时的 Action 与 schema 版本。描述和结果按外部数据处理。 |
| 绑定 | 绑定记录保存 `Rakazo connectionId → gatewayInstanceId + scope + upstreamConnectionId` 和连接版本。scope 由服务端按组织、空间或账号授权域生成。同一成员换账号、连接断开或更新权限时，旧审批和待执行动作失效。 |
| 调用 | Mastra `createTool` 暴露业务参数与受审查的输入 schema。`execute` 从服务端请求上下文取得 Run 和主体，调用 Rakazo 现有权限决策与效果执行入口。后端解析并验证输入。模型输入里没有连接选择器、scope、令牌、幂等键和任意 URL。 |
| 投递 | 写入时使用固定网关地址的 HTTP `POST /v1/actions/:actionId`，传 `x-oo-connector-app-id` 和 `Idempotency-Key`。适配器严格解析响应，保留 `executionId` 和供应商回执标识，向 Rakazo 返回规范化结果。读取可用 SDK 做发现及经验证的调用，调用需要精确绑定账号时也走稳定 ID 的 HTTP 入口。 |

连接适配入口见 [integration-provider-settings.ts](../../../packages/adapters/src/integrations/integration-provider-settings.ts)。审批入口见 [action-approval.ts](../../../packages/core/src/runs/action-approval.ts) 和已有的 [MCP 审批适配](../../../packages/adapters/src/mcp/mcp-action-approval.ts)。计划中的批准版本与摘要见 [Always-on 共享契约](../always-on/interfaces.md)。Mastra 工具的请求上下文见 [createTool 文档](https://mastra.ai/reference/tools/create-tool)。

## 用户授权与凭证

- 部署后端注册所需 OAuth 应用。管理权限与执行权限分别存放。运行时存储令牌可绑定不可变的 scope、Action 和连接白名单。网关里空白名单可表示允许全部，显式提供最小白名单。禁止从模型调用转发 proxy、自定义凭证管理、运行时令牌管理和通用 MCP 工具。禁止管理端口对客户直接开放。
- 连接建立时，后端用带 scope 和 `allowConnect` 的专用令牌，或专用管理进程提交 `/v1/connections` 请求。关联 OAuth attempt 与发起用户、空间、连接及过期时间。后端从可信回跳或网关状态读出结果并核验 scope、账号和授权状态。客户端通过现有通知重新读取连接状态。SDK 的 `waitForConnection` 自带轮询，面向客户端的连接流程沿用 Rakazo 通知。
- 执行前重读成员权限、连接版本和已授予能力。持久化运行时令牌撤销后，新请求被拒绝。网关根据连接和供应商所需 OAuth scopes 做第二次检查。`CredentialResolver` 在网关内合并本进程中的同一授权刷新，并通过版本保护写回旋转令牌。共享 OAuth grant 另外走存储 claim/finish。普通连接的本进程合并不能证明多副本下旋转令牌只消耗一次。首发单网关实例，计划扩容时用目标 PostgreSQL 部署补测同时刷新、撤销与重连。失效 OAuth 授权标为需重连。
- 停止目标或撤销连接在 Rakazo 提交后，取消尚未投递的动作并通知 UI。给已发出的请求传取消信号。已接收的供应商写入需要凭回执或查询确认。取消本地等待不会撤销外部效果。

上游锚点见 [运行时令牌](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/storage/runtime-token-service.ts#L47)、[租户隔离测试](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/scope-isolation.test.ts#L304)和[凭证刷新](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/credential-resolver.ts#L156)。

## 写入、错误与恢复

Rakazo 在事务中记录已通过审批的冻结输入、连接及策略版本、外部效果 ID、请求摘要和随机幂等键。请求提交前再核验当前授权。使用同一已批准请求与同一键保存回执。授权变化进入拒绝流程。供应商已执行但响应丢失时将效果标为待核对，使用经批准的只读查询或人工确认。仅在确认原尝试未生效后，按操作政策重新执行。不得为未知结果换键重试。

上游按照 scope 缓存幂等结果，绑定稳定连接选择和存储令牌身份。成功或完成的失败可重放 24 小时。同键不同请求返回 `idempotency_key_conflict`，未完成的 claim 返回 `idempotency_request_in_progress`。换令牌可能与原指纹冲突。超过窗口可重新执行。网关保留效果去重记录，Rakazo 仍持有审批和效果的持久状态。[运行时幂等路径](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/api/runtime-execution-routes.ts#L168)

| 返回或异常 | Rakazo 处理 |
| --- | --- |
| 400、401、403、404 | 解析明确的 `errorCode`。输入错误引导纠正。失效授权、未许可连接和未知 Action 结束当前请求。发送前区分可重连与策略拒绝。 |
| 409 | 指纹冲突结束当前尝试并记录诊断。执行中或不能确认的请求进入核对。 |
| 已判定为发送前拒绝的 429 | 保留 `Retry-After`，按 Run 的预算重新调度安全操作。一般 429 需结合 Action 与供应商语义。单靠状态码不能证明写入未执行。 |
| 超时、断网、5xx、取消后未知 | 读取按预算重试。有副作用的调用进入待核对。界面显示外部结果未知，并保留原执行引用。 |

官方 SDK 默认重试两次。其自托管 `OpenExecuteOptions` 提供 alias、timeout、signal 和 retries。稳定连接 ID、HTTP 幂等键及完整响应元数据通过受限 HTTP 适配器承载。显式配置 `maxRetries: 0`，避免传输层替 Rakazo 决定重试。上游 MCP `execute_action` 也缺少幂等键，因此保留 MCP 做工具兼容验证，写入通过 Rakazo 工具调用。[SDK 实现](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/src/open.ts#L47) · [上游重试契约](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docs/runtime-api.md#idempotent-action-retries)

## 事件与运行

上游自托管 Trigger 经 `/v1/providers/:service/triggers/:triggerId/execute`、专门 Trigger 许可和持久令牌执行连接绑定、回调认证和清理。部分渠道另有 `/v1/providers/:service/events/verify`。每个启用的 Trigger 都需核对其事件定义和实际投递方式。验证后的事件写入 Rakazo 的持久 inbox，用连接版本和供应商事件标识去重，事务提交后才启动 Run 并通知客户端。未经验证的事件不能创建 Run。分阶段交付首个签名 webhook 并验证重复投递、关联账号变化与断开后延迟投递。[上游 Trigger 测试](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/src/server/trigger-runtime.test.ts#L303)

首发部署固定提交构建的独立服务，设置 HTTPS 回调地址、加密密钥、管理和专用执行令牌、可信出网范围。使用专用 PostgreSQL 数据库或持久卷 SQLite，备份凭证库与密钥。调试日志和临时文件走各自的访问与保留策略。Rakazo 仅启用配置明确的网关连接。探针覆盖无监听器的 Node headless 和 SQLite。容器部署、可用性、真实 OAuth 回调和第三方权限另需上线环境验证。[自托管配置](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docker-compose.yml) · [Headless](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/docs/headless.md)

SDK 1.3.0 为 MIT。运行时固定版本采用带附加条件的 Apache 2.0。许可证允许组织自用和嵌入以其他功能为主要价值的产品。以连接网关能力为主要价值向第三方提供托管服务需 OOMOL 的书面商业授权。v1.9.4 及更早版本保留原 Apache 2.0。上线分发前用最终部署与产品形态核对条款。[SDK LICENSE](https://github.com/oomol-lab/connector-sdk/blob/a0733bdf89632b19bb7ae49c5a900e683927614f/LICENSE) · [运行时 LICENSE](https://github.com/oomol-lab/open-connector/blob/547ce63b89c22b91f08e98742d0bb8e3e7278e1b/LICENSE.txt)
