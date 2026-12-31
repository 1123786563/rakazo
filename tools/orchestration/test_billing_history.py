import copy
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from billing_history import attach

C1 = "1" * 40
C2 = "2" * 40
BASE = "b" * 40
AFTER = "c" * 40
T0 = "2026-12-30T00:00:00+00:00"
T1 = "2026-12-30T01:00:00+00:00"
T2 = "2026-12-30T02:00:00+00:00"
T3 = "2026-12-30T03:00:00+00:00"
SNAP_AT = "2026-12-30T03:30:00+00:00"


class BillingHistory(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name) / "rakazo-pay"
        (self.state / "receipts").mkdir(parents=True)

    def receipt(self, name="review.json"):
        path = self.state / "receipts" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('{"verdict": "ok"}', encoding="utf-8")
        return "receipts/" + name

    def write(
        self,
        cp_cards,
        events,
        merges=(),
        aux=(),
        with_csv=True,
        cp_at=SNAP_AT,
        extra_lines=(),
    ):
        cp = {
            "summary": {"at": cp_at, "head": AFTER, "issues": []},
            "cards": cp_cards,
        }
        (self.state / "checkpoint.json").write_text(json.dumps(cp), encoding="utf-8")
        lines = [json.dumps(e) for e in events] + list(extra_lines)
        (self.state / "events.jsonl").write_text(
            "".join(line + "\n" for line in lines), encoding="utf-8"
        )
        mhead = "卡号,提交,合入前,合入后\n"
        mrows = "".join(
            f"{m['卡号']},{m['提交']},{m['合入前']},{m['合入后']}\n" for m in merges
        )
        (self.state / "merges.csv").write_text(
            "\ufeff" + mhead + mrows, encoding="utf-8"
        )
        if with_csv:
            chead = "card,status,commit\n"
            crows = "".join(
                f"{k},{r['status']},{r.get('commit') or ''}\n"
                for k, r in cp_cards.items()
            )
            (self.state / "checkpoint.csv").write_text(
                "\ufeff" + chead + crows, encoding="utf-8"
            )
        (self.state / "parallel-reviews.jsonl").write_text(
            "".join(json.dumps(r) + "\n" for r in aux), encoding="utf-8"
        )

    def verified_chain(self, bare="A01", receipt_abs=False):
        rev = self.receipt("review.json")
        pm = self.receipt("postmerge.log")
        if receipt_abs:
            rev = str(self.state / rev)
            pm = str(self.state / pm)
        events = [
            {"card": bare, "status": "RUNNING", "timestamp": T0},
            {"card": bare, "status": "IMPLEMENTED", "timestamp": T1, "commit": C1},
            {
                "card": bare,
                "status": "REVIEWING",
                "timestamp": T1,
                "commit": C1,
            },
            {
                "card": bare,
                "status": "APPROVED",
                "timestamp": T2,
                "commit": C1,
                "reviewVerdict": "PASS",
                "evidence": rev,
            },
            {
                "card": bare,
                "status": "MERGED",
                "timestamp": T2,
                "commit": C1,
                "before": BASE,
                "after": AFTER,
            },
            {
                "card": bare,
                "status": "VERIFIED",
                "timestamp": T3,
                "commit": C1,
                "before": BASE,
                "after": AFTER,
                "evidence": pm,
            },
        ]
        cp = {
            "card": bare,
            "status": "VERIFIED",
            "commit": C1,
            "before": BASE,
            "after": AFTER,
            "reviewVerdict": "PASS",
            "reviewEvidence": rev,
            "postmergeEvidence": pm,
            "dependencies": [],
        }
        merge = {"卡号": bare, "提交": C1, "合入前": BASE, "合入后": AFTER}
        card = {"id": "pay/" + bare, "status": "VERIFIED", "done": True, "head": C1}
        return cp, events, merge, card

    def test_verified_chain_proven_and_mixed_cards_untouched(self):
        cp, events, merge, card = self.verified_chain()
        self.write({"A01": cp, "P09": {"status": "PENDING"}}, events, [merge])
        ao = {"status": "accepted", "done": True, "deps": []}
        cand = {"status": "UNREGISTERED", "done": False}
        cards = {
            "pay/A01": card,
            "pay/P09": {"status": "PENDING", "done": False},
            "ao/X0001": ao,
            "candidate/T1": cand,
        }
        before_ao, before_cand = copy.deepcopy(ao), copy.deepcopy(cand)

        summary = attach(cards, self.state)
        json.dumps(summary)
        self.assertEqual(summary["accepted"], 1)
        self.assertEqual(summary["conflicts"], [])
        self.assertEqual(summary["payCards"], 2)
        self.assertEqual(summary["ignoredNonPay"], 2)
        self.assertEqual(ao, before_ao)
        self.assertEqual(cand, before_cand)
        self.assertNotIn("evidence", ao)
        self.assertNotIn("history", cand)

        c = cards["pay/A01"]
        self.assertEqual((c["status"], c["done"]), ("VERIFIED", True))
        ev = c["evidence"]
        self.assertTrue(ev["accepted"])
        self.assertEqual(ev["boundary"], "accepted")
        self.assertEqual(ev["review"], "pass")
        self.assertEqual(ev["postmerge"], "verified")
        self.assertIs(ev["ci"], False)
        self.assertTrue(ev["records"])
        for k, v in ev.items():
            if k != "gaps":
                self.assertTrue(isinstance(v, (bool, str)))

        h = c["history"]
        self.assertEqual([x["rev"] for x in h], list(range(1, len(h) + 1)))
        self.assertEqual(h[-1]["op"], "accept")
        self.assertEqual(h[-1]["head"], C1)
        self.assertEqual(h[0]["op"], "claim")
        self.assertEqual(h[0]["at"], int(datetime.fromisoformat(T0).timestamp()))
        self.assertGreater(h[-1]["at"], h[0]["at"])
        self.assertEqual(h[1]["head"], C1)
        self.assertIsNone(h[0]["head"])
        blob = json.dumps({"history": h, "evidence": ev})
        self.assertNotIn(str(self.state), blob)
        self.assertNotIn("/Users/", blob)
        for item in h:
            self.assertEqual(set(item), {"op", "rev", "status", "at", "head"})
            self.assertIsInstance(item["at"], int)

        # Idempotent re-run does not duplicate or change results.
        again = attach(cards, str(self.state))
        self.assertEqual(again, summary)
        self.assertEqual(len(cards["pay/A01"]["history"]), len(h))

    def test_absolute_receipts_and_missing_files(self):
        cp, events, merge, card = self.verified_chain(receipt_abs=True)
        self.write({"A01": cp}, events, [merge])
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        ev = cards["pay/A01"]["evidence"]
        self.assertTrue(ev["accepted"])
        self.assertNotIn(str(self.state), json.dumps(ev))

        # Postmerge receipt missing: ledger rows agree, but evidence is unproven.
        Path(str(self.state / cp["postmergeEvidence"])).unlink()
        cards2 = {"pay/A01": dict(card)}
        summary = attach(cards2, self.state)
        ev2 = cards2["pay/A01"]["evidence"]
        self.assertFalse(ev2["accepted"])
        self.assertTrue(ev2["records"])
        self.assertEqual(ev2["boundary"], "unproven")
        self.assertEqual(ev2["postmerge"], "merge_record")
        self.assertIn("missing_postmerge_receipt", ev2["gaps"])
        self.assertEqual(summary["conflicts"], [])
        self.assertEqual(cards2["pay/A01"]["done"], True)

    def test_review_receipt_missing(self):
        cp, events, merge, card = self.verified_chain()
        Path(str(self.state / cp["reviewEvidence"])).unlink()
        self.write({"A01": cp}, events, [merge])
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        ev = cards["pay/A01"]["evidence"]
        self.assertEqual(ev["review"], "missing_receipt")
        self.assertFalse(ev["accepted"])
        self.assertIn("missing_review_receipt", ev["gaps"])

    def test_receipts_outside_state_are_not_evidence(self):
        outside = self.state.parent / "outside.json"
        outside.write_text("{}", encoding="utf-8")
        for ref in (str(outside), "../outside.json", ""):
            with self.subTest(ref=ref):
                cp, events, merge, card = self.verified_chain()
                approved = dict(events[3], evidence=ref)
                cp = dict(cp, reviewEvidence=ref)
                self.write({"A01": cp}, events[:3] + [approved] + events[4:], [merge])
                cards = {"pay/A01": dict(card)}
                attach(cards, self.state)
                ev = cards["pay/A01"]["evidence"]
                self.assertEqual(ev["review"], "missing_receipt")
                self.assertFalse(ev["accepted"])
                self.assertEqual(ev["boundary"], "unproven")
                if ref:
                    self.assertNotIn(ref, json.dumps(cards["pay/A01"]["history"]))

    def test_conflicts_fail_closed_without_touching_status_or_done(self):
        # (a) checkpoint VERIFIED but last event is NEEDS_FIX (active newer event omitted).
        cp, events, merge, card = self.verified_chain()
        newer = dict(
            events[-1], status="NEEDS_FIX", timestamp="2026-12-30T04:00:00+00:00"
        )
        self.write({"A01": cp}, events + [newer], [merge])
        cards = {"pay/A01": dict(card, done=True)}
        summary = attach(cards, self.state)
        ev = cards["pay/A01"]["evidence"]
        self.assertEqual(ev["boundary"], "conflict")
        self.assertFalse(ev["records"])
        self.assertFalse(ev["accepted"])
        self.assertEqual(cards["pay/A01"]["status"], "VERIFIED")
        self.assertTrue(cards["pay/A01"]["done"])
        self.assertEqual(summary["conflicts"], ["pay/A01"])
        self.assertIn("status_mismatch", ev["gaps"])
        self.assertEqual(ev["postmerge"], "merge_record")
        self.assertEqual(summary["conflictCodes"], {"status_mismatch": 1})

        # (b) checkpoint VERIFIED without any event for the card.
        self.write({"A01": cp}, [], [merge])
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        self.assertIn("status_without_events", cards["pay/A01"]["evidence"]["gaps"])
        self.assertFalse(cards["pay/A01"]["evidence"]["accepted"])

        # (c) active events exist but checkpoint omits the card.
        self.write({}, events, [merge])
        cards = {"pay/A01": dict(card, status="RUNNING", done=False)}
        attach(cards, self.state)
        self.assertIn("missing_from_checkpoint", cards["pay/A01"]["evidence"]["gaps"])
        self.assertFalse(cards["pay/A01"]["evidence"]["accepted"])

        # (d) VERIFIED but merge row mismatches: unfinished marked VERIFIED.
        bad_merge = dict(merge, 提交=C2)
        self.write({"A01": cp}, events, [bad_merge])
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        ev = cards["pay/A01"]["evidence"]
        self.assertEqual(ev["postmerge"], "mismatch")
        self.assertFalse(ev["accepted"])
        self.assertIn("verified_without_records", ev["gaps"])

        # (e) merge row exists for a non-VERIFIED card.
        self.write({"A01": dict(cp, status="MERGED")}, events[:-1], [merge])
        cards = {"pay/A01": dict(card, status="MERGED", done=False)}
        attach(cards, self.state)
        self.assertFalse(cards["pay/A01"]["evidence"]["records"])
        self.assertIn("merge_for_unverified", cards["pay/A01"]["evidence"]["gaps"])
        self.assertEqual(cards["pay/A01"]["evidence"]["postmerge"], "merge_record")

        # (f) checkpoint.csv drifts from checkpoint.json.
        self.write({"A01": cp}, events, [merge])
        (self.state / "checkpoint.csv").write_text(
            "card,status,commit\nA01,PENDING,\n", encoding="utf-8"
        )
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        self.assertFalse(cards["pay/A01"]["evidence"]["records"])
        self.assertIn("csv_mismatch", cards["pay/A01"]["evidence"]["gaps"])

        # (g) VERIFIED whose prerequisite is not VERIFIED.
        cp2 = dict(cp, dependencies=["B02"])
        self.write({"A01": cp2, "B02": {"status": "PENDING"}}, events, [merge])
        cards = {"pay/A01": dict(card), "pay/B02": {"status": "PENDING", "done": False}}
        attach(cards, self.state)
        self.assertIn("unverified_prerequisite", cards["pay/A01"]["evidence"]["gaps"])
        self.assertFalse(cards["pay/A01"]["evidence"]["accepted"])

        # (h) Reviewed commit differs from delivered head: old-head verdict cannot certify.
        cp3 = dict(cp)
        ev_old = [
            dict(e, commit=C2) if e["status"] == "APPROVED" else e for e in events
        ]
        self.write({"A01": cp3}, ev_old, [merge])
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        ev = cards["pay/A01"]["evidence"]
        self.assertEqual(ev["review"], "stale")
        self.assertFalse(ev["accepted"])
        self.assertEqual(ev["boundary"], "conflict")

    def test_none_conflict_archived_are_distinct(self):
        rev = self.receipt("arch-review.json")
        # pay/N1: no events at all -> none (未找到证据).
        # pay/M1: checkpoint says PENDING, events say RUNNING -> conflict (状态不符).
        # pay/S1: PASS verdict on C1 then restarts into a new round -> archived (历史存档).
        cp_cards = {
            "N1": {"status": "PENDING"},
            "M1": {"status": "PENDING"},
            "S1": {"status": "RUNNING", "commit": C1},
        }
        events = [
            {"card": "M1", "status": "RUNNING", "timestamp": T1},
            {"card": "S1", "status": "IMPLEMENTED", "timestamp": T0, "commit": C1},
            {
                "card": "S1",
                "status": "APPROVED",
                "timestamp": T1,
                "commit": C1,
                "reviewVerdict": "PASS",
                "evidence": rev,
            },
            {"card": "S1", "status": "RUNNING", "timestamp": T2},
        ]
        self.write(cp_cards, events, with_csv=False)
        cards = {
            "pay/N1": {"status": "PENDING", "done": False},
            "pay/M1": {"status": "PENDING", "done": False},
            "pay/S1": {"status": "RUNNING", "done": False, "head": C1},
        }
        attach(cards, self.state)
        self.assertEqual(cards["pay/N1"]["evidence"]["boundary"], "none")
        self.assertEqual(
            cards["pay/N1"]["evidence"]["gaps"], ["no_events", "no_review"]
        )
        self.assertEqual(cards["pay/M1"]["evidence"]["boundary"], "conflict")
        self.assertTrue(cards["pay/M1"]["evidence"]["active"])
        s1 = cards["pay/S1"]["evidence"]
        self.assertEqual(s1["review"], "stale")
        self.assertEqual(s1["boundary"], "archived")
        self.assertTrue(s1["records"])
        self.assertFalse(s1["accepted"])
        self.assertTrue(s1["active"])

    def test_handoff_draft_and_overridden_are_not_acceptance(self):
        rev = self.receipt("handoff.json")
        events = [
            {
                "card": "H1",
                "status": "AWAITING_HANDOFF",
                "timestamp": T2,
                "commit": C1,
                "reviewVerdict": "PASS",
                "coordinatorVerdict": "PASS",
                "evidence": rev,
            },
            {
                "card": "D1",
                "status": "IMPLEMENTED",
                "timestamp": T2,
                "commit": C1,
                "draftVerdict": "PASS",
            },
            {
                "card": "O1",
                "status": "NEEDS_FIX",
                "timestamp": T2,
                "commit": C1,
                "reviewVerdict": "PASS",
                "coordinatorVerdict": "NEEDS_FIX",
            },
        ]
        self.write(
            {
                "H1": {
                    "status": "AWAITING_HANDOFF",
                    "commit": C1,
                    "reviewVerdict": None,
                },
                "D1": {"status": "IMPLEMENTED", "commit": C1},
                "O1": {"status": "NEEDS_FIX", "commit": C1, "reviewVerdict": None},
            },
            events,
        )
        cards = {
            "pay/H1": {"status": "AWAITING_HANDOFF", "done": False, "head": C1},
            "pay/D1": {"status": "IMPLEMENTED", "done": False, "head": C1},
            "pay/O1": {"status": "NEEDS_FIX", "done": False, "head": C1},
        }
        attach(cards, self.state)
        h1, d1, o1 = (cards[k]["evidence"] for k in ("pay/H1", "pay/D1", "pay/O1"))
        self.assertEqual(h1["review"], "pass")
        self.assertEqual(h1["boundary"], "reviewed")
        self.assertFalse(h1["accepted"])
        self.assertIn("review_unmerged", h1["gaps"])
        self.assertEqual(d1["review"], "draft")
        self.assertEqual(d1["boundary"], "archived")
        self.assertFalse(d1["accepted"])
        self.assertEqual(o1["review"], "overridden")
        self.assertFalse(o1["accepted"])

    def test_readonly_verified_without_merge_row(self):
        pm = self.receipt("D03-review.log")
        events = [
            {"card": "D03", "status": "RUNNING", "timestamp": T0},
            {"card": "D03", "status": "IMPLEMENTED", "timestamp": T1, "readOnly": True},
            {
                "card": "D03",
                "status": "VERIFIED",
                "timestamp": T3,
                "readOnly": True,
                "reviewVerdict": "PASS",
                "evidence": pm,
            },
        ]
        self.write(
            {
                "D03": {
                    "status": "VERIFIED",
                    "reviewVerdict": "PASS",
                    "postmergeEvidence": pm,
                    "reviewEvidence": pm,
                    "commit": None,
                }
            },
            events,
            [],
        )
        cards = {"pay/D03": {"status": "VERIFIED", "done": True, "head": None}}
        attach(cards, self.state)
        ev = cards["pay/D03"]["evidence"]
        self.assertTrue(ev["accepted"])
        self.assertEqual(ev["postmerge"], "readonly")
        self.assertEqual(ev["boundary"], "accepted")

    def test_aux_open_and_unknown_events_and_bad_lines(self):
        cp, events, merge, card = self.verified_chain()
        aux = [
            {
                "card": "A01",
                "clientRequestId": "c1",
                "status": "RUNNING",
                "timestamp": T1,
                "role": "design",
            },
            {
                "card": "A01",
                "clientRequestId": "c1",
                "status": "COMPLETED",
                "timestamp": T2,
                "role": "design",
            },
            {
                "card": "P09",
                "clientRequestId": "c2",
                "status": "RUNNING",
                "timestamp": T1,
                "role": "review",
            },
            {
                "card": "A20-A22",
                "clientRequestId": "c3",
                "status": "RUNNING",
                "timestamp": T1,
                "role": "review",
            },
            # Malformed rows (non-string card) are ignored, not counted or raised.
            {"card": ["A01"], "clientRequestId": "c4", "status": "RUNNING"},
            {"card": None, "clientRequestId": "c5", "status": "RUNNING"},
        ]
        extra = [
            json.dumps({"card": "ZZZ", "status": "RUNNING", "timestamp": T1}),
            "{not json",
        ]
        self.write(
            {"A01": cp, "P09": {"status": "PENDING"}},
            events,
            [merge],
            aux,
            extra_lines=extra,
        )
        cards = {
            "pay/A01": dict(card),
            "pay/P09": {"status": "PENDING", "done": False},
        }
        summary = attach(cards, self.state)
        self.assertFalse(cards["pay/A01"]["evidence"]["auxOpen"])
        self.assertTrue(cards["pay/A01"]["evidence"]["accepted"])
        # Aux review rows carry no verdict and cannot produce review evidence.
        self.assertTrue(cards["pay/P09"]["evidence"]["auxOpen"])
        self.assertEqual(cards["pay/P09"]["evidence"]["review"], "none")
        self.assertEqual(summary["auxOpen"], 1)
        self.assertEqual(summary["unmappedEventCards"], ["ZZZ"])
        self.assertEqual(summary["badEventLines"], 1)
        self.assertEqual(cards["pay/A01"]["history"][0]["rev"], 1)

    def test_events_after_checkpoint_flagged(self):
        cp, events, merge, card = self.verified_chain()
        later = dict(
            events[-1], status="VERIFIED", timestamp="2026-12-30T05:00:00+00:00"
        )
        self.write({"A01": cp}, events + [later], [merge], cp_at=T3)
        cards = {"pay/A01": dict(card)}
        attach(cards, self.state)
        self.assertIn("events_after_checkpoint", cards["pay/A01"]["evidence"]["gaps"])

    def test_card_status_drift_is_reported_not_rewritten(self):
        cp, events, merge, _ = self.verified_chain()
        self.write({"A01": cp, "P09": {"status": "PENDING"}}, events, [merge])
        cards = {
            "pay/A01": {"status": "PENDING", "done": False, "head": C1},
            "pay/P09": {"status": "PENDING", "done": False},
        }
        summary = attach(cards, self.state)
        self.assertEqual(summary["statusDriftVsCheckpoint"], 1)
        self.assertEqual(summary["statuses"], {"PENDING": 2})
        self.assertEqual(summary["accepted"], 1)
        # The stale input status is left for the caller; evidence carries the truth.
        self.assertEqual(cards["pay/A01"]["status"], "PENDING")
        self.assertFalse(cards["pay/A01"]["done"])
        self.assertTrue(cards["pay/A01"]["evidence"]["accepted"])

    def test_invalid_inputs_raise(self):
        empty = self.state / "empty"
        empty.mkdir()
        with self.assertRaises(ValueError):
            attach({"pay/A01": {}}, empty)
        (empty / "checkpoint.json").write_text("{broken", encoding="utf-8")
        with self.assertRaises(ValueError):
            attach({"pay/A01": {}}, empty)
        self.write({}, [])
        with self.assertRaises(TypeError):
            attach({"pay/A01": "not-a-dict"}, self.state)
        with self.assertRaises(TypeError):
            attach([], self.state)


if __name__ == "__main__":
    unittest.main()
