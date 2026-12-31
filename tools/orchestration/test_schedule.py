"""Scheduler invariants. Independent checks read only the returned timeline and work."""

import itertools
import unittest
from collections import defaultdict

from milestones import capacity, checkpoints
from schedule import graph, jobs, simulate


def card(**kw):
    base = {
        "project": "demo",
        "module": "scope",
        "title": "t",
        "phase": "M1",
        "status": "PENDING",
        "done": False,
        "minutes": 100,
        "paths": [],
        "deps": [],
    }
    return dict(base, **kw)


def cards_of(*rows):
    return {c["id"]: c for c in rows}


def overlaps(a, b):
    return a[0] < b[1] and b[0] < a[1]


def actors(result, lane):
    return {a for _, _, a, k in result["timeline"] if k.startswith(lane)}


def token_conflict(a, b):
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def verify(test, work, result, seats=20):
    """Assert precedence, seat, exclusivity and independent-review rules on a timeline."""
    t = {k: (s, e, a) for s, e, a, k in result["timeline"]}
    test.assertEqual(len(t), len(result["timeline"]), "duplicate job")
    test.assertEqual(set(t), set(work))
    for k, (s, _e, actor) in t.items():
        test.assertTrue(1 <= actor <= seats, (k, actor))
        for d in work[k][1]:
            test.assertGreaterEqual(s, t[d][1], (k, d))
    by_actor = defaultdict(list)
    for k, (s, e, actor) in t.items():
        by_actor[actor].append((s, e, k))
    for intervals in by_actor.values():
        intervals.sort()
        for a, b in itertools.pairwise(intervals):
            test.assertFalse(overlaps(a, b), (a, b))
    items = sorted(t.items(), key=lambda kv: kv[1][0])
    for i, (k, iv) in enumerate(items):
        for j, jv in items[i + 1 :]:
            if jv[0] >= iv[1]:
                break
            ka, kb = work[k][2], work[j][2]
            for a in ka:
                for b in kb:
                    if ":" not in a and ":" not in b:
                        test.assertFalse(token_conflict(a, b), (k, j, a, b))
                    else:
                        test.assertNotEqual(a, b, (k, j))
    for k in t:
        if k.endswith("/review") and k[:-7] + "/build" in t:
            test.assertNotEqual(t[k][2], t[k[:-7] + "/build"][2], k)
    return t


def small():
    a = card(id="demo/a", project="demo", minutes=60, paths=["src/a.ts"], branch="b1")
    b = card(
        id="demo/b",
        project="demo",
        minutes=60,
        paths=["src/b.ts"],
        owner="u1",
        branch="b2",
    )
    c = card(
        id="demo/c",
        project="demo",
        minutes=60,
        paths=["src/c.ts"],
        owner="u1",
        branch="b2",
    )
    d = card(
        id="pay/d",
        minutes=60,
        paths=["src/d.ts"],
        owner="A",
        deps=["demo/b"],
    )
    return cards_of(a, b, c, d)


