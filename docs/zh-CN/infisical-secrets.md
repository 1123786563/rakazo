# 可选的 Infisical 密钥存储

[English](../infisical-secrets.md) | 简体中文

`SECRET_STORE` 默认为 `encrypted`。凭据仍保存在 Postgres 中，使用现有的版本化加密格式（运行 `content-encryption migrate` 后，保管库条目会迁移到[内容加密](../content-encryption.md)的密钥上）。无论使用哪种模式，都要保证 `ENCRYPTION_KEY` 可用：旧版凭据、一次性验证码和 OAuth 握手会话始终使用本地加密存储。数据库中的身份验证令牌保持不变。

要使用 Infisical，请在 API 和 worker 上设置相同的配置：

```dotenv
SECRET_STORE=infisical
INFISICAL_URL=https://secrets.example.test
INFISICAL_ALLOW_INSECURE_HTTP=false
INFISICAL_CLIENT_ID=replace-with-machine-identity-client-id
INFISICAL_CLIENT_SECRET=replace-with-machine-identity-client-secret
INFISICAL_PROJECT_ID=replace-with-project-id
INFISICAL_ENVIRONMENT=production
INFISICAL_FOLDER=/rakazo
```

除回环主机（`localhost`、`127.0.0.0/8`、`::1`）外，`INFISICAL_URL` 必须使用 HTTPS。对于可信的 HTTP 部署（包括集群内的 Compose 服务名），请显式设置 `INFISICAL_ALLOW_INSECURE_HTTP=true`。这会在没有传输加密的情况下发送身份验证信息和密钥。

请先创建该文件夹。为一个通用认证（Universal Auth）机器身份（machine identity）授予读取、创建和删除权限，并且仅限于此项目、此环境和此文件夹。在可信的本地部署之外，请使用专用文件夹和 HTTPS。Infisical 可以自托管，不需要托管服务或 SDK。Infisical 配置只在选用它时才会被校验。

每次写入都会创建一个唯一的带版本键（key）。持久化的不透明引用存放在现有的 `ciphertext` 列中；替换失败不会改动旧的键。引用与其记录 id 绑定。读取方会逐个获取键，因此新的 worker 可以立即读取由 API 保存的凭据。不会对文件夹做镜像。

每个进程最多缓存 256 个值，缓存时长 30 秒。本地删除和实时分发会使缓存的引用失效。缓存到期时会静默丢弃缓存的明文；之后的读取若发现值已变化，会通知使用方。长期持有凭据的组件在复用时会重新校验凭据（webhook 明文有自己单独的 30 秒缓存）。外部轮换指修改所引用键的值。轮换生效最多需要缓存 TTL 的时长，再加到下一次使用的时间。MCP 重新校验失败时，只有在类型化的存储故障期间才保留现有的活跃会话，并在下次使用时重试。凭据缺失则会移除这些会话。即使存储中的摘要已被淘汰，MCP 和集成设置仍会把新读取的结果与所持凭据的摘要进行比较。已在运行的操作可能使用了轮换前加载的凭据。进程关闭时会清空缓存并取消请求。写入和读取的重试次数与超时都有上限。并发的远程读取会共用同一个请求；调用方取消时，只会取消该调用方的等待。

