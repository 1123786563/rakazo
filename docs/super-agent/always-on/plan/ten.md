# 十人分工与逐批交接

[启动提示词](agents/README.md) · [实时领取](README.md) · [五人排期和共享文件](schedule.md) · [对照实验](experiments.md)

以 175 张基础卡从零模拟。五人 41 批，十人 28 批，其中 5 批十人同时开工。最长依赖链 28 张。每批假设所有入选卡在下一批前通过复核。分钟取自任务书估算，未计审核等待、返工或集成耗时。

按人员查建议分工。卡号链接到原任务书。实时运行以 `board.mjs team` 和 `handoff` 为准。已领取、退回和审核中的记录保留原责任人。增补卡自动进入实时队列。

| 开发者 | 可领组 | 张数 | 预计分钟 | 建议顺序 |
| --- | --- | --- | --- | --- |
| [A](agents/A.md) | A | 17 | 1850 | [A01](../08-tasks/backend/TASK-0001.md)、[A02](../08-tasks/database/TASK-0008.md)、[A04](../08-tasks/database/TASK-0016.md)、[A16](../08-tasks/database/TASK-0050.md)、[A18](../08-tasks/database/TASK-0065.md)、[A19](../08-tasks/backend/TASK-0087.md)、[A21](../08-tasks/backend/TASK-0097.md)、[A11](../08-tasks/database/TASK-0060.md)、[A13](../08-tasks/database/TASK-0078.md)、[A14](../08-tasks/integration/TASK-0111.md)、[A25](../08-tasks/backend/TASK-0101.md)、[A30](../08-tasks/backend/TASK-0131.md)、[A28](../08-tasks/backend/TASK-0141.md)、[A32](../08-tasks/backend/TASK-0121.md)、[A31](../08-tasks/frontend/TASK-0136.md)、[A33](../08-tasks/integration/TASK-0170.md)、[A34](../08-tasks/integration/TASK-0162.md) |
| [B](agents/B.md) | B | 17 | 1830 | [B01](../08-tasks/sync/TASK-0002.md)、[B04](../08-tasks/sync/TASK-0017.md)、[B07](../08-tasks/recovery/TASK-0027.md)、[B29](../08-tasks/integration/TASK-0066.md)、[B05](../08-tasks/database/TASK-0043.md)、[B09](../08-tasks/database/TASK-0047.md)、[B11](../08-tasks/sync/TASK-0056.md)、[B15](../08-tasks/sync/TASK-0112.md)、[B16](../08-tasks/sync/TASK-0146.md)、[B17](../08-tasks/sync/TASK-0150.md)、[B12](../08-tasks/sync/TASK-0166.md)、[B23](../08-tasks/runtime/TASK-0098.md)、[B24](../08-tasks/sync/TASK-0102.md)、[B25](../08-tasks/recovery/TASK-0122.md)、[B28](../08-tasks/database/TASK-0127.md)、[B34](../08-tasks/integration/TASK-0163.md)、[B35](../08-tasks/integration/TASK-0174.md) |
| [C](agents/C.md) | C | 17 | 1825 | [C01](../08-tasks/backend/TASK-0003.md)、[C03](../08-tasks/runtime/TASK-0007.md)、[C07](../08-tasks/backend/TASK-0037.md)、[C06](../08-tasks/backend/TASK-0033.md)、[C10](../08-tasks/recovery/TASK-0048.md)、[C09](../08-tasks/database/TASK-0057.md)、[C11](../08-tasks/recovery/TASK-0062.md)、[C13](../08-tasks/recovery/TASK-0067.md)、[C14](../08-tasks/recovery/TASK-0071.md)、[C16](../08-tasks/runtime/TASK-0079.md)、[C29](../08-tasks/recovery/TASK-0118.md)、[C19](../08-tasks/database/TASK-0091.md)、[C20](../08-tasks/recovery/TASK-0123.md)、[C21](../08-tasks/runtime/TASK-0143.md)、[C31](../08-tasks/frontend/TASK-0147.md)、[C33](../08-tasks/integration/TASK-0155.md)、[C34](../08-tasks/integration/TASK-0167.md) |
| [D](agents/D.md) | D | 18 | 1915 | [D01](../08-tasks/backend/TASK-0004.md)、[D13](../08-tasks/backend/TASK-0009.md)、[D02](../08-tasks/runtime/TASK-0019.md)、[D03](../08-tasks/runtime/TASK-0024.md)、[D05](../08-tasks/runtime/TASK-0044.md)、[D14](../08-tasks/database/TASK-0053.md)、[D15](../08-tasks/backend/TASK-0058.md)、[D16](../08-tasks/database/TASK-0068.md)、[D19](../08-tasks/runtime/TASK-0076.md)、[D20](../08-tasks/runtime/TASK-0085.md)、[D21](../08-tasks/recovery/TASK-0092.md)、[D22](../08-tasks/recovery/TASK-0100.md)、[D12](../08-tasks/runtime/TASK-0124.md)、[D27](../08-tasks/integration/TASK-0139.md)、[D32](../08-tasks/runtime/TASK-0144.md)、[D29](../08-tasks/runtime/TASK-0148.md)、[D33](../08-tasks/integration/TASK-0164.md)、[D31](../08-tasks/frontend/TASK-0156.md) |
| [E](agents/E.md) | E | 18 | 1875 | [E01](../08-tasks/sync/TASK-0005.md)、[E02](../08-tasks/backend/TASK-0010.md)、[E03](../08-tasks/backend/TASK-0015.md)、[E25](../08-tasks/sync/TASK-0041.md)、[E30](../08-tasks/frontend/TASK-0069.md)、[E08](../08-tasks/sync/TASK-0045.md)、[E10](../08-tasks/backend/TASK-0073.md)、[E11](../08-tasks/backend/TASK-0105.md)、[E19](../08-tasks/sync/TASK-0086.md)、[E12](../08-tasks/backend/TASK-0110.md)、[E13](../08-tasks/backend/TASK-0115.md)、[E21](../08-tasks/frontend/TASK-0120.md)、[E26](../08-tasks/frontend/TASK-0135.md)、[E17](../08-tasks/backend/TASK-0145.md)、[E23](../08-tasks/frontend/TASK-0153.md)、[E33](../08-tasks/integration/TASK-0165.md)、[E18](../08-tasks/backend/TASK-0149.md)、[E31](../08-tasks/frontend/TASK-0161.md) |
| [F](agents/F.md) | C、E | 18 | 1925 | [C05](../08-tasks/recovery/TASK-0018.md)、[C02](../08-tasks/runtime/TASK-0023.md)、[C04](../08-tasks/runtime/TASK-0028.md)、[E32](../08-tasks/backend/TASK-0064.md)、[E07](../08-tasks/sync/TASK-0030.md)、[E14](../08-tasks/sync/TASK-0038.md)、[E15](../08-tasks/sync/TASK-0054.md)、[E28](../08-tasks/sync/TASK-0077.md)、[C12](../08-tasks/runtime/TASK-0103.md)、[C15](../08-tasks/recovery/TASK-0075.md)、[C24](../08-tasks/runtime/TASK-0095.md)、[C25](../08-tasks/database/TASK-0099.md)、[C30](../08-tasks/recovery/TASK-0133.md)、[E22](../08-tasks/frontend/TASK-0125.md)、[C32](../08-tasks/runtime/TASK-0138.md)、[E24](../08-tasks/frontend/TASK-0157.md)、[E34](../08-tasks/integration/TASK-0169.md)、[E35](../08-tasks/integration/TASK-0175.md) |
| [G](agents/G.md) | A、C | 17 | 1885 | [C08](../08-tasks/runtime/TASK-0013.md)、[A03](../08-tasks/database/TASK-0011.md)、[A17](../08-tasks/database/TASK-0055.md)、[A06](../08-tasks/database/TASK-0026.md)、[A08](../08-tasks/database/TASK-0035.md)、[A09](../08-tasks/database/TASK-0042.md)、[A10](../08-tasks/database/TASK-0046.md)、[C23](../08-tasks/database/TASK-0052.md)、[A24](../08-tasks/backend/TASK-0090.md)、[C17](../08-tasks/recovery/TASK-0084.md)、[C18](../08-tasks/runtime/TASK-0088.md)、[C26](../08-tasks/database/TASK-0108.md)、[C27](../08-tasks/recovery/TASK-0113.md)、[C28](../08-tasks/recovery/TASK-0128.md)、[C22](../08-tasks/recovery/TASK-0151.md)、[C35](../08-tasks/integration/TASK-0159.md)、[A35](../08-tasks/integration/TASK-0173.md) |
| [H](agents/H.md) | D、E | 18 | 1910 | [D06](../08-tasks/backend/TASK-0014.md)、[D23](../08-tasks/backend/TASK-0029.md)、[E04](../08-tasks/backend/TASK-0020.md)、[E05](../08-tasks/backend/TASK-0025.md)、[E06](../08-tasks/backend/TASK-0034.md)、[E09](../08-tasks/sync/TASK-0049.md)、[E16](../08-tasks/sync/TASK-0059.md)、[E29](../08-tasks/sync/TASK-0081.md)、[D07](../08-tasks/database/TASK-0080.md)、[D08](../08-tasks/database/TASK-0089.md)、[D09](../08-tasks/database/TASK-0096.md)、[D24](../08-tasks/backend/TASK-0129.md)、[D25](../08-tasks/database/TASK-0119.md)、[D11](../08-tasks/runtime/TASK-0114.md)、[E20](../08-tasks/backend/TASK-0130.md)、[E27](../08-tasks/frontend/TASK-0140.md)、[D30](../08-tasks/recovery/TASK-0160.md)、[D34](../08-tasks/integration/TASK-0168.md) |
| [I](agents/I.md) | B、D | 18 | 1930 | [B02](../08-tasks/sync/TASK-0006.md)、[B06](../08-tasks/recovery/TASK-0022.md)、[B21](../08-tasks/backend/TASK-0040.md)、[B08](../08-tasks/recovery/TASK-0032.md)、[B13](../08-tasks/recovery/TASK-0061.md)、[B10](../08-tasks/database/TASK-0051.md)、[D17](../08-tasks/runtime/TASK-0063.md)、[D18](../08-tasks/runtime/TASK-0072.md)、[B20](../08-tasks/database/TASK-0083.md)、[D10](../08-tasks/database/TASK-0104.md)、[B18](../08-tasks/recovery/TASK-0117.md)、[D04](../08-tasks/runtime/TASK-0109.md)、[D26](../08-tasks/recovery/TASK-0134.md)、[B27](../08-tasks/sync/TASK-0137.md)、[B31](../08-tasks/frontend/TASK-0142.md)、[D28](../08-tasks/integration/TASK-0152.md)、[B30](../08-tasks/runtime/TASK-0154.md)、[D35](../08-tasks/integration/TASK-0172.md) |
| [J](agents/J.md) | A、B | 17 | 1825 | [B03](../08-tasks/sync/TASK-0012.md)、[B19](../08-tasks/backend/TASK-0036.md)、[A15](../08-tasks/database/TASK-0039.md)、[A05](../08-tasks/database/TASK-0021.md)、[A07](../08-tasks/database/TASK-0031.md)、[A22](../08-tasks/backend/TASK-0074.md)、[A20](../08-tasks/backend/TASK-0093.md)、[A23](../08-tasks/backend/TASK-0082.md)、[A12](../08-tasks/database/TASK-0070.md)、[B14](../08-tasks/recovery/TASK-0107.md)、[A29](../08-tasks/recovery/TASK-0126.md)、[A26](../08-tasks/backend/TASK-0106.md)、[A27](../08-tasks/integration/TASK-0116.md)、[B22](../08-tasks/runtime/TASK-0094.md)、[B32](../08-tasks/sync/TASK-0158.md)、[B26](../08-tasks/runtime/TASK-0132.md)、[B33](../08-tasks/integration/TASK-0171.md) |

