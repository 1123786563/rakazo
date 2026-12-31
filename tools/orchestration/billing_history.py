"""Read-only cross-check of the local billing ledger into per-card history and evidence.

attach(cards, state) annotates only ``pay/`` cards in place, never changes ``done`` or
``status`` on the cards, and never writes files, runs git, or contacts external services.
Only history tuples (op, rev, status, at, head; ``at`` is integer epoch seconds like
the tasks runtime, ``rev`` the 1-based order in events.jsonl) and booleans or fixed enums
leave the local state directory: no local paths, receipt contents, or thread/task ids.

Per-card ``evidence`` values (all bool, fixed enum string, or ``gaps`` list of fixed codes):
- ``boundary``: ``accepted`` (consistent VERIFIED + independent review PASS + merge row
  + existing receipts), ``reviewed`` (review PASS on the current head, not accepted),
  ``merged_unverified`` (merge record without a closed VERIFIED chain), ``unproven``
  (ledger claims VERIFIED but receipt evidence is missing), ``archived`` (only stale or
  draft review conclusions for the current head), ``none`` (no usable evidence found),
  ``conflict`` (substantive record disagreement; fails closed).
- ``review``: ``pass`` | ``missing_receipt`` | ``fail`` | ``overridden`` | ``stale``
  (superseded or old head) | ``draft`` | ``none``.
- ``postmerge``: ``verified`` | ``readonly`` | ``merge_record`` | ``mismatch`` | ``none``.
- ``ci``: always False. The local ledger records no CI verdict and CI is never queried.
- ``records``: checkpoint, checkpoint.csv, events and merges agree with each other.
- ``accepted``: local evidence proves acceptance (never read from ``done``/``status``).
- ``active``: ledger shows work in flight or events newer than the checkpoint.
- ``auxOpen``: a parallel-reviews task for this card has RUNNING as its latest row.
  Preparation tasks carry no verdict, so auxOpen never blocks acceptance by itself.
- ``gaps``: sorted unique codes explaining missing, archived or conflicting evidence.

Fail closed on substantive conflicts: conflicts never raise and never rewrite
``done``/``status`` (the report still needs every card); instead the card is marked
``boundary="conflict"``, ``accepted=False``, ``records=False`` and listed in the returned
summary. A missing or unreadable ``checkpoint.json`` raises ValueError (cross-validation
is impossible without it); non-dict arguments raise TypeError.
"""

import csv
import json
import re
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path

SHA = re.compile(r"^[0-9a-fA-F]{7,64}$")
# Work in flight per the billing ledger; PENDING/BLOCKED/AWAITING_HANDOFF are at rest.
ACTIVE = {
    "RUNNING",
    "REVIEWING",
    "IMPLEMENTED",
    "NEEDS_FIX",
    "PARTIAL",
    "APPROVED",
    "MERGED",
}
RESTARTS = {"RUNNING", "READY", "IMPLEMENTED", "PENDING"}
OP = {
    "IMPLEMENTED": "submit",
    "REVIEWING": "review",
    "APPROVED": "approve",
    "MERGED": "merge",
    "VERIFIED": "accept",
    "NEEDS_FIX": "reject",
    "AWAITING_HANDOFF": "handoff",
    "BLOCKED": "block",
    "READY": "ready",
    "PENDING": "pending",
    "PARTIAL": "partial",
}


def _sha(value):
    return value.lower() if isinstance(value, str) and SHA.match(value) else None


