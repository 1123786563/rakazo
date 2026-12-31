"""Tests for inventory.py on a throwaway repository that has the two orchestration doc trees.

Positive cases check what the tool must report. Negative cases check what it must never
conclude, above all that a file without references is not removed or archived for that reason.
"""

import contextlib
import hashlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import inventory as inv

BILLING = "docs/billing-cny"
AGENT = "docs/super-agent"
PLAN = f"{AGENT}/always-on/plan"
TASKS = f"{BILLING}/08-tasks"
TOOLS = f"{BILLING}/tools"
CORE = ("path", "target", "action", "reason", "digest", "broken")
BRIEF = "# TASK-{number} 示例任务书\n\n## 基本信息\n\n- 前置任务　无，可独立领取\n"
COPY = (
    "# 对照说明\n\n两棵树各留了一份逐字相同的文档。\n\n## 约束\n\n金额一律用整数分。\n"
)
README = [
    "# 人民币计费",
    "",
    "[计划](plan/README.md) · [任务书](08-tasks/backend/TASK-0001.md) · [目录](08-tasks/) · [副本](copy.md)",
    '[带标题](<plan/README.md> "标题") · [根相对](/README.md) · ![图](img/logo.png)',
    "",
    "[坏了](plan/missing.md) [大小写](readme.md) [网站](https://example.com/x.md) [页内](#计划)",
    "",
    "```md",
    "[代码块里](plan/never.md)",
    "```",
    "行内代码 `[行内](plan/never.md)` 不算，转义 \\[转义](plan/never.md) 也不算。",
    "",
    "[引用式][计划] 与 [计划] 两种写法指向同一处；[失效][失效] 指向不存在的文件。",
    "",
    "[计划]: plan/README.md",
    "[失效]: plan/gone.md",
]
BUILD = """import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
const dir = import.meta.dirname;
const out = join(dir, "cards.json");
writeFileSync(out, cards());
const label = "shared.csv"; // 两个脚本都只提到它，归属不明
for (const [name, body] of [["index.md", index()], ["table.csv", table()]]) writeFileSync(join(dir, name), body);
guide("README.md", "说明");
const temp = mkdtempSync(join(tmpdir(), "build-"));
cpSync(join(dir, "../sample.md"), join(temp, "../sample.md")); // 复制进临时目录
const source = readFileSync(join(dir, "input.json"), "utf8"); // 读入，不是产物
"""
OTHER = """import { writeFileSync } from "node:fs";
const name = "shared.csv";
writeFileSync(join(import.meta.dirname, "z.json"), "");
"""
BOARD = """import { existsSync, writeFileSync } from "node:fs";
import { load } from "./ledger.mjs";
const dir = import.meta.dirname;
const plan = load();
for (const [name, render] of [["schedule.md", schedule], ["notes.md", notes]]) {
  if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), render(plan));
}
"""
CHECK = '''"""Check."""
import json
from helper import HERE

source = json.loads((HERE / "input.json").read_text())
(HERE / "out.json").write_text(json.dumps(source))
with open(HERE / "log.txt", "w", encoding="utf-8") as handle:
    handle.write("ok")
'''


class Repo:
    """A throwaway Git repository holding the two doc trees."""

    def __init__(self, folder: Path):
        self.root = folder
        self.git("-c", "init.defaultBranch=main", "init", "-q")

    def git(self, *args: str) -> str:
        names = {
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@example.com",
        }
        return subprocess.run(
            ["git", "-C", str(self.root), *args],
            capture_output=True,
            check=True,
            env={**os.environ, **names},
            text=True,
        ).stdout

    def write(self, path: str, text: str) -> None:
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def commit(self) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "baseline")
        return self.git("rev-parse", "HEAD").strip()

    def rows(self, base: str = "HEAD", moves: dict | None = None) -> dict:
        return {row["path"]: row for row in inv.inventory(self.root, base, moves)}


