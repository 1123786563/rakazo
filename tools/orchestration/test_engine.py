"""Exercise production transitions in disposable repositories and SQLite journals."""

import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from breakdown import assess
from catalog import authored_queue
from demo import IMPLEMENTATION, TESTS, demo, fixture, run_suite
from dispatch import batch, request
from engine import change, register
from gitops import git
from ledger import location, view
from projects import add_task, init_project, validate_task
from sources import ROOT, read


def study(key):
    return {
        "id": key,
        "title": "核对反例",
        "project": "x",
        "priority": 10,
        "paths": [],
        "resources": [],
        "mode": "study",
        "base": "ref",
        "deps": [],
        "test": "read",
    }


class Journal(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.path = self.root / "events.sqlite"

    def act(self, cmd, key=None, **kwargs):
        return change(self.root, self.path, cmd, key, **kwargs)

    def test_twenty_simultaneous_assignments_share_one_limit(self):
        register(self.path, self.root, [study(f"prep/{i}") for i in range(30)])
        with ThreadPoolExecutor(20) as pool:
            jobs = list(
                pool.map(
                    lambda n: self.act("take", actor=f"worker-{n}", seat=n),
                    range(1, 21),
                )
            )
        self.assertEqual(len({j["id"] for j in jobs}), 20)
        self.assertFalse(batch(self.root, self.path, 20))
        with self.assertRaises(ValueError):
            self.act("take", actor="overflow", seat=21)
        self.assertNotIn("token", json.dumps(view(self.path)))
        for j in jobs:
            self.assertNotIn(j["token"], json.dumps(request(j)))
        one = jobs[0]
        self.act(
            "bind", one["id"], actor=one["actor"], token=one["token"], note="receipt-1"
        )
        self.assertEqual(
            self.act("take", actor=one["actor"], seat=1)["thread"], "receipt-1"
        )

    def test_native_actors_and_new_work_share_the_same_twenty_seats(self):
        register(self.path, self.root, [study(f"p/{n}") for n in range(25)])
        self.act("reserve", seat=3, note="legacy-claim")
        with self.assertRaisesRegex(ValueError, "原生任务"):
            self.act("take", actor="test", seat=3)
        seats = {r["seat"] for r in batch(self.root, self.path, 20)}
        self.assertEqual(seats, set(range(1, 21)) - {3})
        with self.assertRaisesRegex(ValueError, "占用"):
            self.act("reserve", seat=1, note="double assignment")
        self.act("vacate", seat=3, note="closed")
        self.assertEqual([r["seat"] for r in batch(self.root, self.path, 20)], [3])

    def test_expiration_requires_recovery_and_stale_writers_cannot_finish(self):
        register(self.path, self.root, [study("a")])
        first = self.act("take", "a", actor="old", seat=1, now=2)
        self.assertIsNone(self.act("take", actor="new", seat=2, now=2000))
        self.act("recover", "a", note="旧任务已终止", now=2000)
        self.act("pause")
        with self.assertRaises(ValueError):
            self.act("take", actor="new", seat=2)
        self.act("resume")
        second = self.act("take", actor="new", seat=2)
        with self.assertRaises(ValueError):
            self.act("submit", "a", actor="old", token=first["token"], note="迟到结果")
        self.act("submit", "a", actor="new", token=second["token"], note="核对通过")
        self.assertIsNone(self.act("take", actor="old", seat=3))
        reviewer = self.act("take", actor="reviewer", seat=4)
        self.act(
            "reject", "a", actor="reviewer", token=reviewer["token"], note="缺反例"
        )
        self.assertEqual(self.act("take", actor="new", seat=1)["feedback"], "缺反例")

    def test_atomic_split_and_collapse(self):
        register(self.path, self.root, [study("a")])
        work = self.act("take", actor="writer", seat=2)

        def split(parts):
            return self.act(
                "split", "a", actor="writer", token=work["token"], parts=parts
            )

        with self.assertRaises(ValueError):
            split([{"goal": "独立核对"}, {"goal": "越权", "paths": ["file"]}])
        self.assertEqual(len(view(self.path)["tasks"]), 1)
        split([{"goal": "核对来源"}, {"goal": "反例"}])
        self.act("collapse", "a", note="可复用相同夹具")
        self.assertEqual(
            [r["status"] for r in view(self.path)["tasks"].values()].count("cancelled"),
            2,
        )
        self.assertEqual(self.act("take", actor="w2", seat=3)["id"], "a")

    def test_split_accounts_for_extra_reviews_merges_and_shared_resources(self):
        card = {
            **study("demo"),
            "minutes": 200,
            "mode": "code",
            "paths": ["one", "two", "third"],
        }
        parts = [
            {"goal": "scope one", "paths": ["one"], "minutes": 90},
            {"goal": "scope two", "paths": ["two"], "minutes": 90},
        ]
        estimate = assess(card, parts, 20)
        self.assertEqual(estimate["recommendation"], "split")
        self.assertGreater(estimate["savedMinutes"], 0)
        self.assertEqual(estimate["remainingPaths"], ["third"])
        self.assertEqual(estimate["addedSeatMinutes"], 2 * (5 + 15 + 3 + 15) + 5)
        blocked = assess({**card, "resources": ["one-writer"]}, parts, 20)
        self.assertEqual(blocked["recommendation"], "keep")
        self.assertEqual(blocked["serializedWriters"], 2)
        for update in [{"paths": ["one"]}, {"minutes": False}, {"minutes": 0}]:
            with self.assertRaises(ValueError):
                assess(card, [parts[0], {**parts[1], **update}], 20)

    def test_batch_is_idempotent_and_honors_dependencies(self):
        register(self.path, self.root, [study("a"), {**study("b"), "deps": ["a"]}])
        preview = batch(self.root, self.path, 20, dry_run=True)
        self.assertEqual([x["id"] for x in preview], ["a"])
        self.assertNotIn("token", preview[0])
        self.assertEqual(len(view(self.path)["events"]), 2)
        first = batch(self.root, self.path, 20)
        self.assertEqual([r["id"] for r in first], ["a"])
        self.assertEqual(batch(self.root, self.path, 20), [])
        self.assertEqual(
            first[0]["delegate"]["target"]["providerInstanceId"], "claudeAgent"
        )
        submit = first[0]
        self.act(
            "submit", "a", actor=submit["actor"], token=submit["token"], note="提交"
        )
        second = batch(self.root, self.path, 20)
        self.assertEqual(second[0]["delegate"]["role"], "review")
        self.assertNotEqual(first[0]["seat"], second[0]["seat"])
        self.act(
            "approve",
            "a",
            actor=second[0]["actor"],
            token=second[0]["token"],
            note="复核完成",
        )
        self.assertEqual(batch(self.root, self.path, 20)[0]["id"], "b")
        with self.assertRaises(ValueError):
            self.act("reopen", "a", note="发现失效证据")


class Workflow(unittest.TestCase):
    def test_example_runs_production_path(self):
        report = demo()
        self.assertEqual(report["status"], "done")
        self.assertEqual(report["splitAdvice"]["recommendation"], "keep")
        self.assertLess(report["splitAdvice"]["savedMinutes"], 0)
        self.assertNotEqual(report["integrated"], report["head"])
        self.assertEqual(
            report["events"],
            ["register", "take", "submit", "take", "approve", "integrate", "verify"],
        )

    def test_bad_evidence_or_branch_motion_preserves_approved_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            key = fixture(root)
            path = location(root)

            def act(command, **kw):
                return change(root, path, command, key, **kw)

            row = act("take", actor="writer", seat=1)
            (root / "receipt.py").write_text(IMPLEMENTATION)
            (root / "test_receipt.py").write_text(TESTS)
            git(root, "add", "receipt.py", "test_receipt.py")
            git(root, "commit", "-qm", "Example")
            head = git(root, "rev-parse", "HEAD")
            proof = run_suite(root, key, head, "implementation")

            def submit(sha):
                return act(
                    "submit", head=sha, actor="writer", token=row["token"], proof=proof
                )

            (root / "extra").write_text("unrelated")
            git(root, "add", "extra")
            git(root, "commit", "-qm", "Unexpected scope")
            with self.assertRaisesRegex(ValueError, "范围"):
                submit(git(root, "rev-parse", "HEAD"))
            original = proof.read_text()
            proof.write_text(original.replace(head, row["base"]))
            with self.assertRaisesRegex(ValueError, "回执"):
                submit(head)
            proof.write_text(original)
            submit(head)
            rev = act("take", actor="independent", seat=2)
            with self.assertRaisesRegex(ValueError, "独立"):
                act(
                    "approve",
                    actor="independent",
                    token=rev["token"],
                    proof=proof,
                    note="复用提交回执",
                )
            independent = run_suite(root, key, head, "review")
            act(
                "approve",
                proof=independent,
                actor="independent",
                token=rev["token"],
                note="复核了重复收据",
            )
            preview = act("integrate")
            other = git(
                root,
                "commit-tree",
                row["base"] + "^{tree}",
                "-p",
                row["base"],
                "-m",
                "Another job",
            )
            git(
                root,
                "update-ref",
                "refs/heads/integration/receipts",
                other,
                preview["tip"],
            )
            with self.assertRaisesRegex(ValueError, "移动"):
                act("integrate", expected=preview["tip"])
            self.assertEqual(view(path)["tasks"][key]["status"], "approved")
            self.assertEqual(git(root, "rev-parse", "integration/receipts"), other)
            act("integrate", expected=other)
            with self.assertRaisesRegex(ValueError, "回执"):
                act("verify", proof=proof)
            self.assertEqual(view(path)["tasks"][key]["status"], "integrated")

    def test_new_project_can_depend_on_another_authored_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            task = read(ROOT / "docs/engineering/templates/task.json")
            init_project("alpha", root=root)
            init_project("beta", root=root)
            a = add_task("alpha", task, root)
            b = add_task("beta", {**task, "deps": [a]}, root)
            self.assertEqual(authored_queue(root, "beta")[0]["id"], b)
            self.assertEqual(authored_queue(root, "beta")[0]["deps"], [a])
            for bad in [
                "../secret",
                "/absolute",
                ".git/config",
                "a/../../etc",
                "x/*",
                "a/.env.local",
            ]:
                with self.assertRaises(ValueError):
                    validate_task({**task, "paths": [bad]})
