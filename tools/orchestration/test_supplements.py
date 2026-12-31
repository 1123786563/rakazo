import json
import tempfile
import unittest
from pathlib import Path

import identity
import sources


class SupplementManifest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="supplement-"))
        self.old_root = sources.ROOT
        self.old_super = sources.SUPER
        sources.ROOT = self.root
        sources.SUPER = self.root / "docs/super-agent/08-planning"
        self.path = self.root / "docs/projects/super-agent/supplements.json"
        self.path.parent.mkdir(parents=True)

    def tearDown(self):
        sources.ROOT = self.old_root
        sources.SUPER = self.old_super
        import shutil

        shutil.rmtree(self.root)

    def write(self, data):
        self.path.write_text(json.dumps(data), encoding="utf-8")

    def test_absent_manifest_is_empty_and_malformed_manifest_is_rejected(self):
        self.assertEqual(sources.supplements(), {})
        for bad, message in [
            ({"version": 2, "cards": {}}, "增补清单格式不符"),
            ({"version": 1, "cards": {}, "extra": 1}, "增补清单格式不符"),
            ({"version": 1, "cards": {"A01": {}}}, "增补清单编号无效"),
            ({"version": 1, "cards": {"X0263": {}}}, "增补登记字段不符"),
        ]:
            self.write(bad)
            with self.assertRaisesRegex(ValueError, message):
                sources.supplements()

    def entry(self, book_hash="a" * 64):
        return {
            "specHash": "b" * 64,
            "title": "让只读结果的每个拒绝用例带唯一标题",
            "minutes": 50,
            "test": "packages/adapters/src/goals/read-only-outcome.test.ts",
            "writes": [],
            "dependencyCodes": ["X0201"],
            "book": "docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-0263.md",
            "bookHash": book_hash,
        }

    def actual(self, book):
        return {
            "number": 263,
            "title": "让只读结果的每个拒绝用例带唯一标题",
            "stage": "G3",
            "minutes": 50,
            "path": book,
            "dependencyCodes": ["X0201"],
            "specHash": "b" * 64,
            "test": "packages/adapters/src/goals/read-only-outcome.test.ts",
            "writes": [],
            "regression": None,
            "companions": [],
            "status": "accepted",
            "head": "1" * 40,
            "owner": "C",
            "reviewer": "E",
            "history": [],
            "evidence": {"accepted": True},
        }

    def test_record_cross_checks_real_spec_version_scope_and_book(self):
        book = "docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-0263.md"
        book_path = self.root / book
        book_path.parent.mkdir(parents=True)
        book_path.write_text("# book\n", encoding="utf-8")
        expected = sources.sha(book_path)
        record = sources.supplement_record(
            "X0263", self.entry(expected), self.actual(book)
        )
        self.assertEqual(record["id"], "ao/X0263")
        self.assertEqual(record["uid"], "always-on/X0263")
        self.assertEqual(record["project"], "always-on")
        self.assertEqual(record["draft"], "X0263")
        self.assertEqual(record["source"], "X0263")
        self.assertEqual(record["status"], "accepted")
        self.assertTrue(record["done"])
        self.assertEqual(
            record["deps"], ["ao/X0201"]
        )
        self.assertEqual(
            record["paths"],
            ["packages/adapters/src/goals/read-only-outcome.test.ts"],
        )
        self.assertEqual(
            record["test"],
            "pnpm exec vitest run packages/adapters/src/goals/read-only-outcome.test.ts",
        )
        for field, value, message in [
            ("specHash", "c" * 64, "规格摘要不符"),
            ("title", "别的标题", "标题不符"),
            ("minutes", 51, "工时不符"),
            ("test", "packages/adapters/src/goals/other.test.ts", "测试路径不符"),
            ("writes", ["packages/adapters/src/goals/x.ts"], "写权不符"),
            ("dependencyCodes", ["C35"], "依赖不符"),
            ("book", "docs/super-agent/always-on/08-tasks/extensions/X0264/TASK-0264.md", "任务书路径不符"),
            ("bookHash", "c" * 64, "任务书摘要不符"),
        ]:
            entry = {**self.entry(expected), field: value}
            with self.assertRaisesRegex(ValueError, message, msg=field):
                sources.supplement_record("X0263", entry, self.actual(book))
        with self.assertRaisesRegex(ValueError, "缺原生规格"):
            sources.supplement_record("X0263", self.entry(expected), None)
        book_path.unlink()
        with self.assertRaisesRegex(ValueError, "缺任务书"):
            sources.supplement_record("X0263", self.entry(expected), self.actual(book))

    def test_postgres_card_uses_integration_command(self):
        book = "docs/super-agent/always-on/08-tasks/extensions/X0264/TASK-0264.md"
        book_path = self.root / book
        book_path.parent.mkdir(parents=True)
        book_path.write_text("# book\n", encoding="utf-8")
        actual = self.actual(book)
        actual.update(
            number=264,
            minutes=90,
            dependencyCodes=["C35"],
            test="packages/testkit/src/goals/timed-recovery.postgres.test.ts",
            status="pendingCI",
            head=None,
        )
        entry = self.entry(sources.sha(book_path))
        entry.update(
            title=actual["title"],
            minutes=90,
            test=actual["test"],
            dependencyCodes=["C35"],
            book=book,
        )
        record = sources.supplement_record("X0264", entry, actual)
        self.assertEqual(record["deps"], ["ao/C35"])
        self.assertEqual(record["status"], "pendingCI")
        self.assertFalse(record["done"])
        self.assertEqual(
            record["test"],
            "pnpm test:integration --spec=packages/testkit/src/goals/timed-recovery.postgres.test.ts",
        )

    def real_published(self):
        root, super_dir = sources.ROOT, sources.SUPER
        sources.ROOT, sources.SUPER = self.old_root, self.old_super
        try:
            return sources.published()
        finally:
            sources.ROOT, sources.SUPER = root, super_dir

    def test_super_agent_keeps_formal_and_candidate_namespaces_apart(self):
        live = self.real_published()
        real_super = self.old_super
        import shutil

        super_root = self.root / "docs/super-agent/08-planning"
        (super_root / "unified").mkdir(parents=True)
        shutil.copy(real_super / "unified/mapping.tsv", super_root / "unified/mapping.tsv")
        shutil.copy(real_super / "backlog.json", super_root / "backlog.json")
        sources.SUPER = super_root
        import os

        for row in sources.rows(super_root / "unified/mapping.tsv", "\t"):
            book = self.root / row["原任务书"]
            if not book.exists():
                source = self.old_root / row["原任务书"]
                book.parent.mkdir(parents=True, exist_ok=True)
                try:
                    os.link(source, book)
                except OSError:
                    shutil.copy2(source, book)
        drafts = [
            ("X0263", 263, "X0201", "让只读结果的每个拒绝用例带唯一标题", 50,
             "packages/adapters/src/goals/read-only-outcome.test.ts", "b" * 64),
            ("X0264", 264, "C35", "让暂存失败停止后续子进程并保留清理", 90,
             "packages/testkit/src/goals/timed-recovery.postgres.test.ts", "c" * 64),
        ]
        cards = {}
        for sid, number, dep, title, minutes, test, spec_hash in drafts:
            template = live[dep]
            book = f"docs/super-agent/always-on/08-tasks/extensions/{sid}/TASK-{number:04d}.md"
            target = self.root / book
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f"# {title}\n", encoding="utf-8")
            actual = {
                **template,
                "number": number,
                "title": title,
                "minutes": minutes,
                "path": book,
                "dependencyCodes": [dep],
                "specHash": spec_hash,
                "test": test,
                "writes": [],
                "regression": None,
                "companions": [],
                "source": title[:3],
            }
            live[sid] = actual
            cards[sid] = {
                "specHash": spec_hash,
                "title": title,
                "minutes": minutes,
                "test": test,
                "writes": [],
                "dependencyCodes": [dep],
                "book": book,
                "bookHash": sources.sha(target),
            }
        self.write({"version": 1, "cards": cards})
        old_published = sources.published
        old_git = sources.git
        sources.published = lambda: live
        sources.git = lambda *args: ""
        try:
            records = list(sources.super_agent())
            by_id = {card["id"]: card for card in records}
            self.assertEqual(len(records), 700)
            self.assertEqual(by_id["ao/X0263"]["uid"], "always-on/X0263")
            self.assertEqual(by_id["ao/X0263"]["project"], "always-on")
            self.assertEqual(by_id["ao/X0263"]["source"], "X0263")
            self.assertEqual(by_id["ao/X0263"]["deps"], ["ao/X0201"])
            self.assertEqual(by_id["ao/X0264"]["deps"], ["ao/C35"])
            self.assertEqual(by_id["ao/X0264"]["mapping"], "SUPPLEMENT")
            self.assertEqual(by_id["ao/X0264"]["test"],
                "pnpm test:integration --spec=packages/testkit/src/goals/timed-recovery.postgres.test.ts")
            # The frozen candidate number X0263 still belongs to TASK-3025.
            self.assertEqual(by_id["candidate/X0263"]["source"], "TASK-3025")
            self.assertEqual(by_id["candidate/X0263"]["status"], "UNREGISTERED")
            self.assertEqual(by_id["candidate/X0264"]["source"], "TASK-3014")
            self.assertEqual(by_id["candidate/X0264"]["status"], "UNREGISTERED")
            aliases = identity.aliases(by_id)
            self.assertEqual(aliases["candidate/X0263"], "candidate/X0263")
            self.assertEqual(aliases["super-agent/X0263"], "ao/X0263")
            self.assertEqual(aliases["ao/X0263"], "ao/X0263")
            # An unlisted native extension is refused.
            live["X0265"] = {**live["X0264"], "number": 265}
            with self.assertRaisesRegex(ValueError, "未映射登记"):
                list(sources.super_agent())
            # A listed supplement without the native spec is refused.
            del live["X0264"]
            with self.assertRaisesRegex(ValueError, "缺原生规格"):
                list(sources.super_agent())
        finally:
            sources.published = old_published
            sources.git = old_git


if __name__ == "__main__":
    unittest.main()