## 同批可并行的卡

空位表示当批无可分配的新卡。审核由每位作者另派空白上下文。真实进度按每张卡的依赖解锁，无需整批等待。

| 批次 | A | B | C | D | E | F | G | H | I | J |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | [A01](../08-tasks/backend/TASK-0001.md) | [B01](../08-tasks/sync/TASK-0002.md) | [C01](../08-tasks/backend/TASK-0003.md) | [D01](../08-tasks/backend/TASK-0004.md) | [E01](../08-tasks/sync/TASK-0005.md) | · | · | · | · | · |
| 2 | [A02](../08-tasks/database/TASK-0008.md) | [B04](../08-tasks/sync/TASK-0017.md) | [C03](../08-tasks/runtime/TASK-0007.md) | [D13](../08-tasks/backend/TASK-0009.md) | [E02](../08-tasks/backend/TASK-0010.md) | [C05](../08-tasks/recovery/TASK-0018.md) | [C08](../08-tasks/runtime/TASK-0013.md) | [D06](../08-tasks/backend/TASK-0014.md) | [B02](../08-tasks/sync/TASK-0006.md) | [B03](../08-tasks/sync/TASK-0012.md) |
| 3 | · | · | [C07](../08-tasks/backend/TASK-0037.md) | [D02](../08-tasks/runtime/TASK-0019.md) | [E03](../08-tasks/backend/TASK-0015.md) | [C02](../08-tasks/runtime/TASK-0023.md) | [A03](../08-tasks/database/TASK-0011.md) | [D23](../08-tasks/backend/TASK-0029.md) | [B06](../08-tasks/recovery/TASK-0022.md) | [B19](../08-tasks/backend/TASK-0036.md) |
| 4 | [A04](../08-tasks/database/TASK-0016.md) | [B07](../08-tasks/recovery/TASK-0027.md) | [C06](../08-tasks/backend/TASK-0033.md) | [D03](../08-tasks/runtime/TASK-0024.md) | [E25](../08-tasks/sync/TASK-0041.md) | [C04](../08-tasks/runtime/TASK-0028.md) | [A17](../08-tasks/database/TASK-0055.md) | [E04](../08-tasks/backend/TASK-0020.md) | [B21](../08-tasks/backend/TASK-0040.md) | [A15](../08-tasks/database/TASK-0039.md) |
| 5 | [A16](../08-tasks/database/TASK-0050.md) | [B29](../08-tasks/integration/TASK-0066.md) | · | [D05](../08-tasks/runtime/TASK-0044.md) | [E30](../08-tasks/frontend/TASK-0069.md) | [E32](../08-tasks/backend/TASK-0064.md) | · | [E05](../08-tasks/backend/TASK-0025.md) | [B08](../08-tasks/recovery/TASK-0032.md) | [A05](../08-tasks/database/TASK-0021.md) |
| 6 | · | [B05](../08-tasks/database/TASK-0043.md) | · | · | · | [E07](../08-tasks/sync/TASK-0030.md) | [A06](../08-tasks/database/TASK-0026.md) | [E06](../08-tasks/backend/TASK-0034.md) | · | · |
| 7 | [A18](../08-tasks/database/TASK-0065.md) | · | · | · | [E08](../08-tasks/sync/TASK-0045.md) | [E14](../08-tasks/sync/TASK-0038.md) | · | · | [B13](../08-tasks/recovery/TASK-0061.md) | [A07](../08-tasks/database/TASK-0031.md) |
| 8 | [A19](../08-tasks/backend/TASK-0087.md) | · | · | · | [E10](../08-tasks/backend/TASK-0073.md) | · | [A08](../08-tasks/database/TASK-0035.md) | [E09](../08-tasks/sync/TASK-0049.md) | · | [A22](../08-tasks/backend/TASK-0074.md) |
| 9 | [A21](../08-tasks/backend/TASK-0097.md) | [B09](../08-tasks/database/TASK-0047.md) | · | · | · | [E15](../08-tasks/sync/TASK-0054.md) | [A09](../08-tasks/database/TASK-0042.md) | [E16](../08-tasks/sync/TASK-0059.md) | · | [A20](../08-tasks/backend/TASK-0093.md) |
| 10 | · | · | [C10](../08-tasks/recovery/TASK-0048.md) | · | [E11](../08-tasks/backend/TASK-0105.md) | [E28](../08-tasks/sync/TASK-0077.md) | [A10](../08-tasks/database/TASK-0046.md) | [E29](../08-tasks/sync/TASK-0081.md) | [B10](../08-tasks/database/TASK-0051.md) | · |
| 11 | [A11](../08-tasks/database/TASK-0060.md) | [B11](../08-tasks/sync/TASK-0056.md) | [C09](../08-tasks/database/TASK-0057.md) | [D14](../08-tasks/database/TASK-0053.md) | · | · | [C23](../08-tasks/database/TASK-0052.md) | · | · | [A23](../08-tasks/backend/TASK-0082.md) |
| 12 | · | · | [C11](../08-tasks/recovery/TASK-0062.md) | [D15](../08-tasks/backend/TASK-0058.md) | · | · | · | [D07](../08-tasks/database/TASK-0080.md) | [D17](../08-tasks/runtime/TASK-0063.md) | [A12](../08-tasks/database/TASK-0070.md) |
| 13 | [A13](../08-tasks/database/TASK-0078.md) | · | [C13](../08-tasks/recovery/TASK-0067.md) | [D16](../08-tasks/database/TASK-0068.md) | · | [C12](../08-tasks/runtime/TASK-0103.md) | · | [D08](../08-tasks/database/TASK-0089.md) | [D18](../08-tasks/runtime/TASK-0072.md) | · |
| 14 | [A14](../08-tasks/integration/TASK-0111.md) | [B15](../08-tasks/sync/TASK-0112.md) | [C14](../08-tasks/recovery/TASK-0071.md) | [D19](../08-tasks/runtime/TASK-0076.md) | [E19](../08-tasks/sync/TASK-0086.md) | [C15](../08-tasks/recovery/TASK-0075.md) | [A24](../08-tasks/backend/TASK-0090.md) | [D09](../08-tasks/database/TASK-0096.md) | [B20](../08-tasks/database/TASK-0083.md) | [B14](../08-tasks/recovery/TASK-0107.md) |
| 15 | [A25](../08-tasks/backend/TASK-0101.md) | [B16](../08-tasks/sync/TASK-0146.md) | [C16](../08-tasks/runtime/TASK-0079.md) | [D20](../08-tasks/runtime/TASK-0085.md) | · | [C24](../08-tasks/runtime/TASK-0095.md) | [C17](../08-tasks/recovery/TASK-0084.md) | [D24](../08-tasks/backend/TASK-0129.md) | [D10](../08-tasks/database/TASK-0104.md) | [A29](../08-tasks/recovery/TASK-0126.md) |
| 16 | [A30](../08-tasks/backend/TASK-0131.md) | [B17](../08-tasks/sync/TASK-0150.md) | [C29](../08-tasks/recovery/TASK-0118.md) | [D21](../08-tasks/recovery/TASK-0092.md) | [E12](../08-tasks/backend/TASK-0110.md) | [C25](../08-tasks/database/TASK-0099.md) | [C18](../08-tasks/runtime/TASK-0088.md) | [D25](../08-tasks/database/TASK-0119.md) | [B18](../08-tasks/recovery/TASK-0117.md) | [A26](../08-tasks/backend/TASK-0106.md) |
| 17 | [A28](../08-tasks/backend/TASK-0141.md) | · | [C19](../08-tasks/database/TASK-0091.md) | [D22](../08-tasks/recovery/TASK-0100.md) | [E13](../08-tasks/backend/TASK-0115.md) | [C30](../08-tasks/recovery/TASK-0133.md) | [C26](../08-tasks/database/TASK-0108.md) | [D11](../08-tasks/runtime/TASK-0114.md) | [D04](../08-tasks/runtime/TASK-0109.md) | [A27](../08-tasks/integration/TASK-0116.md) |
| 18 | [A32](../08-tasks/backend/TASK-0121.md) | [B12](../08-tasks/sync/TASK-0166.md) | [C20](../08-tasks/recovery/TASK-0123.md) | [D12](../08-tasks/runtime/TASK-0124.md) | [E21](../08-tasks/frontend/TASK-0120.md) | [E22](../08-tasks/frontend/TASK-0125.md) | [C27](../08-tasks/recovery/TASK-0113.md) | [E20](../08-tasks/backend/TASK-0130.md) | [D26](../08-tasks/recovery/TASK-0134.md) | [B22](../08-tasks/runtime/TASK-0094.md) |
| 19 | · | [B23](../08-tasks/runtime/TASK-0098.md) | [C21](../08-tasks/runtime/TASK-0143.md) | [D27](../08-tasks/integration/TASK-0139.md) | [E26](../08-tasks/frontend/TASK-0135.md) | [C32](../08-tasks/runtime/TASK-0138.md) | [C28](../08-tasks/recovery/TASK-0128.md) | [E27](../08-tasks/frontend/TASK-0140.md) | [B27](../08-tasks/sync/TASK-0137.md) | [B32](../08-tasks/sync/TASK-0158.md) |
| 20 | [A31](../08-tasks/frontend/TASK-0136.md) | [B24](../08-tasks/sync/TASK-0102.md) | [C31](../08-tasks/frontend/TASK-0147.md) | [D32](../08-tasks/runtime/TASK-0144.md) | [E17](../08-tasks/backend/TASK-0145.md) | · | [C22](../08-tasks/recovery/TASK-0151.md) | · | [B31](../08-tasks/frontend/TASK-0142.md) | [B26](../08-tasks/runtime/TASK-0132.md) |
| 21 | [A33](../08-tasks/integration/TASK-0170.md) | [B25](../08-tasks/recovery/TASK-0122.md) | [C33](../08-tasks/integration/TASK-0155.md) | [D29](../08-tasks/runtime/TASK-0148.md) | [E23](../08-tasks/frontend/TASK-0153.md) | [E24](../08-tasks/frontend/TASK-0157.md) | · | [D30](../08-tasks/recovery/TASK-0160.md) | [D28](../08-tasks/integration/TASK-0152.md) | [B33](../08-tasks/integration/TASK-0171.md) |
| 22 | · | [B28](../08-tasks/database/TASK-0127.md) | · | [D33](../08-tasks/integration/TASK-0164.md) | [E33](../08-tasks/integration/TASK-0165.md) | [E34](../08-tasks/integration/TASK-0169.md) | · | · | [B30](../08-tasks/runtime/TASK-0154.md) | · |
| 23 | · | · | · | · | [E18](../08-tasks/backend/TASK-0149.md) | · | [C35](../08-tasks/integration/TASK-0159.md) | [D34](../08-tasks/integration/TASK-0168.md) | · | · |
| 24 | · | · | · | [D31](../08-tasks/frontend/TASK-0156.md) | [E31](../08-tasks/frontend/TASK-0161.md) | · | · | · | · | · |
| 25 | [A34](../08-tasks/integration/TASK-0162.md) | [B34](../08-tasks/integration/TASK-0163.md) | · | · | · | · | · | · | · | · |
| 26 | · | [B35](../08-tasks/integration/TASK-0174.md) | [C34](../08-tasks/integration/TASK-0167.md) | · | · | · | · | · | [D35](../08-tasks/integration/TASK-0172.md) | · |
| 27 | · | · | · | · | · | · | [A35](../08-tasks/integration/TASK-0173.md) | · | · | · |
| 28 | · | · | · | · | · | [E35](../08-tasks/integration/TASK-0175.md) | · | · | · | · |