def build(folder: Path) -> Repo:
    """The baseline: briefs, a pinned ledger, generators and their outputs, duplicates and outside referrers."""
    repo = Repo(folder)
    sha = hashlib.sha256(BRIEF.format(number=1).encode()).hexdigest()
    repo.write(f"{BILLING}/README.md", "\n".join(README) + "\n")
    repo.write(
        f"{BILLING}/plan/README.md",
        "# 计划\n\n[任务 CSV](tasks.csv) · [索引](../08-tasks/index.md) · [第二份](../08-tasks/backend/TASK-0002.md)\n[对端](../../super-agent/always-on/plan/README.md)\n",
    )
    repo.write(
        f"{BILLING}/plan/tasks.csv",
        f"id,path,sha256,status\nA01,../08-tasks/backend/TASK-0001.md,{sha},未开始\nA02,../08-tasks/backend/TASK-0002.md,{'0' * 64},未开始\n",
    )
    repo.write(f"{BILLING}/08-tasks/backend/TASK-0001.md", BRIEF.format(number=1))
    repo.write(f"{BILLING}/08-tasks/backend/TASK-0002.md", BRIEF.format(number=2))
    repo.write(
        f"{BILLING}/08-tasks/backend/TASK-0009.md", BRIEF.format(number=9)
    )  # nothing refers to it
    repo.write(f"{BILLING}/08-tasks/README.md", "# 任务\n")
    repo.write(f"{BILLING}/08-tasks/sample.md", "# 样例\n")
    repo.write(f"{BILLING}/08-tasks/input.json", '{"cards": 2}\n')
    repo.write(f"{BILLING}/08-tasks/cards.json", '{"cards": [1, 2]}\n')
    repo.write(f"{BILLING}/08-tasks/index.md", "# 索引\n")
    repo.write(f"{BILLING}/08-tasks/table.csv", "id,title\n1,一\n")
    repo.write(f"{BILLING}/08-tasks/shared.csv", "id\n1\n")
    repo.write(f"{BILLING}/08-tasks/build.mjs", BUILD)
    repo.write(f"{BILLING}/08-tasks/other.mjs", OTHER)
    repo.write(f"{BILLING}/tools/check.py", CHECK)
    repo.write(
        f"{BILLING}/tools/helper.py",
        "from pathlib import Path\n\nHERE = Path(__file__).resolve().parent\n",
    )
    repo.write(f"{BILLING}/tools/input.json", '{"ok": true}\n')
    repo.write(f"{BILLING}/tools/out.json", '{"ok": true}\n')
    repo.write(f"{BILLING}/tools/log.txt", "ok\n")
    repo.write(f"{BILLING}/img/logo.png", "PNG\x00icon")
    repo.write(
        f"{BILLING}/layout/index.html",
        '<html><body><script type="module" src="./missing.js"></script></body></html>\n',
    )
    repo.write(f"{BILLING}/orphan.md", "# 孤立文档\n\n没有任何文件链接到这里。\n")
    repo.write(f"{BILLING}/empty.md", " \n")
    repo.write(f"{BILLING}/old.md", "# 旧方案\n\nSuperseded by README.md.\n")
    repo.write(f"{BILLING}/copy.md", COPY)
    repo.write(f"{AGENT}/copy.md", COPY)
    repo.write(
        f"{PLAN}/README.md",
        "# 领卡\n\n[排期](schedule.md) · [说明](notes.md)\n\n```sh\nnode docs/super-agent/always-on/plan/board.mjs status\n```\n\n从 [任务书](../08-tasks/backend/TASK-0001.md) 开始。\n",
    )
    repo.write(f"{PLAN}/board.mjs", BOARD)
    repo.write(
        f"{PLAN}/ledger.mjs",
        'export const load = () => JSON.parse(readFileSync(new URL("state.json", import.meta.url), "utf8"));\n',
    )
    repo.write(f"{PLAN}/schedule.md", "# 排期\n")
    repo.write(f"{PLAN}/notes.md", "# 说明\n")
    repo.write(f"{PLAN}/state.json", '{"status": "armed"}\n')
    repo.write(
        f"{AGENT}/always-on/08-tasks/backend/TASK-0001.md", BRIEF.format(number=1)
    )
    repo.write("README.md", "# 仓库\n\n[计费](docs/billing-cny/README.md)\n")
    repo.write(
        "docs/testing/run.sh",
        "#!/bin/sh\nnode docs/super-agent/always-on/plan/board.mjs check\n",
    )
    repo.write(
        "docs/testing/REPORT.md",
        "# 报告\n\n[领卡](../super-agent/always-on/plan/README.md)\n",
    )
    repo.commit()
    return repo


class InventoryCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = build(Path(tmp.name))
        self.commit = self.repo.git("rev-parse", "HEAD").strip()
        self.rows = self.repo.rows()

    def row(self, path: str) -> dict:
        return self.rows[path]


class Links(InventoryCase):
    def test_broken_links_name_the_line_and_the_target(self):
        readme = self.row(f"{BILLING}/README.md")
        self.assertEqual(
            readme["broken"],
            ["13:plan/gone.md", "16:plan/gone.md", "6:plan/missing.md", "6:readme.md"],
        )
        self.assertEqual(readme["action"], "REWRITE")

    def test_html_resources_are_links_too(self):
        page = self.row(f"{BILLING}/layout/index.html")
        self.assertEqual(page["broken"], ["1:./missing.js"])
        self.assertEqual(page["action"], "REWRITE")

    def test_working_links_count_as_callers(self):
        readme = self.row(f"{BILLING}/README.md")
        self.assertEqual(readme["referrers"]["links"], 1)  # the repository README
        task = self.row(f"{BILLING}/08-tasks/backend/TASK-0001.md")
        self.assertEqual(
            (task["referrers"]["links"], task["referrers"]["total"]), (1, 2)
        )  # also named in the ledger
        self.assertEqual(self.row(f"{PLAN}/README.md")["broken"], [])

    def test_a_link_from_the_other_tree_and_from_outside(self):
        schedule = self.row(f"{PLAN}/README.md")
        self.assertEqual(
            schedule["referrers"], {"total": 2, "links": 2, "scripts": 0, "outside": 1}
        )  # docs/testing/REPORT.md
        self.assertEqual(self.row(f"{BILLING}/plan/README.md")["referrers"]["total"], 1)

    def test_a_mention_in_a_command_and_in_a_shell_script_are_calls(self):
        board = self.row(f"{PLAN}/board.mjs")
        self.assertEqual(board["referrers_scripts"], ["docs/testing/run.sh"])
        self.assertEqual(
            self.row(f"{PLAN}/ledger.mjs")["referrers_scripts"], [f"{PLAN}/board.mjs"]
        )

    def test_an_import_between_python_modules_is_a_call(self):
        self.assertEqual(
            self.row(f"{TOOLS}/helper.py")["referrers_scripts"], [f"{TOOLS}/check.py"]
        )


