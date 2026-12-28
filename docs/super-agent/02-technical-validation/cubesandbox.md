# PoC-04　如何安全地把电脑交给用户

**结论为存在问题。** 确认项目 [TencentCloud/CubeSandbox](https://github.com/TencentCloud/CubeSandbox)，[版本与许可](../04-integrations/cubesandbox.md) 记录 Node SDK 0.9.1、SDK 对应源码和服务端发布标签的不同提交。建议保留 Rakazo Computer 接口和默认关闭的受限适配器。现有观测不足以开放生产控制。

| 问题                       | 实际执行和输出                                                                                                                                                                                                             | 产品必须自己完成                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 创建、暂停、连接、销毁     | [SDK 调用轨迹](../07-experiments/contention/first.json) 走本机控制协议，另有 [CubeAPI 实现测试](../07-experiments/computer/evidence/api-tests.txt) 与 [请求记录](../07-experiments/computer/evidence/api.json)             | 用户、组织、空间、电脑、任务、尝试与代次绑定。实例 ID 不代表授权。创建前写后备和意图                   |
| 打开测试网页、输入、屏幕流 | [独立 Linux 桌面](../07-experiments/computer/evidence/desktop.txt) 运行浏览器与输入，[观测帧](../07-experiments/computer/evidence/screens.json) 与 [代理测试](../07-experiments/computer/evidence/transport.json) 分段验证 | 宿主发短时查看票，输入须经独立网关逐帧核验。断线先冻结再重读。画面不得含长效凭证                       |
| 终端、上传与下载           | [客体记录](../07-experiments/computer/evidence/envd.json) 与 [19 字节文件交付](../07-experiments/computer/evidence/delivery.json) 记录真实边界。分离后旧 PTY 仍能输入，新建文件遇到 403                                    | 对目标目录、标准化路径、大小和摘要独立检查。校验失败不返回下载链接。上传成功不宣告附件已绑定           |
| 接管与归还                 | [竞争和异常清理](../07-experiments/contention/README.md) 的新票生效，旧票、冻结、过期和未观察均拒绝                                                                                                                        | 持有者唯一。先阻断旧通道、撤销输入票再交给用户，归还增代、重新截图并核对已有效果，禁止重放最后一次点击 |
| 故障恢复与资源限制         | 两轮杀创建进程均安全清理已受理未登记的实例。两请求竞争同一资源只一方获得，另一资源独立运行                                                                                                                                 | 独立限制会话时长、CPU、内存、存储和并发租约。部署策略缺失或无法下发时拒绝创建。真实跨主机调度未测      |
| 节点、网络和秘密           | [环境检查](../07-experiments/computer/evidence/preflight.txt)、[策略试验](../07-experiments/computer/evidence/policy.txt) 和 [清理记录](../07-experiments/computer/evidence/cleanup.txt)                                   | Linux KVM 节点逐模板测出网限制、控制面隔离和短时引用。不能用回环替身证明微虚拟机边界                   |

## 断线与重新接管

在隔离试验中用同一份[合成报告](../07-experiments/assistant/fixtures/update-comparison/all.md.txt)通过 SDK 0.9.1 写入模拟实例并重连读回。两人交换顺序后结果相同。WebSocket 在回环地址实际断开，时钟受控。服务端观察到关闭后，另一人仍不能抢占未过期的租约。原持有人重连可以继续，主动归还再申请后，原连接即使属于同一人也不能输入。

[按键记录](../07-experiments/computer/evidence/control.json)中，89,999 ms 时原持有人能输入，90,000 ms 时旧票失效，接手者只能使用新票。有效按键为 a、b、c、e。原试验还拒绝了错误工作目录、跨空间和过小的读取上限。销毁后不能再通过旧连接观察或输入。

在仓库根先执行 `pnpm db:generate` 生成 Prisma 客户端，再执行 `node --import tsx docs/super-agent/07-experiments/computer/check-control.mjs`。[离线重判](../07-experiments/computer/check-control.mjs)复用项目的控制时长和持有人判断，逐帧核对租约、有效输入与文件摘要。它不重新创建实例或建立流。对照断线自动交权、同人旧票、过期输入和漏查空间的观察来自协议替身。真实 Linux KVM、网络隔离和生产数据库仲裁仍须分别验收。

## 执行和取舍

[原型的输入、命令、判据和失败记录](../07-experiments/EXP-08.md) 包含原始 SDK、CubeAPI、Rust 客体、代理和独立桌面。[补验命令](../07-experiments/contention/README.md) 仅需本地 SDK 和已运行的开发数据库。两组都不需私人账号。

SDK 支持资源操作。审批、业务任务、租约、查看者、控制权仲裁、文件交付和清理属于 Rakazo。只有签收过的模板可以声明对应能力。开发机未具备可用的真实 KVM 节点，当前无法证明单一真实实例上从创建到销毁的完整链和网络策略。生产控制继续关闭，缺少电脑时助手使用已授权文件，必需电脑的步骤进入 waiting_resource。