## 按人查任务书

### A

- 第 1 批 · [TASK-0001 A01 识别同一次创建意图](../08-tasks/backend/TASK-0001.md) · 85 分钟 · 前置 无
- 第 2 批 · [TASK-0008 A02 保存私有目标和创建键](../08-tasks/database/TASK-0008.md) · 115 分钟 · 前置 A01
- 第 4 批 · [TASK-0016 A04 追加不可覆盖的命令收据](../08-tasks/database/TASK-0016.md) · 115 分钟 · 前置 A03
- 第 5 批 · [TASK-0050 A16 让命令重放返回原版本](../08-tasks/database/TASK-0050.md) · 110 分钟 · 前置 A04、A15
- 第 7 批 · [TASK-0065 A18 同事务创建只读委托](../08-tasks/database/TASK-0065.md) · 115 分钟 · 前置 A01、A16、A17、B05、E02、A15
- 第 8 批 · [TASK-0087 A19 先重验再返回快照](../08-tasks/backend/TASK-0087.md) · 100 分钟 · 前置 A15、A18
- 第 9 批 · [TASK-0097 A21 回读授权范围内的历史](../08-tasks/backend/TASK-0097.md) · 100 分钟 · 前置 A16、A19
- 第 11 批 · [TASK-0060 A11 保存预算窗口](../08-tasks/database/TASK-0060.md) · 110 分钟 · 前置 A10
- 第 13 批 · [TASK-0078 A13 固定交付目的地](../08-tasks/database/TASK-0078.md) · 115 分钟 · 前置 A12
- 第 14 批 · [TASK-0111 A14 复查整套访问策略](../08-tasks/integration/TASK-0111.md) · 100 分钟 · 前置 A13
- 第 15 批 · [TASK-0101 A25 修改范围时提升代数](../08-tasks/backend/TASK-0101.md) · 110 分钟 · 前置 A24、B05
- 第 16 批 · [TASK-0131 A30 对齐交付与审计链](../08-tasks/backend/TASK-0131.md) · 110 分钟 · 前置 A21、A13、A12
- 第 17 批 · [TASK-0141 A28 删除正文时保留核对凭据](../08-tasks/backend/TASK-0141.md) · 110 分钟 · 前置 A14、A24
- 第 18 批 · [TASK-0121 A32 把已确认草稿变为可执行目标](../08-tasks/backend/TASK-0121.md) · 115 分钟 · 前置 A27、C12、B13、E13、E32
- 第 20 批 · [TASK-0136 A31 Web 与桌面确认创建范围](../08-tasks/frontend/TASK-0136.md) · 110 分钟 · 前置 E26、E30
- 第 21 批 · [TASK-0170 A33 两端同键创建后回读](../08-tasks/integration/TASK-0170.md) · 115 分钟 · 前置 A31、B31、B12、B32、C32、E32、B16
- 第 25 批 · [TASK-0162 A34 切账号和清除旧材料](../08-tasks/integration/TASK-0162.md) · 115 分钟 · 前置 A28、D27、D31、E31、E28、E29、E09

