import copy
import csv
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import sources


def clean_env():
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("GIT_")
    }
    env.update(
        {
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Fixture",
            "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
            "GIT_COMMITTER_NAME": "Fixture",
            "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        }
    )
    return env


def git(root, *args):
    return subprocess.check_output(
        ["git", *args],
        cwd=root,
        text=True,
        env=clean_env(),
    ).strip()


class SupplementManifestParity(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="sources-manifest-"))
        self.addCleanup(shutil.rmtree, self.root, True)
        git(self.root, "init", "-q", "--template=", "-b", "main")
        self.old_root = sources.ROOT
        self.old_super = sources.SUPER
        sources.ROOT = self.root
        sources.SUPER = self.root / "docs/super-agent/08-planning"
        self.path = self.root / sources.SUPPLEMENT
        self.path.parent.mkdir(parents=True)

    def tearDown(self):
        sources.ROOT = self.old_root
        sources.SUPER = self.old_super

    def write(self, data):
        self.path.write_text(json.dumps(data, ensure_ascii=False) + "\n", encoding="utf-8")

    def entry(self):
        return {
            "book": "docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-0263.md",
            "bookHash": "a" * 64,
            "dependencyCodes": ["X0201"],
            "minutes": 50,
            "specHash": "b" * 64,
            "test": "packages/adapters/src/goals/read-only-outcome.test.ts",
            "title": "让只读结果的每个拒绝用例带唯一标题",
            "writes": [],
        }

    def python_result(self):
        try:
            return {"ok": True, "cards": sources.supplements()}
        except Exception as error:
            return {"ok": False, "message": str(error)}

    def javascript_results(self, case_dirs):
        module = (Path(sources.__file__).resolve().parent / "reconcile.mjs").as_uri()
        payload = json.dumps(
            {
                "gitDir": str(self.root / ".git"),
                "cases": [
                    {"name": name, "dir": str(path)}
                    for name, path in case_dirs.items()
                ],
            }
        )
        script = (
            f"import {{ supplements }} from {json.dumps(module)};\n"
            "const payload = JSON.parse(process.argv[1]);\n"
            "const results = [];\n"
            "for (const item of payload.cases) {\n"
            "  process.chdir(item.dir);\n"
            "  process.env.GIT_DIR = payload.gitDir;\n"
            "  process.env.GIT_WORK_TREE = item.dir;\n"
            "  try {\n"
            "    results.push({ name: item.name, ok: true, cards: supplements() });\n"
            "  } catch (error) {\n"
            "    results.push({\n"
            "      name: item.name,\n"
            "      ok: false,\n"
            '      message: error.message.split("\\n")[0],\n'
            "    });\n"
            "  }\n"
            "}\n"
            "console.log(JSON.stringify(results));\n"
        )
        output = subprocess.check_output(
            ["node", "--input-type=module", "-e", script, payload],
            cwd=self.root,
            text=True,
            env=clean_env(),
        )
        return json.loads(output)

    def test_manifest_validation_has_the_same_source_in_python_and_javascript(self):
        entry = self.entry()
        cases = {
            "valid": {"version": 1, "cards": {"X0263": entry}},
            "version-integral-float": {"version": 1.0, "cards": {"X0263": entry}},
            "version-two": {"version": 2, "cards": {}},
            "version-bool": {"version": True, "cards": {}},
            "extra-top": {"version": 1, "cards": {}, "extra": 1},
            "cards-array": {"version": 1, "cards": []},
            "bad-id": {"version": 1, "cards": {"A01": entry}},
            "unicode-id": {"version": 1, "cards": {"X０２６３": entry}},
            "missing-field": {
                "version": 1,
                "cards": {"X0263": {key: value for key, value in entry.items() if key != "book"}},
            },
            "extra-field": {
                "version": 1,
                "cards": {"X0263": {**entry, "extra": 1}},
            },
            "minutes-bool": {
                "version": 1,
                "cards": {"X0263": {**entry, "minutes": True}},
            },
            "minutes-fraction": {
                "version": 1,
                "cards": {"X0263": {**entry, "minutes": 1.5}},
            },
            "minutes-integral-float": {
                "version": 1,
                "cards": {"X0263": {**entry, "minutes": 50.0}},
            },
            "minutes-unsafe": {
                "version": 1,
                "cards": {"X0263": {**entry, "minutes": 1 << 53}},
            },
            "short-hash": {
                "version": 1,
                "cards": {"X0263": {**entry, "specHash": "a" * 63}},
            },
            "duplicate-writes": {
                "version": 1,
                "cards": {"X0263": {**entry, "writes": ["packages/x.ts", "packages/x.ts"]}},
            },
            "duplicate-dependencies": {
                "version": 1,
                "cards": {
                    "X0263": {**entry, "dependencyCodes": ["X0201", "X0201"]}
                },
            },
        }
        case_dirs = {}
        for name, manifest in cases.items():
            case_dir = self.root / "cases" / name
            manifest_path = case_dir / sources.SUPPLEMENT
            manifest_path.parent.mkdir(parents=True)
            manifest_path.write_text(
                json.dumps(manifest, ensure_ascii=False) + "\n", encoding="utf-8"
            )
            case_dirs[name] = case_dir
        javascript = {
            item["name"]: {
                key: value for key, value in item.items() if key != "name"
            }
            for item in self.javascript_results(case_dirs)
        }
        for name, manifest in cases.items():
            with self.subTest(name):
                self.write(manifest)
                python = self.python_result()
                self.assertEqual(python, javascript[name])
                self.assertEqual(
                    python["ok"],
                    name in {"valid", "version-integral-float", "minutes-integral-float"},
                )


class SuperAgentParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.real_root = sources.ROOT
        cls.real_super = sources.SUPER
        cls.real_live = sources.published()
        for sid in sources.supplements():
            cls.real_live.pop(sid, None)

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="sources-super-agent-"))
        self.addCleanup(shutil.rmtree, self.root, True)
        self.super_root = self.root / "docs/super-agent/08-planning"
        (self.super_root / "unified").mkdir(parents=True)
        for name in ("backlog.json", "unified/mapping.tsv"):
            shutil.copy2(self.real_super / name, self.super_root / name)
        self.mapping = self.super_root / "unified/mapping.tsv"
        self.mapping_rows = [dict(row) for row in sources.rows(self.mapping, "\t")]
        for row in self.mapping_rows:
            book = self.root / row["原任务书"]
            if book.exists():
                continue
            source = self.real_root / row["原任务书"]
            book.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(source, book)
            except OSError:
                shutil.copy2(source, book)
        git(self.root, "init", "-q", "--template=", "-b", "main")
        git(self.root, "commit", "-q", "--allow-empty", "-m", "fixture")
        self.head = git(self.root, "rev-parse", "HEAD")
        self.old_root = sources.ROOT
        self.old_super = sources.SUPER
        self.old_published = sources.published
        self.old_native = sources.native
        sources.ROOT = self.root
        sources.SUPER = self.super_root
        self.live = copy.deepcopy(self.real_live)
        sources.published = lambda: self.live
        sources.native = lambda _head: self.live
        self.supplement_path = self.root / sources.SUPPLEMENT

    def tearDown(self):
        sources.ROOT = self.old_root
        sources.SUPER = self.old_super
        sources.published = self.old_published
        sources.native = self.old_native

    def write_mapping(self, rows):
        with self.mapping.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(
                stream,
                fieldnames=list(self.mapping_rows[0]),
                delimiter="\t",
                lineterminator="\n",
            )
            writer.writeheader()
            writer.writerows(rows)

    def restore_mapping(self):
        self.write_mapping(self.mapping_rows)

    def write_supplement(self, status, head):
        sid = "X0263"
        book = f"docs/super-agent/always-on/08-tasks/extensions/{sid}/TASK-0263.md"
        target = self.root / book
        if not target.exists():
            target.parent.mkdir(parents=True)
            target.write_text("# X0263\n", encoding="utf-8")
            git(self.root, "add", "--", book)
            git(self.root, "commit", "-q", "-m", "supplement book")
        committed = git(self.root, "rev-parse", "HEAD")
        template = self.live["X0201"]
        actual = {
            **template,
            "number": 263,
            "title": "增补卡",
            "minutes": 50,
            "path": book,
            "dependencyCodes": ["X0201"],
            "specHash": "b" * 64,
            "test": template["test"],
            "writes": [],
            "regression": None,
            "companions": [],
            "source": sid,
            "status": status,
            "head": head or committed,
        }
        entry = {
            "specHash": actual["specHash"],
            "title": actual["title"],
            "minutes": actual["minutes"],
            "test": actual["test"],
            "writes": actual["writes"],
            "dependencyCodes": actual["dependencyCodes"],
            "book": book,
            "bookHash": sources.sha(target),
        }
        self.supplement_path.parent.mkdir(parents=True, exist_ok=True)
        self.supplement_path.write_text(
            json.dumps({"version": 1, "cards": {sid: entry}}, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        self.live[sid] = actual
        return target, entry, actual, committed

    def test_supplement_history_uses_the_same_integration_check_as_mapped_cards(self):
        self.live["X0201"] = {
            **self.live["X0201"],
            "status": "accepted",
            "head": "f" * 40,
        }
        with self.assertRaisesRegex(ValueError, "ao/X0201 不在集成分支"):
            list(sources.super_agent(self.head))

        self.live["X0201"] = copy.deepcopy(self.real_live["X0201"])
        for status in ("accepted", "pendingCI"):
            with self.subTest(status):
                _, _, _, committed = self.write_supplement(status, "f" * 40)
                with self.assertRaisesRegex(ValueError, "ao/X0263 不在集成分支"):
                    list(sources.super_agent(committed))

        target, _, _, committed = self.write_supplement("accepted", None)
        records = list(sources.super_agent(committed))
        record = next(item for item in records if item["id"] == "ao/X0263")
        self.assertEqual(record["head"], committed)
        self.assertEqual(record["digest"], sources.sha(target))

        committed_digest = sources.sha(target)
        target.write_text("# changed worktree\n", encoding="utf-8")
        record = next(
            item for item in sources.super_agent(committed) if item["id"] == "ao/X0263"
        )
        self.assertEqual(record["digest"], committed_digest)

    def test_mapping_coverage_rejects_extra_rows_and_split_drift(self):
        self.assertEqual(len(list(sources.super_agent())), len(self.mapping_rows))
        task = next(
            row
            for row in self.mapping_rows
            if row["来源或只读分片"] == "TASK-3025"
        )
        extra = copy.deepcopy(task)
        extra["目标编号（增量未分配）"] = "X9998"
        extra_again = {**extra, "目标编号（增量未分配）": "X9999"}
        self.write_mapping([*self.mapping_rows, extra, extra_again])
        with self.assertRaisesRegex(ValueError, "来源覆盖不完整"):
            list(sources.super_agent())

        split = next(
            row
            for row in self.mapping_rows
            if row["来源或只读分片"] == "TASK-1804"
        )
        self.write_mapping(
            [row for row in self.mapping_rows if row is not split]
        )
        with self.assertRaisesRegex(ValueError, "拆分来源不一致"):
            list(sources.super_agent())

        upstream = next(
            row
            for row in self.mapping_rows
            if row["处理"] in ("MERGE", "KEEP")
        )
        self.write_mapping(
            [
                *self.mapping_rows,
                {**upstream, "目标编号（增量未分配）": "X9997"},
            ]
        )
        with self.assertRaisesRegex(ValueError, "映射行数不符"):
            list(sources.super_agent())
        self.restore_mapping()
        self.assertEqual(len(list(sources.super_agent())), len(self.mapping_rows))

    def test_supplement_book_digest_uses_the_fixed_commit_when_head_is_given(self):
        book = "docs/super-agent/always-on/08-tasks/extensions/X0263/TASK-0263.md"
        target = self.root / book
        target.parent.mkdir(parents=True)
        target.write_text("# committed\n", encoding="utf-8")
        git(self.root, "add", "--", book)
        git(self.root, "commit", "-q", "-m", "book")
        head = git(self.root, "rev-parse", "HEAD")
        committed_hash = sources.sha(target)
        target.write_text("# worktree\n", encoding="utf-8")
        actual = {
            "path": book,
            "specHash": "b" * 64,
            "title": "增补卡",
            "minutes": 50,
            "test": "packages/adapters/src/goals/read-only-outcome.test.ts",
            "writes": [],
            "regression": None,
            "companions": [],
            "dependencyCodes": ["X0201"],
            "status": "pendingCI",
            "head": head,
        }
        entry = {
            "specHash": actual["specHash"],
            "title": actual["title"],
            "minutes": actual["minutes"],
            "test": actual["test"],
            "writes": actual["writes"],
            "dependencyCodes": actual["dependencyCodes"],
            "book": book,
            "bookHash": committed_hash,
        }
        record = sources.supplement_record("X0263", entry, actual, head)
        self.assertEqual(record["digest"], committed_hash)
        with self.assertRaisesRegex(ValueError, "任务书摘要不符"):
            sources.supplement_record(
                "X0263", {**entry, "bookHash": sources.sha(target)}, actual, head
            )
        record = sources.supplement_record(
            "X0263", {**entry, "bookHash": sources.sha(target)}, actual
        )
        self.assertEqual(record["digest"], sources.sha(target))


if __name__ == "__main__":
    unittest.main()
