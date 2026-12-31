"""Regressions for stale packets, in-flight work, split delivery and invalidation."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from demo import IMPLEMENTATION, TESTS, fixture
from dispatch import batch, request
from engine import change, register
from gitops import git
from ledger import location, view
from projects import dump
from test_engine import study


class ParallelDelivery(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.key = fixture(self.root)
        self.path = location(self.root)
        self.number = 0

    def act(self, cmd, key, **args):
        return change(self.root, self.path, cmd, key, **args)

    def test_stale_packet_does_not_rollback_other_leases(self):
        register(
            self.path,
            self.root,
            [
                study("ready"),
                {
                    **study("stale"),
                    "packet": "p",
                    "branch": "workspace",
                    "priority": 9999,
                },
            ],
        )
        row = self.act("take", "ready", actor="x", seat=8)
        self.act("submit", "ready", actor="x", note="sample", token=row["token"])
        for dry in (True, False):
            skipped = {}
            result = batch(self.root, self.path, 20, dry_run=dry, skipped=skipped)
            self.assertEqual(set(skipped), {"stale"})
            self.assertEqual([r["id"] for r in result], ["ready", self.key])
        self.assertEqual(view(self.path)["tasks"]["stale"]["rev"], 1)

    def test_independent_t3_receipts_are_not_reusable(self):
        register(self.path, self.root, [{**study("proof"), "transport": "t3"}])
        author = self.act("take", "proof", actor="first", seat=4)
        identity = {"actor": "first", "token": author["token"]}
        with self.assertRaisesRegex(ValueError, "bind"):
            self.act("submit", "proof", note="result", **identity)
        self.act("bind", "proof", note="t3-receipt", **identity)
        self.act("submit", "proof", note="result", **identity)
        reviewer = self.act("take", "proof", actor="second", seat=1)
        self.assertEqual(reviewer["status"], "reviewing")
        with self.assertRaisesRegex(ValueError, "新上下文"):
            self.act(
                "bind",
                "proof",
                actor="second",
                token=reviewer["token"],
                note="t3-receipt",
            )
        self.assertNotIn("t3-receipt", request(reviewer)["task"])

    def test_reopen_invalidates_completed_children_before_their_upstream(self):
        register(self.path, self.root, [study("a"), {**study("b"), "deps": ["a"]}])

        def deliver(key):
            writer = self.act("take", key, actor="worker", seat=5)
            self.act(
                "submit", key, actor="worker", token=writer["token"], note="result"
            )
            review = self.act("take", key, actor="reader", seat=6)
            self.act(
                "approve", key, actor="reader", token=review["token"], note="validated"
            )

        deliver("a")
        parent = self.act("take", "b", actor="parent", seat=4)
        parts = self.act(
            "split",
            "b",
            actor="parent",
            token=parent["token"],
            parts=[{"goal": "one"}, {"goal": "two"}],
        )["children"]
        for uid in parts:
            deliver(uid)
        with self.assertRaisesRegex(ValueError, "后继"):
            self.act("reopen", "a", note="wrong baseline")
        self.act("reopen", "b", note="invalidate children")
        self.act("reopen", "a", note="new requirement")
        state = view(self.path)["tasks"]
        self.assertTrue(all(state[uid]["status"] == "cancelled" for uid in parts))
        self.assertIsNone(self.act("take", "b", actor="stranger", seat=1))

    def proof(self, card, head):
        self.number += 1
        # Tests in this disposable fixture have literal commands declared below.
        args = card["test"].split()[1:]
        subprocess.run(
            [sys.executable, *args], cwd=self.root, capture_output=True, check=True
        )
        proof = self.root / "proof.json"
        proof.write_text(
            dump(
                {
                    "task": card["id"],
                    "head": head,
                    "command": card["test"],
                    "status": "passed",
                    "run": str(self.number),
                    "observed": "unique total 50",
                    "negative": "conflicting amount rejected",
                    "regression": "reran receipt tests",
                    "acceptance": "R01",
                    "checks": {"behavior": str(self.number)},
                }
            )
        )
        return proof

    def deliver_code(self, key, file=None, content=None):
        author = self.act("take", key, actor="implement", seat=1)
        git(self.root, "switch", "-q", "--detach", author["base"])
        if file:
            (self.root / file).write_text(content)
            git(self.root, "add", file)
            git(self.root, "commit", "-qm", "Implement " + key)
        head = git(self.root, "rev-parse", "HEAD")
        card = author["card"]
        self.act(
            "submit",
            key,
            actor="implement",
            token=author["token"],
            head=head,
            proof=self.proof(card, head),
        )
        reader = self.act("take", key, actor="audit", seat=3)
        self.act(
            "approve",
            key,
            actor="audit",
            token=reader["token"],
            note="confirmed",
            proof=self.proof(card, head),
        )
        return card

    def integrate(self, card):
        key = card["id"]
        tip = self.act("integrate", key)["tip"]
        head = self.act("integrate", key, expected=tip)["integrated"]
        git(self.root, "switch", "-q", "--detach", head)
        return self.act("verify", key, proof=self.proof(card, head))

    def test_aggregate_follows_unrelated_merges_and_reopens_with_original_scope(self):
        row = self.act("take", self.key, actor="planner", seat=2)
        children = self.act(
            "split",
            self.key,
            actor="planner",
            token=row["token"],
            parts=[
                {
                    "goal": "sum",
                    "paths": ["receipt.py"],
                    "test": "python3 -B receipt.py",
                },
                {"goal": "duplicate test", "paths": ["test_receipt.py"]},
            ],
        )["children"]
        checks = """
if __name__ == "__main__":
    assert total([("a",30,True),("a",30,True),("b",20,True)]) == 50
    try:
        total([("a",30,True),("a",31,True)])
    except ValueError:
        pass
    else:
        raise AssertionError("conflict accepted")
"""
        first = self.deliver_code(children[0], "receipt.py", IMPLEMENTATION + checks)
        self.integrate(first)
        second = self.deliver_code(children[1], "test_receipt.py", TESTS)
        self.integrate(second)
        parent = self.deliver_code(self.key)
        before = git(self.root, "rev-parse", "HEAD")
        (self.root / "other.txt").write_text("unrelated")
        git(self.root, "add", "other.txt")
        git(self.root, "commit", "-qm", "Other seat")
        git(self.root, "update-ref", "refs/heads/integration/receipts", "HEAD", before)
        accepted = self.integrate(parent)
        self.assertEqual(accepted["status"], "done")
        self.assertNotEqual(accepted["integrated"], before)
        self.act("reopen", self.key, note="new example")
        next_job = self.act("take", self.key, actor="repair", seat=8)
        self.assertNotIn("outcomes", next_job)
        self.assertNotIn("remaining", next_job)
        self.assertEqual(
            set(next_job["card"]["paths"]), {"receipt.py", "test_receipt.py"}
        )
        brief = json.loads(request(next_job)["task"].split("\n", 1)[1])
        self.assertEqual(brief["write"], parent["paths"])
        self.assertEqual(brief["children"], [])