class Scheduler(unittest.TestCase):
    def test_legacy_shape_and_candidate_integration_lane(self):
        cards = {
            "pay/a": card(id="pay/a", paths=["x.py"], owner="A"),
            "candidate/X1": card(
                id="candidate/X1", status="pendingCI", minutes=500, paths=["y.py"]
            ),
        }
        w = jobs(cards)
        self.assertEqual(w["pay/a/build"], (100, set(), {"x.py", "pay-owner:A"}))
        self.assertEqual(w["pay/a/review"], (15, {"pay/a/build"}, set()))
        self.assertEqual(w["pay/a/close"], (3, {"pay/a/review"}, {"merge:pay"}))
        self.assertNotIn("candidate/X1/build", w)
        self.assertNotIn("candidate/X1/review", w)
        # pendingCI close verifies CI evidence only: no build, review or merge lock.
        self.assertEqual(w["candidate/X1/close"], (15, set(), set()))
        w = jobs(
            cards_of(
                card(id="candidate/X2"),
                card(id="ao/X3"),
                card(id="pay/X4"),
            )
        )
        self.assertEqual(w["candidate/X2/close"][2], w["ao/X3/close"][2])
        self.assertNotEqual(w["ao/X3/close"][2], w["pay/X4/close"][2])

    def test_pending_ci_and_handoff_are_not_redone_in_any_scenario(self):
        cards = cards_of(
            card(id="p/ci", status="pendingCI", minutes=900, paths=["a.py"]),
            card(
                id="p/early",
                status="AWAITING_HANDOFF",
                minutes=900,
                phase="M1",
                paths=["b.py"],
            ),
            card(id="p/rev", status="REVIEWING", minutes=900, paths=["c.py"]),
            card(id="p/impl", status="IMPLEMENTED", minutes=900, paths=["d.py"]),
            card(id="p/done", status="PENDING", done=True, minutes=900),
        )
        for kw in (
            {},
            {"dynamic": True},
            {"speed": 0.3, "advance": True, "dynamic": True},
        ):
            w = jobs(cards, **kw)
            names = {n for n in w if n.endswith(("/build", "/contract"))}
            self.assertEqual(names, set())
            self.assertEqual(
                sorted(w),
                [
                    "p/ci/close",
                    "p/early/close",
                    "p/early/review",
                    "p/impl/close",
                    "p/impl/review",
                    "p/rev/close",
                    "p/rev/review",
                ],
            )
            self.assertEqual(sum(v[0] for v in w.values()), 3 * 18 + 15)
            r = simulate(w, seats=4)
            # Four jobs fit at once, then the three same-branch closes serialise:
            # 15 + 3 + 3 + 3.
            self.assertEqual(r["minutes"], 24)
            self.assertEqual(r["peak"], 4)
            self.assertEqual(r["reviewWaitMinutes"], 0)
            verify(self, w, r, seats=4)

    def test_owner_serialization_is_the_only_dynamic_change(self):
        cards = small()
        cons = jobs(cards)
        dyn = jobs(cards, dynamic=True)
        self.assertEqual(set(cons), set(dyn))
        for k in cons:
            self.assertEqual(cons[k][0], dyn[k][0])
            self.assertEqual(cons[k][1], dyn[k][1])
        t_cons = simulate(cons)["timeline"]
        t_dyn = simulate(dyn)["timeline"]
        self.assertEqual(
            sum(x[1] - x[0] for x in t_cons), sum(x[1] - x[0] for x in t_dyn)
        )
        s_cons = {(k): (s, e, a) for s, e, a, k in t_cons}
        s_dyn = {k: (s, e, a) for s, e, a, k in t_dyn}
        # Same pay-owner blocks demo/b and demo/c in conservative only.
        self.assertFalse(overlaps(s_cons["demo/b/build"], s_cons["demo/c/build"]))
        self.assertTrue(overlaps(s_dyn["demo/b/build"], s_dyn["demo/c/build"]))
        # Hard constraints survive in dynamic: dependency, path, merge, review.
        self.assertGreaterEqual(s_dyn["pay/d/build"][0], s_dyn["demo/b/close"][1])
        cards["demo/c"]["paths"] = ["src/b.ts"]
        verify(self, jobs(cards, dynamic=True), simulate(jobs(cards, dynamic=True)))
        verify(self, jobs(cards), simulate(jobs(cards)))

    def test_owner_optional_and_non_pay_owner_token(self):
        w = jobs(cards_of(card(id="x/1", owner="bob"), card(id="x/2", owner="bob")))
        self.assertIn("owner:bob", w["x/1/build"][2])
        no_owner = jobs(cards_of(card(id="x/1"), card(id="x/2")))
        self.assertEqual(no_owner["x/1/build"][2], set())
        t = {k: (s, e) for s, e, _, k in simulate(w, seats=4)["timeline"]}
        self.assertFalse(overlaps(t["x/1/build"], t["x/2/build"]))

    def test_branch_exclusion_and_named_resources(self):
        cards = cards_of(
            card(id="p/a", minutes=30, branch="feature/x"),
            card(id="p/b", minutes=30, branch="feature/x"),
            card(id="p/c", minutes=30, branch="feature/y"),
        )
        t = verify(self, jobs(cards), simulate(jobs(cards)), seats=20)
        self.assertTrue(overlaps(t["p/a/build"], t["p/b/build"]))
        self.assertFalse(overlaps(t["p/a/close"], t["p/b/close"]))
        self.assertTrue(overlaps(t["p/a/close"], t["p/c/close"]))

    def test_slash_branch_names_are_not_ancestor_paths(self):
        cards = cards_of(
            card(id="p/a", minutes=30, branch="feature"),
            card(id="p/b", minutes=30, branch="feature/x"),
        )
        t = {k: (s, e) for s, e, _, k in simulate(jobs(cards))["timeline"]}
        self.assertTrue(overlaps(t["p/a/close"], t["p/b/close"]))

    def test_named_resources_serialize_across_projects_even_when_dynamic(self):
        res = cards_of(
            card(id="one/a", project="one", resources=["docker"], paths=["p1"]),
            card(
                id="two/b",
                project="two",
                owner="z",
                resources=["docker"],
                paths=["p2"],
            ),
            card(id="two/c", project="two", resources=["browser"], paths=["p3"]),
        )
        w = jobs(res, dynamic=True)
        r = simulate(w, seats=5)
        verify(self, w, r, seats=5)
        t = {k: (s, e, a) for s, e, a, k in r["timeline"]}
        self.assertFalse(overlaps(t["one/a/build"], t["two/b/build"]))
        self.assertTrue(overlaps(t["one/a/build"], t["two/c/build"]))
        # Same named resource serializes even across different projects, paths, owners.
        res = cards_of(
            card(id="one/a", project="one", resources=["docker"], paths=["p1"]),
            card(
                id="two/b",
                project="two",
                owner="z",
                resources=["docker"],
                paths=["p2"],
            ),
            card(id="two/c", project="two", resources=["browser"], paths=["p3"]),
        )
        w = jobs(res, dynamic=True)
        r = simulate(w, seats=5)
        t = {k: (s, e, a) for s, e, a, k in r["timeline"]}
        self.assertFalse(overlaps(t["one/a/build"], t["two/b/build"]))
        self.assertTrue(overlaps(t["one/a/build"], t["two/c/build"]))

    def test_directory_boundary_paths_both_directions(self):
        # Whichever side is held first, a directory scope and a file below it never
        # overlap, while a sibling that merely shares a string prefix runs in parallel.
        for held, late, held_path, late_path in [
            ("p/a-deep", "p/z-dir", "packages/a/sub/f.ts", "packages/a/"),
            ("p/a-dir", "p/z-deep", "packages/a/", "packages/a/sub/f.ts"),
        ]:
            cards = cards_of(
                card(id=held, minutes=40, paths=[held_path]),
                card(id=late, minutes=40, paths=[late_path]),
                card(id="p/y-sibling", minutes=40, paths=["packages/ab/f.ts"]),
            )
            w = jobs(cards, dynamic=True)
            r = simulate(w, seats=20)
            verify(self, w, r, seats=20)
            t = {k: (s, e) for s, e, _, k in r["timeline"]}
            self.assertEqual((t[held + "/build"][0], t["p/y-sibling/build"][0]), (0, 0))
            self.assertEqual(t[late + "/build"][0], t[held + "/build"][1])

    def test_migration_after_and_advance_keep_gates(self):
        cards = cards_of(
            card(id="pay/m1", migration="20270101000001", minutes=100),
            card(
                id="pay/m2",
                migration="20270101000002",
                migrationAfter="pay/m1",
                minutes=100,
            ),
        )
        for kw in ({"dynamic": True}, {"dynamic": True, "advance": True}):
            t = verify(
                self, jobs(cards, **kw), simulate(jobs(cards, **kw), seats=20), seats=20
            )
            self.assertGreaterEqual(t["pay/m2/build"][0], t["pay/m1/close"][1])

    def test_advance_split_moves_effort_behind_the_same_gates(self):
        base = card(id="p/blocked", minutes=100, deps=["p/gate"])
        cards = cards_of(card(id="p/gate"), base)
        w = jobs(cards, advance=True)
        # 30 of 100 minutes move into two read-only jobs that may start before the gate.
        self.assertEqual(w["p/blocked/build"][0], 70)
        self.assertEqual(w["p/blocked/negative"], (15, set(), set()))
        self.assertEqual(
            w["p/blocked/build"][1],
            {"p/gate/close", "p/blocked/contract", "p/blocked/negative"},
        )

        def split(**extra):
            rows = cards_of(card(id="p/gate"), dict(base, **extra))
            return {
                k
                for k in jobs(rows, advance=True)
                if k.endswith(("/contract", "/negative"))
            }

        # Nothing moves off a held card, a migration, a later phase, a short card or an
        # unblocked card.
        self.assertEqual(split(dispatchHold="paused"), set())
        self.assertEqual(split(migration="20270101000001"), set())
        self.assertEqual(split(phase="M2"), set())
        self.assertEqual(split(minutes=40), set())
        self.assertEqual(split(deps=[]), set())
        self.assertEqual(
            split(minutes=41), {"p/blocked/contract", "p/blocked/negative"}
        )

    def test_readonly_preparation_review_costs_time_and_uses_a_fresh_seat(self):
        cards = cards_of(card(id="p/gate"), card(id="p/next", deps=["p/gate"]))
        base = simulate(jobs(cards, advance=True), seats=3)
        work = jobs(cards, advance=True, review_prep=True)
        result = simulate(work, seats=3, review_limit=1)
        timeline = verify(self, work, result, seats=3)
        self.assertEqual(result["load"], base["load"] + 30)
        self.assertEqual(result["reviewPeak"], 1)
        at_48 = capacity(cards, result)
        self.assertEqual(
            at_48["tasks"] - at_48["late"], checkpoints(cards, result)[-1]["closed"]
        )
        self.assertEqual(at_48["extraReviews"], 2)
        self.assertEqual(
            capacity(cards, result, hours=1)["remainingByProject"], {"demo": 2}
        )
        for step in ["p/next/contract", "p/next/negative"]:
            self.assertNotEqual(timeline[step][2], timeline[step + "-review"][2])
            self.assertLessEqual(
                timeline[step + "-review"][1], timeline["p/next/build"][0]
            )

    def test_m3_speed_and_finished_migration_predecessor(self):
        cards = cards_of(
            card(id="p/last", phase="M3"),
            card(id="p/next", migrationAfter="p/old"),
            card(id="p/old", done=True),
        )
        w = jobs(cards)
        self.assertIn("p/last/build", w)
        self.assertNotIn("p/last/build", jobs(cards, m3=False))
        self.assertNotIn("p/old/build", w)
        self.assertEqual(w["p/next/build"], (100, set(), set()))
        self.assertEqual(jobs(cards, speed=0.5)["p/next/build"][0], 50)
        self.assertEqual(jobs(cards, speed=0.75)["p/next/build"][0], 75)

    def test_metrics_review_wait_peak_and_utilization(self):
        work = {
            "a/build": (10, set(), {"pa"}),
            "a/review": (5, {"a/build"}, set()),
            "a/close": (2, {"a/review"}, {"merge:a"}),
            "b/build": (10, set(), {"pb"}),
            "b/review": (5, {"b/build"}, set()),
            "b/close": (2, {"b/review"}, {"merge:b"}),
            "c/build": (10, set(), {"pc"}),
            "c/review": (5, {"c/build"}, set()),
            "c/close": (2, {"c/review"}, {"merge:c"}),
        }
        r = simulate(work, seats=3)
        verify(self, work, r, seats=3)
        self.assertEqual(r["minutes"], 22)
        self.assertEqual(r["criticalMinutes"], 17)
        self.assertEqual(r["load"], 51)
        self.assertEqual(r["peak"], 3)
        self.assertEqual(r["reviewWaitMinutes"], 5)
        self.assertAlmostEqual(r["utilization"], 51 / 66)
        self.assertIn(r["critical"][0], {"a", "b", "c"})
        # Review wait equals review start minus its build end on the returned timeline.
        t = {k: (s, e) for s, e, _, k in r["timeline"]}
        wait = sum(
            t[k][0] - t[k[:-7] + "/build"][1] for k in t if k.endswith("/review")
        )
        self.assertEqual(wait, r["reviewWaitMinutes"])
        self.assertAlmostEqual(
            r["utilization"], sum(e - s for s, e in t.values()) / (3 * r["minutes"])
        )

    def test_metrics_from_jobs_match_timeline_waits(self):
        cards = small()
        w = jobs(cards)
        r = simulate(w, seats=6)
        verify(self, w, r, seats=6)
        t = {k: (s, e) for s, e, _, k in r["timeline"]}
        self.assertEqual(
            r["reviewWaitMinutes"],
            sum(
                t[k][0] - max(t[d][1] for d in w[k][1])
                for k in t
                if k.endswith("/review")
            ),
        )
        self.assertLessEqual(r["peak"], 6)
        self.assertLessEqual(r["utilization"], 1.0)
        self.assertAlmostEqual(r["utilization"], r["load"] / (6 * r["minutes"]))

    def test_seat_limits_and_fixed_pool_split(self):
        rows = [
            card(id=f"pay/a{i}", paths=[f"pa{i}"], branch=f"p{i}") for i in range(6)
        ]
        rows += [
            card(id=f"ao/x{i}", paths=[f"xa{i}"], branch=f"x{i}") for i in range(6)
        ]
        cards = cards_of(*rows)
        w = jobs(cards)
        for seats in (4, 7, 10, 20):
            r = simulate(w, seats=seats)
            verify(self, w, r, seats=seats)
            self.assertLessEqual(r["peak"], seats)
        # One pool: pay also draws seats from the upper half.
        r = simulate(w, seats=20)
        self.assertGreaterEqual(max(actors(r, "pay/")), 11)
        # 10/10: pay stays on seats 1-6, ao on 11-16.
        rf = simulate(w, seats=20, fixed=True)
        verify(self, w, rf, seats=20)
        self.assertEqual((max(actors(rf, "pay/")), min(actors(rf, "ao/"))), (6, 11))
        # An odd seat count splits 5/6.
        rf = simulate(w, seats=11, fixed=True)
        verify(self, w, rf, seats=11)
        self.assertEqual((max(actors(rf, "pay/")), min(actors(rf, "ao/"))), (5, 6))
        # A lane prefix gives that lane the lower half instead.
        rl = simulate(w, seats=20, fixed="ao")
        self.assertEqual(max(actors(rl, "ao/")), 6)
        self.assertEqual(min(actors(rl, "pay/")), 11)

    def test_graph_and_jobs_reject_bad_inputs(self):
        with self.assertRaises(ValueError):
            graph({"a": {"deps": ["missing"], "done": False}})
        with self.assertRaises(ValueError):
            jobs(
                {
                    "a": {
                        "deps": ["missing"],
                        "done": False,
                        "status": "PENDING",
                        "minutes": 1,
                    }
                }
            )
        with self.assertRaises(ValueError):
            jobs(
                cards_of(
                    card(id="a", migrationAfter="ghost"),
                )
            )


if __name__ == "__main__":
    unittest.main()


class Capacity(unittest.TestCase):
    def test_separate_limits_do_not_serialize_other_work(self):
        work = {f"aa/{i}/build": (10, set(), set()) for i in range(3)}
        db = set(work)
        work["x/f/build"] = (5, set(), set())
        for i in range(3):
            work[f"aa/{i}/review"] = (14, {f"aa/{i}/build"}, set())
        r = simulate(work, 4, db_jobs=db, db_limit=1, review_limit=1)
        t = verify(self, work, r, 4)
        self.assertEqual((t["x/f/build"][0], r["dbPeak"], r["reviewPeak"]), (0, 1, 1))
        self.assertEqual(r["dbWaitMinutes"], 30)
        self.assertGreater(r["reviewBacklog"], 0)
        self.assertEqual(r["minutes"], 52)
        self.assertLess(simulate(work, 4)["minutes"], r["minutes"])
