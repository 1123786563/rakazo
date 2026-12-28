# 网关实验 · 目录、费用与异常恢复

[环境摘要](README.md) · [观察值](observations.md) · [设计取舍](../02-bifrost-integration.md)

## 夹具与操作

- 运行真实 Bifrost OSS v2.4.0，单节点 SQLite 配置库和日志库保留在独立临时卷。模拟上游容器使用 `--network none`，网关通过 `--network container:<fixture>` 共用回环网络。未发布端口。只允许测试域内的 `127.0.0.1:9090` 作为模拟 OpenAI base URL，网关自己追加 `/v1`。仅为夹具允许该私网地址。
- 预先挂载本地 `pricing.json` 与模型能力文件，配置 `framework.pricing.pricing_url` 和 `model_parameters_url` 为 `file://` 地址，关闭额外目录同步。启用日志，禁内容日志、禁直接密钥、要求治理身份。模拟 provider 的 `max_retries=1`，请求超时 4 秒。唯一假 key 的允许模型为 lab-a、lab-b、lab-denied。
- 初次测试未填写 `key_ids` 得空目录和 400 `no_key_supports_model`。参考版默认 v2 语义中空集合拒绝全部。补充唯一测试 key 的授权后，VK A 允许 a/b，VK B 仅允许 b。测试 VK 仅用于离线夹具。`x-bf-vk` 和 `Authorization: Bearer <VK>` 两条方式均成功。
- 目录基础数据中 lab-a 的 `provider=openai, mode=chat`，输入/输出/缓存读/写每 token 价格依次 `0.000002 / 0.000010 / 0.0000005 / 0.0000025`。lab-b 仅输入价改成 `0.000003`。输入、输出限制 32,768 和 4,096。
- 模拟 `GET /v1/models` 返回三个模型。普通聊天为单一 assistant 回复，`prompt_tokens=1000, completion_tokens=200, total_tokens=1200`，缓存例设置 `prompt_tokens_details.cached_tokens=400`。显式费用例另给上游 `usage.cost=0.009`。流式按 OpenAI 事件先发内容，再发 finish 和最后用量，最后 `[DONE]`。中断样本发内容后直接关闭上游连接。
- 请求由同网络的 Node 进程发出。以下等价命令描述复查输入，`<...>` 替换为隔离测试引用，管理访问仅在运营测试环境内。实验无真实金额或业务数据。

```text
GET  /api/version
PUT  /api/models/catalog                 数组项为 {provider, model, additional_attributes}
GET  /api/models/details                 运营视图
GET  /v1/models                          带各组织 VK
POST /v1/chat/completions                模型 openai/lab-a，max_tokens=500
GET  /api/logs/<gateway-request-id>
GET  /api/logs?parent_request_id=<gateway-request-id>
POST /api/governance/pricing-overrides   指定 VK、exact、lab-a、chat_completion
```

