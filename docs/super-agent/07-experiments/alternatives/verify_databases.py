"""Reopen an experiment directory independently of the Node execution path."""
from collections import Counter
from hashlib import sha256
from pathlib import Path
import json
import sqlite3
import sys

root = Path(sys.argv[1]).resolve(strict=True)
lab = Path(__file__).resolve().parents[1]
reference = (lab / "live/report.md").read_bytes()
digest = sha256(reference).hexdigest()
sources = {r["source"]: r for r in json.loads((lab / "assistant/sources.json").read_text())}
profiles = Counter()


def connection(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    assert db.execute("pragma integrity_check").fetchone() == ("ok",)
    return db


for path in sorted(root.glob("*/task.db")):
    case = path.parent
    task = connection(path)
    state, stored, receipt = task.execute("select state,hash,receipt from goal").fetchone()
    facts = []
    for key, raw in task.execute("select id,data from step order by id"):
        fact = json.loads(raw)
        assert all(sources[key][k] == fact[k] for k in ("date", "update"))
        facts.append(key)
    task.close()
    inbox = connection(case / "inbox.db")
    effects = inbox.execute("select hash,receipt from effect").fetchall()
    requests = inbox.execute("select count(*) from request").fetchone()[0]
    inbox.close()
    report = case / "report.md"
    if effects:
        assert stored == digest and report.read_bytes() == reference
        assert effects == [(digest, "accepted-1")] and receipt == "accepted-1"
        assert requests == (3 if case.name.endswith("content-conflict") else 1)
        assert facts == ["A", "B", "C"] and state in ("complete", "canceled")
    else:
        assert not report.exists() and not requests and not receipt
        assert state in ("reading", "partial", "canceled")
    if state == "partial":
        assert facts == ["A", "C"]
    if state == "reading":
        assert "revised-" in case.name and facts == ["B", "C"]
    profiles[(state, len(effects), requests)] += 1

expected = 134 + sum(42 for mode in ("live", "replay") if (root / (mode + "1.jsonl")).exists())
assert sum(profiles.values()) == expected
print("Database pairs", expected, profiles)