### B

- 第 1 批 · [TASK-0002 B01 给来源事件分配可重放的键](../08-tasks/sync/TASK-0002.md) · 85 分钟 · 前置 无
- 第 2 批 · [TASK-0017 B04 建立最小入站信封](../08-tasks/sync/TASK-0017.md) · 100 分钟 · 前置 B01
- 第 4 批 · [TASK-0027 B07 注册可识别的恢复作业](../08-tasks/recovery/TASK-0027.md) · 110 分钟 · 前置 B06
- 第 5 批 · [TASK-0066 B29 按独立标签评估提醒](../08-tasks/integration/TASK-0066.md) · 100 分钟 · 前置 B21
- 第 6 批 · [TASK-0043 B05 持久化绑定和换绑](../08-tasks/database/TASK-0043.md) · 110 分钟 · 前置 A05、A15、E02
- 第 9 批 · [TASK-0047 B09 保存首次收件与冲突处置](../08-tasks/database/TASK-0047.md) · 110 分钟 · 前置 B02、B04、A08、A15
- 第 11 批 · [TASK-0056 B11 共享来源只确认完整页](../08-tasks/sync/TASK-0056.md) · 115 分钟 · 前置 B10、B08
- 第 14 批 · [TASK-0112 B15 消除周期的双触发](../08-tasks/sync/TASK-0112.md) · 115 分钟 · 前置 B10、B08、C12
- 第 15 批 · [TASK-0146 B16 拦下无变化检查](../08-tasks/sync/TASK-0146.md) · 110 分钟 · 前置 B15
- 第 16 批 · [TASK-0150 B17 暂停与重绑后安全补读](../08-tasks/sync/TASK-0150.md) · 110 分钟 · 前置 B11、A25
- 第 18 批 · [TASK-0166 B12 接入已鉴权的 Webhook](../08-tasks/sync/TASK-0166.md) · 115 分钟 · 前置 B11、C12、A27、B18
- 第 19 批 · [TASK-0098 B23 把发送权交给已有消息队列](../08-tasks/runtime/TASK-0098.md) · 110 分钟 · 前置 B22
- 第 20 批 · [TASK-0102 B24 合并受理与送达回执](../08-tasks/sync/TASK-0102.md) · 110 分钟 · 前置 B23
- 第 21 批 · [TASK-0122 B25 丢回执后只按能力恢复](../08-tasks/recovery/TASK-0122.md) · 115 分钟 · 前置 B24、D22
- 第 22 批 · [TASK-0127 B28 保留人工核对结果](../08-tasks/database/TASK-0127.md) · 100 分钟 · 前置 B25
- 第 25 批 · [TASK-0163 B34 断连后的唯一有效外发](../08-tasks/integration/TASK-0163.md) · 115 分钟 · 前置 B30、D29、A30、D31、E31
- 第 26 批 · [TASK-0174 B35 按标注样本验收通知](../08-tasks/integration/TASK-0174.md) · 100 分钟 · 前置 B29、B34

