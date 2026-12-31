"""Behavior of ``details.enrich`` on synthetic sheets; real sheets guard template drift."""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import details
from sources import sha

REPO = Path(__file__).resolve().parents[2]
BILL = "docs/billing-cny/08-tasks/backend"
AGENT = "docs/super-agent/09-tasks/D02"
DISPATCH = "执行编号,任务书,修订类别,范围修订,只读核对,验证方式,决策,联合验收\n"

TEMPLATE = """# TASK-9001 · 合成模板卡

## 基本信息

- 所属模块　共享契约 · `A99`
- 前置任务　无，可独立领取
- 关联接口契约　[接口](../../09-api-contracts.md)
- 能力与验收　[D03](../../14-product-decisions.md) · [J02](../acceptance.md#j02)

## 1. 任务目标

把整数分换算成微元。

## 2. 背景

**已有实现**　旧路径按美元入账。

**目标设计**　每分恰好是 10000 微元。

**风险**　浮点乘积会丢精度。

## 3. 开始前需要阅读

- 先看 `packages/core/src/billing/money.ts`。
- 对照[仓库约束](../../../../AGENTS.md)。

## 4. 修改范围

| 文件路径 | 操作 | 修改内容 |
| --- | --- | --- |
| `packages/core/src/billing/money.ts` | 新增 | 换算入口。 |

只改表内函数。禁止顺带修改公共出口。

## 5. 实现步骤

1. 先写拒绝上界加一分的断言。
2. 再实现换算。

## 6. 数据结构

```json
{ "amountFen": "10000", "invalid": ["-1"] }
```

## 7. 接口契约

- 调用或测试边界　`fenToMicros(amountFen: string) → bigint`
- 成功与回读　1 分得 10000 微元。
- 错误与拒绝　负数、小数分均拒绝。

## 8. UI 要求

本卡不新增页面。

## 9. 边界情况

- 本卡限制　负数、小数分均拒绝。
- 复核场景　把旧库升级后重放。

## 10. 测试方法

- 测试文件　`packages/core/src/billing/money.test.ts`
- 输入和预期　10000 分得到 100000000 微元。
- 反例和预期　负数、小数分均拒绝。
- 手动复核与故障对照　仅把上界比较放宽一分，拒绝断言必须失败。

```sh
test -f docs/TASK-9001.md
pnpm exec vitest run packages/core/src/billing/money.test.ts
```

## 11. 验收标准

- [ ] 10000 分得到 100000000 微元。
- [ ] 负数、小数分均拒绝。
- [ ] 独立复核者在同一版本复验。

**联合验收关联**　[J02](../acceptance.md#j02)。本卡只负责表内行为。

## 12. 时间预算

| 工作内容 | 分钟 |
| --- | --- |
| 合计 | 105 |

## 13. 交接说明

按 `A99` 提交正例、反例、故障对照。
"""

