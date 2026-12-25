# EXP-11　失败、撤权与错误完成

假设只有稳定业务键、提交前权限复核和可查证回执同时成立，才可安全判成功。对照正常执行、覆盖旧修订、文件被改、缺失来源、错误计划、计划变更、受理丢回执。使用 Node 26.15.1、macOS arm64、[合成输入](assistant/sources.json)和 SQLite 两库。每个故障各一例，[代码](assistant/run.mjs)在既定位置对自己的子进程注入故障。复跑命令如下。

```sh
node docs/super-agent/07-experiments/assistant/run.mjs
```

要求没有静默漏项，没有双发，不将未知当成功，失效批准不能再派发。观察[原始事件](study/replay.json)发现，`missing` 是 partial，`altered` 与 `corrupt` 是 review，`stop` 和 `revise` 是 superseded，`bad-plan` 是 clarify。上述场景没有收件。`receipt` 用查单补证，`unqueryable` 保留 uncertain，各自一条收件。`stop` 是保存后、网络发送前停止。已进入网络的请求无法承诺撤回。

只看最终收件数无法排除一次撤权后的重复请求。将派发请求数、受理数、撤权后新请求数和手机重连状态分开验收，见[运行时对照](EXP-03.md)。生产要求暂停或变更后仍可结算已发生的费用和原动作，禁止旧结果覆盖新计划。此组未模拟生产渠道侧断电、长时间分区或手机系统强制终止。

## 追加证伪

见[撤权与重试的五路对照](authority/README.md)和[PostgreSQL 双连接竞争](postgres/README.md)。分开统计重复请求、实际效果和撤权后请求。这两组实验分别复跑两轮。

## 双会话批准与拒绝

[两轮真实接口并发答复](product/approval.md)各有一个 200 和一个 409。第一轮拒绝先提交，合成接收端零份。第二轮批准先提交，接收端一份。每次以服务器重新读取的决定为准，不能凭客户端最后一次点击判断效果。