### C

- 第 1 批 · [TASK-0003 C01 把委托触发与普通对话分开](../08-tasks/backend/TASK-0003.md) · 100 分钟 · 前置 无
- 第 2 批 · [TASK-0007 C03 后台不占用聊天](../08-tasks/runtime/TASK-0007.md) · 110 分钟 · 前置 C01
- 第 3 批 · [TASK-0037 C07 默认禁止生产触发](../08-tasks/backend/TASK-0037.md) · 85 分钟 · 前置 C01
- 第 4 批 · [TASK-0033 C06 从公共活动列表移除私有运行](../08-tasks/backend/TASK-0033.md) · 100 分钟 · 前置 C01、C02
- 第 10 批 · [TASK-0048 C10 只追加有凭据的检查点](../08-tasks/recovery/TASK-0048.md) · 100 分钟 · 前置 A09
- 第 11 批 · [TASK-0057 C09 原子开一个协调批次](../08-tasks/database/TASK-0057.md) · 115 分钟 · 前置 A07、A08、C03、C08、B10
- 第 12 批 · [TASK-0062 C11 把开批与接管备份绑在一起](../08-tasks/recovery/TASK-0062.md) · 110 分钟 · 前置 C09、B08
- 第 13 批 · [TASK-0067 C13 认领时校验目标和批次](../08-tasks/recovery/TASK-0067.md) · 115 分钟 · 前置 C11、C05、A15
- 第 14 批 · [TASK-0071 C14 接管后中断旧尝试](../08-tasks/recovery/TASK-0071.md) · 110 分钟 · 前置 C13
- 第 15 批 · [TASK-0079 C16 恢复时按引用装配最小上下文](../08-tasks/runtime/TASK-0079.md) · 110 分钟 · 前置 C10、C14
- 第 16 批 · [TASK-0118 C29 区分可重试故障和等待](../08-tasks/recovery/TASK-0118.md) · 100 分钟 · 前置 C17
- 第 17 批 · [TASK-0091 C19 收尾原子写入结果和进度](../08-tasks/database/TASK-0091.md) · 115 分钟 · 前置 C18、C10
- 第 18 批 · [TASK-0123 C20 收尾检查迟到输入](../08-tasks/recovery/TASK-0123.md) · 115 分钟 · 前置 C19、C12
- 第 19 批 · [TASK-0143 C21 让私有结果和交付意图一起生效](../08-tasks/runtime/TASK-0143.md) · 110 分钟 · 前置 C20、B20
- 第 20 批 · [TASK-0147 C31 按投影生成可核对的结果详情](../08-tasks/frontend/TASK-0147.md) · 100 分钟 · 前置 E05、D25、E04
- 第 21 批 · [TASK-0155 C33 在检查点之后中断再竞争](../08-tasks/integration/TASK-0155.md) · 115 分钟 · 前置 C30、C32、C22、D32
- 第 26 批 · [TASK-0167 C34 停止后重放所有迟到项](../08-tasks/integration/TASK-0167.md) · 115 分钟 · 前置 A24、B32、D24、C33、B34

### D

