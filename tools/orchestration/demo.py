"""A real, local Git round trip. No remote, service, real agent or fabricated CI claim."""

import subprocess
import sys
import tempfile
from pathlib import Path

from breakdown import assess
from catalog import authored_queue
from engine import TEAM, change, register
from gitops import git
from ledger import location, view
from projects import add_task, dump, init_project
from sources import ROOT, check, read

IMPLEMENTATION = """def total(rows):
    seen = {}
    for key, amount, confirmed in rows:
        if not confirmed:
            continue
        if key in seen and seen[key] != amount:
            raise ValueError("conflicting receipt")
        seen[key] = amount
    return sum(seen.values())
"""
TESTS = """import unittest
from receipt import total


class TestReceipt(unittest.TestCase):
    def test_redelivery(self):
        self.assertEqual(total([("a",30,True),("b",20,True),("a",30,True),("c",5,False)]),50)

    def test_conflict(self):
        with self.assertRaisesRegex(ValueError,"conflicting"):
            total([("a",30,True),("a",31,True)])
"""


def fixture(root):
    git(root, "init", "--quiet", "--initial-branch=workspace")
    git(root, "config", "user.name", "Offline fixture")
    git(root, "config", "user.email", "fixture@example.invalid")
    git(root, "config", "commit.gpgsign", "false")
    git(root, "config", "core.hooksPath", str(root / "empty-hooks"))
    folder = init_project(
        "receipts",
        "离线收据",
        "R01 同一收据只合计一次。",
        "integration/receipts",
        root=root,
    )
    task = read(ROOT / "docs/engineering/templates/task.json")
    uid = add_task("receipts", task, root)
    git(root, "add", str(folder))
    git(root, "commit", "-qm", "Define receipt requirement and acceptance cases")
    git(root, "branch", "integration/receipts")
    register(location(root), root, authored_queue(root, "receipts"))
    return uid


def run_suite(root, uid, head, label):
    result = subprocess.run(
        [sys.executable, "-B", "-m", "unittest", "test_receipt"],
        cwd=root,
        capture_output=True,
        text=True,
        check=True,
    )
    check("Ran 2 tests" in result.stderr, "正反例均须执行")
    proof = root / (label + ".json")
    proof.write_text(
        dump(
            {
                "task": uid,
                "head": head,
                "command": "python3 -B -m unittest test_receipt",
                "status": "passed",
                "run": "offline/" + label,
                "observed": "30 + 20 + 重投 30 = 50",
                "negative": "同一张收据的 30 与 31 触发冲突",
                "regression": "合入后重新运行 2 例",
                "acceptance": "R01 通过本地样例核验",
                "checks": {"behavior": label + " 重跑重复与冲突样本"},
            }
        )
    )
    return proof


def demo():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        uid = fixture(root)
        path = location(root)

        def act(command, **args):
            return change(root, path, command, uid, **args)

        dev = act("take", actor="author", seat=1)
        split = assess(
            dev["card"],
            read(ROOT / "docs/engineering/templates/parts.json"),
            TEAM["seats"],
        )
        (root / "receipt.py").write_text(IMPLEMENTATION)
        (root / "test_receipt.py").write_text(TESTS)
        git(root, "add", "receipt.py", "test_receipt.py")
        git(root, "commit", "-qm", "Count each confirmed receipt once")
        head = git(root, "rev-parse", "HEAD")
        proof = run_suite(root, uid, head, "development")
        act("submit", actor="author", token=dev["token"], head=head, proof=proof)
        check(not act("take", actor="author", seat=2), "自审未被阻止")
        review = act("take", actor="reviewer", seat=2)
        checked = run_suite(root, uid, head, "review")
        act(
            "approve",
            actor="reviewer",
            proof=checked,
            token=review["token"],
            note="独立席位重跑两例，重复 ID 金额冲突已拒绝",
        )
        preview = act("integrate")
        merged = act("integrate", expected=preview["tip"])["integrated"]
        git(root, "switch", "--quiet", "--detach", merged)
        proof = run_suite(root, uid, merged, "regression")
        act("verify", proof=proof)
        state = view(path)
        check(state["tasks"][uid]["status"] == "done", "未签收")
        return {
            "task": uid,
            "splitAdvice": split,
            "base": dev["base"],
            "head": head,
            "integrated": merged,
            "status": "done",
            "tests": 6,
            "events": [e["op"] for e in state["events"]],
            "scope": "isolated-local",
        }
