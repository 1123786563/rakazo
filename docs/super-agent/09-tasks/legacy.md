# 原 158 项去向

[原始分线规格](specs/README.md)仅保留用于追溯。旧工时、短码箭头、版本和路径不能用于派工。不同原项归并到同一验收时，只计一次工作量。

| 旧编号 | 原范围                                                  | 处理         | 新卡                                                                                                               |
| ------ | ------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------ |
| A01    | 定义 Goal、Batch、Task、Run、Attempt、Action 的共享类型 | 消费在研接口 | [TASK-1012](A/TASK-1012.md)、[TASK-2127](J/TASK-2127.md)                                                           |
| A02    | 为 Goal 和 Batch 增加数据库模型草案                     | 原团队交付   | [TASK-2043](A/TASK-2043.md)、[TASK-2158](F/TASK-2158.md)                                                           |
| A03    | 定义任务状态机和拒绝原因码                              | 拆分或合并   | [TASK-1010](A/TASK-1010.md)、[TASK-1301](D/TASK-1301.md)                                                           |
| A04    | 为 Attempt 和 lease fence 增加存储契约                  | 消费在研接口 | [TASK-2337](H/TASK-2337.md)、[TASK-1304](D/TASK-1304.md)                                                           |
| A05    | 定义 Action 幂等键和请求摘要                            | 消费在研接口 | [TASK-2047](I/TASK-2047.md)、[TASK-1718](H/TASK-1718.md)                                                           |
| A06    | 定义统一错误和恢复分类                                  | 拆分或合并   | [TASK-1011](A/TASK-1011.md)、[TASK-1212](C/TASK-1212.md)                                                           |
| A07    | 实现目标和成员授权查询                                  | 消费在研接口 | [TASK-2197](F/TASK-2197.md)、[TASK-1018](A/TASK-1018.md)                                                           |
| A08    | 实现状态投影和版本游标                                  | 消费在研接口 | [TASK-2027](J/TASK-2027.md)、[TASK-1023](A/TASK-1023.md)                                                           |
| A09    | 定义 provider-neutral capability descriptor             | 收窄职责     | [TASK-1031](A/TASK-1031.md)                                                                                        |
| A10    | 实现事务内 outbox 记录接口                              | 消费在研接口 | [TASK-2417](G/TASK-2417.md)、[TASK-1326](D/TASK-1326.md)                                                           |
| A11    | 定义 API 输入输出和分页契约                             | 消费在研接口 | [TASK-2172](E/TASK-2172.md)、[TASK-1421](E/TASK-1421.md)                                                           |
| A12    | 发布领域契约和兼容性检查                                | 收窄职责     | [TASK-1032](A/TASK-1032.md)                                                                                        |
| B01    | 把用户消息创建 Goal 和 Batch                            | 拆分或合并   | [TASK-1123](B/TASK-1123.md)、[TASK-1124](B/TASK-1124.md)                                                           |
| B02    | 把自然语言意图转成受限计划请求                          | 拆分或合并   | [TASK-1105](B/TASK-1105.md)、[TASK-1205](C/TASK-1205.md)                                                           |
| B03    | 实现计划解析和结构化校验                                | 拆分或合并   | [TASK-1101](B/TASK-1101.md)、[TASK-1102](B/TASK-1102.md)、[TASK-1104](B/TASK-1104.md)                              |
| B04    | 实现计划审批门和用户确认投影                            | 拆分或合并   | [TASK-1516](F/TASK-1516.md)、[TASK-1323](D/TASK-1323.md)                                                           |
| B05    | 实现任务依赖图和可运行节点选择                          | 拆分或合并   | [TASK-1111](B/TASK-1111.md)、[TASK-1308](D/TASK-1308.md)                                                           |
| B06    | 实现子助手委派请求和返回摘要                            | 拆分或合并   | [TASK-1215](C/TASK-1215.md)、[TASK-1222](C/TASK-1222.md)                                                           |
| B07    | 实现计划变更和用户追加要求                              | 拆分或合并   | [TASK-1119](B/TASK-1119.md)、[TASK-1122](B/TASK-1122.md)、[TASK-1130](B/TASK-1130.md)                              |
| B08    | 实现暂停、恢复和取消命令                                | 消费在研接口 | [TASK-2372](A/TASK-2372.md)、[TASK-2412](A/TASK-2412.md)、[TASK-2452](A/TASK-2452.md)、[TASK-1316](D/TASK-1316.md) |
| B09    | 实现预算分配和超限降级策略                              | 拆分或合并   | [TASK-1113](B/TASK-1113.md)、[TASK-1311](D/TASK-1311.md)                                                           |
| B10    | 把计划结果投影为 Mira 风格详情卡                        | 拆分或合并   | [TASK-1518](F/TASK-1518.md)、[TASK-1809](I/TASK-1809.md)                                                           |
| B11    | 端到端验证单助手协调四类任务                            | 拆分或合并   | [TASK-1132](B/TASK-1132.md)、[TASK-1133](B/TASK-1133.md)                                                           |
| B12    | 发布编排操作手册和回滚开关                              | 拆分或合并   | [TASK-1137](B/TASK-1137.md)、[TASK-1333](D/TASK-1333.md)                                                           |
| C01    | 定义受限 Mastra bridge 输入输出                         | 拆分或合并   | [TASK-1201](C/TASK-1201.md)、[TASK-1223](C/TASK-1223.md)                                                           |
| C02    | 实现一次 Run 的上下文组装                               | 拆分或合并   | [TASK-1206](C/TASK-1206.md)、[TASK-1207](C/TASK-1207.md)                                                           |
| C03    | 把模型工具调用转换为候选 Action                         | 收窄职责     | [TASK-1225](C/TASK-1225.md)                                                                                        |
| C04    | 实现 Mastra workflow 的非持久恢复包装                   | 拆分或合并   | [TASK-1224](C/TASK-1224.md)、[TASK-1226](C/TASK-1226.md)                                                           |
| C05    | 实现委派子助手的 runtime adapter                        | 拆分或合并   | [TASK-1215](C/TASK-1215.md)、[TASK-1218](C/TASK-1218.md)                                                           |
| C06    | 实现模型输出的澄清判定接口                              | 拆分或合并   | [TASK-1205](C/TASK-1205.md)、[TASK-1106](B/TASK-1106.md)                                                           |
| C07    | 实现工具描述和 prompt 文件约束                          | 拆分或合并   | [TASK-1204](C/TASK-1204.md)、[TASK-1733](H/TASK-1733.md)                                                           |
| C08    | 实现模型失败分类与重试建议                              | 收窄职责     | [TASK-1212](C/TASK-1212.md)                                                                                        |
| C09    | 实现运行时能力路由和默认关闭                            | 收窄职责     | [TASK-1202](C/TASK-1202.md)                                                                                        |
| C10    | 实现 Run 级 event sink 到 AG-UI mapper                  | 拆分或合并   | [TASK-1406](E/TASK-1406.md)、[TASK-1414](E/TASK-1414.md)                                                           |
| C11    | 验证 Mastra 与 Rakazo 恢复边界                          | 收窄职责     | [TASK-1227](C/TASK-1227.md)                                                                                        |
| C12    | 发布 Agent Runtime 接入闸门                             | 收窄职责     | [TASK-1232](C/TASK-1232.md)                                                                                        |
| D01    | 把短任务接入现有 executor                               | 拆分或合并   | [TASK-1231](C/TASK-1231.md)、[TASK-1310](D/TASK-1310.md)                                                           |
| D02    | 实现租约心跳和失联接管                                  | 拆分或合并   | [TASK-1314](D/TASK-1314.md)、[TASK-1315](D/TASK-1315.md)                                                           |
| D03    | 实现后台备份 job 的同事务登记                           | 消费在研接口 | [TASK-2162](B/TASK-2162.md)、[TASK-1303](D/TASK-1303.md)                                                           |
| D04    | 实现取消传播和安全停止                                  | 拆分或合并   | [TASK-1316](D/TASK-1316.md)、[TASK-1221](C/TASK-1221.md)                                                           |
| D05    | 实现 Action dispatch 和 receipt 查单                    | 拆分或合并   | [TASK-1321](D/TASK-1321.md)、[TASK-1322](D/TASK-1322.md)                                                           |
| D06    | 实现 uncertain 状态和查证流程                           | 拆分或合并   | [TASK-1322](D/TASK-1322.md)、[TASK-1525](F/TASK-1525.md)                                                           |
| D07    | 实现重试预算和退避                                      | 拆分或合并   | [TASK-1317](D/TASK-1317.md)、[TASK-1325](D/TASK-1325.md)                                                           |
| D08    | 实现恢复扫描和无轮询唤醒                                | 拆分或合并   | [TASK-1335](D/TASK-1335.md)、[TASK-1324](D/TASK-1324.md)                                                           |
| D09    | 实现预算和并发限制                                      | 拆分或合并   | [TASK-1311](D/TASK-1311.md)、[TASK-1312](D/TASK-1312.md)                                                           |
| D10    | 实现执行日志和审计字段                                  | 拆分或合并   | [TASK-1328](D/TASK-1328.md)、[TASK-1329](D/TASK-1329.md)                                                           |
| D11    | 做崩溃、重启和接管联合验收                              | 拆分或合并   | [TASK-1330](D/TASK-1330.md)、[TASK-1331](D/TASK-1331.md)                                                           |
| E01    | 定义 AG-UI 事件 envelope                                | 收窄职责     | [TASK-1401](E/TASK-1401.md)                                                                                        |
| E02    | 实现 SSE/AG-UI 事件流桥                                 | 拆分或合并   | [TASK-1408](E/TASK-1408.md)、[TASK-1409](E/TASK-1409.md)                                                           |
| E03    | 实现 content-free change signal                         | 收窄职责     | [TASK-1418](E/TASK-1418.md)                                                                                        |
| E04    | 实现投影重读和游标追赶                                  | 拆分或合并   | [TASK-1419](E/TASK-1419.md)、[TASK-1420](E/TASK-1420.md)                                                           |
| E05    | 实现重复和乱序事件处理策略                              | 收窄职责     | [TASK-1410](E/TASK-1410.md)                                                                                        |
| E06    | 实现审批事件和回执同步                                  | 拆分或合并   | [TASK-1415](E/TASK-1415.md)、[TASK-1423](E/TASK-1423.md)                                                           |
| E07    | 实现通知偏好和敏感内容策略                              | 拆分或合并   | [TASK-1327](D/TASK-1327.md)、[TASK-1424](E/TASK-1424.md)                                                           |
| E08    | 跨三端同步联合验收                                      | 拆分或合并   | [TASK-1426](E/TASK-1426.md)、[TASK-1427](E/TASK-1427.md)                                                           |
| F01    | 由服务端选择对话呈现能力                                | 拆分或合并   | [TASK-1501](F/TASK-1501.md)、[TASK-1502](F/TASK-1502.md)                                                           |
| F02    | 声明 AG-UI 只读事件适配端口                             | 收窄职责     | [TASK-1404](E/TASK-1404.md)                                                                                        |
| F03    | 把 assistant-ui 放进 Web 懒加载入口                     | 收窄职责     | [TASK-1503](F/TASK-1503.md)                                                                                        |
| F04    | 转换旧消息并保留稳定消息 ID                             | 拆分或合并   | [TASK-1504](F/TASK-1504.md)、[TASK-1505](F/TASK-1505.md)                                                           |
| F05    | 从外部快照驱动只读 assistant-ui runtime                 | 收窄职责     | [TASK-1506](F/TASK-1506.md)                                                                                        |
| F06    | 在普通会话用现有消息行呈现只读 runtime                  | 收窄职责     | [TASK-1507](F/TASK-1507.md)                                                                                        |
| F07    | 接通普通消息发送与同键重试                              | 拆分或合并   | [TASK-1508](F/TASK-1508.md)、[TASK-1509](F/TASK-1509.md)                                                           |
| F08    | 停止用户正在查看的普通运行                              | 拆分或合并   | [TASK-1510](F/TASK-1510.md)、[TASK-1511](F/TASK-1511.md)                                                           |
| F09    | 以真实 RPC 验证普通对话                                 | 收窄职责     | [TASK-1512](F/TASK-1512.md)                                                                                        |
| F10    | 让协议投影和原线程流共享授权过滤                        | 收窄职责     | [TASK-1405](E/TASK-1405.md)                                                                                        |
| F11    | 将线程事件映射成有序 AG-UI 文本流                       | 拆分或合并   | [TASK-1406](E/TASK-1406.md)、[TASK-1407](E/TASK-1407.md)                                                           |
| F12    | 以授权线程订阅提供 AG-UI SSE                            | 拆分或合并   | [TASK-1408](E/TASK-1408.md)、[TASK-1409](E/TASK-1409.md)                                                           |
| F13    | 给 Web 会话接入临时增量                                 | 收窄职责     | [TASK-1513](F/TASK-1513.md)                                                                                        |
| F14    | 在 Web 开启失败时保留现有 Transcript                    | 收窄职责     | [TASK-1514](F/TASK-1514.md)                                                                                        |
| F15    | 把工具调用映射成安全 AG-UI 工具卡                       | 拆分或合并   | [TASK-1414](E/TASK-1414.md)、[TASK-1515](F/TASK-1515.md)                                                           |
| F16    | 为旧客户端定义审批降级                                  | 收窄职责     | [TASK-1516](F/TASK-1516.md)                                                                                        |
| F17    | 让现有审批卡提交原子回答                                | 收窄职责     | [TASK-1522](F/TASK-1522.md)                                                                                        |
| F18    | 验证审批界面遵循共享 UI 规则                            | 收窄职责     | [TASK-1527](F/TASK-1527.md)                                                                                        |
| F19    | 以真实数据库验收审批竞态                                | 收窄职责     | [TASK-1526](F/TASK-1526.md)                                                                                        |
| F20    | 阻止重复和乱序事件污染临时文本                          | 收窄职责     | [TASK-1410](E/TASK-1410.md)                                                                                        |
| F21    | 验证 13 字节切片仍能恢复 AG-UI SSE                      | 收窄职责     | [TASK-1411](E/TASK-1411.md)                                                                                        |
| F22    | 撤权后清除会话投影缓存                                  | 拆分或合并   | [TASK-1420](E/TASK-1420.md)、[TASK-1519](F/TASK-1519.md)                                                           |
| F23    | 冻结所见线程后再停止运行                                | 收窄职责     | [TASK-1511](F/TASK-1511.md)                                                                                        |
| F24    | 撤权和过期批准卡不产生副作用                            | 拆分或合并   | [TASK-1523](F/TASK-1523.md)、[TASK-1526](F/TASK-1526.md)                                                           |
| F25    | 把会话提供者接到中立描述符                              | 收窄职责     | [TASK-1404](E/TASK-1404.md)                                                                                        |
| F26    | 在能力关闭时验收普通聊天完整路径                        | 收窄职责     | [TASK-1512](F/TASK-1512.md)                                                                                        |
| F27    | 跑 Web 会话桥接的真实集成验收                           | 收窄职责     | [TASK-1528](F/TASK-1528.md)                                                                                        |
| G01    | 在准备真实验收前检测 KVM                                | 收窄职责     | [TASK-1601](G/TASK-1601.md)                                                                                        |
| G02    | 从共享设置读取必填字段和解析器                          | 收窄职责     | [TASK-1602](G/TASK-1602.md)                                                                                        |
| G03    | 固定 Cube SDK 版本并检查惰性加载                        | 收窄职责     | [TASK-1603](G/TASK-1603.md)                                                                                        |
| G04    | 构造默认断网与完整替换的创建策略                        | 收窄职责     | [TASK-1604](G/TASK-1604.md)                                                                                        |
| G05    | 校验端点并为沙箱引用绑定配置                            | 收窄职责     | [TASK-1605](G/TASK-1605.md)                                                                                        |
| G06    | 用固定模板创建、重连和删除沙箱                          | 拆分或合并   | [TASK-1607](G/TASK-1607.md)、[TASK-1608](G/TASK-1608.md)、[TASK-1609](G/TASK-1609.md)                              |
| G07    | 以非 root 用户运行命令并限制输出                        | 收窄职责     | [TASK-1610](G/TASK-1610.md)                                                                                        |
| G08    | 读写二进制工作区文件并校验边界                          | 拆分或合并   | [TASK-1611](G/TASK-1611.md)、[TASK-1612](G/TASK-1612.md)、[TASK-1613](G/TASK-1613.md)                              |
| G09    | 经已有归档流导出和导入工作区                            | 拆分或合并   | [TASK-1614](G/TASK-1614.md)、[TASK-1628](G/TASK-1628.md)                                                           |
| G10    | 以模板和部署上限约束沙箱创建                            | 收窄职责     | [TASK-1606](G/TASK-1606.md)                                                                                        |
| G11    | 为同一 Rakazo 镜像准备 Cube 的 OCI 模板                 | 收窄职责     | [TASK-1615](G/TASK-1615.md)                                                                                        |
| G12    | 把组件组合成可调用的 SandboxProvider                    | 收窄职责     | [TASK-1616](G/TASK-1616.md)                                                                                        |
| G13    | 用运行租约给活跃实例续 TTL                              | 收窄职责     | [TASK-1617](G/TASK-1617.md)                                                                                        |
| G14    | 通过共享 Linux 桌面创建隔离的浏览器会话                 | 拆分或合并   | [TASK-1618](G/TASK-1618.md)、[TASK-1636](G/TASK-1636.md)                                                           |
| G15    | 用服务器专用目标转发屏幕 HTTP 和 WebSocket              | 拆分或合并   | [TASK-1619](G/TASK-1619.md)、[TASK-1620](G/TASK-1620.md)                                                           |
| G16    | 把交互终端绑定到电脑控制租约                            | 收窄职责     | [TASK-1621](G/TASK-1621.md)                                                                                        |
| G17    | 让接管撤销已经建立的控制和终端连接                      | 收窄职责     | [TASK-1622](G/TASK-1622.md)                                                                                        |
| G18    | 接管前暂停代理输入并在释放后重新观察                    | 拆分或合并   | [TASK-1623](G/TASK-1623.md)、[TASK-1624](G/TASK-1624.md)                                                           |
| G19    | 区分迁移、暂停、缺失与未知实例状态                      | 收窄职责     | [TASK-1627](G/TASK-1627.md)                                                                                        |
| G20    | 恢复检查点后按当前世代切换电脑引用                      | 收窄职责     | [TASK-1628](G/TASK-1628.md)                                                                                        |
| G21    | 用已有维护任务清理过期和孤立实例                        | 收窄职责     | [TASK-1629](G/TASK-1629.md)                                                                                        |
| G22    | 从 Cube 工作区把二进制产物交给真实附件接口              | 收窄职责     | [TASK-1625](G/TASK-1625.md)                                                                                        |
| G23    | 默认关闭并通过共享设置注册提供者                        | 收窄职责     | [TASK-1626](G/TASK-1626.md)                                                                                        |
| G24    | 确认 Web 和 Electron 共用屏幕、终端与附件入口           | 拆分或合并   | [TASK-1813](I/TASK-1813.md)、[TASK-1822](I/TASK-1822.md)                                                           |
| G25    | 核对 Expo 屏幕接管、命令活动与文件交付                  | 拆分或合并   | [TASK-1921](J/TASK-1921.md)、[TASK-1922](J/TASK-1922.md)、[TASK-1923](J/TASK-1923.md)                              |
| G26    | 在 KVM 节点验证真实模板和首次运行                       | 收窄职责     | [TASK-1631](G/TASK-1631.md)                                                                                        |
| G27    | 验证真实节点的私有入站与关闭出站策略                    | 收窄职责     | [TASK-1632](G/TASK-1632.md)                                                                                        |
| G28    | 在 Web、Electron 和 Expo 实测接管和附件                 | 收窄职责     | [TASK-1630](G/TASK-1630.md)                                                                                        |
| G29    | 在真实节点演练掉线、到期和检查点恢复                    | 收窄职责     | [TASK-1633](G/TASK-1633.md)                                                                                        |
| G30    | 启用前读取同一版本的完整 Cube 验收记录                  | 收窄职责     | [TASK-1634](G/TASK-1634.md)                                                                                        |
| H01    | 固定 Open Connector SDK 版本                            | 收窄职责     | [TASK-1703](H/TASK-1703.md)                                                                                        |
| H02    | 校验网关配置与能力开关                                  | 收窄职责     | [TASK-1701](H/TASK-1701.md)                                                                                        |
| H03    | 约束网关请求的目标地址                                  | 拆分或合并   | [TASK-1702](H/TASK-1702.md)、[TASK-1704](H/TASK-1704.md)                                                           |
| H04    | 通过共享设置注册默认关闭的适配器                        | 收窄职责     | [TASK-1705](H/TASK-1705.md)                                                                                        |
| H05    | 用 SDK 获取网关目录候选                                 | 收窄职责     | [TASK-1706](H/TASK-1706.md)                                                                                        |
| H06    | 固定首个只读能力的 Action 和 schema                     | 拆分或合并   | [TASK-1707](H/TASK-1707.md)、[TASK-1733](H/TASK-1733.md)                                                           |
| H07    | 核对 Rakazo 连接与网关账号的绑定                        | 收窄职责     | [TASK-1708](H/TASK-1708.md)                                                                                        |
| H08    | 为 OAuth 开始请求绑定用户和空间                         | 收窄职责     | [TASK-1709](H/TASK-1709.md)                                                                                        |
| H09    | 核验回跳并发布连接状态变更                              | 收窄职责     | [TASK-1710](H/TASK-1710.md)                                                                                        |
| H10    | 把 OAuth 失效接入现有重新连接状态                       | 拆分或合并   | [TASK-1711](H/TASK-1711.md)、[TASK-1734](H/TASK-1734.md)                                                           |
| H11    | 登记与已授权账号相交的读取工具                          | 收窄职责     | [TASK-1712](H/TASK-1712.md)                                                                                        |
| H12    | 通过稳定账号读取日历事件                                | 收窄职责     | [TASK-1713](H/TASK-1713.md)                                                                                        |
| H13    | 在运行入口重读读取权限                                  | 收窄职责     | [TASK-1714](H/TASK-1714.md)                                                                                        |
| H14    | 让 Mastra 通过现有入口调用审查读取                      | 拆分或合并   | [TASK-1715](H/TASK-1715.md)、[TASK-1225](C/TASK-1225.md)                                                           |
| H15    | 跑通真实注册表的默认关闭与读取对照                      | 收窄职责     | [TASK-1716](H/TASK-1716.md)                                                                                        |
| H16    | 将日历写入登记为独立批准能力                            | 收窄职责     | [TASK-1717](H/TASK-1717.md)                                                                                        |
| H17    | 冻结审批版本和网关投递键                                | 收窄职责     | [TASK-1718](H/TASK-1718.md)                                                                                        |
| H18    | 用固定 HTTP 路由派发已批准写入                          | 收窄职责     | [TASK-1719](H/TASK-1719.md)                                                                                        |
| H19    | 把网关错误映射到效果状态                                | 收窄职责     | [TASK-1720](H/TASK-1720.md)                                                                                        |
| H20    | 沿用已批准查询核对外部写入                              | 收窄职责     | [TASK-1721](H/TASK-1721.md)                                                                                        |
| H21    | 撤销连接后阻止未投递的写入                              | 收窄职责     | [TASK-1722](H/TASK-1722.md)                                                                                        |
| H22    | 回放网关丢回执、同键与跨账号对照                        | 收窄职责     | [TASK-1723](H/TASK-1723.md)                                                                                        |
| H23    | 登记独立授权的 GitHub 仓库事件 Trigger                  | 收窄职责     | [TASK-1724](H/TASK-1724.md)                                                                                        |
| H24    | 验证 GitHub 回调签名和订阅归属                          | 收窄职责     | [TASK-1725](H/TASK-1725.md)                                                                                        |
| H25    | 把已验证 Trigger 事务化写入收件箱                       | 收窄职责     | [TASK-1726](H/TASK-1726.md)                                                                                        |
| H26    | 在 API 挂载关闭即无路由的回调                           | 收窄职责     | [TASK-1727](H/TASK-1727.md)                                                                                        |
| H27    | 用固定本地网关复核 OAuth 刷新和撤销边界                 | 拆分或合并   | [TASK-1729](H/TASK-1729.md)、[TASK-1730](H/TASK-1730.md)                                                           |
| H28    | 在管理员命令中启用与撤销网关配置                        | 收窄职责     | [TASK-1728](H/TASK-1728.md)                                                                                        |
| H29    | 记录只读上线顺序和实际环境验收                          | 拆分或合并   | [TASK-1732](H/TASK-1732.md)、[TASK-1735](H/TASK-1735.md)                                                           |
| I01    | 建立 Astryx 页面壳和中性色主题                          | 拆分或合并   | [TASK-1801](I/TASK-1801.md)、[TASK-1802](I/TASK-1802.md)、[TASK-1804](I/TASK-1804.md)                              |
| I02    | 实现聊天消息列表和输入区                                | 拆分或合并   | [TASK-1506](F/TASK-1506.md)、[TASK-1508](F/TASK-1508.md)                                                           |
| I03    | 实现可收起的计划详情面板                                | 收窄职责     | [TASK-1809](I/TASK-1809.md)                                                                                        |
| I04    | 实现 AG-UI 客户端事件绑定                               | 收窄职责     | [TASK-1513](F/TASK-1513.md)                                                                                        |
| I05    | 实现提交、审批、取消交互                                | 拆分或合并   | [TASK-1522](F/TASK-1522.md)、[TASK-1524](F/TASK-1524.md)                                                           |
| I06    | 实现 web 路由和深链恢复                                 | 收窄职责     | [TASK-1810](I/TASK-1810.md)                                                                                        |
| I07    | 实现 Electron 复用 web UI 的桥接                        | 拆分或合并   | [TASK-1819](I/TASK-1819.md)、[TASK-1826](I/TASK-1826.md)                                                           |
| I08    | 实现桌面附件和电脑卡片入口                              | 拆分或合并   | [TASK-1822](I/TASK-1822.md)、[TASK-1824](I/TASK-1824.md)                                                           |
| I09    | 执行 web + Electron 视觉与无障碍验收                    | 拆分或合并   | [TASK-1828](I/TASK-1828.md)、[TASK-1830](I/TASK-1830.md)                                                           |
| J01    | 建立 Expo 助手导航入口                                  | 拆分或合并   | [TASK-1901](J/TASK-1901.md)、[TASK-1903](J/TASK-1903.md)                                                           |
| J02    | 实现移动聊天界面和原生 composer                         | 拆分或合并   | [TASK-1904](J/TASK-1904.md)、[TASK-1905](J/TASK-1905.md)                                                           |
| J03    | 实现移动计划卡和审批按钮                                | 拆分或合并   | [TASK-1909](J/TASK-1909.md)、[TASK-1912](J/TASK-1912.md)                                                           |
| J04    | 实现移动信号订阅和前台追赶                              | 拆分或合并   | [TASK-1914](J/TASK-1914.md)、[TASK-1915](J/TASK-1915.md)                                                           |
| J05    | 实现移动电脑状态和附件下载                              | 拆分或合并   | [TASK-1921](J/TASK-1921.md)、[TASK-1923](J/TASK-1923.md)                                                           |
| J06    | 实现移动通知深链和未读状态                              | 拆分或合并   | [TASK-1917](J/TASK-1917.md)、[TASK-1919](J/TASK-1919.md)                                                           |
| J07    | 实现移动设置中的能力开关                                | 拆分或合并   | [TASK-1920](J/TASK-1920.md)、[TASK-1933](J/TASK-1933.md)                                                           |
| J08    | 移动端端到端验收和降级                                  | 拆分或合并   | [TASK-1928](J/TASK-1928.md)、[TASK-1929](J/TASK-1929.md)                                                           |