SUPER = """# TASK-8001 — 合成候选卡

> [统一编排候选](../../08-planning/handoff.md)。仅凭领取回执开工，范围与前置以获批原生卡为准。

## 基本信息

- 编号 `id`　TASK-8001
- 审核方式　独立只读审核，禁止自行通过。
- 前置任务　[TASK-8000](../D02/TASK-8000.md)

## 分两次送验

第一段另计 35 分钟。验证加载与回退。只改下列文件。

- `packages/ui-web/package.json`
- `packages/ui-web/theme-load.test.tsx`

1. 固定已实测的版本，更新清单。

第一段单独运行。

```sh
pnpm exec vitest run packages/ui-web/theme-load.test.tsx
```

第二段使用已归集提交，按下文步骤接线，只改下列文件。

- `packages/ui-web/surface.tsx`

## 任务目标 `objective`

在可选表面挂载主题。

## 背景

用户只向一个主助手交代工作。

接入位置 `integration_point`　Main Assistant / AssistantSurface

## 开始前阅读 `read_first`

- [docs/super-agent/03-architecture/planning.md](../../03-architecture/planning.md)

## 允许修改的文件 `allowed_files`

- `packages/ui-web/package.json`
- `packages/ui-web/surface.tsx`

## 禁止修改的范围 `forbidden_changes`

- 禁止改白名单之外的文件。

## 输入契约 `input_example`

```text
AssistantSurface(props:SurfaceProps) → ReactNode
```

## 输出契约 `expected_result`

```text
ReactNode
```

## 实施步骤 `implementation_steps`

1. 复用第一段的私有加载函数。

## 异常情况

加载失败回到现有表面

## 测试要求

覆盖验收项。正例使用本卡样本，反例只改变与异常条件有关的字段。

## 本地验证命令 `verification`

```sh
node docs/super-agent/08-planning/card.mjs TASK-8001
```

## 预期验证结果

失败样本必须在指定条件抛错。

## 验收标准 `acceptance_criteria`

- [ ] 旧入口仍可访问
- [ ] 加载失败回到现有表面
- [ ] 越界写入被拒绝

## 交付物 `deliverables`

- 实现 packages/ui-web/surface.tsx

## 阻塞处理

时间不足时交给技术负责人。禁止扩大写入范围。
"""

SPLIT = {
    "TASK-8001": {
        "title": "验证加载与回退",
        "allowed_files": [
            "packages/ui-web/package.json",
            "packages/ui-web/theme-load.test.tsx",
        ],
        "input_contract": "loadTheme(enabled: boolean) → Theme | null",
        "output_contract": "Theme | null",
        "input_example": {"enabled": False},
        "expected_result": None,
        "acceptance_criteria": ["显式启用后才加载主题", "加载失败时保留原有表面"],
        "exceptions": "加载失败时保留原有表面",
        "implementation_steps": ["把动态导入封装在私有加载函数中。"],
    }
}
PROSE = """# S-EXAMPLE · 只有一个标题的散文卡

本卡从原卡拆出，保留原有行为。

> 主控补充（登记时写入；与下文冲突处以本段为准）
> - **必做**：补一条用例，把边界钉住。

## 验收

- 运行 `pnpm exec vitest run a.test.ts`，核对成功与拒绝分支。

## 范围和行为

浮点乘积会丢精度是已知风险。

## 验证

从 `/Users/someone/state/bin/pnpm checks` 起依次执行。
"""


def card(book, id="pay/X", **more):
    return {
        "id": id,
        "title": "合成卡",
        "book": book,
        "paths": [],
        "test": "",
        "revision": "",
        **more,
    }


