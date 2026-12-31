"""One append-only journal in the common Git directory for all new assignments.

All transitions read the latest revision after BEGIN IMMEDIATE. The snapshot is in
the event, so a killed writer cannot leave an updated projection without history.
"""

import json
import sqlite3
import time
from contextlib import contextmanager

from gitops import common
from sources import check


def location(root):
    return common(root) / "orchestration.sqlite"


@contextmanager
def transaction(path, write=False):
    if not write and not path.exists():
        yield None
        return
    db = sqlite3.connect(
        path.resolve().as_uri() + ("?mode=rwc" if write else "?mode=ro"),
        uri=True,
        timeout=20,
        isolation_level=None,
    )
    try:
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        if write:
            db.execute("""CREATE TABLE IF NOT EXISTS events(
                seq INTEGER PRIMARY KEY, task TEXT NOT NULL, rev INTEGER NOT NULL,
                op TEXT NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL,
                note TEXT NOT NULL, snapshot TEXT NOT NULL, UNIQUE(task,rev)) STRICT""")
        yield db
        db.commit()
    finally:
        db.close()


def load(db):
    if db is None:
        return {}
    return {
        key: json.loads(raw)
        for key, raw in db.execute(
            "SELECT task,snapshot FROM events JOIN (SELECT task,max(rev) rev FROM events GROUP BY task) USING(task,rev) ORDER BY seq"
        )
    }


def record(db, row, op, actor="codex", note="", now=None):
    check(isinstance(note, str) and len(note) <= 8000, "记录过长，请改用脱敏摘要")
    row["rev"] = row.get("rev", 0) + 1
    row["at"] = int(time.time()) if now is None else now
    db.execute(
        "INSERT INTO events(task,rev,op,at,actor,note,snapshot) VALUES(?,?,?,?,?,?,?)",
        (
            row["id"],
            row["rev"],
            op,
            row["at"],
            actor,
            note,
            json.dumps(row, ensure_ascii=False, allow_nan=False),
        ),
    )


def history(db, uid=None):
    if db is None:
        return []
    columns = ["seq", "task", "rev", "op", "at", "actor", "note", "head", "status"]
    return [
        dict(zip(columns, row, strict=True))
        for row in db.execute(
            """SELECT seq,task,rev,op,at,actor,note,json_extract(snapshot,'$.head'),
        json_extract(snapshot,'$.status') FROM events WHERE ? IS NULL OR task=? ORDER BY seq""",
            (uid, uid),
        )
    ]


def view(path):
    with transaction(path) as db:
        state = load(db)
        control = state.pop("@control", {})
        now = int(time.time())
        for row in state.values():
            row.pop("token", None)
            if "until" in row:
                row["expired"] = row["until"] <= now
        return {
            "paused": control.get("paused", False),
            "cutover": control.get("cutover"),
            "external": list(control.get("external", {}).values()),
            "tasks": state,
            "events": history(db),
        }