- 第 1 批 · [TASK-0004 D01 计算代理能做的最小动作集合](../08-tasks/backend/TASK-0004.md) · 100 分钟 · 前置 无
- 第 2 批 · [TASK-0009 D13 冻结跨尝试业务动作键](../08-tasks/backend/TASK-0009.md) · 100 分钟 · 前置 D01
- 第 3 批 · [TASK-0019 D02 在检索前排除失效笔记](../08-tasks/runtime/TASK-0019.md) · 100 分钟 · 前置 D01
- 第 4 批 · [TASK-0024 D03 找不到依据时返回未知](../08-tasks/runtime/TASK-0024.md) · 100 分钟 · 前置 D02
- 第 5 批 · [TASK-0044 D05 限制长期写入范围](../08-tasks/runtime/TASK-0044.md) · 110 分钟 · 前置 D03、A15
- 第 11 批 · [TASK-0053 D14 写入不可偷换的工具意图](../08-tasks/database/TASK-0053.md) · 110 分钟 · 前置 D13、A10
- 第 12 批 · [TASK-0058 D15 生成可核对的批准预览](../08-tasks/backend/TASK-0058.md) · 100 分钟 · 前置 D14
- 第 13 批 · [TASK-0068 D16 锁内重新判定批准资格](../08-tasks/database/TASK-0068.md) · 115 分钟 · 前置 D15、A15、D01
- 第 14 批 · [TASK-0076 D19 在执行前最后一次核权](../08-tasks/runtime/TASK-0076.md) · 110 分钟 · 前置 D16、D18
- 第 15 批 · [TASK-0085 D20 分离动作认领和网络请求](../08-tasks/runtime/TASK-0085.md) · 115 分钟 · 前置 D19、B08
- 第 16 批 · [TASK-0092 D21 按能力选择恢复路径](../08-tasks/recovery/TASK-0092.md) · 100 分钟 · 前置 D20
- 第 17 批 · [TASK-0100 D22 接入工具核对与原始回执](../08-tasks/recovery/TASK-0100.md) · 110 分钟 · 前置 D21
- 第 18 批 · [TASK-0124 D12 区分预算等待与可恢复错误](../08-tasks/runtime/TASK-0124.md) · 100 分钟 · 前置 D11
- 第 19 批 · [TASK-0139 D27 让记忆质量退化可见](../08-tasks/integration/TASK-0139.md) · 100 分钟 · 前置 D02、D03、D04
- 第 20 批 · [TASK-0144 D32 在受限回合使用已有运行时](../08-tasks/runtime/TASK-0144.md) · 110 分钟 · 前置 D04、D05、D11、D17、C32、E32、D19
- 第 21 批 · [TASK-0148 D29 把已批准动作接回原工具](../08-tasks/runtime/TASK-0148.md) · 110 分钟 · 前置 C28、D20、D17、D32
- 第 22 批 · [TASK-0164 D33 竞争最后额度再结算](../08-tasks/integration/TASK-0164.md) · 115 分钟 · 前置 D25、D28、D32、D12
- 第 24 批 · [TASK-0156 D31 Web 和桌面找回成果并核对](../08-tasks/frontend/TASK-0156.md) · 110 分钟 · 前置 E23、E18、E20、C31

### E

- 第 1 批 · [TASK-0005 E01 离线重连只采纳较新快照](../08-tasks/sync/TASK-0005.md) · 85 分钟 · 前置 无
- 第 2 批 · [TASK-0010 E02 界定创建意图与身份边界](../08-tasks/backend/TASK-0010.md) · 100 分钟 · 前置 E01
- 第 3 批 · [TASK-0015 E03 定义控制与修订命令](../08-tasks/backend/TASK-0015.md) · 100 分钟 · 前置 E02
- 第 4 批 · [TASK-0041 E25 共享控制动作与断线重放](../08-tasks/sync/TASK-0041.md) · 100 分钟 · 前置 E03、E01
- 第 5 批 · [TASK-0069 E30 在提交前冻结用户看到的范围](../08-tasks/frontend/TASK-0069.md) · 100 分钟 · 前置 E02、E25
- 第 7 批 · [TASK-0045 E08 仅向当前授权人发布变更](../08-tasks/sync/TASK-0045.md) · 110 分钟 · 前置 E07、A15
- 第 8 批 · [TASK-0073 E10 验证创建请求的身份与拒绝](../08-tasks/backend/TASK-0073.md) · 110 分钟 · 前置 E06、A18
- 第 10 批 · [TASK-0105 E11 在查询中强制可见性](../08-tasks/backend/TASK-0105.md) · 110 分钟 · 前置 E06、A19、A20、A21
- 第 14 批 · [TASK-0086 E19 已读位置单调递增](../08-tasks/sync/TASK-0086.md) · 100 分钟 · 前置 A13、E04
- 第 16 批 · [TASK-0110 E12 路由控制命令和冲突](../08-tasks/backend/TASK-0110.md) · 100 分钟 · 前置 E03、A24、A25
- 第 17 批 · [TASK-0115 E13 让测试空间可创建和回读](../08-tasks/backend/TASK-0115.md) · 115 分钟 · 前置 E10、E11、E12、A26、C07
- 第 18 批 · [TASK-0120 E21 在现有活动入口显示委托](../08-tasks/frontend/TASK-0120.md) · 100 分钟 · 前置 E15、E05、E13
- 第 19 批 · [TASK-0135 E26 Web 和桌面可独立暂停或停止](../08-tasks/frontend/TASK-0135.md) · 100 分钟 · 前置 E21、E25
- 第 20 批 · [TASK-0145 E17 提交准确的批准和拒绝](../08-tasks/backend/TASK-0145.md) · 110 分钟 · 前置 E20、C28
- 第 21 批 · [TASK-0153 E23 Web 和桌面展示原批准范围](../08-tasks/frontend/TASK-0153.md) · 110 分钟 · 前置 E17、E26、A31
- 第 22 批 · [TASK-0165 E33 开卡不答，再在另一端续跑](../08-tasks/integration/TASK-0165.md) · 115 分钟 · 前置 E23、E24、C28、D29
- 第 23 批 · [TASK-0149 E18 把核对与重发分开](../08-tasks/backend/TASK-0149.md) · 100 分钟 · 前置 E17、B28
- 第 24 批 · [TASK-0161 E31 在手机找回私有成果](../08-tasks/frontend/TASK-0161.md) · 110 分钟 · 前置 E24、E18、E20、C31

### F

- 第 2 批 · [TASK-0018 C05 隔离常规接管扫描](../08-tasks/recovery/TASK-0018.md) · 110 分钟 · 前置 C01
- 第 3 批 · [TASK-0023 C02 隔离聊天与追加输入](../08-tasks/runtime/TASK-0023.md) · 100 分钟 · 前置 C01
- 第 4 批 · [TASK-0028 C04 普通停止不误伤目标](../08-tasks/runtime/TASK-0028.md) · 100 分钟 · 前置 C03、C02
- 第 5 批 · [TASK-0064 E32 限制付费与外部能力的开放顺序](../08-tasks/backend/TASK-0064.md) · 100 分钟 · 前置 D01、C07
- 第 6 批 · [TASK-0030 E07 限定个人信号的订阅范围](../08-tasks/sync/TASK-0030.md) · 100 分钟 · 前置 E05
- 第 7 批 · [TASK-0038 E14 合并重连和变更后的回读](../08-tasks/sync/TASK-0038.md) · 100 分钟 · 前置 E07、E01
- 第 9 批 · [TASK-0054 E15 Web 与 Electron 共用目标回读](../08-tasks/sync/TASK-0054.md) · 110 分钟 · 前置 E09、E14
- 第 10 批 · [TASK-0077 E28 桌面深链必须回读](../08-tasks/sync/TASK-0077.md) · 100 分钟 · 前置 E15
- 第 13 批 · [TASK-0103 C12 接通 T1 收件和本进程首启](../08-tasks/runtime/TASK-0103.md) · 115 分钟 · 前置 C11、B11、C07、C04、C05、C06、C02
- 第 14 批 · [TASK-0075 C15 续租时顺延对应保护](../08-tasks/recovery/TASK-0075.md) · 100 分钟 · 前置 C13、B08
- 第 15 批 · [TASK-0095 C24 写入 T4 等待及截止保护](../08-tasks/runtime/TASK-0095.md) · 115 分钟 · 前置 C23、D15、B08、C10、C14
- 第 16 批 · [TASK-0099 C25 让旧答复入口识别委托专属卡](../08-tasks/database/TASK-0099.md) · 110 分钟 · 前置 C24、A16
- 第 17 批 · [TASK-0133 C30 在关闭信号处安全让出](../08-tasks/recovery/TASK-0133.md) · 110 分钟 · 前置 C29、C18
- 第 18 批 · [TASK-0125 E22 把委托接入手机活动入口](../08-tasks/frontend/TASK-0125.md) · 100 分钟 · 前置 E16、E05、E13
- 第 19 批 · [TASK-0138 C32 通过真实运行入口完成一次只读委托](../08-tasks/runtime/TASK-0138.md) · 115 分钟 · 前置 B18、C20、A32、C30
- 第 21 批 · [TASK-0157 E24 手机原生确认原操作](../08-tasks/frontend/TASK-0157.md) · 110 分钟 · 前置 E17、E27、B31
- 第 22 批 · [TASK-0169 E34 关闭客户端后的空闲与活性](../08-tasks/integration/TASK-0169.md) · 115 分钟 · 前置 B16、D28、C32、A32、B32
- 第 28 批 · [TASK-0175 E35 验证关停与按能力回退](../08-tasks/integration/TASK-0175.md) · 115 分钟 · 前置 A33、A35、B33、B35、C35、D35、E34、C34、E33、D34

