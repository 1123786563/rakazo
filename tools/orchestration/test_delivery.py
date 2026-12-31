import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from queue_prep import event
from schedule import graph, jobs, packets, simulate


class Delivery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        (self.folder / "plan.json").write_text(
            json.dumps({"packets": [{"id": str(i)} for i in range(20)]})
        )

    def test_lease_recovery_and_independent_review(self):
        def take(n):
            return event(self.folder, "take", n, now=1)

        with ThreadPoolExecutor(20) as pool:
            leases = list(pool.map(take, range(1, 21)))
        self.assertEqual(len({p["packet"]["id"] for p in leases}), 20)
        self.assertEqual(take(1), leases[0])
        with self.assertRaises(ValueError):
            take(21)

        def act(cmd, actor, token="", now=1802):
            return event(self.folder, cmd, actor, token, "evidence", now)

        new = act("take", 1)
        with self.assertRaises(ValueError):
            act("submit", 1, leases[0]["token"])
        with self.assertRaises(ValueError):
            act("approve", 1, new["token"])
        act("submit", 1, new["token"])
        self.assertNotEqual(act("take", 1)["packet"], new["packet"])
        # SQLite can assign the first packet to any contender. Even after expiry,
        # that previous author may not review the replacement's work.
        previous = next(
            i for i, r in enumerate(leases, 1) if r["packet"] == new["packet"]
        )
        if previous != 1:
            self.assertNotEqual(act("take", previous)["packet"], new["packet"])
        reviewer, fixer = [i for i in range(2, 6) if i != previous][:2]
        review = act("take", reviewer)
        self.assertEqual(review["packet"], new["packet"])
        act("return", reviewer, review["token"])
        retry = act("take", fixer)
        self.assertEqual(retry["feedback"], "evidence")
        act("submit", fixer, retry["token"])
        act("approve", reviewer, act("take", reviewer)["token"])
        self.assertEqual(sum(r["state"] == "closed" for r in act("status", 0)), 1)

    def test_no_simultaneous_writers_or_self_review(self):
        work = {
            "a/build": (10, set(), {"shared"}),
            "b/build": (4, set(), {"shared"}),
            "a/review": (2, {"a/build"}, set()),
            "c/build": (5, set(), {"other"}),
        }
        t = {k: (start, end, n) for start, end, n, k in simulate(work)["timeline"]}
        self.assertGreaterEqual(t["b/build"][0], t["a/build"][1])
        self.assertEqual(t["c/build"][0], 0)
        self.assertNotEqual(t["a/build"][2], t["a/review"][2])

    def test_reject_invalid_graph(self):
        for invalid in [["missing"], ["a"]]:
            with self.assertRaises(ValueError):
                graph({"a": {"deps": invalid, "done": False}})

    def test_split_requires_child_reviews_then_parent_synthesis(self):
        def act(cmd, actor, token="", note="proof"):
            return event(self.folder, cmd, actor, token, note)

        original = act("take", 1)
        act("split", 1, original["token"], "contract\nnegative")
        for i in range(2):
            child = act("take", 2)
            self.assertEqual(child["packet"]["write"], [])
            act("submit", 2, child["token"])
            review = act("take", 3)
            act("approve", 3, review["token"])
            self.assertEqual(
                act("status", 0)[0]["state"], "waiting" if i == 0 else "prepare"
            )
        parent = act("take", 1)
        self.assertEqual(parent["packet"], original["packet"])
        self.assertEqual(len(json.loads(parent["result"])), 2)

    def test_snapshot_drift(self):
        event(self.folder, "take", 1)
        with (self.folder / "plan.json").open("a") as f:
            f.write(" ")
        with self.assertRaises(ValueError):
            event(self.folder, "take", 2)

    def test_billing_handoff_hold_and_migration_order(self):
        ordinary = {
            "status": "PENDING",
            "phase": "M1",
            "deps": [],
            "done": False,
            "paths": [],
            "minutes": 100,
            "owner": "C",
            "holds": [],
        }
        cards = {
            "pay/a": dict(ordinary, status="AWAITING_HANDOFF"),
            "pay/b": dict(ordinary, migration="2", migrationAfter="pay/a"),
            "pay/c": dict(ordinary, holds=["dispatch-hold"], dispatchHold="blocked"),
        }
        work = jobs(cards, advance=True)
        self.assertNotIn("pay/a/build", work)
        self.assertEqual(work["pay/b/build"][1], {"pay/a/close"})
        self.assertNotIn("pay/b/contract", work)
        self.assertEqual(
            [p["parent"] for p in packets(cards, {"pay": "base"}, {})], ["pay/a"]
        )