密钥替换、行删除和父级删除会在数据库提交之后显式清理不再使用的远程引用。回滚会清理新写入的、各不相同的键。代理密钥事务每次重试都会写入一个新的远程键。远程写入失败时会尝试删除，并设有独立的 2 秒清理时限。清理是尽力而为的，失败时会产生脱敏警告。在撤销机器身份的访问权限之前，请先重试失败的清理；系统不会按键的存在时长自动清理。凭据行、机器人密钥、保管库条目和集成提供商设置（即上文的替换、行删除、父级删除和回滚）、电脑设置、消息应用工作区凭据、支付钱包凭据、一次购买未保留的密封副本（一次付费请求、一张银行卡或一个 pay token），以及 MCP 登录刷新在保存失败时写入的键：这些内容的清理还会由 `secret.cleanup` 后台任务进一步兜底。当某一行不再持有某个引用时，该任务会在丢弃这个引用的事务中记录，因此即使提交后进程崩溃，键仍会被删除。对于从未保存的新写入，任务会在尝试删除之前记录。删除会立即尝试；成功则移除任务，失败则留给队列重试。直接删除和该任务都会先读取记录，若记录又持有了该引用，就跳过不删。凭据行、机器人密钥、保管库条目和集成提供商设置可以共享同一个引用，因此对它们而言，这次读取会涵盖这四张表在所有 Space 中的每一行。只有 Infisical 引用会被记录：加密引用本身就是密封后的值，会随所在行一起消失，从不会被复制到任务里。其余所有路径都如上所述是尽力而为：删除失败只会记录日志，不会重试。每次 Infisical 写入都会先登记：在创建键之前，先排队一个指明该键的 `secret.cleanup` 任务，让它在 5 分 30 秒后运行（即写入的 30 秒时限，再加上随后保存所需的时间）。保存会移除该任务：对四张保存密钥的表而言，是在保存操作自己的事务中移除；其他情况则在提交之后立即移除。如果进程在写入和保存之间崩溃，该任务会照常运行：若此时没有任何行在可存放引用的列中持有该键，任务就删除它；若届时已有行持有该键，则予以保留。任务无法排队的写入会被拒绝，因此不会创建没有对应任务的键。在数据库事务内进行的写入（例如凭据刷新）会在该事务的连接上排队任务，因此不必等待第二个连接；如果事务回滚，之后会重新排队该任务。如果进程在该事务仍未结束时崩溃，任务也会随之丢失。在队列启动之前进行的写入，以及在没有队列的工具中进行的写入，不会被记录。

## 可用性

即使 Infisical 登录失败，API 和 worker 也能启动。加密引用继续可用。未缓存的 Infisical 读取会以 `SECRET_STORE_UNAVAILABLE` 失败；后续操作会重试登录和读取。模型凭据设置在存储故障时返回 HTTP 503，以保持与凭据缺失的区别。即使在故障期间，缓存的明文也会在到期时被丢弃。API 的存活探测仍然可用；`/ready` 返回 503 并带有 `degraded: true`，`/internal/health` 会报告密钥存储的状态。worker 启动时会在日志中记录存储已降级。之后只要有请求成功，状态就会恢复为健康。

## 迁移与回滚

请备份数据库并保留加密密钥。配置 Infisical，然后运行：

```sh
pnpm --filter @rakazo/api secrets:infisical --dry-run
pnpm --filter @rakazo/api secrets:infisical
```

CLI 会先加载根目录的 `.env`，再读取配置。它覆盖凭据行、机器人密钥和集成提供商设置。短期运行密钥仍留在本地。它会先校验已有引用再跳过它们，在更新数据库时比对原有引用，并在更新失败时删除新产生的孤立写入。若同时有编辑发生，以并发编辑为准。已持久化的引用就是续跑标记：中断或出现任何已报告的失败后，重新运行即可。输出只包含表标签、行 id 和结果；只要有失败的行，退出码就为非零。试运行（dry-run）会解析源引用，但不会执行任何写入或删除。

要回滚，请保持 Infisical 可访问，然后运行：

```sh
pnpm --filter @rakazo/api secrets:infisical --reverse --dry-run
pnpm --filter @rakazo/api secrets:infisical --reverse
```

在完成最后一轮回滚期间请暂停凭据写入，确认它没有报告任何失败，然后在 API 和 worker 上设置 `SECRET_STORE=encrypted` 并重启。在数据库引用仍指向 Infisical 时，不要禁用它。如果仍有 Infisical 引用时 `SECRET_STORE` 未设置或被切换为 encrypted，读取会以类型化的存储不可用错误失败，并且每个存储实例都会发出一条指向反向迁移的脱敏警告。请恢复 `SECRET_STORE=infisical` 和对 Infisical 的访问，先完成反向迁移，再禁用它。正向迁移可以与正常编辑同时进行；选用 Infisical 时，整个过渡期间两种格式都能读取。
