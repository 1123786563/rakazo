# 消费在研交付

基础 175 项截至 2026-12-24 13:58 UTC 的只读采样，24 项在 review、2 项在 claimed、149 项未见事件。另按 2026-12-24 15:20 UTC 的文件快照纳入 2 项增补，extension 只说明存在规格，未判断领取人。只保存业务短码与状态，不提取操作人。状态可以变化。按[在研台账](../always-on/plan/README.md)的最新证据验收，不能把待审当成已合入。本计划不写入该台账。

每一行是一个交付边界。原始工时超过一小时，完整范围只计右侧拆分。预置正例、受限实现、故障反例和少量独立模型映射在同一原卡分支依序交接，只有整组通过后才能合入。读到已交付版本时直接核对接口与反例，删去该组剩余排期，沿用同一接口。若有人在做，等待原交付，禁止从本表另开竞争分支。新计划里原卡的后继依赖该组最后一张测试。

| 原卡 | 当时状态 | 原分钟 | 小时拆分 | 拆后分钟 |
| --- | --- | --- | --- | --- |
| [A01 识别同一次创建意图](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0001.md) | review | 85 | [TASK-2005](F/TASK-2005.md)、[TASK-2006](A/TASK-2006.md)、[TASK-2007](F/TASK-2007.md) | 120 |
| [B01 给来源事件分配可重放的键](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0002.md) | review | 85 | [TASK-2010](G/TASK-2010.md)、[TASK-2011](B/TASK-2011.md)、[TASK-2012](B/TASK-2012.md) | 120 |
| [C01 把委托触发与普通对话分开](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0003.md) | review | 100 | [TASK-2015](H/TASK-2015.md)、[TASK-2016](C/TASK-2016.md)、[TASK-2017](H/TASK-2017.md) | 120 |
| [D01 计算代理能做的最小动作集合](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0004.md) | review | 100 | [TASK-2020](I/TASK-2020.md)、[TASK-2021](D/TASK-2021.md)、[TASK-2022](D/TASK-2022.md) | 120 |
| [E01 离线重连只采纳较新快照](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0005.md) | review | 85 | [TASK-2025](J/TASK-2025.md)、[TASK-2026](E/TASK-2026.md)、[TASK-2027](J/TASK-2027.md) | 120 |
| [B02 区分追加、快照和增量缺口](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0006.md) | review | 100 | [TASK-2030](G/TASK-2030.md)、[TASK-2031](B/TASK-2031.md)、[TASK-2032](B/TASK-2032.md) | 120 |
| [C03 后台不占用聊天](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0007.md) | review | 110 | [TASK-2035](H/TASK-2035.md)、[TASK-2036](C/TASK-2036.md)、[TASK-2037](H/TASK-2037.md) | 120 |
| [A02 保存私有目标和创建键](../../../docs/super-agent/always-on/08-tasks/database/TASK-0008.md) | review | 115 | [TASK-2040](F/TASK-2040.md)、[TASK-2041](A/TASK-2041.md)、[TASK-2042](A/TASK-2042.md)、[TASK-2043](A/TASK-2043.md) | 160 |
| [D13 冻结跨尝试业务动作键](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0009.md) | review | 100 | [TASK-2045](I/TASK-2045.md)、[TASK-2046](D/TASK-2046.md)、[TASK-2047](I/TASK-2047.md) | 120 |
| [E02 界定创建意图与身份边界](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0010.md) | review | 100 | [TASK-2050](J/TASK-2050.md)、[TASK-2051](E/TASK-2051.md)、[TASK-2052](E/TASK-2052.md) | 120 |
| [A03 限制原成员的读取范围](../../../docs/super-agent/always-on/08-tasks/database/TASK-0011.md) | unseen | 110 | [TASK-2055](F/TASK-2055.md)、[TASK-2056](A/TASK-2056.md)、[TASK-2057](F/TASK-2057.md) | 120 |
| [B03 确定一次跟进的实际时刻](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0012.md) | review | 100 | [TASK-2060](G/TASK-2060.md)、[TASK-2061](B/TASK-2061.md)、[TASK-2062](B/TASK-2062.md) | 120 |
| [C08 选取有界的当前批次](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0013.md) | review | 100 | [TASK-2065](H/TASK-2065.md)、[TASK-2066](C/TASK-2066.md)、[TASK-2067](H/TASK-2067.md) | 120 |
| [D06 计算可证明的单次费用上界](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0014.md) | review | 100 | [TASK-2070](I/TASK-2070.md)、[TASK-2071](D/TASK-2071.md)、[TASK-2072](D/TASK-2072.md) | 120 |
| [E03 定义控制与修订命令](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0015.md) | review | 100 | [TASK-2075](J/TASK-2075.md)、[TASK-2076](E/TASK-2076.md)、[TASK-2077](J/TASK-2077.md) | 120 |
| [A04 追加不可覆盖的命令收据](../../../docs/super-agent/always-on/08-tasks/database/TASK-0016.md) | unseen | 115 | [TASK-2080](F/TASK-2080.md)、[TASK-2081](A/TASK-2081.md)、[TASK-2082](A/TASK-2082.md)、[TASK-2083](A/TASK-2083.md) | 160 |
| [B04 建立最小入站信封](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0017.md) | review | 100 | [TASK-2085](G/TASK-2085.md)、[TASK-2086](B/TASK-2086.md)、[TASK-2087](G/TASK-2087.md) | 120 |
| [C05 隔离常规接管扫描](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0018.md) | review | 110 | [TASK-2090](H/TASK-2090.md)、[TASK-2091](C/TASK-2091.md)、[TASK-2092](C/TASK-2092.md) | 120 |
| [D02 在检索前排除失效笔记](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0019.md) | review | 100 | [TASK-2095](I/TASK-2095.md)、[TASK-2096](D/TASK-2096.md)、[TASK-2097](I/TASK-2097.md) | 120 |
| [E04 区分答复、核对与已读](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0020.md) | unseen | 100 | [TASK-2100](J/TASK-2100.md)、[TASK-2101](E/TASK-2101.md)、[TASK-2102](E/TASK-2102.md) | 120 |
| [A05 绑定唯一的来源实例](../../../docs/super-agent/always-on/08-tasks/database/TASK-0021.md) | unseen | 110 | [TASK-2105](F/TASK-2105.md)、[TASK-2106](A/TASK-2106.md)、[TASK-2107](A/TASK-2107.md)、[TASK-2108](F/TASK-2108.md) | 160 |
| [B06 统一恢复作业标识](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0022.md) | review | 100 | [TASK-2110](G/TASK-2110.md)、[TASK-2111](B/TASK-2111.md)、[TASK-2112](B/TASK-2112.md) | 120 |
| [C02 隔离聊天与追加输入](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0023.md) | review | 100 | [TASK-2115](H/TASK-2115.md)、[TASK-2116](C/TASK-2116.md)、[TASK-2117](H/TASK-2117.md) | 120 |
| [D03 找不到依据时返回未知](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0024.md) | review | 100 | [TASK-2120](I/TASK-2120.md)、[TASK-2121](D/TASK-2121.md)、[TASK-2122](D/TASK-2122.md) | 120 |
| [E05 设计安全的可见投影](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0025.md) | unseen | 110 | [TASK-2125](J/TASK-2125.md)、[TASK-2126](E/TASK-2126.md)、[TASK-2127](J/TASK-2127.md) | 120 |
| [A06 存储一次性跟进](../../../docs/super-agent/always-on/08-tasks/database/TASK-0026.md) | unseen | 110 | [TASK-2130](F/TASK-2130.md)、[TASK-2131](A/TASK-2131.md)、[TASK-2132](A/TASK-2132.md)、[TASK-2133](A/TASK-2133.md) | 160 |
| [B07 注册可识别的恢复作业](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0027.md) | claimed | 110 | [TASK-2135](G/TASK-2135.md)、[TASK-2136](B/TASK-2136.md)、[TASK-2137](B/TASK-2137.md)、[TASK-2138](G/TASK-2138.md) | 160 |
| [C04 普通停止不误伤目标](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0028.md) | review | 100 | [TASK-2140](H/TASK-2140.md)、[TASK-2141](C/TASK-2141.md)、[TASK-2142](C/TASK-2142.md) | 120 |
| [D23 电脑离线时等待指定设备](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0029.md) | review | 100 | [TASK-2145](I/TASK-2145.md)、[TASK-2146](D/TASK-2146.md)、[TASK-2147](I/TASK-2147.md) | 120 |
| [E07 限定个人信号的订阅范围](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0030.md) | unseen | 100 | [TASK-2150](J/TASK-2150.md)、[TASK-2151](E/TASK-2151.md)、[TASK-2152](E/TASK-2152.md) | 120 |
| [A07 限制每个目标的活跃批次](../../../docs/super-agent/always-on/08-tasks/database/TASK-0031.md) | unseen | 115 | [TASK-2155](F/TASK-2155.md)、[TASK-2156](A/TASK-2156.md)、[TASK-2157](A/TASK-2157.md)、[TASK-2158](F/TASK-2158.md) | 160 |
| [B08 在业务事务中保护下一步](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0032.md) | unseen | 110 | [TASK-2160](G/TASK-2160.md)、[TASK-2161](B/TASK-2161.md)、[TASK-2162](B/TASK-2162.md) | 120 |
| [C06 从公共活动列表移除私有运行](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0033.md) | claimed | 100 | [TASK-2165](H/TASK-2165.md)、[TASK-2166](C/TASK-2166.md)、[TASK-2167](H/TASK-2167.md) | 120 |
| [E06 定义九个独立的 RPC 操作](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0034.md) | unseen | 100 | [TASK-2170](J/TASK-2170.md)、[TASK-2171](E/TASK-2171.md)、[TASK-2172](E/TASK-2172.md) | 120 |
| [A08 隔离重放与来源版本](../../../docs/super-agent/always-on/08-tasks/database/TASK-0035.md) | unseen | 115 | [TASK-2175](F/TASK-2175.md)、[TASK-2176](A/TASK-2176.md)、[TASK-2177](A/TASK-2177.md)、[TASK-2178](F/TASK-2178.md) | 160 |
| [B19 按接收人冻结交付键](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0036.md) | review | 100 | [TASK-2180](G/TASK-2180.md)、[TASK-2181](B/TASK-2181.md)、[TASK-2182](B/TASK-2182.md) | 120 |
| [C07 默认禁止生产触发](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0037.md) | unseen | 85 | [TASK-2185](H/TASK-2185.md)、[TASK-2186](C/TASK-2186.md)、[TASK-2187](H/TASK-2187.md) | 120 |
| [E14 合并重连和变更后的回读](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0038.md) | unseen | 100 | [TASK-2190](J/TASK-2190.md)、[TASK-2191](E/TASK-2191.md)、[TASK-2192](E/TASK-2192.md) | 120 |
| [A15 锁内校验操作者](../../../docs/super-agent/always-on/08-tasks/database/TASK-0039.md) | unseen | 100 | [TASK-2195](F/TASK-2195.md)、[TASK-2196](A/TASK-2196.md)、[TASK-2197](F/TASK-2197.md) | 120 |
| [B21 给通知选择静默、延后或待发](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0040.md) | review | 100 | [TASK-2200](G/TASK-2200.md)、[TASK-2201](B/TASK-2201.md)、[TASK-2202](B/TASK-2202.md) | 120 |
| [E25 共享控制动作与断线重放](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0041.md) | unseen | 100 | [TASK-2205](J/TASK-2205.md)、[TASK-2206](E/TASK-2206.md)、[TASK-2207](J/TASK-2207.md) | 120 |
| [A09 保留已完成的步骤](../../../docs/super-agent/always-on/08-tasks/database/TASK-0042.md) | unseen | 110 | [TASK-2210](F/TASK-2210.md)、[TASK-2211](A/TASK-2211.md)、[TASK-2212](A/TASK-2212.md)、[TASK-2213](A/TASK-2213.md) | 160 |
| [B05 持久化绑定和换绑](../../../docs/super-agent/always-on/08-tasks/database/TASK-0043.md) | unseen | 110 | [TASK-2215](G/TASK-2215.md)、[TASK-2216](B/TASK-2216.md)、[TASK-2217](G/TASK-2217.md) | 120 |
| [D05 限制长期写入范围](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0044.md) | unseen | 110 | [TASK-2220](I/TASK-2220.md)、[TASK-2221](D/TASK-2221.md)、[TASK-2222](D/TASK-2222.md) | 120 |
| [E08 仅向当前授权人发布变更](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0045.md) | unseen | 110 | [TASK-2225](J/TASK-2225.md)、[TASK-2226](E/TASK-2226.md)、[TASK-2227](J/TASK-2227.md) | 120 |
| [A10 冻结动作和审批关系](../../../docs/super-agent/always-on/08-tasks/database/TASK-0046.md) | unseen | 115 | [TASK-2230](F/TASK-2230.md)、[TASK-2231](A/TASK-2231.md)、[TASK-2232](A/TASK-2232.md)、[TASK-2233](A/TASK-2233.md) | 160 |
| [B09 保存首次收件与冲突处置](../../../docs/super-agent/always-on/08-tasks/database/TASK-0047.md) | unseen | 110 | [TASK-2235](G/TASK-2235.md)、[TASK-2236](B/TASK-2236.md)、[TASK-2237](G/TASK-2237.md) | 120 |
| [C10 只追加有凭据的检查点](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0048.md) | unseen | 100 | [TASK-2240](H/TASK-2240.md)、[TASK-2241](C/TASK-2241.md)、[TASK-2242](C/TASK-2242.md) | 120 |
| [E09 把目标接到现有订阅](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0049.md) | unseen | 110 | [TASK-2245](J/TASK-2245.md)、[TASK-2246](E/TASK-2246.md)、[TASK-2247](J/TASK-2247.md) | 120 |
| [A16 让命令重放返回原版本](../../../docs/super-agent/always-on/08-tasks/database/TASK-0050.md) | unseen | 110 | [TASK-2250](F/TASK-2250.md)、[TASK-2251](A/TASK-2251.md)、[TASK-2252](A/TASK-2252.md) | 120 |
| [B10 补齐缺口再推进游标](../../../docs/super-agent/always-on/08-tasks/database/TASK-0051.md) | unseen | 110 | [TASK-2255](G/TASK-2255.md)、[TASK-2256](B/TASK-2256.md)、[TASK-2257](G/TASK-2257.md) | 120 |
| [C23 在真实消息生成后提供事务钩子](../../../docs/super-agent/always-on/08-tasks/database/TASK-0052.md) | unseen | 100 | [TASK-2260](H/TASK-2260.md)、[TASK-2261](C/TASK-2261.md)、[TASK-2262](C/TASK-2262.md) | 120 |
| [D14 写入不可偷换的工具意图](../../../docs/super-agent/always-on/08-tasks/database/TASK-0053.md) | unseen | 110 | [TASK-2265](I/TASK-2265.md)、[TASK-2266](D/TASK-2266.md)、[TASK-2267](I/TASK-2267.md) | 120 |
| [E15 Web 与 Electron 共用目标回读](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0054.md) | unseen | 110 | [TASK-2270](J/TASK-2270.md)、[TASK-2271](E/TASK-2271.md)、[TASK-2272](E/TASK-2272.md) | 120 |
| [A17 保护目标指令内容](../../../docs/super-agent/always-on/08-tasks/database/TASK-0055.md) | unseen | 110 | [TASK-2275](F/TASK-2275.md)、[TASK-2276](A/TASK-2276.md)、[TASK-2277](F/TASK-2277.md) | 120 |
| [B11 共享来源只确认完整页](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0056.md) | unseen | 115 | [TASK-2280](G/TASK-2280.md)、[TASK-2281](B/TASK-2281.md)、[TASK-2282](B/TASK-2282.md) | 120 |
| [C09 原子开一个协调批次](../../../docs/super-agent/always-on/08-tasks/database/TASK-0057.md) | unseen | 115 | [TASK-2285](H/TASK-2285.md)、[TASK-2286](C/TASK-2286.md)、[TASK-2287](H/TASK-2287.md) | 120 |
| [D15 生成可核对的批准预览](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0058.md) | unseen | 100 | [TASK-2290](I/TASK-2290.md)、[TASK-2291](D/TASK-2291.md)、[TASK-2292](D/TASK-2292.md) | 120 |
| [E16 Expo 回前台补读](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0059.md) | unseen | 110 | [TASK-2295](J/TASK-2295.md)、[TASK-2296](E/TASK-2296.md)、[TASK-2297](J/TASK-2297.md) | 120 |
| [A11 保存预算窗口](../../../docs/super-agent/always-on/08-tasks/database/TASK-0060.md) | unseen | 110 | [TASK-2300](F/TASK-2300.md)、[TASK-2301](A/TASK-2301.md)、[TASK-2302](A/TASK-2302.md)、[TASK-2303](A/TASK-2303.md) | 160 |
| [B13 创建并替换一次性闹钟](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0061.md) | unseen | 110 | [TASK-2305](G/TASK-2305.md)、[TASK-2306](B/TASK-2306.md)、[TASK-2307](G/TASK-2307.md) | 120 |
| [C11 把开批与接管备份绑在一起](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0062.md) | unseen | 110 | [TASK-2310](H/TASK-2310.md)、[TASK-2311](C/TASK-2311.md)、[TASK-2312](C/TASK-2312.md) | 120 |
| [D17 在普通工具入口拦住旁路](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0063.md) | unseen | 110 | [TASK-2315](I/TASK-2315.md)、[TASK-2316](D/TASK-2316.md)、[TASK-2317](I/TASK-2317.md) | 120 |
| [E32 限制付费与外部能力的开放顺序](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0064.md) | unseen | 100 | [TASK-2320](J/TASK-2320.md)、[TASK-2321](E/TASK-2321.md)、[TASK-2322](E/TASK-2322.md) | 120 |
| [A18 同事务创建只读委托](../../../docs/super-agent/always-on/08-tasks/database/TASK-0065.md) | unseen | 115 | [TASK-2325](F/TASK-2325.md)、[TASK-2326](A/TASK-2326.md)、[TASK-2327](F/TASK-2327.md) | 120 |
| [B29 按独立标签评估提醒](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0066.md) | unseen | 100 | [TASK-2330](G/TASK-2330.md)、[TASK-2331](B/TASK-2331.md)、[TASK-2332](B/TASK-2332.md) | 120 |
| [C13 认领时校验目标和批次](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0067.md) | unseen | 115 | [TASK-2335](H/TASK-2335.md)、[TASK-2336](C/TASK-2336.md)、[TASK-2337](H/TASK-2337.md) | 120 |
| [D16 锁内重新判定批准资格](../../../docs/super-agent/always-on/08-tasks/database/TASK-0068.md) | unseen | 115 | [TASK-2340](I/TASK-2340.md)、[TASK-2341](D/TASK-2341.md)、[TASK-2342](D/TASK-2342.md) | 120 |
| [E30 在提交前冻结用户看到的范围](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0069.md) | unseen | 100 | [TASK-2345](J/TASK-2345.md)、[TASK-2346](E/TASK-2346.md)、[TASK-2347](J/TASK-2347.md) | 120 |
| [A12 约束一次调用的预留](../../../docs/super-agent/always-on/08-tasks/database/TASK-0070.md) | unseen | 110 | [TASK-2350](F/TASK-2350.md)、[TASK-2351](A/TASK-2351.md)、[TASK-2352](A/TASK-2352.md)、[TASK-2353](A/TASK-2353.md) | 160 |
| [C14 接管后中断旧尝试](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0071.md) | unseen | 110 | [TASK-2355](H/TASK-2355.md)、[TASK-2356](C/TASK-2356.md)、[TASK-2357](H/TASK-2357.md) | 120 |
| [D18 合并重复效果的不同状态](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0072.md) | unseen | 100 | [TASK-2360](I/TASK-2360.md)、[TASK-2361](D/TASK-2361.md)、[TASK-2362](D/TASK-2362.md) | 120 |
| [E10 验证创建请求的身份与拒绝](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0073.md) | unseen | 110 | [TASK-2365](J/TASK-2365.md)、[TASK-2366](E/TASK-2366.md)、[TASK-2367](J/TASK-2367.md) | 120 |
| [A22 暂停时作废旧执行权](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0074.md) | unseen | 110 | [TASK-2370](F/TASK-2370.md)、[TASK-2371](A/TASK-2371.md)、[TASK-2372](A/TASK-2372.md) | 120 |
| [C15 续租时顺延对应保护](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0075.md) | unseen | 100 | [TASK-2375](H/TASK-2375.md)、[TASK-2376](C/TASK-2376.md)、[TASK-2377](H/TASK-2377.md) | 120 |
| [D19 在执行前最后一次核权](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0076.md) | unseen | 110 | [TASK-2380](I/TASK-2380.md)、[TASK-2381](D/TASK-2381.md)、[TASK-2382](D/TASK-2382.md) | 120 |
| [E28 桌面深链必须回读](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0077.md) | unseen | 100 | [TASK-2385](J/TASK-2385.md)、[TASK-2386](E/TASK-2386.md)、[TASK-2387](J/TASK-2387.md) | 120 |
| [A13 固定交付目的地](../../../docs/super-agent/always-on/08-tasks/database/TASK-0078.md) | unseen | 115 | [TASK-2390](F/TASK-2390.md)、[TASK-2391](A/TASK-2391.md)、[TASK-2392](A/TASK-2392.md)、[TASK-2393](A/TASK-2393.md) | 160 |
| [C16 恢复时按引用装配最小上下文](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0079.md) | unseen | 110 | [TASK-2395](H/TASK-2395.md)、[TASK-2396](C/TASK-2396.md)、[TASK-2397](H/TASK-2397.md) | 120 |
| [D07 互斥建立预算窗口](../../../docs/super-agent/always-on/08-tasks/database/TASK-0080.md) | unseen | 110 | [TASK-2400](I/TASK-2400.md)、[TASK-2401](D/TASK-2401.md)、[TASK-2402](D/TASK-2402.md) | 120 |
| [E29 手机通知只负责定位](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0081.md) | unseen | 100 | [TASK-2405](J/TASK-2405.md)、[TASK-2406](E/TASK-2406.md)、[TASK-2407](J/TASK-2407.md) | 120 |
| [A23 恢复前检查不确定效果](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0082.md) | unseen | 100 | [TASK-2410](F/TASK-2410.md)、[TASK-2411](A/TASK-2411.md)、[TASK-2412](A/TASK-2412.md) | 120 |
| [B20 随收尾保存发件意图](../../../docs/super-agent/always-on/08-tasks/database/TASK-0083.md) | unseen | 110 | [TASK-2415](G/TASK-2415.md)、[TASK-2416](B/TASK-2416.md)、[TASK-2417](G/TASK-2417.md) | 120 |
| [C17 到期备份先复核再认领](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0084.md) | unseen | 110 | [TASK-2420](H/TASK-2420.md)、[TASK-2421](C/TASK-2421.md)、[TASK-2422](C/TASK-2422.md) | 120 |
| [D20 分离动作认领和网络请求](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0085.md) | unseen | 115 | [TASK-2425](I/TASK-2425.md)、[TASK-2426](D/TASK-2426.md)、[TASK-2427](I/TASK-2427.md) | 120 |
| [E19 已读位置单调递增](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0086.md) | unseen | 100 | [TASK-2430](J/TASK-2430.md)、[TASK-2431](E/TASK-2431.md)、[TASK-2432](E/TASK-2432.md) | 120 |
| [A19 先重验再返回快照](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0087.md) | unseen | 100 | [TASK-2435](F/TASK-2435.md)、[TASK-2436](A/TASK-2436.md)、[TASK-2437](F/TASK-2437.md) | 120 |
| [C18 装配确定性只读执行](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0088.md) | unseen | 110 | [TASK-2440](H/TASK-2440.md)、[TASK-2441](C/TASK-2441.md)、[TASK-2442](C/TASK-2442.md) | 120 |
| [D08 先占用再调用](../../../docs/super-agent/always-on/08-tasks/database/TASK-0089.md) | unseen | 115 | [TASK-2445](I/TASK-2445.md)、[TASK-2446](D/TASK-2446.md)、[TASK-2447](I/TASK-2447.md) | 120 |
| [A24 停止委托且保留结算](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0090.md) | unseen | 115 | [TASK-2450](F/TASK-2450.md)、[TASK-2451](A/TASK-2451.md)、[TASK-2452](A/TASK-2452.md) | 120 |
| [C19 收尾原子写入结果和进度](../../../docs/super-agent/always-on/08-tasks/database/TASK-0091.md) | unseen | 115 | [TASK-2455](H/TASK-2455.md)、[TASK-2456](C/TASK-2456.md)、[TASK-2457](H/TASK-2457.md) | 120 |
| [D21 按能力选择恢复路径](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0092.md) | unseen | 100 | [TASK-2460](I/TASK-2460.md)、[TASK-2461](D/TASK-2461.md)、[TASK-2462](D/TASK-2462.md) | 120 |
| [A20 稳定分页列出委托](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0093.md) | unseen | 110 | [TASK-2465](F/TASK-2465.md)、[TASK-2466](A/TASK-2466.md)、[TASK-2467](F/TASK-2467.md) | 120 |
| [B22 领取前重验收件人](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0094.md) | unseen | 115 | [TASK-2470](G/TASK-2470.md)、[TASK-2471](B/TASK-2471.md)、[TASK-2472](B/TASK-2472.md) | 120 |
| [C24 写入 T4 等待及截止保护](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0095.md) | unseen | 115 | [TASK-2475](H/TASK-2475.md)、[TASK-2476](C/TASK-2476.md)、[TASK-2477](H/TASK-2477.md) | 120 |
| [D09 把未知费用留在原窗口](../../../docs/super-agent/always-on/08-tasks/database/TASK-0096.md) | unseen | 110 | [TASK-2480](I/TASK-2480.md)、[TASK-2481](D/TASK-2481.md)、[TASK-2482](D/TASK-2482.md) | 120 |
| [A21 回读授权范围内的历史](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0097.md) | unseen | 100 | [TASK-2485](F/TASK-2485.md)、[TASK-2486](A/TASK-2486.md)、[TASK-2487](F/TASK-2487.md) | 120 |
| [B23 把发送权交给已有消息队列](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0098.md) | unseen | 110 | [TASK-2490](G/TASK-2490.md)、[TASK-2491](B/TASK-2491.md)、[TASK-2492](B/TASK-2492.md) | 120 |
| [C25 让旧答复入口识别委托专属卡](../../../docs/super-agent/always-on/08-tasks/database/TASK-0099.md) | unseen | 110 | [TASK-2495](H/TASK-2495.md)、[TASK-2496](C/TASK-2496.md)、[TASK-2497](H/TASK-2497.md) | 120 |
| [D22 接入工具核对与原始回执](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0100.md) | unseen | 110 | [TASK-2500](I/TASK-2500.md)、[TASK-2501](D/TASK-2501.md)、[TASK-2502](D/TASK-2502.md) | 120 |
| [A25 修改范围时提升代数](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0101.md) | unseen | 110 | [TASK-2505](F/TASK-2505.md)、[TASK-2506](A/TASK-2506.md)、[TASK-2507](F/TASK-2507.md) | 120 |
| [B24 合并受理与送达回执](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0102.md) | unseen | 110 | [TASK-2510](G/TASK-2510.md)、[TASK-2511](B/TASK-2511.md)、[TASK-2512](B/TASK-2512.md) | 120 |
| [C12 接通 T1 收件和本进程首启](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0103.md) | unseen | 115 | [TASK-2515](H/TASK-2515.md)、[TASK-2516](C/TASK-2516.md)、[TASK-2517](H/TASK-2517.md) | 120 |
| [D10 修复迟到用量的重复登记风险](../../../docs/super-agent/always-on/08-tasks/database/TASK-0104.md) | unseen | 115 | [TASK-2520](I/TASK-2520.md)、[TASK-2521](D/TASK-2521.md)、[TASK-2522](D/TASK-2522.md) | 120 |
| [E11 在查询中强制可见性](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0105.md) | unseen | 110 | [TASK-2525](J/TASK-2525.md)、[TASK-2526](E/TASK-2526.md)、[TASK-2527](J/TASK-2527.md) | 120 |
| [A26 向 API 提供受限数据库入口](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0106.md) | unseen | 100 | [TASK-2530](F/TASK-2530.md)、[TASK-2531](A/TASK-2531.md)、[TASK-2532](A/TASK-2532.md) | 120 |
| [B14 把到期时钟转成唯一事件](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0107.md) | unseen | 115 | [TASK-2535](G/TASK-2535.md)、[TASK-2536](B/TASK-2536.md)、[TASK-2537](G/TASK-2537.md) | 120 |
| [C26 把决策和续跑放入 T5](../../../docs/super-agent/always-on/08-tasks/database/TASK-0108.md) | unseen | 115 | [TASK-2540](H/TASK-2540.md)、[TASK-2541](C/TASK-2541.md)、[TASK-2542](C/TASK-2542.md) | 120 |
| [D04 把授权笔记接入上下文](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0109.md) | unseen | 110 | [TASK-2545](I/TASK-2545.md)、[TASK-2546](D/TASK-2546.md)、[TASK-2547](I/TASK-2547.md) | 120 |
| [E12 路由控制命令和冲突](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0110.md) | unseen | 100 | [TASK-2550](J/TASK-2550.md)、[TASK-2551](E/TASK-2551.md)、[TASK-2552](E/TASK-2552.md) | 120 |
| [A14 复查整套访问策略](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0111.md) | unseen | 100 | [TASK-2555](F/TASK-2555.md)、[TASK-2556](A/TASK-2556.md)、[TASK-2557](F/TASK-2557.md) | 115 |
| [B15 消除周期的双触发](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0112.md) | unseen | 115 | [TASK-2560](G/TASK-2560.md)、[TASK-2561](B/TASK-2561.md)、[TASK-2562](B/TASK-2562.md) | 120 |
| [C27 让截止与批准互斥](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0113.md) | unseen | 115 | [TASK-2565](H/TASK-2565.md)、[TASK-2566](C/TASK-2566.md)、[TASK-2567](H/TASK-2567.md) | 120 |
| [D11 把预算判定接到模型前](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0114.md) | unseen | 110 | [TASK-2570](I/TASK-2570.md)、[TASK-2571](D/TASK-2571.md)、[TASK-2572](D/TASK-2572.md) | 120 |
| [E13 让测试空间可创建和回读](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0115.md) | unseen | 115 | [TASK-2575](J/TASK-2575.md)、[TASK-2576](E/TASK-2576.md)、[TASK-2577](E/TASK-2577.md)、[TASK-2578](J/TASK-2578.md) | 160 |
| [A27 验证滚动升级可读](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0116.md) | unseen | 115 | [TASK-2580](F/TASK-2580.md)、[TASK-2581](A/TASK-2581.md)、[TASK-2582](A/TASK-2582.md) | 115 |
| [B18 让两个运行入口都接管](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0117.md) | unseen | 110 | [TASK-2585](G/TASK-2585.md)、[TASK-2586](B/TASK-2586.md)、[TASK-2587](G/TASK-2587.md) | 120 |
| [C29 区分可重试故障和等待](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0118.md) | unseen | 100 | [TASK-2590](H/TASK-2590.md)、[TASK-2591](C/TASK-2591.md)、[TASK-2592](C/TASK-2592.md) | 120 |
| [D25 按目标汇总费用真值](../../../docs/super-agent/always-on/08-tasks/database/TASK-0119.md) | unseen | 100 | [TASK-2595](I/TASK-2595.md)、[TASK-2596](D/TASK-2596.md)、[TASK-2597](I/TASK-2597.md) | 120 |
| [E21 在现有活动入口显示委托](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0120.md) | unseen | 100 | [TASK-2600](J/TASK-2600.md)、[TASK-2601](E/TASK-2601.md)、[TASK-2602](E/TASK-2602.md)、[TASK-2603](E/TASK-2603.md) | 160 |
| [A32 把已确认草稿变为可执行目标](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0121.md) | unseen | 115 | [TASK-2605](F/TASK-2605.md)、[TASK-2606](A/TASK-2606.md)、[TASK-2607](F/TASK-2607.md) | 120 |
| [B25 丢回执后只按能力恢复](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0122.md) | unseen | 115 | [TASK-2610](G/TASK-2610.md)、[TASK-2611](B/TASK-2611.md)、[TASK-2612](B/TASK-2612.md) | 120 |
| [C20 收尾检查迟到输入](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0123.md) | unseen | 115 | [TASK-2615](H/TASK-2615.md)、[TASK-2616](C/TASK-2616.md)、[TASK-2617](H/TASK-2617.md) | 120 |
| [D12 区分预算等待与可恢复错误](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0124.md) | unseen | 100 | [TASK-2620](I/TASK-2620.md)、[TASK-2621](D/TASK-2621.md)、[TASK-2622](D/TASK-2622.md) | 120 |
| [E22 把委托接入手机活动入口](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0125.md) | unseen | 100 | [TASK-2625](J/TASK-2625.md)、[TASK-2626](E/TASK-2626.md)、[TASK-2627](J/TASK-2627.md) | 120 |
| [A29 找出无人接手的记录](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0126.md) | unseen | 100 | [TASK-2630](F/TASK-2630.md)、[TASK-2631](A/TASK-2631.md)、[TASK-2632](A/TASK-2632.md) | 120 |
| [B28 保留人工核对结果](../../../docs/super-agent/always-on/08-tasks/database/TASK-0127.md) | unseen | 100 | [TASK-2635](G/TASK-2635.md)、[TASK-2636](B/TASK-2636.md)、[TASK-2637](G/TASK-2637.md) | 120 |
| [C28 答复提交后立即恢复原 Run](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0128.md) | unseen | 110 | [TASK-2640](H/TASK-2640.md)、[TASK-2641](C/TASK-2641.md)、[TASK-2642](C/TASK-2642.md) | 120 |
| [D24 限制设备回执能改变的事实](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0129.md) | unseen | 110 | [TASK-2645](I/TASK-2645.md)、[TASK-2646](D/TASK-2646.md)、[TASK-2647](I/TASK-2647.md) | 120 |
| [E20 挂载已读命令](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0130.md) | unseen | 100 | [TASK-2650](J/TASK-2650.md)、[TASK-2651](E/TASK-2651.md)、[TASK-2652](E/TASK-2652.md) | 120 |
| [A30 对齐交付与审计链](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0131.md) | unseen | 110 | [TASK-2655](F/TASK-2655.md)、[TASK-2656](A/TASK-2656.md)、[TASK-2657](F/TASK-2657.md) | 120 |
| [B26 封住完工镜像旁路](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0132.md) | unseen | 100 | [TASK-2660](G/TASK-2660.md)、[TASK-2661](B/TASK-2661.md)、[TASK-2662](B/TASK-2662.md) | 120 |
| [C30 在关闭信号处安全让出](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0133.md) | unseen | 110 | [TASK-2665](H/TASK-2665.md)、[TASK-2666](C/TASK-2666.md)、[TASK-2667](H/TASK-2667.md) | 120 |
| [D26 记录接管与拒绝原因](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0134.md) | unseen | 100 | [TASK-2670](I/TASK-2670.md)、[TASK-2671](D/TASK-2671.md)、[TASK-2672](D/TASK-2672.md) | 120 |
| [E26 Web 和桌面可独立暂停或停止](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0135.md) | unseen | 100 | [TASK-2675](J/TASK-2675.md)、[TASK-2676](E/TASK-2676.md)、[TASK-2677](J/TASK-2677.md) | 120 |
| [A31 Web 与桌面确认创建范围](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0136.md) | unseen | 110 | [TASK-2680](F/TASK-2680.md)、[TASK-2681](A/TASK-2681.md)、[TASK-2682](A/TASK-2682.md) | 120 |
| [B27 已读后撤下旧通知](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0137.md) | unseen | 110 | [TASK-2685](G/TASK-2685.md)、[TASK-2686](B/TASK-2686.md)、[TASK-2687](G/TASK-2687.md) | 120 |
| [C32 通过真实运行入口完成一次只读委托](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0138.md) | unseen | 115 | [TASK-2690](H/TASK-2690.md)、[TASK-2691](C/TASK-2691.md)、[TASK-2692](C/TASK-2692.md) | 120 |
| [D27 让记忆质量退化可见](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0139.md) | unseen | 100 | [TASK-2695](I/TASK-2695.md)、[TASK-2696](D/TASK-2696.md)、[TASK-2697](I/TASK-2697.md) | 115 |
| [E27 手机可独立暂停或停止](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0140.md) | unseen | 100 | [TASK-2700](J/TASK-2700.md)、[TASK-2701](E/TASK-2701.md)、[TASK-2702](E/TASK-2702.md) | 120 |
| [A28 删除正文时保留核对凭据](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0141.md) | unseen | 110 | [TASK-2705](F/TASK-2705.md)、[TASK-2706](A/TASK-2706.md)、[TASK-2707](F/TASK-2707.md) | 120 |
| [B31 手机确认创建范围](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0142.md) | unseen | 110 | [TASK-2710](G/TASK-2710.md)、[TASK-2711](B/TASK-2711.md)、[TASK-2712](B/TASK-2712.md) | 120 |
| [C21 让私有结果和交付意图一起生效](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0143.md) | unseen | 110 | [TASK-2715](H/TASK-2715.md)、[TASK-2716](C/TASK-2716.md)、[TASK-2717](H/TASK-2717.md) | 120 |
| [D32 在受限回合使用已有运行时](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0144.md) | unseen | 110 | [TASK-2720](I/TASK-2720.md)、[TASK-2721](D/TASK-2721.md)、[TASK-2722](D/TASK-2722.md) | 120 |
| [E17 提交准确的批准和拒绝](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0145.md) | unseen | 110 | [TASK-2725](J/TASK-2725.md)、[TASK-2726](E/TASK-2726.md)、[TASK-2727](E/TASK-2727.md)、[TASK-2728](J/TASK-2728.md) | 160 |
| [B16 拦下无变化检查](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0146.md) | unseen | 110 | [TASK-2730](G/TASK-2730.md)、[TASK-2731](B/TASK-2731.md)、[TASK-2732](B/TASK-2732.md) | 120 |
| [C31 按投影生成可核对的结果详情](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0147.md) | unseen | 100 | [TASK-2735](H/TASK-2735.md)、[TASK-2736](C/TASK-2736.md)、[TASK-2737](H/TASK-2737.md) | 120 |
| [D29 把已批准动作接回原工具](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0148.md) | unseen | 110 | [TASK-2740](I/TASK-2740.md)、[TASK-2741](D/TASK-2741.md)、[TASK-2742](D/TASK-2742.md) | 120 |
| [E18 把核对与重发分开](../../../docs/super-agent/always-on/08-tasks/backend/TASK-0149.md) | unseen | 100 | [TASK-2745](J/TASK-2745.md)、[TASK-2746](E/TASK-2746.md)、[TASK-2747](J/TASK-2747.md) | 120 |
| [B17 暂停与重绑后安全补读](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0150.md) | unseen | 110 | [TASK-2750](G/TASK-2750.md)、[TASK-2751](B/TASK-2751.md)、[TASK-2752](B/TASK-2752.md) | 120 |
| [C22 仅修复缺失的接管责任](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0151.md) | unseen | 110 | [TASK-2755](H/TASK-2755.md)、[TASK-2756](C/TASK-2756.md)、[TASK-2757](H/TASK-2757.md) | 120 |
| [D28 对空闲成本做端到端计数](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0152.md) | unseen | 115 | [TASK-2760](I/TASK-2760.md)、[TASK-2761](D/TASK-2761.md)、[TASK-2762](D/TASK-2762.md) | 115 |
| [E23 Web 和桌面展示原批准范围](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0153.md) | unseen | 110 | [TASK-2765](J/TASK-2765.md)、[TASK-2766](E/TASK-2766.md)、[TASK-2767](J/TASK-2767.md) | 120 |
| [B30 接通提交后的唯一发送者](../../../docs/super-agent/always-on/08-tasks/runtime/TASK-0154.md) | unseen | 110 | [TASK-2770](G/TASK-2770.md)、[TASK-2771](B/TASK-2771.md)、[TASK-2772](B/TASK-2772.md) | 120 |
| [C33 在检查点之后中断再竞争](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0155.md) | unseen | 115 | [TASK-2775](H/TASK-2775.md)、[TASK-2776](C/TASK-2776.md)、[TASK-2777](H/TASK-2777.md) | 115 |
| [D31 Web 和桌面找回成果并核对](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0156.md) | unseen | 110 | [TASK-2780](I/TASK-2780.md)、[TASK-2781](D/TASK-2781.md)、[TASK-2782](D/TASK-2782.md) | 120 |
| [E24 手机原生确认原操作](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0157.md) | unseen | 110 | [TASK-2785](J/TASK-2785.md)、[TASK-2786](E/TASK-2786.md)、[TASK-2787](J/TASK-2787.md) | 120 |
| [B32 把控制命令接到闹钟](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0158.md) | unseen | 110 | [TASK-2790](G/TASK-2790.md)、[TASK-2791](B/TASK-2791.md)、[TASK-2792](B/TASK-2792.md) | 120 |
| [C35 验证按真实时间接管](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0159.md) | unseen | 115 | [TASK-2795](H/TASK-2795.md)、[TASK-2796](C/TASK-2796.md)、[TASK-2797](H/TASK-2797.md) | 115 |
| [D30 识别保护丢失并通知运维](../../../docs/super-agent/always-on/08-tasks/recovery/TASK-0160.md) | unseen | 110 | [TASK-2800](I/TASK-2800.md)、[TASK-2801](D/TASK-2801.md)、[TASK-2802](D/TASK-2802.md) | 120 |
| [E31 在手机找回私有成果](../../../docs/super-agent/always-on/08-tasks/frontend/TASK-0161.md) | unseen | 110 | [TASK-2805](J/TASK-2805.md)、[TASK-2806](E/TASK-2806.md)、[TASK-2807](J/TASK-2807.md) | 120 |
| [A34 切账号和清除旧材料](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0162.md) | unseen | 115 | [TASK-2810](F/TASK-2810.md)、[TASK-2811](A/TASK-2811.md)、[TASK-2812](A/TASK-2812.md) | 115 |
| [B34 断连后的唯一有效外发](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0163.md) | unseen | 115 | [TASK-2815](G/TASK-2815.md)、[TASK-2816](B/TASK-2816.md)、[TASK-2817](G/TASK-2817.md) | 115 |
| [D33 竞争最后额度再结算](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0164.md) | unseen | 115 | [TASK-2820](I/TASK-2820.md)、[TASK-2821](D/TASK-2821.md)、[TASK-2822](D/TASK-2822.md) | 115 |
| [E33 开卡不答，再在另一端续跑](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0165.md) | unseen | 115 | [TASK-2825](J/TASK-2825.md)、[TASK-2826](E/TASK-2826.md)、[TASK-2827](J/TASK-2827.md) | 115 |
| [B12 接入已鉴权的 Webhook](../../../docs/super-agent/always-on/08-tasks/sync/TASK-0166.md) | unseen | 115 | [TASK-2830](G/TASK-2830.md)、[TASK-2831](B/TASK-2831.md)、[TASK-2832](B/TASK-2832.md) | 120 |
| [C34 停止后重放所有迟到项](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0167.md) | unseen | 115 | [TASK-2835](H/TASK-2835.md)、[TASK-2836](C/TASK-2836.md)、[TASK-2837](H/TASK-2837.md) | 115 |
| [D34 用真实入口重放审批变权](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0168.md) | unseen | 115 | [TASK-2840](I/TASK-2840.md)、[TASK-2841](D/TASK-2841.md)、[TASK-2842](D/TASK-2842.md) | 115 |
| [E34 关闭客户端后的空闲与活性](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0169.md) | unseen | 115 | [TASK-2845](J/TASK-2845.md)、[TASK-2846](E/TASK-2846.md)、[TASK-2847](J/TASK-2847.md) | 115 |
| [A33 两端同键创建后回读](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0170.md) | unseen | 115 | [TASK-2850](F/TASK-2850.md)、[TASK-2851](A/TASK-2851.md)、[TASK-2852](A/TASK-2852.md) | 115 |
| [B33 重放实际来源并制造版本缺口](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0171.md) | unseen | 115 | [TASK-2855](G/TASK-2855.md)、[TASK-2856](B/TASK-2856.md)、[TASK-2857](G/TASK-2857.md) | 115 |
| [D35 让审计找出断链](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0172.md) | unseen | 100 | [TASK-2860](I/TASK-2860.md)、[TASK-2861](D/TASK-2861.md)、[TASK-2862](D/TASK-2862.md) | 115 |
| [A35 回档后先阻止重发](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0173.md) | unseen | 115 | [TASK-2865](F/TASK-2865.md)、[TASK-2866](A/TASK-2866.md)、[TASK-2867](F/TASK-2867.md) | 115 |
| [B35 按标注样本验收通知](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0174.md) | unseen | 100 | [TASK-2870](G/TASK-2870.md)、[TASK-2871](B/TASK-2871.md)、[TASK-2872](B/TASK-2872.md) | 115 |
| [E35 验证关停与按能力回退](../../../docs/super-agent/always-on/08-tasks/integration/TASK-0175.md) | unseen | 115 | [TASK-2875](J/TASK-2875.md)、[TASK-2876](E/TASK-2876.md)、[TASK-2877](J/TASK-2877.md) | 115 |
| [X0176 保护事件键的绑定代精度](../../../docs/super-agent/always-on/08-tasks/extensions/X0176/TASK-0176.md) | extension | 70 | [TASK-2880](G/TASK-2880.md)、[TASK-2881](B/TASK-2881.md)、[TASK-2882](B/TASK-2882.md) | 120 |
| [X0177 在入站信封拒绝异常文本与缺失身份](../../../docs/super-agent/always-on/08-tasks/extensions/X0177/TASK-0177.md) | extension | 85 | [TASK-2885](G/TASK-2885.md)、[TASK-2886](B/TASK-2886.md)、[TASK-2887](G/TASK-2887.md) | 120 |
