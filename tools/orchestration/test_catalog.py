"""Check legacy name collisions, unchanged snapshots and the post-cutover gate."""

import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from acceptance import matrix
from catalog import authored_queue, resolve
from demo import fixture
from engine import register
from gates import annotate
from gitops import git
from identity import aliases
from ledger import location, view
from migration import LEGACY, REFERENCE, compare
from projects import add_task, dump, init_project
from readiness import handoff, release
from schedule import jobs, simulate
from sources import ROOT, billing, sha, super_agent


class Catalog(unittest.TestCase):
    def test_real_readonly_slices_draft_renames_and_scope_splits(self):
        records = [*billing(), *super_agent()]
        cards = {c["id"]: c for c in records}
        mapping = {"aliases": aliases(cards), "cards": cards}
        for alias, uid in [
            ("super-agent/TASK-2005", "always-on/A01"),
            ("super-agent/TASK-2006", "always-on/A01"),
            ("billing-cny/R13-B", "billing-cny/TASK-0062"),
            ("candidate/X0249", "super-agent/TASK-3010"),
            ("ao/X0249", "super-agent/TASK-3018"),
        ]:
            self.assertEqual(resolve(mapping, alias)["uid"], uid)
        for key in ["A01", "super-agent/TASK-1804"]:
            with self.assertRaises(ValueError):
                resolve(mapping, key)
        one, two = (resolve(mapping, "super-agent/TASK-1804." + i) for i in ["1", "2"])
        self.assertIn(one["id"], two["deps"])
        self.assertNotEqual(one["test"], two["test"])
        uids = {c["uid"]: c["id"] for c in records}
        rows = matrix(ROOT, cards, uids)
        self.assertTrue(rows)
        for row in rows:
            self.assertEqual(row["waiting"], row["tasks"])
            for uid in row["tasks"]:
                self.assertIn(row["id"], cards[uids[uid]]["joint"])
        del uids[rows[0]["tasks"][0]]
        with self.assertRaisesRegex(ValueError, "有效任务"):
            matrix(ROOT, cards, uids)

    def test_comparison_resolves_only_the_allocated_placeholder(self):
        old = next(billing())
        old.update(migration="20300101000000", paths=["migrations/<序号>_add.sql"])
        new = {
            **old,
            "adapter": "billing",
            "paths": ["migrations/20300101000000_add.sql"],
        }
        inputs = {k: sha(REFERENCE[k]) if k in REFERENCE else "sample" for k in LEGACY}
        previous = {
            "heads": {"pay": "old"},
            "cards": {old["id"]: old},
            "hashes": inputs,
        }
        current = {
            "heads": previous["heads"],
            "mode": "live",
            "inputs": inputs,
            "cards": {new["id"]: new},
        }
        self.assertEqual(
            compare(previous, current)["normalizations"], {"allocatedMigration": 1}
        )
        for field, value in [
            ("head", "moved"),
            ("done", True),
            ("deps", ["bad"]),
            ("paths", ["other"]),
            ("digest", "drift"),
        ]:
            mutated = deepcopy(current)
            mutated["cards"][new["id"]][field] = value
            with self.assertRaisesRegex(ValueError, field):
                compare(previous, mutated)

    def test_delivery_requires_both_sources_ancestry_and_joint_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture(root)
            init_project("followup", root=root)
            uid = add_task(
                "followup",
                json.loads((ROOT / "docs/engineering/templates/task.json").read_text()),
                root,
            )
            git(root, "add", "docs/projects/followup")
            git(root, "commit", "-qm", "Define the follow-up task")
            git(root, "branch", "integration/unified")
            queue = authored_queue(root, "followup")
            with self.assertRaisesRegex(ValueError, "联合验收"):
                register(location(root), root, queue)
            self.assertNotIn(uid, view(location(root))["tasks"])
            tip = git(root, "rev-parse", "HEAD")
            data = {
                "mode": "live",
                "heads": {"ao": tip, "pay": tip, "main": tip},
                "cards": {
                    "pay/a": {
                        "project": "billing-cny",
                        "status": "M3_OFF",
                        "done": False,
                    }
                },
                "handoff": {"status": "READY"},
                "acceptance": [{"id": "INT-01"}, {"id": "INT-02"}],
            }
            self.assertFalse(handoff(data, root)["sourcesAccepted"])
            data["cards"]["pay/a"].update(status="VERIFIED", done=True)
            unmerged = git(
                root, "commit-tree", tip + "^{tree}", "-p", tip, "-m", "other"
            )
            data["heads"]["ao"] = unmerged
            self.assertEqual(handoff(data, root)["missingAncestors"], ["ao"])
            proof = root / "joint.json"
            sample = {
                "head": tip,
                "status": "passed",
                "checks": {"INT-01": "isolated one", "INT-02": "isolated two"},
            }
            proof.write_text(dump(sample))
            with self.assertRaisesRegex(ValueError, "未归集"):
                release(data, proof, root)
            data["heads"]["ao"] = tip
            cutover = release(data, proof, root)
            self.assertEqual(cutover["tip"], tip)
            self.assertEqual(
                register(location(root), root, queue, cutover=cutover), [uid]
            )
            self.assertEqual(register(location(root), root, queue), [uid])
            self.assertEqual(view(location(root))["tasks"][uid]["card"]["cutover"], tip)
            with self.assertRaisesRegex(ValueError, "交接记录"):
                register(
                    location(root), root, queue, cutover={**cutover, "tip": unmerged}
                )
            for change in [
                {"head": unmerged},
                {"checks": {"INT-01": "one"}},
                {"status": "blocked"},
            ]:
                proof.write_text(dump({**sample, **change}))
                with self.assertRaises(ValueError):
                    release(data, proof, root)

    def test_new_work_follows_both_lines_even_with_advance_preparation(self):
        common = {
            "minutes": 80,
            "status": "PENDING",
            "phase": "M1",
            "done": False,
            "paths": [],
            "deps": [],
        }
        cards = {
            "pay/a": {**common, "adapter": "billing"},
            "ao/b": {**common, "adapter": "native", "status": "pendingCI"},
            "candidate/x": {**common, "adapter": "increment", "deps": ["ao/b"]},
            "next/c": {**common, "adapter": "tasks", "branch": "integration/unified"},
            "other/d": {**common, "adapter": "tasks", "branch": "integration/other"},
        }
        self.assertEqual(annotate(cards), {"joint-handoff": 1})
        work = jobs(cards, dynamic=True, advance=True)
        timed = {
            k: (start, stop) for start, stop, seat, k in simulate(work)["timeline"]
        }
        self.assertNotIn("next/c/contract", work)
        self.assertEqual(timed["other/d/build"][0], 0)
        self.assertGreaterEqual(
            timed["next/c/build"][0],
            max(timed[k + "/close"][1] for k in ["pay/a", "candidate/x"]),
        )
        for k in ("pay/a", "ao/b", "candidate/x"):
            cards[k]["done"] = True
        self.assertEqual(annotate(cards, cutover={"tip": "approved"}), {})
        cards["next/c"]["status"] = "review"
        cards["other/d"]["status"] = "integrated"
        self.assertEqual(
            set(jobs(cards)), {"next/c/review", "next/c/close", "other/d/close"}
        )
