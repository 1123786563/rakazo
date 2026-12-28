# 人民币计费批次与文件交接

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)

按下表的实际批次执行。`R` 是原轮次，`S` 是穿插的增补组。`TASK-` 编号永久定位一份任务书，数字大小不决定开工顺序。每人每批一张，预算 95–115 分钟，时段上限 120 分钟。最后一列是全组预计人分钟，不是单人的工时。

## 领取前

1. 先选要做的能力，再查卡上的必需与条件前置。只有已选的条件前置才需通过。没有依赖的首批可直接分给 A–E。
2. 读取前置通过版本并比对上一位写者的成果，复核下方共享文件。默认逐批推进，提前开始须确认没有待合并的同文件、迁移和接口变化。
3. 同批按文件分工，各用独立测试库。实际路径变动先更新范围与后继再合入。一个人可以与他人换卡，不能复核自己的改动。
4. 每批结束记录实际用时、验证结果和阻塞。第 3 批和第一组增补后各校准一次。任何未通过的上游都不能靠进入下一批自动跳过。
5. 第 51、61、70 批分别汇总相应阶段。需要商户资质、真实账单或报价的卡，区分已核和待补，缺实证时不对外开放。选做阶段按渠道分别核对。

## 基础契约与账户

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | [R01](01-foundation.md#r01) | [TASK-0001](../08-tasks/backend/TASK-0001.md) | [TASK-0002](../08-tasks/runtime/TASK-0002.md) | [TASK-0003](../08-tasks/backend/TASK-0003.md) | [TASK-0004](../08-tasks/backend/TASK-0004.md) | [TASK-0005](../08-tasks/frontend/TASK-0005.md) | 525 |
| 02 | [R02](01-foundation.md#r02) | [TASK-0006](../08-tasks/database/TASK-0006.md) | [TASK-0007](../08-tasks/runtime/TASK-0007.md) | [TASK-0008](../08-tasks/backend/TASK-0008.md) | [TASK-0009](../08-tasks/backend/TASK-0009.md) | [TASK-0010](../08-tasks/backend/TASK-0010.md) | 515 |
| 03 | [R03](01-foundation.md#r03) | [TASK-0011](../08-tasks/database/TASK-0011.md) | [TASK-0012](../08-tasks/backend/TASK-0012.md) | [TASK-0013](../08-tasks/backend/TASK-0013.md) | [TASK-0014](../08-tasks/integration/TASK-0014.md) | [TASK-0015](../08-tasks/backend/TASK-0015.md) | 525 |
| 04 | [S01](01-foundation.md#s01) | [TASK-0281](../08-tasks/extensions/X0281/TASK-0281.md) | [TASK-0282](../08-tasks/extensions/X0282/TASK-0282.md) | [TASK-0283](../08-tasks/extensions/X0283/TASK-0283.md) | [TASK-0284](../08-tasks/extensions/X0284/TASK-0284.md) | [TASK-0285](../08-tasks/extensions/X0285/TASK-0285.md) | 495 |
| 05 | [R04](01-foundation.md#r04) | [TASK-0016](../08-tasks/database/TASK-0016.md) | [TASK-0017](../08-tasks/runtime/TASK-0017.md) | [TASK-0018](../08-tasks/backend/TASK-0018.md) | [TASK-0019](../08-tasks/backend/TASK-0019.md) | [TASK-0020](../08-tasks/backend/TASK-0020.md) | 525 |
| 06 | [R05](01-foundation.md#r05) | [TASK-0021](../08-tasks/database/TASK-0021.md) | [TASK-0022](../08-tasks/backend/TASK-0022.md) | [TASK-0023](../08-tasks/backend/TASK-0023.md) | [TASK-0024](../08-tasks/backend/TASK-0024.md) | [TASK-0025](../08-tasks/frontend/TASK-0025.md) | 535 |
| 07 | [S02](01-foundation.md#s02) | [TASK-0286](../08-tasks/extensions/X0286/TASK-0286.md) | [TASK-0287](../08-tasks/extensions/X0287/TASK-0287.md) | [TASK-0288](../08-tasks/extensions/X0288/TASK-0288.md) | [TASK-0289](../08-tasks/extensions/X0289/TASK-0289.md) | [TASK-0290](../08-tasks/extensions/X0290/TASK-0290.md) | 545 |
| 08 | [R06](01-foundation.md#r06) | [TASK-0026](../08-tasks/database/TASK-0026.md) | [TASK-0027](../08-tasks/runtime/TASK-0027.md) | [TASK-0028](../08-tasks/backend/TASK-0028.md) | [TASK-0029](../08-tasks/backend/TASK-0029.md) | [TASK-0030](../08-tasks/frontend/TASK-0030.md) | 555 |
| 09 | [R07](01-foundation.md#r07) | [TASK-0031](../08-tasks/database/TASK-0031.md) | [TASK-0032](../08-tasks/runtime/TASK-0032.md) | [TASK-0033](../08-tasks/database/TASK-0033.md) | [TASK-0034](../08-tasks/backend/TASK-0034.md) | [TASK-0035](../08-tasks/frontend/TASK-0035.md) | 550 |
| 10 | [R08](01-foundation.md#r08) | [TASK-0036](../08-tasks/database/TASK-0036.md) | [TASK-0037](../08-tasks/runtime/TASK-0037.md) | [TASK-0038](../08-tasks/database/TASK-0038.md) | [TASK-0039](../08-tasks/backend/TASK-0039.md) | [TASK-0040](../08-tasks/frontend/TASK-0040.md) | 560 |
| 11 | [R09](01-foundation.md#r09) | [TASK-0041](../08-tasks/database/TASK-0041.md) | [TASK-0042](../08-tasks/runtime/TASK-0042.md) | [TASK-0043](../08-tasks/backend/TASK-0043.md) | [TASK-0044](../08-tasks/backend/TASK-0044.md) | [TASK-0045](../08-tasks/frontend/TASK-0045.md) | 565 |
| 12 | [S03](01-foundation.md#s03) | [TASK-0291](../08-tasks/extensions/X0291/TASK-0291.md) | [TASK-0292](../08-tasks/extensions/X0292/TASK-0292.md) | [TASK-0293](../08-tasks/extensions/X0293/TASK-0293.md) | [TASK-0294](../08-tasks/extensions/X0294/TASK-0294.md) | [TASK-0295](../08-tasks/extensions/X0295/TASK-0295.md) | 570 |
| 13 | [R10](01-foundation.md#r10) | [TASK-0046](../08-tasks/database/TASK-0046.md) | [TASK-0047](../08-tasks/runtime/TASK-0047.md) | [TASK-0048](../08-tasks/backend/TASK-0048.md) | [TASK-0049](../08-tasks/backend/TASK-0049.md) | [TASK-0050](../08-tasks/frontend/TASK-0050.md) | 565 |

## 订单与资金授权

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 14 | [R11](02-authorization.md#r11) | [TASK-0051](../08-tasks/database/TASK-0051.md) | [TASK-0052](../08-tasks/runtime/TASK-0052.md) | [TASK-0053](../08-tasks/backend/TASK-0053.md) | [TASK-0054](../08-tasks/backend/TASK-0054.md) | [TASK-0055](../08-tasks/database/TASK-0055.md) | 565 |
| 15 | [R12](02-authorization.md#r12) | [TASK-0056](../08-tasks/database/TASK-0056.md) | [TASK-0057](../08-tasks/runtime/TASK-0057.md) | [TASK-0058](../08-tasks/database/TASK-0058.md) | [TASK-0059](../08-tasks/backend/TASK-0059.md) | [TASK-0060](../08-tasks/frontend/TASK-0060.md) | 560 |
| 16 | [S04](02-authorization.md#s04) | [TASK-0296](../08-tasks/extensions/X0296/TASK-0296.md) | [TASK-0297](../08-tasks/extensions/X0297/TASK-0297.md) | [TASK-0298](../08-tasks/extensions/X0298/TASK-0298.md) | [TASK-0299](../08-tasks/extensions/X0299/TASK-0299.md) | [TASK-0300](../08-tasks/extensions/X0300/TASK-0300.md) | 570 |
| 17 | [R13](02-authorization.md#r13) | [TASK-0061](../08-tasks/database/TASK-0061.md) | [TASK-0062](../08-tasks/runtime/TASK-0062.md) | [TASK-0063](../08-tasks/backend/TASK-0063.md) | [TASK-0064](../08-tasks/backend/TASK-0064.md) | [TASK-0065](../08-tasks/frontend/TASK-0065.md) | 560 |
| 18 | [R14](02-authorization.md#r14) | [TASK-0066](../08-tasks/database/TASK-0066.md) | [TASK-0067](../08-tasks/runtime/TASK-0067.md) | [TASK-0068](../08-tasks/database/TASK-0068.md) | [TASK-0069](../08-tasks/backend/TASK-0069.md) | [TASK-0070](../08-tasks/frontend/TASK-0070.md) | 565 |
| 19 | [R15](02-authorization.md#r15) | [TASK-0071](../08-tasks/database/TASK-0071.md) | [TASK-0072](../08-tasks/runtime/TASK-0072.md) | [TASK-0073](../08-tasks/database/TASK-0073.md) | [TASK-0074](../08-tasks/backend/TASK-0074.md) | [TASK-0075](../08-tasks/frontend/TASK-0075.md) | 565 |
| 20 | [R16](02-authorization.md#r16) | [TASK-0076](../08-tasks/database/TASK-0076.md) | [TASK-0077](../08-tasks/runtime/TASK-0077.md) | [TASK-0078](../08-tasks/backend/TASK-0078.md) | [TASK-0079](../08-tasks/backend/TASK-0079.md) | [TASK-0080](../08-tasks/frontend/TASK-0080.md) | 555 |
| 21 | [S05](02-authorization.md#s05) | [TASK-0301](../08-tasks/extensions/X0301/TASK-0301.md) | [TASK-0302](../08-tasks/extensions/X0302/TASK-0302.md) | [TASK-0303](../08-tasks/extensions/X0303/TASK-0303.md) | [TASK-0304](../08-tasks/extensions/X0304/TASK-0304.md) | [TASK-0305](../08-tasks/extensions/X0305/TASK-0305.md) | 570 |
| 22 | [R17](02-authorization.md#r17) | [TASK-0081](../08-tasks/database/TASK-0081.md) | [TASK-0082](../08-tasks/runtime/TASK-0082.md) | [TASK-0083](../08-tasks/backend/TASK-0083.md) | [TASK-0084](../08-tasks/backend/TASK-0084.md) | [TASK-0085](../08-tasks/frontend/TASK-0085.md) | 565 |
| 23 | [R18](02-authorization.md#r18) | [TASK-0086](../08-tasks/database/TASK-0086.md) | [TASK-0087](../08-tasks/runtime/TASK-0087.md) | [TASK-0088](../08-tasks/recovery/TASK-0088.md) | [TASK-0089](../08-tasks/backend/TASK-0089.md) | [TASK-0090](../08-tasks/backend/TASK-0090.md) | 565 |
| 24 | [R19](02-authorization.md#r19) | [TASK-0091](../08-tasks/database/TASK-0091.md) | [TASK-0092](../08-tasks/runtime/TASK-0092.md) | [TASK-0093](../08-tasks/backend/TASK-0093.md) | [TASK-0094](../08-tasks/backend/TASK-0094.md) | [TASK-0095](../08-tasks/backend/TASK-0095.md) | 550 |
| 25 | [S06](02-authorization.md#s06) | [TASK-0306](../08-tasks/extensions/X0306/TASK-0306.md) | [TASK-0307](../08-tasks/extensions/X0307/TASK-0307.md) | [TASK-0308](../08-tasks/extensions/X0308/TASK-0308.md) | [TASK-0309](../08-tasks/extensions/X0309/TASK-0309.md) | [TASK-0310](../08-tasks/extensions/X0310/TASK-0310.md) | 560 |
| 26 | [R20](02-authorization.md#r20) | [TASK-0096](../08-tasks/integration/TASK-0096.md) | [TASK-0097](../08-tasks/runtime/TASK-0097.md) | [TASK-0098](../08-tasks/backend/TASK-0098.md) | [TASK-0099](../08-tasks/backend/TASK-0099.md) | [TASK-0100](../08-tasks/backend/TASK-0100.md) | 540 |

## 模型实扣与退款

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 27 | [R21](03-settlement.md#r21) | [TASK-0101](../08-tasks/database/TASK-0101.md) | [TASK-0102](../08-tasks/runtime/TASK-0102.md) | [TASK-0103](../08-tasks/recovery/TASK-0103.md) | [TASK-0104](../08-tasks/backend/TASK-0104.md) | [TASK-0105](../08-tasks/sync/TASK-0105.md) | 540 |
| 28 | [R22](03-settlement.md#r22) | [TASK-0106](../08-tasks/database/TASK-0106.md) | [TASK-0107](../08-tasks/runtime/TASK-0107.md) | [TASK-0108](../08-tasks/backend/TASK-0108.md) | [TASK-0109](../08-tasks/backend/TASK-0109.md) | [TASK-0110](../08-tasks/frontend/TASK-0110.md) | 560 |
| 29 | [R23](03-settlement.md#r23) | [TASK-0111](../08-tasks/database/TASK-0111.md) | [TASK-0112](../08-tasks/runtime/TASK-0112.md) | [TASK-0113](../08-tasks/recovery/TASK-0113.md) | [TASK-0114](../08-tasks/backend/TASK-0114.md) | [TASK-0115](../08-tasks/frontend/TASK-0115.md) | 565 |
| 30 | [S07](03-settlement.md#s07) | [TASK-0311](../08-tasks/extensions/X0311/TASK-0311.md) | [TASK-0312](../08-tasks/extensions/X0312/TASK-0312.md) | [TASK-0313](../08-tasks/extensions/X0313/TASK-0313.md) | [TASK-0314](../08-tasks/extensions/X0314/TASK-0314.md) | [TASK-0315](../08-tasks/extensions/X0315/TASK-0315.md) | 545 |
| 31 | [R24](03-settlement.md#r24) | [TASK-0116](../08-tasks/database/TASK-0116.md) | [TASK-0117](../08-tasks/runtime/TASK-0117.md) | [TASK-0118](../08-tasks/database/TASK-0118.md) | [TASK-0119](../08-tasks/backend/TASK-0119.md) | [TASK-0120](../08-tasks/frontend/TASK-0120.md) | 565 |
| 32 | [R25](03-settlement.md#r25) | [TASK-0121](../08-tasks/database/TASK-0121.md) | [TASK-0122](../08-tasks/runtime/TASK-0122.md) | [TASK-0123](../08-tasks/database/TASK-0123.md) | [TASK-0124](../08-tasks/backend/TASK-0124.md) | [TASK-0125](../08-tasks/backend/TASK-0125.md) | 530 |
| 33 | [R26](03-settlement.md#r26) | [TASK-0126](../08-tasks/database/TASK-0126.md) | [TASK-0127](../08-tasks/runtime/TASK-0127.md) | [TASK-0128](../08-tasks/backend/TASK-0128.md) | [TASK-0129](../08-tasks/backend/TASK-0129.md) | [TASK-0130](../08-tasks/frontend/TASK-0130.md) | 565 |
| 34 | [R27](03-settlement.md#r27) | [TASK-0131](../08-tasks/recovery/TASK-0131.md) | [TASK-0132](../08-tasks/runtime/TASK-0132.md) | [TASK-0133](../08-tasks/backend/TASK-0133.md) | [TASK-0134](../08-tasks/recovery/TASK-0134.md) | [TASK-0135](../08-tasks/frontend/TASK-0135.md) | 570 |
| 35 | [S08](03-settlement.md#s08) | [TASK-0316](../08-tasks/extensions/X0316/TASK-0316.md) | [TASK-0317](../08-tasks/extensions/X0317/TASK-0317.md) | [TASK-0318](../08-tasks/extensions/X0318/TASK-0318.md) | [TASK-0319](../08-tasks/extensions/X0319/TASK-0319.md) | [TASK-0320](../08-tasks/extensions/X0320/TASK-0320.md) | 560 |
| 36 | [R28](03-settlement.md#r28) | [TASK-0136](../08-tasks/database/TASK-0136.md) | [TASK-0137](../08-tasks/runtime/TASK-0137.md) | [TASK-0138](../08-tasks/backend/TASK-0138.md) | [TASK-0139](../08-tasks/backend/TASK-0139.md) | [TASK-0140](../08-tasks/backend/TASK-0140.md) | 545 |
| 37 | [R29](03-settlement.md#r29) | [TASK-0141](../08-tasks/backend/TASK-0141.md) | [TASK-0142](../08-tasks/runtime/TASK-0142.md) | [TASK-0143](../08-tasks/recovery/TASK-0143.md) | [TASK-0144](../08-tasks/recovery/TASK-0144.md) | [TASK-0145](../08-tasks/database/TASK-0145.md) | 560 |
| 38 | [R30](03-settlement.md#r30) | [TASK-0146](../08-tasks/integration/TASK-0146.md) | [TASK-0147](../08-tasks/runtime/TASK-0147.md) | [TASK-0148](../08-tasks/recovery/TASK-0148.md) | [TASK-0149](../08-tasks/recovery/TASK-0149.md) | [TASK-0150](../08-tasks/frontend/TASK-0150.md) | 570 |

## 恢复、对账与按量验收

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 39 | [R31](04-pilot.md#r31) | [TASK-0151](../08-tasks/database/TASK-0151.md) | [TASK-0152](../08-tasks/runtime/TASK-0152.md) | [TASK-0153](../08-tasks/backend/TASK-0153.md) | [TASK-0154](../08-tasks/recovery/TASK-0154.md) | [TASK-0155](../08-tasks/database/TASK-0155.md) | 570 |
| 40 | [S09](04-pilot.md#s09) | [TASK-0321](../08-tasks/extensions/X0321/TASK-0321.md) | [TASK-0322](../08-tasks/extensions/X0322/TASK-0322.md) | [TASK-0323](../08-tasks/extensions/X0323/TASK-0323.md) | [TASK-0324](../08-tasks/extensions/X0324/TASK-0324.md) | [TASK-0325](../08-tasks/extensions/X0325/TASK-0325.md) | 570 |
| 41 | [R32](04-pilot.md#r32) | [TASK-0156](../08-tasks/recovery/TASK-0156.md) | [TASK-0157](../08-tasks/runtime/TASK-0157.md) | [TASK-0158](../08-tasks/backend/TASK-0158.md) | [TASK-0159](../08-tasks/recovery/TASK-0159.md) | [TASK-0160](../08-tasks/backend/TASK-0160.md) | 555 |
| 42 | [R33](04-pilot.md#r33) | [TASK-0161](../08-tasks/recovery/TASK-0161.md) | [TASK-0162](../08-tasks/recovery/TASK-0162.md) | [TASK-0163](../08-tasks/recovery/TASK-0163.md) | [TASK-0164](../08-tasks/recovery/TASK-0164.md) | [TASK-0165](../08-tasks/frontend/TASK-0165.md) | 560 |
| 43 | [R34](04-pilot.md#r34) | [TASK-0166](../08-tasks/recovery/TASK-0166.md) | [TASK-0167](../08-tasks/recovery/TASK-0167.md) | [TASK-0168](../08-tasks/sync/TASK-0168.md) | [TASK-0169](../08-tasks/recovery/TASK-0169.md) | [TASK-0170](../08-tasks/backend/TASK-0170.md) | 565 |
| 44 | [S10](04-pilot.md#s10) | [TASK-0326](../08-tasks/extensions/X0326/TASK-0326.md) | [TASK-0327](../08-tasks/extensions/X0327/TASK-0327.md) | [TASK-0328](../08-tasks/extensions/X0328/TASK-0328.md) | [TASK-0329](../08-tasks/extensions/X0329/TASK-0329.md) | [TASK-0330](../08-tasks/extensions/X0330/TASK-0330.md) | 575 |
| 45 | [R35](04-pilot.md#r35) | [TASK-0171](../08-tasks/database/TASK-0171.md) | [TASK-0172](../08-tasks/recovery/TASK-0172.md) | [TASK-0173](../08-tasks/backend/TASK-0173.md) | [TASK-0174](../08-tasks/integration/TASK-0174.md) | [TASK-0175](../08-tasks/frontend/TASK-0175.md) | 575 |
| 46 | [R36](04-pilot.md#r36) | [TASK-0176](../08-tasks/runtime/TASK-0176.md) | [TASK-0177](../08-tasks/runtime/TASK-0177.md) | [TASK-0178](../08-tasks/backend/TASK-0178.md) | [TASK-0179](../08-tasks/backend/TASK-0179.md) | [TASK-0180](../08-tasks/frontend/TASK-0180.md) | 555 |
| 47 | [R37](04-pilot.md#r37) | [TASK-0181](../08-tasks/recovery/TASK-0181.md) | [TASK-0182](../08-tasks/runtime/TASK-0182.md) | [TASK-0183](../08-tasks/integration/TASK-0183.md) | [TASK-0184](../08-tasks/integration/TASK-0184.md) | [TASK-0185](../08-tasks/integration/TASK-0185.md) | 550 |
| 48 | [R38](04-pilot.md#r38) | [TASK-0186](../08-tasks/database/TASK-0186.md) | [TASK-0187](../08-tasks/runtime/TASK-0187.md) | [TASK-0188](../08-tasks/backend/TASK-0188.md) | [TASK-0189](../08-tasks/runtime/TASK-0189.md) | [TASK-0190](../08-tasks/frontend/TASK-0190.md) | 570 |
| 49 | [S11](04-pilot.md#s11) | [TASK-0331](../08-tasks/extensions/X0331/TASK-0331.md) | [TASK-0332](../08-tasks/extensions/X0332/TASK-0332.md) | [TASK-0333](../08-tasks/extensions/X0333/TASK-0333.md) | [TASK-0334](../08-tasks/extensions/X0334/TASK-0334.md) | [TASK-0335](../08-tasks/extensions/X0335/TASK-0335.md) | 575 |
| 50 | [R39](04-pilot.md#r39) | [TASK-0191](../08-tasks/integration/TASK-0191.md) | [TASK-0192](../08-tasks/integration/TASK-0192.md) | [TASK-0193](../08-tasks/integration/TASK-0193.md) | [TASK-0194](../08-tasks/integration/TASK-0194.md) | [TASK-0195](../08-tasks/integration/TASK-0195.md) | 575 |
| 51 | [R40](04-pilot.md#r40) | [TASK-0196](../08-tasks/integration/TASK-0196.md) | [TASK-0197](../08-tasks/integration/TASK-0197.md) | [TASK-0198](../08-tasks/integration/TASK-0198.md) | [TASK-0199](../08-tasks/integration/TASK-0199.md) | [TASK-0200](../08-tasks/integration/TASK-0200.md) | 475 |

## 固定期限会员与资源

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 52 | [R41](05-membership.md#r41) | [TASK-0201](../08-tasks/database/TASK-0201.md) | [TASK-0202](../08-tasks/sync/TASK-0202.md) | [TASK-0203](../08-tasks/backend/TASK-0203.md) | [TASK-0204](../08-tasks/backend/TASK-0204.md) | [TASK-0205](../08-tasks/backend/TASK-0205.md) | 525 |
| 53 | [R42](05-membership.md#r42) | [TASK-0206](../08-tasks/database/TASK-0206.md) | [TASK-0207](../08-tasks/backend/TASK-0207.md) | [TASK-0208](../08-tasks/backend/TASK-0208.md) | [TASK-0209](../08-tasks/database/TASK-0209.md) | [TASK-0210](../08-tasks/frontend/TASK-0210.md) | 555 |
| 54 | [S12](05-membership.md#s12) | [TASK-0336](../08-tasks/extensions/X0336/TASK-0336.md) | [TASK-0337](../08-tasks/extensions/X0337/TASK-0337.md) | [TASK-0338](../08-tasks/extensions/X0338/TASK-0338.md) | [TASK-0339](../08-tasks/extensions/X0339/TASK-0339.md) | [TASK-0340](../08-tasks/extensions/X0340/TASK-0340.md) | 570 |
| 55 | [R43](05-membership.md#r43) | [TASK-0211](../08-tasks/database/TASK-0211.md) | [TASK-0212](../08-tasks/backend/TASK-0212.md) | [TASK-0213](../08-tasks/backend/TASK-0213.md) | [TASK-0214](../08-tasks/sync/TASK-0214.md) | [TASK-0215](../08-tasks/frontend/TASK-0215.md) | 570 |
| 56 | [R44](05-membership.md#r44) | [TASK-0216](../08-tasks/database/TASK-0216.md) | [TASK-0217](../08-tasks/backend/TASK-0217.md) | [TASK-0218](../08-tasks/backend/TASK-0218.md) | [TASK-0219](../08-tasks/database/TASK-0219.md) | [TASK-0220](../08-tasks/frontend/TASK-0220.md) | 575 |
| 57 | [R45](05-membership.md#r45) | [TASK-0221](../08-tasks/database/TASK-0221.md) | [TASK-0222](../08-tasks/database/TASK-0222.md) | [TASK-0223](../08-tasks/backend/TASK-0223.md) | [TASK-0224](../08-tasks/database/TASK-0224.md) | [TASK-0225](../08-tasks/frontend/TASK-0225.md) | 575 |
| 58 | [R46](05-membership.md#r46) | [TASK-0226](../08-tasks/database/TASK-0226.md) | [TASK-0227](../08-tasks/backend/TASK-0227.md) | [TASK-0228](../08-tasks/backend/TASK-0228.md) | [TASK-0229](../08-tasks/database/TASK-0229.md) | [TASK-0230](../08-tasks/sync/TASK-0230.md) | 565 |
| 59 | [S13](05-membership.md#s13) | [TASK-0341](../08-tasks/extensions/X0341/TASK-0341.md) | [TASK-0342](../08-tasks/extensions/X0342/TASK-0342.md) | [TASK-0343](../08-tasks/extensions/X0343/TASK-0343.md) | [TASK-0344](../08-tasks/extensions/X0344/TASK-0344.md) | [TASK-0345](../08-tasks/extensions/X0345/TASK-0345.md) | 575 |
| 60 | [R47](05-membership.md#r47) | [TASK-0231](../08-tasks/integration/TASK-0231.md) | [TASK-0232](../08-tasks/integration/TASK-0232.md) | [TASK-0233](../08-tasks/backend/TASK-0233.md) | [TASK-0234](../08-tasks/integration/TASK-0234.md) | [TASK-0235](../08-tasks/frontend/TASK-0235.md) | 575 |
| 61 | [R48](05-membership.md#r48) | [TASK-0236](../08-tasks/integration/TASK-0236.md) | [TASK-0237](../08-tasks/integration/TASK-0237.md) | [TASK-0238](../08-tasks/integration/TASK-0238.md) | [TASK-0239](../08-tasks/integration/TASK-0239.md) | [TASK-0240](../08-tasks/integration/TASK-0240.md) | 535 |

## 年付、代扣与分发扩展

| 批次 | 定位 | A | B | C | D | E | 五卡预计分钟 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 62 | [R49](06-optional.md#r49) | [TASK-0241](../08-tasks/database/TASK-0241.md) | [TASK-0242](../08-tasks/backend/TASK-0242.md) | [TASK-0243](../08-tasks/backend/TASK-0243.md) | [TASK-0244](../08-tasks/backend/TASK-0244.md) | [TASK-0245](../08-tasks/backend/TASK-0245.md) | 520 |
| 63 | [R50](06-optional.md#r50) | [TASK-0246](../08-tasks/database/TASK-0246.md) | [TASK-0247](../08-tasks/backend/TASK-0247.md) | [TASK-0248](../08-tasks/backend/TASK-0248.md) | [TASK-0249](../08-tasks/backend/TASK-0249.md) | [TASK-0250](../08-tasks/frontend/TASK-0250.md) | 560 |
| 64 | [R51](06-optional.md#r51) | [TASK-0251](../08-tasks/database/TASK-0251.md) | [TASK-0252](../08-tasks/backend/TASK-0252.md) | [TASK-0253](../08-tasks/backend/TASK-0253.md) | [TASK-0254](../08-tasks/backend/TASK-0254.md) | [TASK-0255](../08-tasks/frontend/TASK-0255.md) | 560 |
| 65 | [R52](06-optional.md#r52) | [TASK-0256](../08-tasks/database/TASK-0256.md) | [TASK-0257](../08-tasks/backend/TASK-0257.md) | [TASK-0258](../08-tasks/backend/TASK-0258.md) | [TASK-0259](../08-tasks/sync/TASK-0259.md) | [TASK-0260](../08-tasks/frontend/TASK-0260.md) | 565 |
| 66 | [R53](06-optional.md#r53) | [TASK-0261](../08-tasks/database/TASK-0261.md) | [TASK-0262](../08-tasks/backend/TASK-0262.md) | [TASK-0263](../08-tasks/backend/TASK-0263.md) | [TASK-0264](../08-tasks/backend/TASK-0264.md) | [TASK-0265](../08-tasks/backend/TASK-0265.md) | 560 |
| 67 | [R54](06-optional.md#r54) | [TASK-0266](../08-tasks/backend/TASK-0266.md) | [TASK-0267](../08-tasks/backend/TASK-0267.md) | [TASK-0268](../08-tasks/backend/TASK-0268.md) | [TASK-0269](../08-tasks/recovery/TASK-0269.md) | [TASK-0270](../08-tasks/backend/TASK-0270.md) | 560 |
| 68 | [S14](06-optional.md#s14) | [TASK-0346](../08-tasks/extensions/X0346/TASK-0346.md) | [TASK-0347](../08-tasks/extensions/X0347/TASK-0347.md) | [TASK-0348](../08-tasks/extensions/X0348/TASK-0348.md) | [TASK-0349](../08-tasks/extensions/X0349/TASK-0349.md) | [TASK-0350](../08-tasks/extensions/X0350/TASK-0350.md) | 565 |
| 69 | [R55](06-optional.md#r55) | [TASK-0271](../08-tasks/integration/TASK-0271.md) | [TASK-0272](../08-tasks/integration/TASK-0272.md) | [TASK-0273](../08-tasks/integration/TASK-0273.md) | [TASK-0274](../08-tasks/integration/TASK-0274.md) | [TASK-0275](../08-tasks/frontend/TASK-0275.md) | 575 |
| 70 | [R56](06-optional.md#r56) | [TASK-0276](../08-tasks/integration/TASK-0276.md) | [TASK-0277](../08-tasks/integration/TASK-0277.md) | [TASK-0278](../08-tasks/integration/TASK-0278.md) | [TASK-0279](../08-tasks/integration/TASK-0279.md) | [TASK-0280](../08-tasks/integration/TASK-0280.md) | 475 |

## 只部署部分能力时怎么选

保留前两阶段共 305 张，再按选中的扩展筛选 `能力范围`。各项估算均按首次单独选取计，共用卡只做一次。已核准产品才能开放，离线卡不要求先拿到真实交易结果。

| 选中能力 | 需保留的范围 | 新增卡数 |
| --- | --- | --- |
| 年付 | 年付 | 4 |
| 微信代扣 | 代扣共用 + 微信代扣 | 24 |
| 支付宝代扣 | 代扣共用 + 支付宝代扣 | 24 |
| 微信手机网页 | 微信手机网页 + 网页回读 + 分发复核 | 5 |
| 支付宝手机网页 | 支付宝手机网页 + 网页回读 + 分发复核 | 4 |
| App Store | App Store + 分发复核 | 2 |
| Google Play | Google Play + 分发复核 | 2 |

- 两种代扣都选时新增 32 张，其中共用 16 张。[D52](../08-tasks/sync/TASK-0259.md)、[D53](../08-tasks/backend/TASK-0264.md)、[X0346](../08-tasks/extensions/X0346/TASK-0346.md)、[X0349](../08-tasks/extensions/X0349/TASK-0349.md)、[D56](../08-tasks/integration/TASK-0279.md) 的条件前置按选中渠道核验，未选时不要求另一家实现。
- 两种手机网页都选时新增 7 张，共用 [X0350](../08-tasks/extensions/X0350/TASK-0350.md)、[E56](../08-tasks/integration/TASK-0280.md)。只选支付宝手机网页时直接复用按量结账页。微信 H5 和 JSAPI 共用接入工作，实际开放资格逐项判断。
- 两个商店都选时新增 3 张。仅涉及现有购买来源映射和分发复核，新增原生收银台或送审等待需另估。商店与手机网页合选只计一张 [E56](../08-tasks/integration/TASK-0280.md)。
- 7 个选择开关可独立组合。全选时增加 45 张。条件前置只有在其所属能力被选中时才生效，既有共享文件的最后一版必须接续。

## 共享文件顺序

表中列出所有被两张或以上任务写入的文件，含测试与公共导出。箭头表示同一文件的交接顺序。未选的可选分支直接跳过，接续上一个已接受版本。只读材料不占文件写权。所有迁移在 A 组分配名称，按表后清单单独排队合并。实施中新增共享路径须先重排。

| 共享路径 | 依次接手的卡 |
| --- | --- |
| `apps/api/src/app.ts` | [C19](../08-tasks/backend/TASK-0093.md) → [X0306](../08-tasks/extensions/X0306/TASK-0306.md) → [X0313](../08-tasks/extensions/X0313/TASK-0313.md) → [C35](../08-tasks/backend/TASK-0173.md) → [X0341](../08-tasks/extensions/X0341/TASK-0341.md) |
| `apps/api/src/auth/access-grants.postgres.test.ts` | [X0288](../08-tasks/extensions/X0288/TASK-0288.md) → [B46](../08-tasks/backend/TASK-0227.md) |
| `apps/api/src/auth/access-grants.ts` | [X0288](../08-tasks/extensions/X0288/TASK-0288.md) → [B46](../08-tasks/backend/TASK-0227.md) |
| `apps/api/src/billing/apply-payment.postgres.test.ts` | [C16](../08-tasks/backend/TASK-0078.md) → [C34](../08-tasks/sync/TASK-0168.md) → [C44](../08-tasks/backend/TASK-0218.md) |
| `apps/api/src/billing/apply-payment.ts` | [C16](../08-tasks/backend/TASK-0078.md) → [C21](../08-tasks/recovery/TASK-0103.md) → [C34](../08-tasks/sync/TASK-0168.md) → [C44](../08-tasks/backend/TASK-0218.md) |
| `apps/api/src/billing/bill-import.postgres.test.ts` | [D31](../08-tasks/recovery/TASK-0154.md) → [D34](../08-tasks/recovery/TASK-0169.md) |
| `apps/api/src/billing/bill-import.ts` | [D31](../08-tasks/recovery/TASK-0154.md) → [D34](../08-tasks/recovery/TASK-0169.md) |
| `apps/api/src/billing/billing-checkout.postgres.test.ts` | [X0308](../08-tasks/extensions/X0308/TASK-0308.md) → [D35](../08-tasks/integration/TASK-0174.md) → [D37](../08-tasks/integration/TASK-0184.md) → [D39](../08-tasks/integration/TASK-0194.md) |
| `apps/api/src/billing/billing-job-host.postgres.test.ts` | [X0306](../08-tasks/extensions/X0306/TASK-0306.md) → [X0324](../08-tasks/extensions/X0324/TASK-0324.md) |
| `apps/api/src/billing/billing-job-host.ts` | [X0304](../08-tasks/extensions/X0304/TASK-0304.md) → [X0306](../08-tasks/extensions/X0306/TASK-0306.md) → [X0324](../08-tasks/extensions/X0324/TASK-0324.md) → [X0329](../08-tasks/extensions/X0329/TASK-0329.md) → [D38](../08-tasks/runtime/TASK-0189.md) → [X0341](../08-tasks/extensions/X0341/TASK-0341.md) → [X0349](../08-tasks/extensions/X0349/TASK-0349.md) |
| `apps/api/src/billing/billing-service.ts` | [X0283](../08-tasks/extensions/X0283/TASK-0283.md) → [X0306](../08-tasks/extensions/X0306/TASK-0306.md) → [X0343](../08-tasks/extensions/X0343/TASK-0343.md) |
| `apps/api/src/billing/billing-webhook.postgres.test.ts` | [C17](../08-tasks/backend/TASK-0083.md) → [C30](../08-tasks/recovery/TASK-0148.md) |
| `apps/api/src/billing/billing-webhook.test.ts` | [C13](../08-tasks/backend/TASK-0063.md) → [C37](../08-tasks/integration/TASK-0183.md) |
| `apps/api/src/billing/billing-webhook.ts` | [C13](../08-tasks/backend/TASK-0063.md) → [C17](../08-tasks/backend/TASK-0083.md) → [X0313](../08-tasks/extensions/X0313/TASK-0313.md) → [C30](../08-tasks/recovery/TASK-0148.md) → [X0329](../08-tasks/extensions/X0329/TASK-0329.md) |
| `apps/api/src/billing/billing.postgres.test.ts` | [X0303](../08-tasks/extensions/X0303/TASK-0303.md) → [C19](../08-tasks/backend/TASK-0093.md) → [C31](../08-tasks/backend/TASK-0153.md) → [C36](../08-tasks/backend/TASK-0178.md) → [C43](../08-tasks/backend/TASK-0213.md) → [C48](../08-tasks/integration/TASK-0238.md) |
| `apps/api/src/billing/billing.ts` | [C06](../08-tasks/backend/TASK-0028.md) → [X0303](../08-tasks/extensions/X0303/TASK-0303.md) → [C31](../08-tasks/backend/TASK-0153.md) → [C36](../08-tasks/backend/TASK-0178.md) → [C43](../08-tasks/backend/TASK-0213.md) |
| `apps/api/src/billing/byok-plan.postgres.test.ts` | [X0299](../08-tasks/extensions/X0299/TASK-0299.md) → [A48](../08-tasks/integration/TASK-0236.md) |
| `apps/api/src/billing/cny-products.test.ts` | [C01](../08-tasks/backend/TASK-0003.md) → [C02](../08-tasks/backend/TASK-0008.md) → [C41](../08-tasks/backend/TASK-0203.md) → [C49](../08-tasks/backend/TASK-0243.md) |
| `apps/api/src/billing/cny-products.ts` | [C01](../08-tasks/backend/TASK-0003.md) → [C02](../08-tasks/backend/TASK-0008.md) → [X0328](../08-tasks/extensions/X0328/TASK-0328.md) → [C41](../08-tasks/backend/TASK-0203.md) → [C49](../08-tasks/backend/TASK-0243.md) |
| `apps/api/src/billing/domestic-products.postgres.test.ts` | [X0328](../08-tasks/extensions/X0328/TASK-0328.md) → [X0338](../08-tasks/extensions/X0338/TASK-0338.md) |
| `apps/api/src/billing/domestic-products.ts` | [X0328](../08-tasks/extensions/X0328/TASK-0328.md) → [X0338](../08-tasks/extensions/X0338/TASK-0338.md) |
| `apps/api/src/billing/order-attempt.postgres.test.ts` | [C09](../08-tasks/backend/TASK-0043.md) → [C20](../08-tasks/backend/TASK-0098.md) → [C21](../08-tasks/recovery/TASK-0103.md) |
| `apps/api/src/billing/order-attempt.ts` | [C09](../08-tasks/backend/TASK-0043.md) → [X0308](../08-tasks/extensions/X0308/TASK-0308.md) → [C20](../08-tasks/backend/TASK-0098.md) → [C21](../08-tasks/recovery/TASK-0103.md) |
| `apps/api/src/billing/order-recovery.postgres.test.ts` | [C18](../08-tasks/recovery/TASK-0088.md) → [C23](../08-tasks/recovery/TASK-0113.md) → [X0314](../08-tasks/extensions/X0314/TASK-0314.md) |
| `apps/api/src/billing/order-recovery.ts` | [C18](../08-tasks/recovery/TASK-0088.md) → [C23](../08-tasks/recovery/TASK-0113.md) |
| `apps/api/src/billing/refund-service.postgres.test.ts` | [C26](../08-tasks/backend/TASK-0128.md) → [C27](../08-tasks/backend/TASK-0133.md) → [C29](../08-tasks/recovery/TASK-0143.md) → [C33](../08-tasks/recovery/TASK-0163.md) → [C47](../08-tasks/backend/TASK-0233.md) |
| `apps/api/src/billing/refund-service.ts` | [C26](../08-tasks/backend/TASK-0128.md) → [C27](../08-tasks/backend/TASK-0133.md) → [X0318](../08-tasks/extensions/X0318/TASK-0318.md) → [C29](../08-tasks/recovery/TASK-0143.md) → [C33](../08-tasks/recovery/TASK-0163.md) → [C47](../08-tasks/backend/TASK-0233.md) |
| `apps/api/src/billing/renewal.postgres.test.ts` | [D52](../08-tasks/sync/TASK-0259.md) → [D53](../08-tasks/backend/TASK-0264.md) → [D54](../08-tasks/recovery/TASK-0269.md) → [D55](../08-tasks/integration/TASK-0274.md) |
| `apps/api/src/billing/renewal.ts` | [D52](../08-tasks/sync/TASK-0259.md) → [D53](../08-tasks/backend/TASK-0264.md) → [D54](../08-tasks/recovery/TASK-0269.md) |
| `apps/api/src/cli/admin/billing-commands.test.ts` | [D32](../08-tasks/recovery/TASK-0159.md) → [E34](../08-tasks/backend/TASK-0170.md) |
| `apps/api/src/cli/admin/billing-commands.ts` | [D32](../08-tasks/recovery/TASK-0159.md) → [E34](../08-tasks/backend/TASK-0170.md) → [X0333](../08-tasks/extensions/X0333/TASK-0333.md) |
| `apps/api/src/cli/admin/commands.ts` | [X0318](../08-tasks/extensions/X0318/TASK-0318.md) → [D32](../08-tasks/recovery/TASK-0159.md) → [D33](../08-tasks/recovery/TASK-0164.md) → [X0333](../08-tasks/extensions/X0333/TASK-0333.md) |
| `apps/api/src/routes/account.postgres.test.ts` | [C22](../08-tasks/backend/TASK-0108.md) → [C28](../08-tasks/backend/TASK-0138.md) → [C32](../08-tasks/backend/TASK-0158.md) → [C38](../08-tasks/backend/TASK-0188.md) → [A54](../08-tasks/backend/TASK-0266.md) |
| `apps/api/src/routes/account.ts` | [C10](../08-tasks/backend/TASK-0048.md) → [C22](../08-tasks/backend/TASK-0108.md) → [C28](../08-tasks/backend/TASK-0138.md) → [C32](../08-tasks/backend/TASK-0158.md) → [X0330](../08-tasks/extensions/X0330/TASK-0330.md) → [C38](../08-tasks/backend/TASK-0188.md) → [X0343](../08-tasks/extensions/X0343/TASK-0343.md) → [A54](../08-tasks/backend/TASK-0266.md) → [X0346](../08-tasks/extensions/X0346/TASK-0346.md) |
| `apps/mobile/app/(settings)/billing.tsx` | [E17](../08-tasks/frontend/TASK-0085.md) → [E45](../08-tasks/frontend/TASK-0225.md) |
| `apps/mobile/app/(settings)/organization/members.tsx` | [E07](../08-tasks/frontend/TASK-0035.md) → [X0340](../08-tasks/extensions/X0340/TASK-0340.md) |
| `apps/mobile/lib/billing/billing-screen.test.tsx` | [E17](../08-tasks/frontend/TASK-0085.md) → [E35](../08-tasks/frontend/TASK-0175.md) → [E45](../08-tasks/frontend/TASK-0225.md) |
| `apps/mobile/lib/spaces/organization-members.test.tsx` | [E07](../08-tasks/frontend/TASK-0035.md) → [X0340](../08-tasks/extensions/X0340/TASK-0340.md) |
| `apps/web/src/components/billing/CheckoutAction.test.tsx` | [E06](../08-tasks/frontend/TASK-0030.md) → [E50](../08-tasks/frontend/TASK-0250.md) → [E52](../08-tasks/frontend/TASK-0260.md) → [X0350](../08-tasks/extensions/X0350/TASK-0350.md) |
| `apps/web/src/components/billing/CheckoutAction.tsx` | [E06](../08-tasks/frontend/TASK-0030.md) → [E50](../08-tasks/frontend/TASK-0250.md) → [E52](../08-tasks/frontend/TASK-0260.md) → [X0350](../08-tasks/extensions/X0350/TASK-0350.md) |
| `apps/web/src/components/billing/CreditChoice.test.tsx` | [E05](../08-tasks/frontend/TASK-0025.md) → [E14](../08-tasks/frontend/TASK-0070.md) |
| `apps/web/src/components/billing/CreditChoice.tsx` | [E05](../08-tasks/frontend/TASK-0025.md) → [E14](../08-tasks/frontend/TASK-0070.md) |
| `apps/web/src/components/billing/ModelCredits.test.tsx` | [E38](../08-tasks/frontend/TASK-0190.md) → [E43](../08-tasks/frontend/TASK-0215.md) → [X0345](../08-tasks/extensions/X0345/TASK-0345.md) |
| `apps/web/src/components/billing/ModelCredits.tsx` | [E38](../08-tasks/frontend/TASK-0190.md) → [E43](../08-tasks/frontend/TASK-0215.md) → [X0345](../08-tasks/extensions/X0345/TASK-0345.md) |
| `apps/web/src/components/billing/OrderStatus.test.tsx` | [E10](../08-tasks/frontend/TASK-0050.md) → [E13](../08-tasks/frontend/TASK-0065.md) |
| `apps/web/src/components/billing/OrderStatus.tsx` | [E10](../08-tasks/frontend/TASK-0050.md) → [E13](../08-tasks/frontend/TASK-0065.md) |
| `apps/web/src/components/billing/PlanControls.test.tsx` | [E42](../08-tasks/frontend/TASK-0210.md) → [E47](../08-tasks/frontend/TASK-0235.md) → [E51](../08-tasks/frontend/TASK-0255.md) → [E55](../08-tasks/frontend/TASK-0275.md) |
| `apps/web/src/components/billing/PlanControls.tsx` | [E42](../08-tasks/frontend/TASK-0210.md) → [E47](../08-tasks/frontend/TASK-0235.md) → [E51](../08-tasks/frontend/TASK-0255.md) → [E55](../08-tasks/frontend/TASK-0275.md) |
| `apps/web/src/components/billing/PlanUsage.test.tsx` | [E08](../08-tasks/frontend/TASK-0040.md) → [E30](../08-tasks/frontend/TASK-0150.md) → [X0335](../08-tasks/extensions/X0335/TASK-0335.md) |
| `apps/web/src/components/billing/PlanUsage.tsx` | [E08](../08-tasks/frontend/TASK-0040.md) → [E30](../08-tasks/frontend/TASK-0150.md) → [X0335](../08-tasks/extensions/X0335/TASK-0335.md) |
| `apps/web/src/components/billing/RefundRequest.test.tsx` | [E24](../08-tasks/frontend/TASK-0120.md) → [E26](../08-tasks/frontend/TASK-0130.md) |
| `apps/web/src/components/billing/RefundRequest.tsx` | [E24](../08-tasks/frontend/TASK-0120.md) → [E26](../08-tasks/frontend/TASK-0130.md) |
| `apps/web/src/components/billing/SubscriptionGate.test.tsx` | [E09](../08-tasks/frontend/TASK-0045.md) → [E15](../08-tasks/frontend/TASK-0075.md) → [E39](../08-tasks/integration/TASK-0195.md) |
| `apps/web/src/components/billing/SubscriptionGate.tsx` | [E09](../08-tasks/frontend/TASK-0045.md) → [E15](../08-tasks/frontend/TASK-0075.md) |
| `apps/web/src/components/billing/TaskBudget.test.tsx` | [E22](../08-tasks/frontend/TASK-0110.md) → [E23](../08-tasks/frontend/TASK-0115.md) → [E27](../08-tasks/frontend/TASK-0135.md) |
| `apps/web/src/components/billing/TaskBudget.tsx` | [E22](../08-tasks/frontend/TASK-0110.md) → [E23](../08-tasks/frontend/TASK-0115.md) → [E27](../08-tasks/frontend/TASK-0135.md) |
| `packages/adapter-kit/src/billing.ts` | [D02](../08-tasks/backend/TASK-0009.md) → [D25](../08-tasks/backend/TASK-0124.md) → [B49](../08-tasks/backend/TASK-0242.md) |
| `packages/adapters/package.json` | [X0284](../08-tasks/extensions/X0284/TASK-0284.md) → [D07](../08-tasks/backend/TASK-0034.md) |
| `packages/adapters/src/models/credits/model-credit-audit.postgres.test.ts` | [A29](../08-tasks/backend/TASK-0141.md) → [B39](../08-tasks/integration/TASK-0192.md) → [B48](../08-tasks/integration/TASK-0237.md) |
| `packages/adapters/src/models/credits/model-credit-observer.test.ts` | [B20](../08-tasks/runtime/TASK-0097.md) → [B24](../08-tasks/runtime/TASK-0117.md) |
| `packages/adapters/src/models/credits/model-credit-observer.ts` | [B20](../08-tasks/runtime/TASK-0097.md) → [B24](../08-tasks/runtime/TASK-0117.md) → [B44](../08-tasks/backend/TASK-0217.md) |
| `packages/adapters/src/models/credits/model-credit-reconciler.ts` | [A29](../08-tasks/backend/TASK-0141.md) → [B32](../08-tasks/runtime/TASK-0157.md) |
| `packages/adapters/src/models/model-selection.test.ts` | [B14](../08-tasks/runtime/TASK-0067.md) → [B43](../08-tasks/backend/TASK-0212.md) |
| `packages/adapters/src/models/model-selection.ts` | [B14](../08-tasks/runtime/TASK-0067.md) → [B43](../08-tasks/backend/TASK-0212.md) |
| `packages/adapters/src/providers/billing/alipay/agreement.test.ts` | [C50](../08-tasks/backend/TASK-0248.md) → [C51](../08-tasks/backend/TASK-0253.md) → [C53](../08-tasks/backend/TASK-0263.md) → [X0348](../08-tasks/extensions/X0348/TASK-0348.md) |
| `packages/adapters/src/providers/billing/alipay/agreement.ts` | [C50](../08-tasks/backend/TASK-0248.md) → [C51](../08-tasks/backend/TASK-0253.md) → [C53](../08-tasks/backend/TASK-0263.md) → [X0348](../08-tasks/extensions/X0348/TASK-0348.md) |
| `packages/adapters/src/providers/billing/alipay/checkout.test.ts` | [D13](../08-tasks/backend/TASK-0064.md) → [D51](../08-tasks/backend/TASK-0254.md) |
| `packages/adapters/src/providers/billing/alipay/checkout.ts` | [D13](../08-tasks/backend/TASK-0064.md) → [X0310](../08-tasks/extensions/X0310/TASK-0310.md) → [D51](../08-tasks/backend/TASK-0254.md) |
| `packages/adapters/src/providers/billing/alipay/notice.test.ts` | [D09](../08-tasks/backend/TASK-0044.md) → [D10](../08-tasks/backend/TASK-0049.md) → [C54](../08-tasks/backend/TASK-0268.md) |
| `packages/adapters/src/providers/billing/alipay/notice.ts` | [D09](../08-tasks/backend/TASK-0044.md) → [D10](../08-tasks/backend/TASK-0049.md) → [C54](../08-tasks/backend/TASK-0268.md) → [X0348](../08-tasks/extensions/X0348/TASK-0348.md) |
| `packages/adapters/src/providers/billing/alipay/query.test.ts` | [D15](../08-tasks/backend/TASK-0074.md) → [D17](../08-tasks/backend/TASK-0084.md) |
| `packages/adapters/src/providers/billing/alipay/query.ts` | [D15](../08-tasks/backend/TASK-0074.md) → [D17](../08-tasks/backend/TASK-0084.md) → [X0310](../08-tasks/extensions/X0310/TASK-0310.md) |
| `packages/adapters/src/providers/billing/alipay/refund.test.ts` | [D22](../08-tasks/backend/TASK-0109.md) → [D24](../08-tasks/backend/TASK-0119.md) → [X0320](../08-tasks/extensions/X0320/TASK-0320.md) |
| `packages/adapters/src/providers/billing/alipay/refund.ts` | [D22](../08-tasks/backend/TASK-0109.md) → [D24](../08-tasks/backend/TASK-0119.md) → [X0320](../08-tasks/extensions/X0320/TASK-0320.md) |
| `packages/adapters/src/providers/billing/configured.test.ts` | [D18](../08-tasks/backend/TASK-0089.md) → [D19](../08-tasks/backend/TASK-0094.md) → [D25](../08-tasks/backend/TASK-0124.md) → [D29](../08-tasks/recovery/TASK-0144.md) |
| `packages/adapters/src/providers/billing/configured.ts` | [D18](../08-tasks/backend/TASK-0089.md) → [D19](../08-tasks/backend/TASK-0094.md) → [D25](../08-tasks/backend/TASK-0124.md) → [D29](../08-tasks/recovery/TASK-0144.md) → [X0349](../08-tasks/extensions/X0349/TASK-0349.md) |
| `packages/adapters/src/providers/billing/wechat-pay/agreement.test.ts` | [B50](../08-tasks/backend/TASK-0247.md) → [B53](../08-tasks/backend/TASK-0262.md) → [X0347](../08-tasks/extensions/X0347/TASK-0347.md) |
| `packages/adapters/src/providers/billing/wechat-pay/agreement.ts` | [B50](../08-tasks/backend/TASK-0247.md) → [B53](../08-tasks/backend/TASK-0262.md) → [X0347](../08-tasks/extensions/X0347/TASK-0347.md) |
| `packages/adapters/src/providers/billing/wechat-pay/checkout.test.ts` | [D11](../08-tasks/backend/TASK-0054.md) → [D12](../08-tasks/backend/TASK-0059.md) |
| `packages/adapters/src/providers/billing/wechat-pay/checkout.ts` | [D11](../08-tasks/backend/TASK-0054.md) → [D12](../08-tasks/backend/TASK-0059.md) → [X0309](../08-tasks/extensions/X0309/TASK-0309.md) |
| `packages/adapters/src/providers/billing/wechat-pay/mobile.test.ts` | [D49](../08-tasks/backend/TASK-0244.md) → [D50](../08-tasks/backend/TASK-0249.md) |
| `packages/adapters/src/providers/billing/wechat-pay/mobile.ts` | [D49](../08-tasks/backend/TASK-0244.md) → [D50](../08-tasks/backend/TASK-0249.md) |
| `packages/adapters/src/providers/billing/wechat-pay/notice.test.ts` | [D06](../08-tasks/backend/TASK-0029.md) → [D08](../08-tasks/backend/TASK-0039.md) → [D21](../08-tasks/backend/TASK-0104.md) → [B54](../08-tasks/backend/TASK-0267.md) |
| `packages/adapters/src/providers/billing/wechat-pay/notice.ts` | [D06](../08-tasks/backend/TASK-0029.md) → [D08](../08-tasks/backend/TASK-0039.md) → [D21](../08-tasks/backend/TASK-0104.md) → [B54](../08-tasks/backend/TASK-0267.md) → [X0347](../08-tasks/extensions/X0347/TASK-0347.md) |
| `packages/adapters/src/providers/billing/wechat-pay/query.test.ts` | [D14](../08-tasks/backend/TASK-0069.md) → [D16](../08-tasks/backend/TASK-0079.md) |
| `packages/adapters/src/providers/billing/wechat-pay/query.ts` | [D14](../08-tasks/backend/TASK-0069.md) → [D16](../08-tasks/backend/TASK-0079.md) → [X0309](../08-tasks/extensions/X0309/TASK-0309.md) |
| `packages/adapters/src/providers/billing/wechat-pay/refund.test.ts` | [D20](../08-tasks/backend/TASK-0099.md) → [D23](../08-tasks/backend/TASK-0114.md) → [X0319](../08-tasks/extensions/X0319/TASK-0319.md) |
| `packages/adapters/src/providers/billing/wechat-pay/refund.ts` | [D20](../08-tasks/backend/TASK-0099.md) → [D23](../08-tasks/backend/TASK-0114.md) → [X0319](../08-tasks/extensions/X0319/TASK-0319.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/binding.postgres.test.ts` | [B11](../08-tasks/runtime/TASK-0052.md) → [B12](../08-tasks/runtime/TASK-0057.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/binding.ts` | [B07](../08-tasks/runtime/TASK-0032.md) → [B11](../08-tasks/runtime/TASK-0052.md) → [B12](../08-tasks/runtime/TASK-0057.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/catalog.test.ts` | [B02](../08-tasks/runtime/TASK-0007.md) → [B04](../08-tasks/runtime/TASK-0017.md) → [B08](../08-tasks/runtime/TASK-0037.md) → [B21](../08-tasks/runtime/TASK-0102.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/catalog.ts` | [B02](../08-tasks/runtime/TASK-0007.md) → [B04](../08-tasks/runtime/TASK-0017.md) → [B08](../08-tasks/runtime/TASK-0037.md) → [B21](../08-tasks/runtime/TASK-0102.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/logs.test.ts` | [B31](../08-tasks/runtime/TASK-0152.md) → [X0322](../08-tasks/extensions/X0322/TASK-0322.md) → [B33](../08-tasks/recovery/TASK-0162.md) |
| `packages/adapters/src/providers/model-gateway/bifrost/logs.ts` | [B31](../08-tasks/runtime/TASK-0152.md) → [X0322](../08-tasks/extensions/X0322/TASK-0322.md) → [B33](../08-tasks/recovery/TASK-0162.md) |
| `packages/adapters/src/runs/turn/run-model-start.ts` | [B18](../08-tasks/runtime/TASK-0087.md) → [B25](../08-tasks/runtime/TASK-0122.md) |
| `packages/adapters/src/runs/turn/run-model.test.ts` | [B25](../08-tasks/runtime/TASK-0122.md) → [B27](../08-tasks/runtime/TASK-0132.md) |
| `packages/adapters/src/runs/turn/run-model.ts` | [B25](../08-tasks/runtime/TASK-0122.md) → [B27](../08-tasks/runtime/TASK-0132.md) |
| `packages/adapters/src/runtime/pi/usage/pi-usage.test.ts` | [X0307](../08-tasks/extensions/X0307/TASK-0307.md) → [B23](../08-tasks/runtime/TASK-0112.md) → [X0317](../08-tasks/extensions/X0317/TASK-0317.md) |
| `packages/adapters/src/runtime/pi/usage/pi-usage.ts` | [X0307](../08-tasks/extensions/X0307/TASK-0307.md) → [B23](../08-tasks/runtime/TASK-0112.md) → [X0317](../08-tasks/extensions/X0317/TASK-0317.md) |
| `packages/contracts/src/billing/billing-rpc.ts` | [E04](../08-tasks/backend/TASK-0020.md) → [C10](../08-tasks/backend/TASK-0048.md) → [E20](../08-tasks/backend/TASK-0100.md) → [C22](../08-tasks/backend/TASK-0108.md) → [X0315](../08-tasks/extensions/X0315/TASK-0315.md) → [E25](../08-tasks/backend/TASK-0125.md) → [C28](../08-tasks/backend/TASK-0138.md) → [C32](../08-tasks/backend/TASK-0158.md) → [X0330](../08-tasks/extensions/X0330/TASK-0330.md) → [X0343](../08-tasks/extensions/X0343/TASK-0343.md) → [E49](../08-tasks/backend/TASK-0245.md) → [A54](../08-tasks/backend/TASK-0266.md) → [X0346](../08-tasks/extensions/X0346/TASK-0346.md) |
| `packages/contracts/src/billing/billing.ts` | [E02](../08-tasks/backend/TASK-0010.md) → [X0290](../08-tasks/extensions/X0290/TASK-0290.md) → [E41](../08-tasks/backend/TASK-0205.md) |
| `packages/contracts/src/billing/usage.ts` | [X0315](../08-tasks/extensions/X0315/TASK-0315.md) → [E28](../08-tasks/backend/TASK-0140.md) |
| `packages/core/src/billing/money.test.ts` | [A01](../08-tasks/backend/TASK-0001.md) → [B03](../08-tasks/backend/TASK-0012.md) |
| `packages/core/src/billing/money.ts` | [A01](../08-tasks/backend/TASK-0001.md) → [B03](../08-tasks/backend/TASK-0012.md) |
| `packages/core/src/billing/subscription.test.ts` | [E03](../08-tasks/backend/TASK-0015.md) → [B41](../08-tasks/sync/TASK-0202.md) → [B42](../08-tasks/backend/TASK-0207.md) |
| `packages/core/src/billing/subscription.ts` | [E03](../08-tasks/backend/TASK-0015.md) → [B41](../08-tasks/sync/TASK-0202.md) → [B42](../08-tasks/backend/TASK-0207.md) |
| `packages/core/src/index.ts` | [B03](../08-tasks/backend/TASK-0012.md) → [C05](../08-tasks/backend/TASK-0023.md) → [E19](../08-tasks/backend/TASK-0095.md) → [B22](../08-tasks/runtime/TASK-0107.md) → [A36](../08-tasks/runtime/TASK-0176.md) → [D41](../08-tasks/backend/TASK-0204.md) |
| `packages/db/prisma/schema.prisma` | [A02](../08-tasks/database/TASK-0006.md) → [A03](../08-tasks/database/TASK-0011.md) → [X0281](../08-tasks/extensions/X0281/TASK-0281.md) → [X0286](../08-tasks/extensions/X0286/TASK-0286.md) → [A06](../08-tasks/database/TASK-0026.md) → [A08](../08-tasks/database/TASK-0036.md) → [A09](../08-tasks/database/TASK-0041.md) → [A10](../08-tasks/database/TASK-0046.md) → [A11](../08-tasks/database/TASK-0051.md) → [A12](../08-tasks/database/TASK-0056.md) → [A13](../08-tasks/database/TASK-0061.md) → [X0301](../08-tasks/extensions/X0301/TASK-0301.md) → [A21](../08-tasks/database/TASK-0101.md) → [A31](../08-tasks/database/TASK-0151.md) → [A35](../08-tasks/database/TASK-0171.md) → [A41](../08-tasks/database/TASK-0201.md) → [X0336](../08-tasks/extensions/X0336/TASK-0336.md) → [A49](../08-tasks/database/TASK-0241.md) |
| `packages/db/src/billing/billing-agreements.postgres.test.ts` | [A50](../08-tasks/database/TASK-0246.md) → [A51](../08-tasks/database/TASK-0251.md) → [A53](../08-tasks/database/TASK-0261.md) |
| `packages/db/src/billing/billing-agreements.ts` | [A50](../08-tasks/database/TASK-0246.md) → [A51](../08-tasks/database/TASK-0251.md) → [A53](../08-tasks/database/TASK-0261.md) |
| `packages/db/src/billing/billing-orders.postgres.test.ts` | [C07](../08-tasks/database/TASK-0033.md) → [C08](../08-tasks/database/TASK-0038.md) |
| `packages/db/src/billing/billing-orders.ts` | [C07](../08-tasks/database/TASK-0033.md) → [C08](../08-tasks/database/TASK-0038.md) → [X0328](../08-tasks/extensions/X0328/TASK-0328.md) |
| `packages/db/src/billing/billing-periods.postgres.test.ts` | [A43](../08-tasks/database/TASK-0211.md) → [A45](../08-tasks/database/TASK-0221.md) → [A52](../08-tasks/database/TASK-0256.md) |
| `packages/db/src/billing/billing-periods.ts` | [A43](../08-tasks/database/TASK-0211.md) → [A45](../08-tasks/database/TASK-0221.md) → [A52](../08-tasks/database/TASK-0256.md) |
| `packages/db/src/billing/billing-reconciliation.postgres.test.ts` | [D27](../08-tasks/recovery/TASK-0134.md) → [D30](../08-tasks/recovery/TASK-0149.md) |
| `packages/db/src/billing/billing-reconciliation.ts` | [D27](../08-tasks/recovery/TASK-0134.md) → [D30](../08-tasks/recovery/TASK-0149.md) |
| `packages/db/src/billing/billing-refunds.postgres.test.ts` | [C24](../08-tasks/database/TASK-0118.md) → [C25](../08-tasks/database/TASK-0123.md) → [X0316](../08-tasks/extensions/X0316/TASK-0316.md) → [A28](../08-tasks/database/TASK-0136.md) → [X0326](../08-tasks/extensions/X0326/TASK-0326.md) |
| `packages/db/src/billing/billing-refunds.ts` | [C24](../08-tasks/database/TASK-0118.md) → [C25](../08-tasks/database/TASK-0123.md) → [X0316](../08-tasks/extensions/X0316/TASK-0316.md) → [A28](../08-tasks/database/TASK-0136.md) → [X0326](../08-tasks/extensions/X0326/TASK-0326.md) |
| `packages/db/src/billing/billing.postgres.test.ts` | [A42](../08-tasks/database/TASK-0206.md) → [A46](../08-tasks/database/TASK-0226.md) → [A47](../08-tasks/integration/TASK-0231.md) → [A55](../08-tasks/integration/TASK-0271.md) |
| `packages/db/src/billing/billing.ts` | [A42](../08-tasks/database/TASK-0206.md) → [A46](../08-tasks/database/TASK-0226.md) |
| `packages/db/src/billing/cny-migration.postgres.test.ts` | [A02](../08-tasks/database/TASK-0006.md) → [A03](../08-tasks/database/TASK-0011.md) → [X0281](../08-tasks/extensions/X0281/TASK-0281.md) → [A04](../08-tasks/database/TASK-0016.md) → [A05](../08-tasks/database/TASK-0021.md) → [X0286](../08-tasks/extensions/X0286/TASK-0286.md) → [A06](../08-tasks/database/TASK-0026.md) → [A07](../08-tasks/database/TASK-0031.md) → [A08](../08-tasks/database/TASK-0036.md) → [A09](../08-tasks/database/TASK-0041.md) → [A10](../08-tasks/database/TASK-0046.md) → [A11](../08-tasks/database/TASK-0051.md) → [A12](../08-tasks/database/TASK-0056.md) → [A13](../08-tasks/database/TASK-0061.md) → [X0301](../08-tasks/extensions/X0301/TASK-0301.md) → [A21](../08-tasks/database/TASK-0101.md) → [A31](../08-tasks/database/TASK-0151.md) → [A35](../08-tasks/database/TASK-0171.md) → [A41](../08-tasks/database/TASK-0201.md) → [X0336](../08-tasks/extensions/X0336/TASK-0336.md) → [A49](../08-tasks/database/TASK-0241.md) |
| `packages/db/src/billing/gateway-bindings.ts` | [B12](../08-tasks/runtime/TASK-0057.md) → [X0297](../08-tasks/extensions/X0297/TASK-0297.md) |
| `packages/db/src/billing/member-budget.postgres.test.ts` | [A15](../08-tasks/database/TASK-0071.md) → [E31](../08-tasks/database/TASK-0155.md) |
| `packages/db/src/billing/member-budget.ts` | [A15](../08-tasks/database/TASK-0071.md) → [E31](../08-tasks/database/TASK-0155.md) |
| `packages/db/src/billing/model-credit-cap.postgres.test.ts` | [A17](../08-tasks/database/TASK-0081.md) → [A30](../08-tasks/integration/TASK-0146.md) |
| `packages/db/src/billing/model-credit-deadlines.ts` | [A32](../08-tasks/recovery/TASK-0156.md) → [X0327](../08-tasks/extensions/X0327/TASK-0327.md) |
| `packages/db/src/billing/model-credit-lots.postgres.test.ts` | [A22](../08-tasks/database/TASK-0106.md) → [X0311](../08-tasks/extensions/X0311/TASK-0311.md) → [A33](../08-tasks/recovery/TASK-0161.md) → [A44](../08-tasks/database/TASK-0216.md) |
| `packages/db/src/billing/model-credit-lots.ts` | [A22](../08-tasks/database/TASK-0106.md) → [X0311](../08-tasks/extensions/X0311/TASK-0311.md) → [A33](../08-tasks/recovery/TASK-0161.md) → [A44](../08-tasks/database/TASK-0216.md) |
| `packages/db/src/billing/model-credits.postgres.test.ts` | [X0291](../08-tasks/extensions/X0291/TASK-0291.md) → [X0296](../08-tasks/extensions/X0296/TASK-0296.md) → [A14](../08-tasks/database/TASK-0066.md) → [A19](../08-tasks/database/TASK-0091.md) → [A20](../08-tasks/integration/TASK-0096.md) → [A23](../08-tasks/database/TASK-0111.md) → [A24](../08-tasks/database/TASK-0116.md) → [A25](../08-tasks/database/TASK-0121.md) → [A27](../08-tasks/recovery/TASK-0131.md) → [A32](../08-tasks/recovery/TASK-0156.md) → [A34](../08-tasks/recovery/TASK-0166.md) → [A39](../08-tasks/integration/TASK-0191.md) → [X0342](../08-tasks/extensions/X0342/TASK-0342.md) |
| `packages/db/src/billing/model-credits.ts` | [X0291](../08-tasks/extensions/X0291/TASK-0291.md) → [X0296](../08-tasks/extensions/X0296/TASK-0296.md) → [A14](../08-tasks/database/TASK-0066.md) → [A19](../08-tasks/database/TASK-0091.md) → [A23](../08-tasks/database/TASK-0111.md) → [A25](../08-tasks/database/TASK-0121.md) → [A27](../08-tasks/recovery/TASK-0131.md) → [X0321](../08-tasks/extensions/X0321/TASK-0321.md) → [A32](../08-tasks/recovery/TASK-0156.md) → [A34](../08-tasks/recovery/TASK-0166.md) → [X0342](../08-tasks/extensions/X0342/TASK-0342.md) |
| `packages/db/src/billing/sandbox-allowance.postgres.test.ts` | [D42](../08-tasks/database/TASK-0209.md) → [D44](../08-tasks/database/TASK-0219.md) → [D46](../08-tasks/database/TASK-0229.md) → [X0344](../08-tasks/extensions/X0344/TASK-0344.md) → [D47](../08-tasks/integration/TASK-0234.md) |
| `packages/db/src/billing/sandbox-allowance.ts` | [C35](../08-tasks/backend/TASK-0173.md) → [D42](../08-tasks/database/TASK-0209.md) → [D44](../08-tasks/database/TASK-0219.md) → [D46](../08-tasks/database/TASK-0229.md) → [X0344](../08-tasks/extensions/X0344/TASK-0344.md) |
| `packages/db/src/billing/task-budget.postgres.test.ts` | [A16](../08-tasks/database/TASK-0076.md) → [A18](../08-tasks/database/TASK-0086.md) → [A26](../08-tasks/database/TASK-0126.md) |
| `packages/db/src/billing/task-budget.ts` | [A16](../08-tasks/database/TASK-0076.md) → [A18](../08-tasks/database/TASK-0086.md) → [A26](../08-tasks/database/TASK-0126.md) → [B44](../08-tasks/backend/TASK-0217.md) |
| `packages/db/src/billing/usage.ts` | [A24](../08-tasks/database/TASK-0116.md) → [A38](../08-tasks/database/TASK-0186.md) |
| `packages/db/src/index.ts` | [C08](../08-tasks/database/TASK-0038.md) → [X0297](../08-tasks/extensions/X0297/TASK-0297.md) → [C14](../08-tasks/database/TASK-0068.md) → [C15](../08-tasks/database/TASK-0073.md) → [A16](../08-tasks/database/TASK-0076.md) → [C24](../08-tasks/database/TASK-0118.md) → [D30](../08-tasks/recovery/TASK-0149.md) → [X0325](../08-tasks/extensions/X0325/TASK-0325.md) → [C34](../08-tasks/sync/TASK-0168.md) → [A37](../08-tasks/recovery/TASK-0181.md) → [A43](../08-tasks/database/TASK-0211.md) → [A50](../08-tasks/database/TASK-0246.md) |
| `packages/i18n/src/billing.test.ts` | [E01](../08-tasks/frontend/TASK-0005.md) → [E12](../08-tasks/frontend/TASK-0060.md) |
| `packages/i18n/src/billing.ts` | [E01](../08-tasks/frontend/TASK-0005.md) → [E12](../08-tasks/frontend/TASK-0060.md) |
| `pnpm-lock.yaml` | [X0284](../08-tasks/extensions/X0284/TASK-0284.md) → [D07](../08-tasks/backend/TASK-0034.md) |

## 迁移交接

每张增量卡只追加本次变化。表中 `<序号>` 是实施时按仓库当日顺序分配的占位符。以真实旧版迁移构造旧库，不能先迁到最新再假装回到旧版本。涉及删表、删列或重命名时必须沿用仓库分阶段与延迟删除规则。

| 批次 | 任务 | 计划迁移目录 | 目的 |
| --- | --- | --- | --- |
| 02 | [TASK-0006](../08-tasks/database/TASK-0006.md) | `<序号>_cny_02` | 只加钱包币种、组织舍入余数和结算序号，附增量迁移 |
| 03 | [TASK-0011](../08-tasks/database/TASK-0011.md) | `<序号>_cny_03` | 新增成员授权状态，明确未授权与主动授权的区别，保留旧预算值 |
| 04 | [TASK-0281](../08-tasks/extensions/X0281/TASK-0281.md) | `<序号>_cap_currency` | 分开人民币个人限额与旧美元值 |
| 05 | [TASK-0016](../08-tasks/database/TASK-0016.md) | `<序号>_credit_currency` | 基于最后版本更新信用审计触发器，保留 grant 分类及搜索路径 |
| 06 | [TASK-0021](../08-tasks/database/TASK-0021.md) | `<序号>_aux_currency` | 让批次及关户审计使用钱包原币种，用量审计兼容未新增实扣字段的旧记录 |
| 07 | [TASK-0286](../08-tasks/extensions/X0286/TASK-0286.md) | `<序号>_billing_epoch` | 固化计费模式与生效代次 |
| 08 | [TASK-0026](../08-tasks/database/TASK-0026.md) | `<序号>_cny_06` | 增加商品版本和订单主行，限定组织意图键、金额与商品快照 |
| 09 | [TASK-0031](../08-tasks/database/TASK-0031.md) | `<序号>_cny_scope` | 为订单及商品新增组织范围和租户读取约束，后续新表随各自迁移继承同一原则 |
| 10 | [TASK-0036](../08-tasks/database/TASK-0036.md) | `<序号>_cny_08` | 新增渠道尝试行与渠道流水行，保证商户作用域唯一 |
| 11 | [TASK-0041](../08-tasks/database/TASK-0041.md) | `<序号>_cny_09` | 建立通知去重键、退款行及原交易关联，保留渠道分值和平台补差微元 |
| 13 | [TASK-0046](../08-tasks/database/TASK-0046.md) | `<序号>_cny_10` | 为组织网关绑定保存非密 ID、代次与密文引用，限制单活跃代次 |
| 14 | [TASK-0051](../08-tasks/database/TASK-0051.md) | `<序号>_cny_11` | 扩展分录及批次的币种或来源引用，保存报价快照、派发阶段和首次待核时间 |
| 15 | [TASK-0056](../08-tasks/database/TASK-0056.md) | `<序号>_cny_12` | 为 UsageRecord 补客户实扣微元、收费币种和成本完整性，兼容空值 |
| 17 | [TASK-0061](../08-tasks/database/TASK-0061.md) | `<序号>_cny_13` | 保存根任务的授权上限、版本、暂停状态和分录索引 |
| 21 | [TASK-0301](../08-tasks/extensions/X0301/TASK-0301.md) | `<序号>_refund_hold` | 分离退款冻结与调用预占 |
| 27 | [TASK-0101](../08-tasks/database/TASK-0101.md) | `<序号>_cny_21` | 给账单导入和异常核查补唯一键，给支付和退款事实补商户及组织作用域限制 |
| 39 | [TASK-0151](../08-tasks/database/TASK-0151.md) | `<序号>_cny_31` | 新增网关执行根子关系、调用索引与网关请求唯一约束，保留历史代次 |
| 45 | [TASK-0171](../08-tasks/database/TASK-0171.md) | `<序号>_cny_35` | 添加采购来源、原币、汇率引用与修订约束，报价与供应商成本分开 |
| 52 | [TASK-0201](../08-tasks/database/TASK-0201.md) | `<序号>_cny_41` | 新增固定期限权益段、成交版本与组织期间唯一约束，不依赖 Stripe customerId |
| 54 | [TASK-0336](../08-tasks/extensions/X0336/TASK-0336.md) | `<序号>_member_entitlement` | 固化试用来源与服务期发放键 |
| 62 | [TASK-0241](../08-tasks/database/TASK-0241.md) | `<序号>_cny_49` | 增加协议引用密文、授权范围、状态、代次和同周期意图唯一键 |

[开始领卡](README.md) · [任务索引](../08-tasks/index.md) · [五人排班](roster.md) · [验收与退回](acceptance.md) · [任务 CSV](tasks.csv) · [方案复审](../15-plan-review.md) · [架构总览](../README.md)