class Baseline(InventoryCase):
    def test_every_tracked_file_has_a_row_with_the_core_keys(self):
        tracked = set(
            self.repo.git("ls-files", "-z", "--", BILLING, AGENT).split("\0")
        ) - {""}
        self.assertEqual(set(self.rows), tracked)
        for row in self.rows.values():
            for key in CORE:
                self.assertIn(key, row)
            self.assertTrue(
                row["action"]
                in ("KEEP", "MOVE", "MERGE", "REWRITE", "GENERATE", "ARCHIVE", "REMOVE")
            )
        self.assertEqual(
            sorted(self.rows), [row["path"] for row in inv.inventory(self.repo.root)]
        )

    def test_digest_is_the_sha256_of_the_content_at_the_baseline(self):
        for path, row in self.rows.items():
            blob = subprocess.run(
                ["git", "-C", str(self.repo.root), "show", f"{self.commit}:{path}"],
                capture_output=True,
                check=True,
            ).stdout
            self.assertEqual(row["digest"], hashlib.sha256(blob).hexdigest(), path)
            self.assertNotIn("digest_current", row)

    def test_a_base_that_is_not_a_commit_is_refused(self):
        self.assertEqual(inv.resolve_base(self.repo.root, "HEAD"), self.commit)
        with self.assertRaises(ValueError):
            inv.inventory(self.repo.root, "no-such-rev")

    def test_changes_since_the_baseline(self):
        self.repo.write(f"{BILLING}/orphan.md", "# 孤立文档\n\n改过了。\n")
        self.repo.write(f"{BILLING}/staged.md", "x\n")
        self.repo.git("add", f"{BILLING}/staged.md")
        self.repo.write(f"{BILLING}/draft.md", "y\n")
        (self.repo.root / BILLING / "old.md").unlink()
        (self.repo.root / PLAN / "ledger.mjs").unlink()
        self.repo.git("mv", f"{AGENT}/copy.md", f"{AGENT}/renamed.md")
        rows = self.repo.rows()
        self.assertEqual(rows[f"{BILLING}/orphan.md"]["status"], "modified")
        self.assertEqual(
            rows[f"{BILLING}/orphan.md"]["digest"],
            hashlib.sha256(
                "# 孤立文档\n\n没有任何文件链接到这里。\n".encode()
            ).hexdigest(),
        )
        self.assertIn("digest_current", rows[f"{BILLING}/orphan.md"])
        self.assertEqual(rows[f"{BILLING}/staged.md"]["status"], "added")
        self.assertEqual(rows[f"{BILLING}/staged.md"]["digest"], None)
        self.assertEqual(rows[f"{BILLING}/draft.md"]["status"], "untracked")
        self.assertEqual(
            (
                rows[f"{AGENT}/renamed.md"]["status"],
                rows[f"{AGENT}/renamed.md"]["orig"],
            ),
            ("renamed", f"{AGENT}/copy.md"),
        )
        self.assertEqual(
            (rows[f"{AGENT}/copy.md"]["action"], rows[f"{AGENT}/copy.md"]["target"]),
            ("MOVE", f"{AGENT}/renamed.md"),
        )
        self.assertEqual(rows[f"{BILLING}/old.md"]["status"], "deleted")
        self.assertEqual(rows[f"{BILLING}/old.md"]["action"], "REMOVE")
        self.assertIn(
            "protected: confirm that the deletion is intended",
            rows[f"{PLAN}/ledger.mjs"]["reason"],
        )

    def test_the_repository_is_left_alone_and_the_result_repeats(self):
        status = self.repo.git("status", "--porcelain")
        index = self.repo.root / ".git" / "index"
        stamp = index.stat().st_mtime_ns
        again = inv.inventory(self.repo.root, "HEAD")
        self.assertEqual(
            index.stat().st_mtime_ns, stamp
        )  # the tool neither refreshes nor rewrites the index
        self.assertEqual(self.repo.git("status", "--porcelain"), status)
        self.assertEqual(
            [row["path"] for row in again],
            [row["path"] for row in inv.inventory(self.repo.root / BILLING)],
        )