def _epoch(value):
    """Integer epoch seconds, or None when the timestamp cannot be read."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value)
    try:
        moment = datetime.fromisoformat(value)
    except (AttributeError, TypeError, ValueError):
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return int(moment.timestamp())


def _rows(path):
    if not path.is_file():
        return []
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def _jsonl(path):
    if not path.is_file():
        return [], 0
    rows, bad = [], 0
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            row = None
        if isinstance(row, dict):
            rows.append(row)
        else:
            bad += 1
    return rows, bad


def _receipt(state, ref):
    """True when every receipt path in `ref` (joined by ' and ') exists in `state`."""
    if not isinstance(ref, str) or not ref.strip():
        return False
    root = state.resolve()
    for part in ref.split(" and "):
        part = part.strip()
        if not part:
            return False
        target = Path(part)
        target = (target if target.is_absolute() else root / target).resolve()
        if root not in target.parents or not target.exists():
            return False
    return True


def _verdict(event):
    value = event.get("reviewVerdict") or event.get("conclusion")
    return value if isinstance(value, str) else None


def _head(event):
    return _sha(event.get("commit")) or _sha(event.get("after"))


def _review(hist, cur_head, cp_rec, read_only, state):
    verdicts = [(i, e) for i, e in enumerate(hist) if _verdict(e)]
    if verdicts:
        i, last = verdicts[-1]
        after = {e.get("status") for e in hist[i + 1 :]}
        superseded = bool(after & RESTARTS)
        commit = _sha(last.get("commit")) or (hist[-1] and _head(hist[-1]))
        on_head = cur_head is None or commit == cur_head
        if last.get("status") == "VERIFIED" and read_only:
            on_head = True
        if superseded:
            return "stale"
        if _verdict(last) != "PASS":
            return "fail" if on_head else "stale"
        if last.get("status") not in ("APPROVED", "VERIFIED", "AWAITING_HANDOFF"):
            return "overridden"
        if not on_head:
            return "stale"
        ref = last.get("evidence") or (cp_rec or {}).get("reviewEvidence")
        return "pass" if _receipt(state, ref) else "missing_receipt"
    drafts = [e for e in hist if e.get("draftVerdict") in ("PASS", "NEEDS_FIX")]
    if drafts:
        commit = _sha(drafts[-1].get("commit"))
        return "draft" if cur_head is None or commit in (None, cur_head) else "stale"
    return "none"


def _inspect(card, bare, ctx):
    cp_cards, hist, m_rows, crow, aux_open, cp_at, state, verified_deps = ctx
    cp_rec = cp_cards.get(bare)
    cp_status = cp_rec.get("status") if cp_rec else None
    last = hist[-1] if hist else None
    last_status = last.get("status") if last else None
    last_at = _epoch(last.get("timestamp")) if last else None
    card_status = card.get("status")
    read_only = any(e.get("readOnly") is True for e in hist)
    cur_head = _sha(card.get("head")) or _sha((cp_rec or {}).get("commit"))

    history, seen_run = [], False
    for rev, event in enumerate(hist, 1):
        status = (
            event.get("status") if isinstance(event.get("status"), str) else "UNKNOWN"
        )
        if status == "RUNNING":
            op, seen_run = ("resume" if seen_run else "claim"), True
        else:
            op = OP.get(status, "other")
        history.append(
            {
                "op": op,
                "rev": rev,
                "status": status,
                "at": _epoch(event.get("timestamp")),
                "head": _head(event),
            }
        )

    review = _review(hist, cur_head, cp_rec, read_only, state)
    conflicts = []
    if last is not None and cp_rec is None:
        conflicts.append("missing_from_checkpoint")
    elif last is not None and cp_status != last_status:
        conflicts.append("status_mismatch")
    elif last is None and cp_rec is not None and cp_status != "PENDING":
        conflicts.append("status_without_events")
    if cp_rec is None and card_status not in (None, "PENDING", "M3_OFF"):
        conflicts.append("status_without_checkpoint")
    if m_rows and cp_status != "VERIFIED":
        conflicts.append("merge_for_unverified")
    if (
        crow is not None
        and cp_rec is not None
        and (
            crow.get("status") != cp_status
            or (crow.get("commit") or "") != (cp_rec.get("commit") or "")
        )
    ):
        conflicts.append("csv_mismatch")

    verified_claim = cp_status == "VERIFIED" and last_status == "VERIFIED"
    commit = (cp_rec or {}).get("commit") or (last or {}).get("commit")
    before, after = (cp_rec or {}).get("before"), (cp_rec or {}).get("after")
    m_match = bool(commit) and any(
        r.get("提交") == commit
        and r.get("合入前") == before
        and r.get("合入后") == after
        for r in m_rows
    )
    pm_ref = cp_rec.get("postmergeEvidence") if verified_claim and cp_rec else None
    pm_ok = _receipt(state, pm_ref)

    if verified_claim and read_only:
        postmerge = "readonly" if pm_ok else "none"
    elif verified_claim:
        postmerge = (
            "mismatch" if not m_match else ("verified" if pm_ok else "merge_record")
        )
    elif m_rows or last_status == "MERGED":
        postmerge = "merge_record"
    else:
        postmerge = "none"

    if verified_claim:
        if not read_only and (cp_rec.get("reviewVerdict") != "PASS" or not m_match):
            conflicts.append("verified_without_records")
        if review in ("fail", "stale"):
            conflicts.append("verified_review_conflict")
        if any(dep not in verified_deps for dep in cp_rec.get("dependencies") or []):
            conflicts.append("unverified_prerequisite")

    gaps = set(conflicts)
    if not hist:
        gaps.add("no_events")
    gaps.update(
        {
            "pass": set(),
            "none": {"no_review"},
            "stale": {"stale_review"},
            "draft": {"draft_review"},
            "fail": {"review_not_pass"},
            "overridden": {"review_overridden"},
            "missing_receipt": {"missing_review_receipt"},
        }[review]
    )
    if verified_claim and not pm_ok:
        gaps.add("missing_postmerge_receipt")
    if cp_at and last_at and last_at > cp_at and cp_status == last_status:
        gaps.add("events_after_checkpoint")
    if review == "pass" and not verified_claim:
        gaps.add("review_unmerged")

    active = last_status in ACTIVE or bool(cp_at and last_at and last_at > cp_at)
    accepted = (
        verified_claim
        and review == "pass"
        and postmerge in ("verified", "readonly")
        and not conflicts
    )
    if conflicts:
        boundary = "conflict"
    elif accepted:
        boundary = "accepted"
    elif verified_claim or (review == "pass" and postmerge == "mismatch"):
        boundary = "unproven"
    elif postmerge == "merge_record" and review not in ("stale", "draft"):
        boundary = "merged_unverified"
    elif review in ("stale", "draft"):
        boundary = "archived"
    elif review == "pass":
        boundary = "reviewed"
    else:
        boundary = "none"

    evidence = {
        "review": review,
        "postmerge": postmerge,
        "ci": False,
        "records": not conflicts,
        "accepted": accepted,
        "active": active,
        "auxOpen": bare in aux_open,
        "boundary": boundary,
        "gaps": sorted(gaps),
    }
    return history, evidence


def attach(cards, state):
    """Annotate ``pay/`` cards in `cards` in place; return a JSON report summary."""
    if not isinstance(cards, dict):
        raise TypeError("cards must be a dict")
    state = Path(state)
    cp_path = state / "checkpoint.json"
    if not cp_path.is_file():
        raise ValueError("billing checkpoint.json is missing")
    try:
        checkpoint = json.loads(cp_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError("billing checkpoint.json is not valid JSON") from exc
    cp_cards = checkpoint.get("cards") if isinstance(checkpoint, dict) else None
    if not isinstance(cp_cards, dict):
        raise TypeError("checkpoint.json has no cards mapping")

    summary_cp = checkpoint.get("summary") or {}
    cp_at = _epoch(summary_cp.get("at")) if isinstance(summary_cp, dict) else None
    cp_issues = summary_cp.get("issues") if isinstance(summary_cp, dict) else None
    issue_cards = sorted(
        {
            str(item[0])
            for item in (cp_issues or [])
            if isinstance(item, (list, tuple)) and item and isinstance(item[0], str)
        }
    )

    events, bad_events = _jsonl(state / "events.jsonl")
    hist_all = defaultdict(list)
    for row in events:
        if isinstance(row.get("card"), str):
            hist_all[row["card"]].append(row)
    merges = defaultdict(list)
    for row in _rows(state / "merges.csv"):
        if row.get("卡号"):
            merges[row["卡号"]].append(row)
    csv_rows = {}
    for row in _rows(state / "checkpoint.csv"):
        if row.get("card"):
            csv_rows[row["card"]] = row

    aux_open = set()
    aux_rows, _ = _jsonl(state / "parallel-reviews.jsonl")
    latest_aux = {}
    for row in aux_rows:
        if isinstance(row.get("clientRequestId"), str):
            latest_aux[row["clientRequestId"]] = row
    for row in latest_aux.values():
        if row.get("status") == "RUNNING" and isinstance(row.get("card"), str):
            aux_open.add(row["card"])

    verified_deps = {
        k
        for k, rec in cp_cards.items()
        if isinstance(rec, dict)
        and rec.get("status") == "VERIFIED"
        and (not hist_all.get(k) or hist_all[k][-1].get("status") == "VERIFIED")
    }

    pay_keys = sorted(k for k in cards if isinstance(k, str) and k.startswith("pay/"))
    for key in pay_keys:
        if not isinstance(cards[key], dict):
            raise TypeError("card entries must be dicts")

    statuses, boundaries, reviews, postmerges = (
        Counter(),
        Counter(),
        Counter(),
        Counter(),
    )
    conflicts_keys, conflicts_codes = [], Counter()
    accepted_count = active_count = records_ok_count = aux_open_count = drift_count = 0
    for key in pay_keys:
        card = cards[key]
        bare = key[4:]
        ctx = (
            cp_cards,
            hist_all.get(bare, []),
            merges.get(bare, []),
            csv_rows.get(bare),
            aux_open,
            cp_at,
            state,
            verified_deps,
        )
        history, evidence = _inspect(card, bare, ctx)
        card["history"], card["evidence"] = history, evidence

        statuses[str(card.get("status"))] += 1
        boundaries[evidence["boundary"]] += 1
        reviews[evidence["review"]] += 1
        postmerges[evidence["postmerge"]] += 1
        records_ok_count += int(evidence["records"])
        accepted_count += int(evidence["accepted"])
        active_count += int(evidence["active"])
        aux_open_count += int(evidence["auxOpen"])
        if bare in cp_cards and card.get("status") != cp_cards[bare].get("status"):
            drift_count += 1
        if evidence["boundary"] == "conflict":
            conflicts_keys.append(key)
            conflicts_codes.update(
                code
                for code in evidence["gaps"]
                if code
                in {
                    "missing_from_checkpoint",
                    "status_mismatch",
                    "status_without_events",
                    "status_without_checkpoint",
                    "merge_for_unverified",
                    "csv_mismatch",
                    "verified_without_records",
                    "verified_review_conflict",
                    "unverified_prerequisite",
                }
            )

    known_bare = {k[4:] for k in pay_keys}
    unmapped = sorted(c for c in hist_all if c not in known_bare and c not in cp_cards)
    return {
        "payCards": len(pay_keys),
        "ignoredNonPay": len(cards) - len(pay_keys),
        "inCheckpoint": sum(k[4:] in cp_cards for k in pay_keys),
        "m3Off": sum(cards[k].get("status") == "M3_OFF" for k in pay_keys),
        "statusDriftVsCheckpoint": drift_count,
        "withHistory": sum(bool(cards[k]["history"]) for k in pay_keys),
        "checkpointAt": summary_cp.get("at")
        if isinstance(summary_cp, dict) and isinstance(summary_cp.get("at"), str)
        else None,
        "checkpointHead": _sha(summary_cp.get("head"))
        if isinstance(summary_cp, dict)
        else None,
        "checkpointIssues": len(cp_issues or []) if isinstance(cp_issues, list) else 0,
        "checkpointIssueCards": issue_cards,
        "statuses": dict(sorted(statuses.items())),
        "boundary": dict(sorted(boundaries.items())),
        "review": dict(sorted(reviews.items())),
        "postmerge": dict(sorted(postmerges.items())),
        "accepted": accepted_count,
        "active": active_count,
        "auxOpen": aux_open_count,
        "recordsConsistent": records_ok_count,
        "conflicts": conflicts_keys,
        "conflictCodes": dict(sorted(conflicts_codes.items())),
        "unmappedEventCards": unmapped,
        "badEventLines": bad_events,
    }