发送 `x-request-id=call-<case>`，并用 `x-bf-lh-call` 写元数据。独立本地脚本读取数据面响应和管理日志。源代码锚点均在参考标签的 `transports/bifrost-http`，`handlers/providers.go:83,267,1050,1829` 说明可写属性和详情，`handlers/governance.go:5325,5475` 定义覆盖，`lib/ctx.go:367–388` 处理请求 ID，`handlers/logging.go:369,429,436,736` 提供查询。版本参考见[源码配置](https://raw.githubusercontent.com/maximhq/bifrost/refs/tags/transports/v2.4.0/transports/config.schema.json)。

## EXP-01 / 02 · 能否取消本地目录

| 试验 | 结果 | 结论 |
|---|---|---|
| 管理目录与推理目录比较 | 管理接口 3 项，VK A 2 项，B 1 项。B 调 lab-a 403，无 VK 401。两个合法调用均为 200 | 数据面按组织读取，管理面不能直接当商品列表 |
| 属性写入 | `PUT` 返回 204，随后 `/v1/models` 有 `additional_attributes`，保留同卷重启仍存在 | 原 SKU、label、默认项、售价和版本可随模型发布。只验证协议接口，未验证运营 UI |
| 现有函数重放 | 临时摘取 `listedModelPricing` 和 `offeringUsage` 及纯辅助函数，将真实网关目录输入，得 2/10/0.5/2.5。缓存样本 0.0034，缺收费写入桶返回 null | 字段形状可复用，美元浮点数和全局缓存不能直接沿用 |
| R3 目录投影 | 两个 SKU，默认 credit-a，中文标签和 13 个约定属性可读。独立投影样本拒绝重复 ID、两个默认、混版、缺桶、负数、NaN，全部停用生成空集 | 属性是字符串，语义和版本一致性由消费端严格校验 |
| 下架 | 在 Bifrost 改 a 的 enabled 标志，同时 b 变默认，原始列表仍两项，投影只剩 b。直接调用 a 仍为 200 | 下架标志不能取代真实模型授权 |
| 别名 | 为 lab-a 增加 lab-alias，列表出现 `alias=lab-a` 并继承相同 rk_id 和默认值。调用别名的模拟上游收到 lab-a | 原型折叠为两个 SKU；去掉主项、别名属性冲突、两个非别名共用 ID 均拒绝 |

R1、R2 在 Bifrost 存一份逗号分隔的 4 桶报价作为实验夹具。R3 拆成明确字段，推荐使用[最终属性形状](../02-bifrost-integration.md)。别名是在 R3 单独验证。不要依赖自动继承去区分两种商业 SKU。

## EXP-03 / 04 / 05 · 费用、流与重试

| 条件 | 上游调用数 | 响应或日志 | 建议 |
|---|---:|---|---|
| 普通请求 | 1 | HTTP 200 有 tokens，无强制实报费用。日志输入 0.002、输出 0.002 | 完整用量同步计价，采购单独核 |
| 400 缓存读 | 1 | 600×0.000002 + 400×0.0000005 + 200×0.00001 = 0.0034。两个读取同义字段均出现 | 同一缓存数只记一次 |
| 上游自报费用 | 1 | 网关响应 `usage.cost.total_cost=0.009`，日志也是 0.009 | 与基础目录的 0.004 不同 |
| VK 覆盖 | 1 | scope=virtual_key，输入覆盖 0.000008，创建返回 201。公开 prompt 仍 0.000002，管理详情附覆盖 ID，日志 0.010 | 目录不能代表每个凭证的有效采购成本 |
| VK 覆盖再加上游自报 | 1 | 日志仍是 0.009 | 参考配置下上游实报优先，其他配置需另测 |
| 正常流 | 1 | `stream_options.include_usage=true`，末帧 1,000/200，日志 0.004 | 使用最终有效累计值，不能逐帧累加累计计数 |
| 流正常结束但缺用量 | 1 | 网关末帧只有 `total_tokens:0`，日志 success、cost=0，无完整 token_usage | 不能把占位值当免费 |
| 流上游中断 | 1 | 外层 HTTP 200，流内 `unexpected EOF`，日志 error 且无成本 | 内容已交付但用量缺失，进入核查 |
| 普通响应缺用量 | 1 | HTTP 200，但无成本和完整用量 | 保持待核 |
| 首次上游 503 | 2 | 第二次成功。仅一条根日志，`number_of_retries=1`、0.004 | 不能据一条日志断言只尝试一次 |
| a 两次 503，再按 `fallbacks=["openai/lab-b"]` 成功 | 3 | 根记录 error，子记录 `fallback_index=1`、lab-b、0.005。HTTP 200，返回头仍为根请求 ID | 只查根会把成功误判成失败。这里是同 provider 跨模型，未覆盖真实多厂商 |

## EXP-06 / 07 / 14 · 身份、变价和中断

- `x-request-id` 成功回显在 `x-bifrost-request-id` 与 `x-request-id`；响应体 `chatcmpl-…` 另有 ID。根 `call-fail1` 失败，按 parent_request_id 查得一个独立成功子项。模型列表日志 ID 与调用输入不一定一致，不能将所有接口套用相同假设。
- 对同一元数据键，组织 VK A/B 会分别写入自身的固定值。共享 VK 只带池标签时，日志保留了请求提供的组织标记。两个模拟成员 VK 可记录独立用户标记。选择每组织 VK，按 Rakazo 授权确定真实用户。无证据证明每用户 VK 在规模和轮换上更优。
- 模拟延迟 1,200 ms，确认请求到达后约 400 ms 更改报价。首次读取 R1 输入 18.72，第二次读取 R2 输入 28.08，输出 93.60 不变。原始请求约 1,231 ms 才返回。离线重算 R1 等于 37,440 微元，误用 R2 会扣 46,800，多 9,360。保存原快照可避免该差值。此处验证的是外部快照重放，未写入正式 Rakazo 表。
- 停止网关容器，目录不可达，按 ID 查询转 pending。用相同 SQLite 临时卷重启，重读目录为 R2。原型从父子记录恢复 fallback 到 lab-b 成本 0.005，用户按批准的原组 R1 重算 37,440 微元。原慢请求同样重放成功。未知 ID 保持 pending，断流转 review。没测日志库永久丢失。

### 补充验证 · 能否直接把组织余额交给网关

参考版本配置 Schema 第 776 行把预算 `max_limit` 定义为美元。另建两个测试 VK，均可调用 lab-a。预算 VK 设 `max_limit=0.003`、`reset_duration=1d`，初始用量 0；限流 VK 单独绑定 `request_max_limit=1`、`request_reset_duration=1h`。各顺序发出两次相同用量的正常聊天，检查 HTTP、日志和上游实际命中次数。

| 约束 | 第一笔 | 第二笔 | 上游次数 |
|---|---|---|---:|
| 预算美元 0.003 | 200，日志 cost=0.004 | 402，提示 0.0040 ≥ 0.0030 dollars | 1 |
| 每小时 1 请求 | 200 | 429，提示已用 1/1 | 1 |

这个配置能阻止随后的请求，但第一笔实际费用已经超过预算。事后读取管理接口时一度仍看到 current_usage=0，稍后同一查询更新为 0.004，不能把这次读取当即时余额。结论限于该版本、单机和所测配置，不推断其他 Bifrost 模式。不要把 `budget.max_limit` 设置为用户充值金额；用户调用前仍须持锁预占，防止两个 Agent 同时消费同一余额。组织 VK 的采购预算和频率限制可作为第二道运营保护。

## 查询延迟

关闭外网的本机同命名空间、单连接顺序样本，先预热 5 次，再各测 30 次，含 HTTP 收发和解析。目录中位数 1.00 ms、P95 2.59 ms，聊天 1.13/2.89 ms，立即查日志 0.60/0.97 ms。最后一项测的是未命中的返回时间。请求完成立即读成功日志 **0/30**，后来重读 **30/30**。第二批 30 条立即 404，2.5 秒后仍 0/30，之后确认 30/30。第三批 10 条在 0、0.5、2.5 秒均不可见，5 秒时 10/10 可见。该观察只证明异步可见，不能承诺 5 秒 SLA。不得让模型用户等待日志持久化。
