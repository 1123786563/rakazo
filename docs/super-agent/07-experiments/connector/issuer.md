# EXP-09　用本机 OAuth 服务颁发、撤销和更换令牌

2026 年 12 月 25 日。**限定范围通过，EXP-09 总判定仍为 ISSUES。** [源程序](issuer.mjs)对接 Open Connector [v1.13.0](evidence/tag.json) 的实际 OAuthFlowService、OAuthClientConfigService、CredentialResolver、OAuthCredentialRefreshService 和 SQLite 存储。[两轮相同的记录](evidence/issuer.json)只含事件、返回码和数量。

## 假设和方法

[此前实验](../EXP-09.md)用替身模拟令牌 HTTP 响应。此处让 [oidc-provider](https://github.com/panva/node-oidc-provider) 9.16.3（MIT）在回环随机端口实际签发授权码、校验 PKCE、轮换和撤销。Node 26.15.1，运行时锁定提交 2427a2bb。用户、登录与同意动作、提供方描述、连接命名和测试作用域为合成。授权服务用开发内存适配器和测试签名材料，不作为部署示范。

1. 用真实上游创建授权请求，检查 S256、重定向地址和 state。拒绝登录时验证服务未返回授权码、没有连接和令牌请求。另一次从登录、同意进入回调。重复回调要求在第二次换令牌前就被拒绝。
2. 先试无租户和不同租户更新，再带原作用域改写本地过期时刻，保持服务端令牌有效。两个使用者并发调用同一解析器。必须只刷新一次，访问与刷新令牌均变化，二人得到同一凭证。
3. 用上游撤销入口让本机颁发端注销轮换后的令牌。再次把本地时间调到过期。首次刷新必须失败并标记重连，再取连接不能重新请求令牌。重新经过授权后可以继续读取。

| 观察点         | 实际结果                                                   |
| -------------- | ---------------------------------------------------------- |
| 拒绝           | 无连接，令牌请求 0                                         |
| 签发和回调重放 | 授权码交换 200，旧 state 无法再次交换                      |
| 租户约束       | 缺少作用域和使用其他作用域均返回 connection_scope_conflict |
| 刷新           | 一次 200，两个使用者得到同一新结果                         |
| 撤销后读取     | 撤销 200，随后刷新 400，再读取新增请求 0                   |
| 再授权         | 新授权码交换 200，新令牌恢复可用                           |

首次试跑在主动改变本地过期时间时漏传原作用域，被存储层拒绝。将其转为两个负例后再跑两轮。接入时从服务器保存的绑定读取作用域，不能由回调参数选择租户。撤权停止派发，要求用户重连，同一账号重新授权也不能沿用旧批准。多副本仍须使用独立的刷新互斥和锁内重读。

## 复跑与缺口

在[隔离准备说明](README.md)的 v1.13.0 检出上执行。临时依赖目录须独立于工作区。

```sh
set -eu
mkdir -p .tmp
d=$(mktemp -d .tmp/sa-issuer.XXXXXXXX)
p=docs/super-agent/07-experiments
npm install --prefix "$d" --ignore-scripts --no-audit --no-fund --save-exact oidc-provider@9.16.3
for attempt in 1 2
do
  node --import tsx "$p/connector/issuer.mjs" "$source_dir" "$d" > "$d/$attempt.json"
  node "$p/verify-json.mjs" "$p/connector/evidence/issuer.json" "$d/$attempt.json"
done
```

测试进程将保留测试域名下两个固定令牌路径映射到本机服务，拒绝其他目标。未在主工程修改网络规则。纯回环 HTTP 与合成登录没有覆盖公网 TLS、浏览器 Cookie 策略、实际 SaaS 管理员同意、供应商特有权限变更、生产密钥管理和多节点轮换。接入一个真实提供方时必须以其发布的同意、拒绝、撤销、重绑和回调证据另行签收。