class Dispositions(InventoryCase):
    def test_kinds_and_what_is_protected(self):
        expect = {
            f"{PLAN}/board.mjs": "script",
            f"{TASKS}/build.mjs": "script",
            f"{TOOLS}/check.py": "script",
            f"{BILLING}/08-tasks/backend/TASK-0001.md": "brief",
            f"{TASKS}/README.md": "brief",
            f"{BILLING}/plan/tasks.csv": "ledger",
            f"{PLAN}/state.json": "data",
            f"{TASKS}/input.json": "brief",
            f"{BILLING}/img/logo.png": "asset",
            f"{BILLING}/README.md": "doc",
        }
        for path, kind in expect.items():
            self.assertEqual(
                (self.row(path)["kind"], self.row(path)["protected"]),
                (kind, kind != "doc"),
                path,
            )

    def test_outputs_of_a_generator(self):
        outputs = {
            path: row for path, row in self.rows.items() if row["action"] == "GENERATE"
        }
        self.assertEqual(
            {path: row["generator"] for path, row in outputs.items()},
            {
                f"{TASKS}/cards.json": f"{TASKS}/build.mjs",
                f"{TASKS}/index.md": f"{TASKS}/build.mjs",
                f"{TASKS}/table.csv": f"{TASKS}/build.mjs",
                f"{TOOLS}/log.txt": f"{TOOLS}/check.py",
                f"{TOOLS}/out.json": f"{TOOLS}/check.py",
                f"{PLAN}/schedule.md": f"{PLAN}/board.mjs",
                f"{PLAN}/notes.md": f"{PLAN}/board.mjs",
            },
        )
        self.assertTrue(
            all(
                row["protected"] and row["target"] == path
                for path, row in outputs.items()
            )
        )
        self.assertIn(
            f"{TASKS}/build.mjs:4 writes cards.json",
            outputs[f"{TASKS}/cards.json"]["generator_evidence"],
        )
        self.assertEqual(
            outputs[f"{PLAN}/notes.md"]["generator_evidence"],
            f"writes {PLAN}/board.mjs:6 writes notes.md",
        )

    def test_what_is_not_an_output(self):
        # read inputs, a document a script only names, a copy made into a temporary folder,
        # and a file two scripts merely name: none of them is reported as generated
        for path in (
            f"{TASKS}/input.json",
            f"{TOOLS}/input.json",
            f"{TASKS}/README.md",
            f"{TASKS}/sample.md",
            f"{TASKS}/shared.csv",
        ):
            self.assertNotEqual(self.row(path)["action"], "GENERATE", path)
            self.assertNotIn("generator", self.row(path))

    def test_merely_mentioning_an_input_does_not_mark_it_for_regeneration(self):
        self.repo.write(f"{PLAN}/source.json", "{}")
        self.repo.write(
            f"{PLAN}/report.mjs",
            'const x = "source.json"; writeFileSync("out.txt", x);',
        )
        row = self.repo.rows()[f"{PLAN}/source.json"]
        self.assertEqual(row["action"], "KEEP")
        self.assertNotIn("generator", row)
        self.assertIn("report.mjs", row["possible_generator"])

    def test_a_ledger_pin_is_checked_against_the_file(self):
        good, bad = (
            self.row(f"{BILLING}/08-tasks/backend/TASK-0001.md"),
            self.row(f"{BILLING}/08-tasks/backend/TASK-0002.md"),
        )
        self.assertEqual(
            (good["pinned_by"], good["pin_ok"]), ([f"{BILLING}/plan/tasks.csv"], True)
        )
        self.assertEqual(
            (bad["pinned_by"], bad["pin_ok"]), ([f"{BILLING}/plan/tasks.csv"], False)
        )
        self.assertNotIn(
            "pinned_by", self.row(f"{BILLING}/08-tasks/backend/TASK-0009.md")
        )

    def test_identical_documents_merge_into_the_one_more_files_refer_to(self):
        copy = self.row(f"{AGENT}/copy.md")
        self.assertEqual(
            (copy["action"], copy["target"]), ("MERGE", f"{BILLING}/copy.md")
        )
        self.assertEqual(self.row(f"{BILLING}/copy.md")["action"], "KEEP")

    def test_empty_superseded_and_broken_documents(self):
        self.assertEqual(
            (
                self.row(f"{BILLING}/empty.md")["action"],
                self.row(f"{BILLING}/empty.md")["target"],
            ),
            ("REMOVE", None),
        )
        self.assertEqual(self.row(f"{BILLING}/old.md")["action"], "ARCHIVE")
        self.assertEqual(self.row(f"{BILLING}/layout/index.html")["action"], "REWRITE")

    def test_no_reference_is_no_reason_to_remove_or_archive(self):
        for path in (
            f"{BILLING}/orphan.md",
            f"{BILLING}/08-tasks/backend/TASK-0009.md",
        ):
            self.assertEqual(self.row(path)["action"], "KEEP", path)
            self.assertIn(
                "nothing refers to it, which is not a reason to remove it",
                self.row(path)["reason"],
            )

    def test_a_script_that_names_a_superseded_document_keeps_it(self):
        self.repo.write(
            f"{BILLING}/README.md",
            "\n".join([*README, "", "[旧方案](old.md) 已废弃。"]) + "\n",
        )
        self.repo.write(
            f"{TOOLS}/check.py", CHECK + 'print((HERE / "../old.md").exists())\n'
        )
        rows = self.repo.rows()
        self.assertIn(
            f"{TOOLS}/check.py", rows[f"{BILLING}/old.md"]["referrers_scripts"]
        )
        self.assertEqual(rows[f"{BILLING}/old.md"]["action"], "KEEP")