### G

- 第 2 批 · [TASK-0013 C08 选取有界的当前批次](../08-tasks/runtime/TASK-0013.md) · 100 分钟 · 前置 C01
- 第 3 批 · [TASK-0011 A03 限制原成员的读取范围](../08-tasks/database/TASK-0011.md) · 110 分钟 · 前置 A02
- 第 4 批 · [TASK-0055 A17 保护目标指令内容](../08-tasks/database/TASK-0055.md) · 110 分钟 · 前置 A03
- 第 6 批 · [TASK-0026 A06 存储一次性跟进](../08-tasks/database/TASK-0026.md) · 110 分钟 · 前置 A05
- 第 8 批 · [TASK-0035 A08 隔离重放与来源版本](../08-tasks/database/TASK-0035.md) · 115 分钟 · 前置 A07
- 第 9 批 · [TASK-0042 A09 保留已完成的步骤](../08-tasks/database/TASK-0042.md) · 110 分钟 · 前置 A08
- 第 10 批 · [TASK-0046 A10 冻结动作和审批关系](../08-tasks/database/TASK-0046.md) · 115 分钟 · 前置 A09
- 第 11 批 · [TASK-0052 C23 在真实消息生成后提供事务钩子](../08-tasks/database/TASK-0052.md) · 100 分钟 · 前置 A10、C01
- 第 14 批 · [TASK-0090 A24 停止委托且保留结算](../08-tasks/backend/TASK-0090.md) · 115 分钟 · 前置 A23、A13
- 第 15 批 · [TASK-0084 C17 到期备份先复核再认领](../08-tasks/recovery/TASK-0084.md) · 110 分钟 · 前置 C14、C15、C10
- 第 16 批 · [TASK-0088 C18 装配确定性只读执行](../08-tasks/runtime/TASK-0088.md) · 110 分钟 · 前置 C16、C17
- 第 17 批 · [TASK-0108 C26 把决策和续跑放入 T5](../08-tasks/database/TASK-0108.md) · 115 分钟 · 前置 C25、D16
- 第 18 批 · [TASK-0113 C27 让截止与批准互斥](../08-tasks/recovery/TASK-0113.md) · 115 分钟 · 前置 C26
- 第 19 批 · [TASK-0128 C28 答复提交后立即恢复原 Run](../08-tasks/recovery/TASK-0128.md) · 110 分钟 · 前置 C27、C14、E08
- 第 20 批 · [TASK-0151 C22 仅修复缺失的接管责任](../08-tasks/recovery/TASK-0151.md) · 110 分钟 · 前置 C17、A29
- 第 23 批 · [TASK-0159 C35 验证按真实时间接管](../08-tasks/integration/TASK-0159.md) · 115 分钟 · 前置 C33、B18、B30、C32
- 第 27 批 · [TASK-0173 A35 回档后先阻止重发](../08-tasks/integration/TASK-0173.md) · 115 分钟 · 前置 A34、C34、A27

### H

- 第 2 批 · [TASK-0014 D06 计算可证明的单次费用上界](../08-tasks/backend/TASK-0014.md) · 100 分钟 · 前置 D01
- 第 3 批 · [TASK-0029 D23 电脑离线时等待指定设备](../08-tasks/backend/TASK-0029.md) · 100 分钟 · 前置 D01
- 第 4 批 · [TASK-0020 E04 区分答复、核对与已读](../08-tasks/backend/TASK-0020.md) · 100 分钟 · 前置 E03
- 第 5 批 · [TASK-0025 E05 设计安全的可见投影](../08-tasks/backend/TASK-0025.md) · 110 分钟 · 前置 E04
- 第 6 批 · [TASK-0034 E06 定义九个独立的 RPC 操作](../08-tasks/backend/TASK-0034.md) · 100 分钟 · 前置 E05
- 第 8 批 · [TASK-0049 E09 把目标接到现有订阅](../08-tasks/sync/TASK-0049.md) · 110 分钟 · 前置 E08
- 第 9 批 · [TASK-0059 E16 Expo 回前台补读](../08-tasks/sync/TASK-0059.md) · 110 分钟 · 前置 E09、E14
- 第 10 批 · [TASK-0081 E29 手机通知只负责定位](../08-tasks/sync/TASK-0081.md) · 100 分钟 · 前置 E16
- 第 12 批 · [TASK-0080 D07 互斥建立预算窗口](../08-tasks/database/TASK-0080.md) · 110 分钟 · 前置 D06、A11
- 第 13 批 · [TASK-0089 D08 先占用再调用](../08-tasks/database/TASK-0089.md) · 115 分钟 · 前置 D07、A12
- 第 14 批 · [TASK-0096 D09 把未知费用留在原窗口](../08-tasks/database/TASK-0096.md) · 110 分钟 · 前置 D08
- 第 15 批 · [TASK-0129 D24 限制设备回执能改变的事实](../08-tasks/backend/TASK-0129.md) · 110 分钟 · 前置 D23、D19
- 第 16 批 · [TASK-0119 D25 按目标汇总费用真值](../08-tasks/database/TASK-0119.md) · 100 分钟 · 前置 D10
- 第 17 批 · [TASK-0114 D11 把预算判定接到模型前](../08-tasks/runtime/TASK-0114.md) · 110 分钟 · 前置 D08、D10、C18
- 第 18 批 · [TASK-0130 E20 挂载已读命令](../08-tasks/backend/TASK-0130.md) · 100 分钟 · 前置 E19、E13
- 第 19 批 · [TASK-0140 E27 手机可独立暂停或停止](../08-tasks/frontend/TASK-0140.md) · 100 分钟 · 前置 E22、E25
- 第 21 批 · [TASK-0160 D30 识别保护丢失并通知运维](../08-tasks/recovery/TASK-0160.md) · 110 分钟 · 前置 D26、A29、C22
- 第 23 批 · [TASK-0168 D34 用真实入口重放审批变权](../08-tasks/integration/TASK-0168.md) · 115 分钟 · 前置 D29、D24、E33、E32