class Details(unittest.TestCase):
    def setUp(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        self.root = root

    def write(self, relative, text):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path.relative_to(self.root).as_posix()

    def billing(self, sheet, row, book=f"{BILL}/TASK-9001.md"):
        """A billing sheet plus the dispatch row, decision and joint section it points at."""
        relative = self.write(book, sheet)
        self.write(
            "docs/billing-cny/plan/dispatch.csv",
            DISPATCH
            + row.format(
                book="../" + Path(book).relative_to("docs/billing-cny").as_posix()
            )
            + "\n",
        )
        self.write(
            "docs/billing-cny/14-product-decisions.md",
            "# 决策\n\n| 编号 | 规则 | 约束 |\n| --- | --- | --- |\n| D03 充值 | 规则原文 | 约束原文 |\n",
        )
        self.write(
            "docs/billing-cny/plan/acceptance.md",
            "# 验收\n\n## J02\n\n**金额守恒**\n\n- 成功证据　整数微元可重放。\n",
        )
        return relative

    def one(self, record, shared=1):
        cards = {f"id/{n}": dict(record) for n in range(shared)}
        before = [set(c) for c in cards.values()]
        self.assertIsNone(details.enrich(cards, self.root))
        for found, keys in zip(cards.values(), before, strict=True):
            self.assertEqual(set(found), keys | {"detail"})
        return [c["detail"] for c in cards.values()]

    def assert_sound(self, detail):
        self.assertEqual(set(detail), set(details.FIELDS))
        for field, value in detail.items():
            self.assertIsInstance(value, str, field)
            self.assertTrue(value.strip(), field)
            self.assertNotIn("\0", value)
            self.assertNotIn("/Users/", value)
        self.assertNotEqual(detail["positive"].strip(), detail["negative"].strip())

    def test_rejects_a_source_changed_between_snapshot_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "task.md"
            source.write_text(TEMPLATE)
            item = {**card("task.md"), "digest": sha(source)}
            source.write_text(TEMPLATE + "\n已改版")
            with self.assertRaisesRegex(ValueError, "任务书已变更"):
                details.enrich({"demo": item}, root)
            source.unlink()
            with self.assertRaisesRegex(ValueError, "固定任务书不可读"):
                details.enrich({"demo": item}, root)

    def test_card_with_detail_is_left_alone(self):
        kept = card("none.md", detail={"goal": "已有人写好"})
        fresh = card(f"{BILL}/TASK-9001.md", detail=None)
        cards = {"pay/kept": kept, "pay/none": fresh}
        self.write(f"{BILL}/TASK-9001.md", TEMPLATE)
        details.enrich(cards, self.root)
        self.assertIs(cards["pay/kept"], kept)
        self.assertEqual(kept["detail"], {"goal": "已有人写好"})
        self.assert_sound(fresh["detail"])

    def test_template_sheet_keeps_examples_tests_and_acceptance(self):
        book = self.billing(
            TEMPLATE,
            "A99,{book},沿用,,docs/billing-cny/experiments/x.md,单元,D03,J02",
        )
        detail = self.one(
            card(
                book,
                paths=["packages/core/src/billing/money.ts"],
                test="pnpm exec vitest run money.test.ts",
            )
        )[0]
        self.assert_sound(detail)
        self.assertNotIn("交接前核对", "\n".join(detail.values()))
        self.assertIn("- [ ] 10000 分得到 100000000 微元。", detail["acceptance"])
        self.assertIn("- [ ] 负数、小数分均拒绝。", detail["acceptance"])
        self.assertIn("按 `A99` 提交正例、反例、故障对照。", detail["acceptance"])
        self.assertIn("- 成功证据　整数微元可重放。", detail["acceptance"])
        self.assertIn("1. 先写拒绝上界加一分的断言。", detail["steps"])
        self.assertIn(
            "pnpm exec vitest run packages/core/src/billing/money.test.ts",
            detail["acceptance"],
        )
        self.assertIn("10000 分得到 100000000 微元", detail["positive"])
        self.assertIn("1 分得 10000 微元", detail["positive"])
        self.assertNotIn("拒绝", detail["positive"])
        self.assertIn("负数、小数分均拒绝", detail["negative"])
        self.assertIn("拒绝断言必须失败", detail["negative"])
        self.assertNotIn("10000 分得到", detail["negative"])
        self.assertIn("浮点乘积会丢精度", detail["risk"])
        self.assertIn("把旧库升级后重放", detail["steps"])
        self.assertIn("先看 `packages/core/src/billing/money.ts`", detail["read"])
        self.assertIn("每分恰好是 10000 微元", detail["decisions"])
        self.assertIn('"amountFen": "10000"', detail["decisions"])
        self.assertIn("D03 充值 ｜ 规则原文 ｜ 约束原文", detail["decisions"])
        self.assertIn("禁止顺带修改公共出口", detail["limits"])
        self.assertIn("docs/billing-cny/experiments/x.md", detail["limits"])
        self.assertIn("本卡不新增页面", detail["limits"])

    def test_record_and_revision_come_first_and_win(self):
        book = self.billing(
            TEMPLATE, "A99,{book},范围、说明,只写既定入口集成测试。,,实库,D03,J02"
        )
        found = self.one(
            card(
                book,
                paths=["apps/api/src/entry.test.ts"],
                test="pnpm test:integration --spec=apps/api/src/entry.test.ts",
                revision="只写既定入口集成测试。",
                title="只接通既定入口",
            )
        )[0]
        revision = found["limits"].index(
            "【卡上 revision（派工表范围修订，修订类别：范围、说明）"
        )
        scope = found["limits"].index("- apps/api/src/entry.test.ts")
        sheet = found["limits"].index("【修改范围】")
        self.assertLess(revision, scope)
        self.assertLess(scope, sheet)
        self.assertLess(
            found["acceptance"].index("只写既定入口集成测试。"),
            found["acceptance"].index("【验收标准】"),
        )
        self.assertLess(
            found["acceptance"].index("--spec=apps/api/src/entry.test.ts"),
            found["acceptance"].index("【验收标准】"),
        )
        self.assertIn("（以记录为准，派工表验证方式：实库）", found["acceptance"])
        self.assertTrue(
            found["goal"].startswith("【当前记录标题（以记录为准）】\n只接通既定入口"),
            found["goal"],
        )
        self.assertNotIn("合成模板卡", found["goal"])

    def test_source_kind_follows_book_not_card_id(self):
        agent = self.write(f"{AGENT}/TASK-8001.md", SUPER)
        inside = self.write(f"{BILL}/TASK-9001.md", TEMPLATE)
        outside = self.write("local/sheet.md", TEMPLATE)
        cards = {
            "pay/looks-billing": card(
                agent, id="pay/looks-billing", paths=["packages/ui-web/surface.tsx"]
            ),
            "candidate/looks-agent": card(inside, id="candidate/looks-agent"),
            "pay/outside": card(outside, id="pay/outside"),
        }
        self.write(
            "docs/billing-cny/plan/dispatch.csv",
            DISPATCH
            + "A99,../08-tasks/backend/TASK-9001.md,沿用,,docs/x.md,单元,D03,J02\n",
        )
        details.enrich(cards, self.root)
        agent_sheet, billing_sheet, loose = (cards[k]["detail"] for k in cards)
        self.assertIn("加载失败回到现有表面", agent_sheet["negative"])
        self.assertIn("时间不足时交给技术负责人", agent_sheet["risk"])
        self.assertIn(
            "AssistantSurface(props:SurfaceProps) → ReactNode", agent_sheet["decisions"]
        )
        self.assertNotIn("派工表", "\n".join(agent_sheet.values()))
        self.assertIn("docs/x.md", billing_sheet["limits"])
        self.assertIn("【派工表关联决策 · ", billing_sheet["decisions"])
        self.assertIn("\nD03（决策表无此编号）", billing_sheet["decisions"])
        self.assertNotIn("派工表", loose["limits"])
        self.assertNotIn("派工表", "\n".join(loose.values()))
        for detail in (agent_sheet, billing_sheet, loose):
            self.assert_sound(detail)

    def test_split_sheet_keeps_each_stage_scope(self):
        book = self.write(f"{AGENT}/TASK-8001.md", SUPER)
        self.write(
            "docs/super-agent/08-planning/backlog.json",
            json.dumps({"splits": SPLIT}, ensure_ascii=False),
        )
        first = ["packages/ui-web/package.json", "packages/ui-web/theme-load.test.tsx"]
        cards = {
            "candidate/one": card(book, paths=first, title="验证加载与回退"),
            "candidate/two": card(
                book, paths=["packages/ui-web/surface.tsx"], title="在可选表面挂载主题"
            ),
        }
        details.enrich(cards, self.root)
        one, two = cards["candidate/one"]["detail"], cards["candidate/two"]["detail"]
        self.assert_sound(one)
        self.assert_sound(two)
        for detail, own, other in (
            (one, "第一段", "第二段"),
            (two, "第二段", "第一段"),
        ):
            limits = detail["limits"]
            self.assertIn("本任务书被 2 张卡共用", limits)
            self.assertLess(
                limits.index("当前记录写入范围"),
                limits.index(f"分两次送验 · {own}文件（本段）"),
            )
            self.assertLess(
                limits.index(f"分两次送验 · {own}文件（本段）"),
                limits.index(f"分两次送验 · {other}文件（属同书另一段）"),
            )
        self.assertIn(
            "- `packages/ui-web/package.json`\n- `packages/ui-web/theme-load.test.tsx`",
            one["limits"],
        )
        self.assertTrue(
            one["steps"].startswith(
                "【分两次送验 · 第一段步骤】\n1. 固定已实测的版本，更新清单。"
            ),
            one["steps"],
        )
        self.assertIn("1. 把动态导入封装在私有加载函数中。", one["steps"])
        self.assertIn(
            "【实施步骤（任务书正文为第二段内容，供衔接参考）】\n1. 复用第一段的私有加载函数。",
            one["steps"],
        )
        self.assertIn("- [ ] 显式启用后才加载主题", one["acceptance"])
        self.assertIn(
            "pnpm exec vitest run packages/ui-web/theme-load.test.tsx",
            one["acceptance"],
        )
        self.assertIn(
            "输入契约：loadTheme(enabled: boolean) → Theme | null", one["positive"]
        )
        self.assertNotIn(
            "AssistantSurface(props:SurfaceProps) → ReactNode", one["positive"]
        )
        self.assertIn("加载失败时保留原有表面", one["negative"])
        self.assertNotIn("theme-load.test.tsx", two["acceptance"])
        self.assertNotIn("第二段内容", "\n".join(two.values()))
        self.assertIn("复用第一段的私有加载函数", two["steps"])
        self.assertIn("旧入口仍可访问", two["positive"])
        self.assertIn("越界写入被拒绝", two["negative"])
        self.assertNotIn("越界写入被拒绝", two["positive"])
        self.assertIn(
            "AssistantSurface(props:SurfaceProps) → ReactNode", two["positive"]
        )

    def test_shared_template_sheet_flags_text_written_for_the_whole_book(self):
        book = self.billing(TEMPLATE, "A99,{book},沿用,,docs/x.md,单元,D03,J02")
        first, second = self.one(card(book, paths=["migrations/a.sql"]), shared=2)
        for detail, path in ((first, "migrations/a.sql"), (second, "migrations/a.sql")):
            self.assert_sound(detail)
            self.assertTrue(
                detail["limits"].startswith("【当前记录写入范围"), detail["limits"][:60]
            )
            self.assertIn("本任务书被 2 张卡共用", detail["limits"])
            self.assertIn("- " + path, detail["limits"])
            self.assertIn(
                "【实现步骤（共用任务书正文；本卡范围以当前记录写入范围与文首裁定为准）】",
                detail["steps"],
            )
            self.assertIn(
                "【验收标准（共用任务书正文；本卡范围以当前记录写入范围与文首裁定为准）】",
                detail["acceptance"],
            )

    def test_unreadable_sheet_reports_honest_gaps_from_the_record(self):
        found = self.one(
            card(
                "local-billing/none.md",
                title="退款视图不显示补差句",
                paths=["apps/web/RefundRequest.tsx"],
                test="/Users/someone/state/bin/pnpm test x.test.ts",
            )
        )[0]
        self.assert_sound(found)
        self.assertTrue(
            found["goal"].startswith(
                "【任务书不可读】\n拿不到任务书（book=local-billing/none.md）"
            )
        )
        self.assertIn("退款视图不显示补差句", found["goal"])
        self.assertIn("- apps/web/RefundRequest.tsx", found["limits"])
        self.assertIn("~/state/bin/pnpm test x.test.ts", found["acceptance"])
        for field in ("read", "steps", "negative", "decisions", "risk"):
            self.assertIn("任务书不可读", found[field], field)

    def test_sheet_without_a_section_says_so(self):
        found = self.one(
            card(self.write("s.md", "# 只有目标\n\n## 任务目标\n\n保留原有行为。\n"))
        )[0]
        self.assert_sound(found)
        self.assertIn("保留原有行为。", found["goal"])
        self.assertIn("保留原有行为。", found["positive"])
        for field in ("read", "steps", "negative", "decisions", "risk"):
            self.assertIn("原卡未单列", found[field], field)

    def test_free_prose_keeps_head_paragraphs_quotes_and_commands(self):
        book = str(self.root / self.write("state/prose.md", PROSE))
        found = self.one(
            card(book, paths=["a.ts"], test="pnpm exec vitest run a.test.ts")
        )[0]
        self.assert_sound(found)
        self.assertIn("本卡从原卡拆出，保留原有行为。", found["goal"])
        self.assertIn(
            "> 主控补充（登记时写入；与下文冲突处以本段为准）\n> - **必做**",
            found["decisions"],
        )
        self.assertIn("核对成功与拒绝分支", found["acceptance"])
        self.assertIn("核对成功与拒绝分支", found["negative"])
        self.assertIn("浮点乘积会丢精度是已知风险", found["risk"])
        self.assertIn("保留原有行为", found["positive"])
        self.assertIn("从 `~/state/bin/pnpm checks` 起依次执行。", found["acceptance"])

    def test_parser_ignores_code_and_reads_headings_and_labels(self):
        text = "# T\n\n## 1. 任务目标 `objective`\n\n- **风险**　浮点。\n\n- 输入和预期　1 分。\n\n```md\n## 假标题\n```\n"
        titles, sections = details.parse_book(text)
        self.assertEqual(titles, ["T"])
        self.assertEqual([sec.key for sec in sections if sec.level == 2], ["任务目标"])
        self.assertEqual(
            details.blocks(sections[2].lines),
            [
                ("风险", "- **风险**　浮点。"),
                ("输入和预期", "- 输入和预期　1 分。"),
                (None, "```md\n## 假标题\n```"),
            ],
        )
        self.assertEqual(
            details.heading_key("7.1 处理器行为（无 provider）"),
            "处理器行为（无 provider）",
        )
        self.assertEqual(details.heading_key("A. 支付宝结账"), "支付宝结账")
        self.assertEqual(
            [
                details.role(k)
                for k in ("实施目标", "实施", "测试与验收", "修改范围（逐文件）")
            ],
            ["goal", "steps", "criteria", "limits"],
        )
        self.assertIsNone(details.role("交接边界"))


class RealSheets(unittest.TestCase):
    """The shipped sheets: every acceptance line and command survives template drift."""

    def test_every_acceptance_line_and_command_survives(self):
        books = []
        for pattern, per in (
            ("docs/billing-cny/08-tasks/*/TASK-*.md", 1),
            ("docs/billing-cny/plan/supplements/*.md", 2),
            ("docs/super-agent/always-on/08-tasks/*/TASK-*.md", 1),
            ("docs/super-agent/09-tasks/D*/TASK-*.md", 2),
        ):
            folders = sorted({found.parent for found in REPO.glob(pattern)})
            books += [
                found
                for folder in folders[:8]
                for found in sorted(folder.glob("TASK-*.md"))[:per]
            ]
        if not books:
            self.skipTest("task sheets are not in this checkout")
        cards = {}
        for book in books:
            relative = book.relative_to(REPO).as_posix()
            cards[relative] = card(relative)
            if "## 分两次送验" in book.read_text(encoding="utf-8"):
                cards[relative + " 第一段"] = card(
                    relative,
                    paths=["packages/ui-web/src/assistant/theme-load.test.tsx"],
                )
        details.enrich(cards, REPO)
        for key, found in cards.items():
            detail = found["detail"]
            for field, value in detail.items():
                self.assertNotIn("交接前核对", value, f"{key} {field}")
            text = (REPO / found["book"]).read_text(encoding="utf-8")
            for line in text.splitlines():
                if line.strip().startswith(("- [ ]", "- [x]")):
                    self.assertIn(line.strip(), detail["acceptance"], key)
            kept = detail["steps"] + detail["acceptance"]
            for command in details.commands(text.splitlines()):
                self.assertIn(details.HOME.sub("~", command), kept, key)
            self.assertNotEqual(detail["positive"], detail["negative"], key)


if __name__ == "__main__":
    unittest.main()