class Moves(InventoryCase):
    def test_a_move_without_references_breaks_nothing(self):
        moves = {f"{BILLING}/orphan.md": f"{BILLING}/notes/orphan.md"}
        rows = self.repo.rows(moves=moves)
        moved = rows[f"{BILLING}/orphan.md"]
        self.assertEqual(
            (moved["action"], moved["target"]), ("MOVE", f"{BILLING}/notes/orphan.md")
        )
        self.assertEqual((moved["broken"], moved["broken_after"]), ([], []))
        self.assertNotIn("breaks", moved)

    def test_a_move_reports_what_it_breaks_and_how_to_repair_it(self):
        old, new = (
            f"{BILLING}/08-tasks/backend/TASK-0002.md",
            f"{BILLING}/08-tasks/TASK-0002.md",
        )
        rows = self.repo.rows(moves={old: new})
        plan = rows[f"{BILLING}/plan/README.md"]
        self.assertEqual(plan["new_broken"], ["3:../08-tasks/backend/TASK-0002.md"])
        self.assertEqual(plan["action"], "REWRITE")
        self.assertEqual(
            rows[f"{BILLING}/plan/tasks.csv"]["new_stale"],
            ["3:../08-tasks/backend/TASK-0002.md"],
        )
        self.assertEqual(
            sorted(rows[old]["breaks"]),
            [f"{BILLING}/plan/README.md", f"{BILLING}/plan/tasks.csv"],
        )
        events = inv._survey(self.repo.root, "HEAD", {old: new})["events"]
        self.assertEqual(
            [(event["from"], event["line"], event["fix"]) for event in events][0],
            (f"{BILLING}/plan/README.md", 3, "../08-tasks/TASK-0002.md"),
        )

    def test_a_folder_moves_as_a_whole_and_relative_links_survive(self):
        moves = {PLAN: f"{AGENT}/always-on/board"}
        survey = inv._survey(self.repo.root, "HEAD", moves)
        readme = next(
            row for row in survey["rows"] if row["path"] == f"{PLAN}/README.md"
        )
        self.assertEqual(
            (readme["action"], readme["target"]),
            ("MOVE", f"{AGENT}/always-on/board/README.md"),
        )
        self.assertNotIn("new_broken", readme)  # schedule.md and notes.md moved along
        self.assertEqual(
            sorted({event["from"] for event in survey["events"]}),
            [
                f"{BILLING}/plan/README.md",
                PLAN + "/README.md",
                "docs/testing/REPORT.md",
                "docs/testing/run.sh",
            ],
        )
        protected = [
            row["path"]
            for row in survey["rows"]
            if row["action"] == "MOVE" and row["protected"]
        ]
        self.assertIn(f"{PLAN}/board.mjs", protected)

    def test_a_removal_and_a_conflict(self):
        moves = {
            f"{BILLING}/08-tasks/backend/TASK-0001.md": None,
            f"{BILLING}/empty.md": f"{BILLING}/README.md",
        }
        rows = self.repo.rows(moves=moves)
        gone = rows[f"{BILLING}/08-tasks/backend/TASK-0001.md"]
        self.assertEqual((gone["action"], gone["target"]), ("REMOVE", None))
        self.assertEqual(gone["protected"], True)
        self.assertIn(f"{BILLING}/plan/tasks.csv", gone["breaks"])
        self.assertEqual(
            rows[f"{BILLING}/README.md"]["new_broken"],
            ["3:08-tasks/backend/TASK-0001.md"],
        )
        onto = rows[f"{BILLING}/empty.md"]
        self.assertEqual((onto["action"], onto["conflict"]), ("MOVE", True))
        self.assertIn("target already exists with different content", onto["reason"])

    def test_a_mapping_must_name_files_of_the_trees(self):
        for moves in (
            {f"{BILLING}/nope.md": "x.md"},
            {"README.md": "x.md"},
            {f"{BILLING}/orphan.md": "/abs/x.md"},
            {f"{BILLING}/orphan.md": ""},
            {
                f"{BILLING}/orphan.md": f"{BILLING}/notes/x.md",
                f"{BILLING}/copy.md": f"{BILLING}/notes/x.md",
            },
        ):
            with self.assertRaises(ValueError, msg=moves):
                inv.inventory(self.repo.root, "HEAD", moves)
        with self.assertRaises(TypeError):
            inv.inventory(self.repo.root, "HEAD", [f"{BILLING}/orphan.md"])
        self.assertEqual(
            self.repo.rows(moves={f"{BILLING}/orphan.md": f"{BILLING}/orphan.md"})[
                f"{BILLING}/orphan.md"
            ]["action"],
            "KEEP",
        )