### I

- 第 2 批 · [TASK-0006 B02 区分追加、快照和增量缺口](../08-tasks/sync/TASK-0006.md) · 100 分钟 · 前置 B01
- 第 3 批 · [TASK-0022 B06 统一恢复作业标识](../08-tasks/recovery/TASK-0022.md) · 100 分钟 · 前置 B03
- 第 4 批 · [TASK-0040 B21 给通知选择静默、延后或待发](../08-tasks/backend/TASK-0040.md) · 100 分钟 · 前置 B19
- 第 5 批 · [TASK-0032 B08 在业务事务中保护下一步](../08-tasks/recovery/TASK-0032.md) · 110 分钟 · 前置 B07
- 第 7 批 · [TASK-0061 B13 创建并替换一次性闹钟](../08-tasks/recovery/TASK-0061.md) · 110 分钟 · 前置 B08、A06、B03
- 第 10 批 · [TASK-0051 B10 补齐缺口再推进游标](../08-tasks/database/TASK-0051.md) · 110 分钟 · 前置 B09、B05、A15
- 第 12 批 · [TASK-0063 D17 在普通工具入口拦住旁路](../08-tasks/runtime/TASK-0063.md) · 110 分钟 · 前置 D14、D01
- 第 13 批 · [TASK-0072 D18 合并重复效果的不同状态](../08-tasks/runtime/TASK-0072.md) · 100 分钟 · 前置 D17
- 第 14 批 · [TASK-0083 B20 随收尾保存发件意图](../08-tasks/database/TASK-0083.md) · 110 分钟 · 前置 B19、A13
- 第 15 批 · [TASK-0104 D10 修复迟到用量的重复登记风险](../08-tasks/database/TASK-0104.md) · 115 分钟 · 前置 D09
- 第 16 批 · [TASK-0117 B18 让两个运行入口都接管](../08-tasks/recovery/TASK-0117.md) · 110 分钟 · 前置 B07、B14、C17、B15
- 第 17 批 · [TASK-0109 D04 把授权笔记接入上下文](../08-tasks/runtime/TASK-0109.md) · 110 分钟 · 前置 D03、C16、C18
- 第 18 批 · [TASK-0134 D26 记录接管与拒绝原因](../08-tasks/recovery/TASK-0134.md) · 100 分钟 · 前置 C13
- 第 19 批 · [TASK-0137 B27 已读后撤下旧通知](../08-tasks/sync/TASK-0137.md) · 110 分钟 · 前置 B21、E20
- 第 20 批 · [TASK-0142 B31 手机确认创建范围](../08-tasks/frontend/TASK-0142.md) · 110 分钟 · 前置 E27、E30
- 第 21 批 · [TASK-0152 D28 对空闲成本做端到端计数](../08-tasks/integration/TASK-0152.md) · 115 分钟 · 前置 D12、B16、D32
- 第 22 批 · [TASK-0154 B30 接通提交后的唯一发送者](../08-tasks/runtime/TASK-0154.md) · 110 分钟 · 前置 B25、B26、B27、C21、B18、E32
- 第 26 批 · [TASK-0172 D35 让审计找出断链](../08-tasks/integration/TASK-0172.md) · 100 分钟 · 前置 D30、D33、D34、A30、B34

### J

- 第 2 批 · [TASK-0012 B03 确定一次跟进的实际时刻](../08-tasks/sync/TASK-0012.md) · 100 分钟 · 前置 B01
- 第 3 批 · [TASK-0036 B19 按接收人冻结交付键](../08-tasks/backend/TASK-0036.md) · 100 分钟 · 前置 B01
- 第 4 批 · [TASK-0039 A15 锁内校验操作者](../08-tasks/database/TASK-0039.md) · 100 分钟 · 前置 A03
- 第 5 批 · [TASK-0021 A05 绑定唯一的来源实例](../08-tasks/database/TASK-0021.md) · 110 分钟 · 前置 A04、A03
- 第 7 批 · [TASK-0031 A07 限制每个目标的活跃批次](../08-tasks/database/TASK-0031.md) · 115 分钟 · 前置 A06
- 第 8 批 · [TASK-0074 A22 暂停时作废旧执行权](../08-tasks/backend/TASK-0074.md) · 110 分钟 · 前置 A16、A18
- 第 9 批 · [TASK-0093 A20 稳定分页列出委托](../08-tasks/backend/TASK-0093.md) · 110 分钟 · 前置 A19
- 第 11 批 · [TASK-0082 A23 恢复前检查不确定效果](../08-tasks/backend/TASK-0082.md) · 100 分钟 · 前置 A22、A10
- 第 12 批 · [TASK-0070 A12 约束一次调用的预留](../08-tasks/database/TASK-0070.md) · 110 分钟 · 前置 A11
- 第 14 批 · [TASK-0107 B14 把到期时钟转成唯一事件](../08-tasks/recovery/TASK-0107.md) · 115 分钟 · 前置 B13、B09、C12
- 第 15 批 · [TASK-0126 A29 找出无人接手的记录](../08-tasks/recovery/TASK-0126.md) · 100 分钟 · 前置 A14
- 第 16 批 · [TASK-0106 A26 向 API 提供受限数据库入口](../08-tasks/backend/TASK-0106.md) · 100 分钟 · 前置 A19、A21、A25、A20、E05、B10、C09
- 第 17 批 · [TASK-0116 A27 验证滚动升级可读](../08-tasks/integration/TASK-0116.md) · 115 分钟 · 前置 A14、A26
- 第 18 批 · [TASK-0094 B22 领取前重验收件人](../08-tasks/runtime/TASK-0094.md) · 115 分钟 · 前置 B20、B21、D19、C19
- 第 19 批 · [TASK-0158 B32 把控制命令接到闹钟](../08-tasks/sync/TASK-0158.md) · 110 分钟 · 前置 B14、B17、E12、A32、B18
- 第 20 批 · [TASK-0132 B26 封住完工镜像旁路](../08-tasks/runtime/TASK-0132.md) · 100 分钟 · 前置 B23
- 第 21 批 · [TASK-0171 B33 重放实际来源并制造版本缺口](../08-tasks/integration/TASK-0171.md) · 115 分钟 · 前置 B12、B15、B16、B17、C32
