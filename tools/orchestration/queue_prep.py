"""Compatibility bridge for immutable preparation snapshots. Never grants code scope."""

import argparse
import json
import time
from pathlib import Path

from engine import change, register, unassign
from ledger import load, record, transaction
from sources import ROOT, check, read, sha

LABEL = {
    "ready": "prepare",
    "working": "prepare",
    "reviewing": "review",
    "done": "closed",
}


def event(folder, cmd, actor=0, token="", note="", now=None):
    now = int(time.time()) if now is None else now
    plan = folder / "plan.json"
    digest = sha(plan)
    db = folder / "preparation.sqlite"
    packets = read(plan)["packets"]
    index = {p["id"]: p for p in packets}
    check(len(index) == len(packets) and packets, "准备包缺失或重复")
    register(
        db,
        ROOT,
        [
            {
                "id": p["id"],
                "mode": "study",
                "paths": [],
                "deps": [],
                "resources": [],
                "base": p.get("base", ""),
                "title": p.get("goal", ""),
                "test": "复核准备结果",
                "digest": digest,
                "priority": len(index) - i,
            }
            for i, p in enumerate(packets)
        ],
    )
    with transaction(db, True) as cx:
        rows = load(cx)
        check(
            rows
            and all(
                r["card"]["digest"] == digest and r["card"]["mode"] == "study"
                for r in rows.values()
            ),
            "快照已变化",
        )
        for r in rows.values():
            if "seat" in r and r["until"] <= now:
                unassign(r)
                r["status"] = "review" if r["status"] == "reviewing" else "ready"
                record(cx, r, "expire", now=now)
    if cmd == "status":
        return [
            {
                **{k: v for k, v in r.items() if k != "token"},
                "state": LABEL.get(r["status"], r["status"]),
            }
            for r in sorted(rows.values(), key=lambda r: r["id"])
        ]
    key = next((k for k, v in rows.items() if v.get("seat") == actor), None)

    def act(op, **kwargs):
        return change(
            ROOT, db, op, key, actor="legacy-" + str(actor), now=now, **kwargs
        )

    if cmd == "take":
        r = act("take", seat=actor)
        if not r:
            return None
        card = r["card"]
        packet = index.get(r["id"])
        if packet is None:
            packet = {
                **index[r["id"].split("~")[0]],
                "id": r["id"],
                "goal": card["title"],
                "write": [],
            }
        return {
            "packet": packet,
            "role": LABEL.get(r["status"], r["status"]),
            "token": r["token"],
            "until": r["until"],
            "result": json.dumps(r["outcomes"])
            if r.get("outcomes")
            else r.get("result"),
            "feedback": r.get("feedback"),
        }
    if cmd == "split":
        act(
            "split",
            token=token,
            parts=[{"goal": s} for s in note.splitlines() if s.strip()],
        )
    else:
        act("reject" if cmd == "return" else cmd, token=token, note=note)
    return key


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder", type=Path)
    p.add_argument(
        "cmd",
        choices=["status", "take", "split", "renew", "submit", "approve", "return"],
    )
    p.add_argument("actor", type=int, nargs="?", default=0)
    p.add_argument("--token", default="")
    p.add_argument("--note", default="")
    print(json.dumps(event(**vars(p.parse_args())), ensure_ascii=False, indent=2))