class CommandLine(InventoryCase):
    def run_tool(self, *args: str) -> tuple[int, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = inv.main([str(arg) for arg in args])
        return code, out.getvalue()

    def test_report_without_a_mapping(self):
        out = self.repo.root / ".tmp" / "elsewhere"
        code, printed = self.run_tool("--root", self.repo.root, "--out", out)
        self.assertEqual(code, 0)
        rows = json.loads((out / "inventory.json").read_text())
        self.assertEqual([row["path"] for row in rows], sorted(self.rows))
        report = json.loads((out / "report.json").read_text())
        self.assertEqual(report["meta"]["commit"], self.commit)
        self.assertEqual(report["rehearsal"], None)
        self.assertEqual(report["events"], [])
        text = (out / "report.md").read_text()
        self.assertIn("## New broken links\n\nNone.", text)
        self.assertIn(f"`{self.commit}`", text)
        self.assertIn("2 REWRITE", printed)
        self.assertEqual(
            hashlib.sha256((out / "inventory.json").read_bytes()).hexdigest(),
            report["meta"]["inventory_sha256"],
        )

    def test_report_with_a_mapping_that_breaks_links(self):
        moves = self.repo.root / "moves.json"
        moves.write_text(
            json.dumps({f"{BILLING}/08-tasks/backend": f"{BILLING}/08-tasks/cards"})
        )
        code, printed = self.run_tool("--root", self.repo.root, "--moves", moves)
        self.assertEqual(code, 2)
        text = (self.repo.root / ".tmp" / "inventory" / "report.md").read_text()
        self.assertIn(
            f"| `{BILLING}/plan/README.md` | `3` | `../08-tasks/backend/TASK-0002.md` | `{BILLING}/08-tasks/backend/TASK-0002.md` | `../08-tasks/cards/TASK-0002.md` |",
            text,
        )
        self.assertEqual(
            text.count(
                f"| `{BILLING}/README.md` | `3` | `08-tasks/backend/TASK-0001.md`"
            ),
            1,
        )  # listed once
        self.assertIn(
            f"`{BILLING}/08-tasks/backend/TASK-0001.md -> {BILLING}/08-tasks/cards/TASK-0001.md (brief)`",
            text,
        )
        self.assertIn("new broken links", text)
        self.assertIn("4 links or paths break with the mapping", printed)

    def test_compare_two_inventories(self):
        before = self.repo.root / "before.json"
        survey = inv._survey(
            self.repo.root, "HEAD", {f"{BILLING}/copy.md": f"{BILLING}/notes/copy.md"}
        )
        before.write_text(json.dumps(survey["rows"]))
        code, printed = self.run_tool(
            "--root", self.repo.root, "--before", before, "--after", before
        )
        self.assertEqual((code, "## Links that broke\n\nNone." in printed), (0, True))
        (self.repo.root / BILLING / "notes").mkdir()
        self.repo.git("mv", f"{BILLING}/copy.md", f"{BILLING}/notes/copy.md")
        after = self.repo.root / "after.json"
        after.write_text(json.dumps(inv.inventory(self.repo.root, self.commit)))
        code, printed = self.run_tool(
            "--root", self.repo.root, "--before", before, "--after", after
        )
        self.assertEqual(code, 2)
        self.assertIn(f"| `{BILLING}/README.md` | `copy.md` |", printed)
        self.assertEqual(
            inv.diff(survey["rows"], json.loads(after.read_text()))["unpredicted"], []
        )
        self.assertIn("Broke without the rehearsal expecting it: 0.", printed)

    def test_a_bad_mapping_name_is_an_error_not_a_crash(self):
        moves = self.repo.root / "moves.json"
        moves.write_text(json.dumps({"README.md": "x.md"}))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code, printed = self.run_tool("--root", self.repo.root, "--moves", moves)
        self.assertEqual((code, printed), (1, ""))
        self.assertIn("moves", err.getvalue())


if __name__ == "__main__":
    unittest.main()
