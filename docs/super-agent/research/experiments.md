# 可复现实验与决策

仓库依赖已安装的前提下，进入 docs/super-agent/poc，使用 Node 26.13.1。依赖锁在独立 package-lock.json，避免修改生产依赖。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node check.mjs
node compare.mjs
node lab.mjs
node server.mjs
node ui.mjs
../../../node_modules/.bin/tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck contracts.ts
```

| 实验      | 实际输入与观察                                                                                                                                                                                                                                                  | 决定及未覆盖项                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01 消息   | @assistant-ui/react 0.15.45、react-ag-ui 0.1.18、@ag-ui/core 与 encoder 1.0.7。两轮文本经 fromAgUiMessages 与 toAgUiMessages 往返一致。工具 k 的字符串结果 9 变成数字 9 并入工具块                                                                              | 优先官方转换，保留领域原值；附件、打断、历史自定义块需补适配，未挂真实 React 交互                                                                                    |
| 02 运行时 | compare.mjs 同输入 2、3、4，三路均为9。预热一次后五次样本中位数 A Mastra Workflow + Mastra Agent 14.17 ms，B Workflow + Pi 0.69 ms，C Mastra 计划 + Promise.all Pi 2.99 ms                                                                                      | 均为离线桩，C 模拟宿主分派，没有接入真实数据库。不同桩及调用次数使时间不可作为模型性能排名。C 唯一无需新增持久 Workflow 即可调用 Pi，暂选 C                          |
| 03 流式   | lab.mjs 的 Mastra 结果转成六个 SSE 帧，经 EventEncoder 编码。读到3跳5触发缺口，再从3重放，最终只有“总计9”                                                                                                                                                       | 序号信封属于服务端扩展；尚未验证公网代理缓冲和真实流中断                                                                                                             |
| 04 沙箱   | SDK e2b 2.68.0 导入、模拟独占租约通过；既有 e2b-sandbox 单测通过。docker info 显示 aarch64                                                                                                                                                                      | [CubeSandbox](https://github.com/TencentCloud/CubeSandbox) 目标 x86_64 Linux KVM。本机不能证明真实实例、桌面模板、VNC、暂停、键鼠或文件持久化。先验收 D06 环境再开放 |
| 05 连接   | [Open Connector e566ecc](https://github.com/oomol-lab/open-connector/tree/e566eccf0b1422d76443cfc57740b529ab58d1a1) 独立检出，目录生成 1798 providers、23696 actions。execution-target 与 connection-service 测试 82/82。lab 验证离线 POST 结构、错误成员与范围 | 未连接真实 SaaS，未运行 OAuth。不能把目录数量当可用数量                                                                                                              |
| 06 界面   | Astryx CLI/core 0.7.33 临时生成 ai-chat，StyleX 0.19.2 Babel 编出2条规则。esbuild 生产压缩打包模板、基础样式和 useAgUiRuntime 导出，JS 2050556 B、CSS 337742 B                                                                                                  | 只验证共同打包，未把生成规则注入真实页面，非增量体积。需按路由拆分、做主题与 Electron 视觉回归。Expo 不导入 DOM 组件                                                 |
| 07 恢复   | server.mjs 三个 HTTP 客户端。创建后关闭并重新打开服务和 SQLite，手机与 Web 竞争 v1 得 200 和 409，v2 仅一份交付。lab 另测重复来源和过期写入                                                                                                                     | 进程内重建服务，未杀进程、未接 Postgres、真实三端或推送。仅可作契约样例                                                                                              |
| 08 闭环   | @mastra/core 1.91.0 MockLanguageModelV2 流输出三个键，Workflow 峰值3，第二项首次失败重试一次，生成 Markdown 表并核对 2、3、4、9，临时目录随即清理。check 验证前向依赖、重复、自环、缺审批对象                                                                   | 没有证明真实模型自主拆解能力。固定输入和合成故障不得用于宣称实际成功率                                                                                               |

初次尝试 @mastra/core/test-utils 未导出，改用 test-utils/llm-mock。Pi 的 CommonJS 入口未导出，compare 使用当前工作区 ESM dist。UI 脚本可能提示运行 astryx init；已经在独立目录执行过初始化，生成的本地指南与示例没有纳入产品。运行脚本时模板仅在临时目录存在。

根目录测试命令，三文件共 138/138，覆盖 helper、E2B 和副作用幂等。Open Connector 另在独立检出目录运行第二行（先 npm ci --ignore-scripts）。没有运行 Web、Desktop E2E，按项目约定留给 CI。

```sh
pnpm exec vitest run packages/adapters/src/tasks/background-helpers.test.ts packages/adapters/src/providers/computer/e2b/e2b-sandbox.test.ts packages/adapters/src/runs/executor/executor-effect-idempotency.test.ts
npx --no-install vitest run src/execution-target.test.ts src/connection-service.test.ts
```

## 下一轮对照实验

相同模型连接、温度、工具和三份有标准答案的材料，A/B/C 分别重复至少十次，随机轮换顺序。记录首个可见 token、结束时间、输入输出 token、工具次数、修复次数、实际账单与人工介入。逐次核验来源覆盖、文件摘要、重复操作、撤权后是否继续。任意越权或重复写阻止发布。用相同样例比较官方适配与 external store 的打断、重连、未知块和附件保真，再冻结适配层。无模型、设备或授权时该项记 blocked，不计入成功样本。

[许可证原文](https://github.com/oomol-lab/open-connector/blob/e566eccf0b1422d76443cfc57740b529ab58d1a1/LICENSE.txt) 对以连接网关为主要价值的托管服务和嵌入式产品作出区分。计划走独立自托管服务、产品内调用，发布负责人应按实际分发方式审查许可和 NOTICE，不将该项目标成普通 Apache-2.0。其他依赖交付前以锁文件及随包许可证复核。

### 附件回归发现

check.mjs 追加一条符合 ImagePart 的 URL 图片与文本混合消息。锁定版本经官方转换器往返只剩字符串 hello，图片丢失。单独保留原始图片引用，再按消息 ID 组合可恢复本例。生产中按部件原始序位保存引用，不从投影反写历史；在 D08 挂载受控 Runtime 前增加多附件、交错顺序、撤权与旧快照回归。该实验只针对转换函数往返，不等于所有官方组件都无法显示图片。
