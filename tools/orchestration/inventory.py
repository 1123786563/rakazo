"""Read-only inventory of the two orchestration doc trees, with a migration rehearsal.

`inventory(root)` compares every tracked file under docs/billing-cny and
docs/super-agent with a fixed Git baseline, then checks its internal links,
callers, generator and ledger pins. Each file gets one disposition:

KEEP      stays.                      MOVE      goes to the path given by `moves`.
MERGE     identical to another hand-written document; fold into `target`.
REWRITE   links or path mentions need repair.
GENERATE  written by a script: move the generator and regenerate.
ARCHIVE   declares itself superseded.
REMOVE    empty, already deleted, or mapped to None by the caller.

Missing references are never a reason to remove or archive anything. Scripts,
task briefs, ledgers and generated files move only when `moves` says so.

Rows always carry path, target, action, reason, digest (SHA256 of the content at
the baseline), broken, status, kind, protected and size; other keys appear when
they have something to say. The command line writes under .tmp; see --help.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import posixpath
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

from inventory_generators import Code, generators
from inventory_paths import (
    CODE,
    DOCS,
    PREFIXES,
    TABLES,
    TOKEN,
    TREES,
    Tree,
    baseline,
    changes,
    digests,
    existing,
    expand_moves,
    git,
    import_refs,
    link_refs,
    locate,
    outside_mentions,
    path_of,
    resolve_base,
    sha256,
    text_of,
    token_refs,
    under,
    zlist,
)
from inventory_runtime import extension_inputs, staged_inputs

SCRIPTS = CODE + (".sh", ".sql", ".prisma")
DATA = (".json", ".jsonl", ".xlsx", ".txt")
BINARY = (
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".pdf",
    ".zip",
    ".xlsx",
    ".woff2",
    ".ttf",
    ".ico",
)
KIND = {
    "script": "orchestration script, treated as live",
    "brief": "task brief",
    "ledger": "ledger or status table",
    "data": "data file",
    "generated": "generated file",
    "asset": "binary or non-text asset",
    "doc": "hand-written document",
}
STATUS = {"M": "modified", "T": "modified", "R": "renamed"}
NOTE = {
    "modified": "modified since the baseline",
    "added": "added since the baseline",
    "untracked": "not tracked by Git yet",
    "renamed": "renamed in the working tree",
}
BRIEF = re.compile(r"^(?:TASK|T)-\d+.*\.md$|^brief\.md$", re.IGNORECASE)
TASK_FOLDER = re.compile(r"\d*-?tasks?$", re.IGNORECASE)
STATE_NAMES = {
    "status",
    "state",
    "result",
    "accepted",
    "verified",
    "sha256",
    "状态",
    "结果",
    "实耗",
    "签收",
}
SUPERSEDED = re.compile(
    r"(?i)\bsuperseded\b|\bdeprecated\b|\bobsolete\b|不再维护|不再更新|已废弃|已过时|已归档|已被取代"
)
HEX64 = re.compile(r"[0-9a-f]{64}")


def pins(
    path: str, text: str, tree: Tree, scope: set[str]
) -> list[tuple[str, list[str]]]:
    """(file, digests of the row) for each table row that names one file of `scope` and carries a SHA256."""
    out = []
    try:
        rows = csv.reader(
            io.StringIO(text.lstrip("\ufeff")),
            delimiter="\t" if path.endswith(".tsv") else ",",
        )
        for row in rows:
            named = {
                locate(path, m[0], tree) for m in TOKEN.finditer(" ".join(row))
            } & scope
            hashes = [
                cell.strip().lower() for cell in row if HEX64.fullmatch(cell.strip())
            ]
            if len(named) == 1 and hashes:
                out.append((next(iter(named)), hashes))
    except csv.Error:
        pass
    return out


def has_state(path: str, text: str) -> bool:
    """Whether a table records a status, a result or a content hash in its header."""
    try:
        header = next(
            csv.reader(
                io.StringIO(text.lstrip("\ufeff")[:4000]),
                delimiter="\t" if path.endswith(".tsv") else ",",
            )
        )
    except (csv.Error, StopIteration):
        return False
    return any(cell.strip().strip('"').casefold() in STATE_NAMES for cell in header)


def kind_of(
    path: str, text: str | None, generated: bool, deleted: bool = False
) -> tuple[str, bool]:
    """(kind, protected). On its own judgement the tool never removes, merges or archives a protected file."""
    name = posixpath.basename(path)
    folders = path.split("/")[:-1]
    if path.endswith(SCRIPTS) or name.startswith("Dockerfile"):
        return "script", True
    if generated:
        return "generated", True
    if BRIEF.match(name) or any(TASK_FOLDER.fullmatch(folder) for folder in folders):
        return "brief", True
    if path.endswith(TABLES + DATA) or {"evidence", "results", "receipts"}.intersection(
        folders
    ):
        return (
            "ledger"
            if text and path.endswith(TABLES) and has_state(path, text)
            else "data"
        ), True
    if text is None:
        return (
            ("doc", False) if deleted and not path.endswith(BINARY) else ("asset", True)
        )
    return "doc", False


def _referenced(total: int, links: int, scripts: int, outside: int) -> str:
    if not total:
        return "nothing refers to it, which is not a reason to remove it"
    parts = [
        f"{n} {how}"
        for n, how in (
            (links, "by document links"),
            (scripts, "from scripts"),
            (outside, "from outside the trees"),
        )
        if n
    ]
    return f"{total} files refer to it ({', '.join(parts)})"


# survey


def _references(
    scope: set[str], texts: dict[str, str | None], now: set[str], top: Path, tree: Tree
) -> dict:
    """Per file of `scope`: who refers to it, split by how, and every reference by every file."""
    refs: dict[str, list[tuple]] = defaultdict(list)
    linked: dict[
        str, set
    ] = {}  # (line, target) of the links a document already reported
    for referrer in sorted(now):
        if referrer.endswith(DOCS):
            inside = referrer in scope
            try:
                text = (
                    texts[referrer]
                    if inside
                    else text_of((top / referrer).read_bytes())
                )
            except OSError:
                continue
            if text:
                refs[referrer] += link_refs(referrer, text, tree, inside)
                linked[referrer] = {
                    (ref[1], ref[3]) for ref in refs[referrer] if ref[0] == "link"
                }
    for referrer in sorted(scope):
        text = texts[referrer]
        if text is None or len(text) > 4_000_000:
            continue
        refs[referrer] += [
            ref
            for ref in token_refs(referrer, text, tree, scope)
            if (ref[1], ref[3]) not in linked.get(referrer, ())
        ]
        if referrer.endswith(".py"):
            refs[referrer] += import_refs(referrer, text, scope)
    for referrer, line, path in outside_mentions(top):
        if referrer not in scope and (hit := locate(referrer, path, tree)) in scope:
            refs[referrer].append(("path", line, path, hit))
    extension_inputs(texts, refs)
    staged_inputs(texts, refs)
    graph = {
        "refs": refs,
        "callers": defaultdict(set),
        "links": defaultdict(set),
        "scripts": defaultdict(set),
        "outside": defaultdict(set),
    }
    for referrer, items in refs.items():
        for kind, _, _, target in items:
            if target and target != referrer:
                graph["callers"][target].add(referrer)
                if kind == "link":
                    graph["links"][target].add(referrer)
                if referrer.endswith(SCRIPTS):
                    graph["scripts"][target].add(referrer)
                if not referrer.startswith(PREFIXES):
                    graph["outside"][target].add(referrer)
    return graph


def _rehearse(refs: dict, plan: dict, after: Tree) -> dict:
    """Point every reference again with the mapped files in their new places."""
    # `still` and `broke`/`stale` are keyed by referrer, `lost` by the file no longer reached.
    still, lost, broke, stale = (defaultdict(set) for _ in range(4))
    events: list[dict] = []
    repaired = 0
    for referrer in sorted(refs):
        moved = plan.get(referrer, referrer)
        for kind, line, raw, target in refs[referrer]:
            if kind == "link":
                lands_now = under(moved, path_of(raw) or "")
                lands_now = lands_now if lands_now and after.has(lands_now) else None
            else:
                lands_now = locate(moved, raw, after)
            if target and (
                target in plan
                and plan[target] is None
                or lands_now != plan.get(target, target)
            ):
                lost[target].add(referrer)
                (broke if kind == "link" else stale)[referrer].add(f"{line}:{raw}")
                fix = None
                new = plan.get(target, target)
                if new and after.has(new):
                    rel = posixpath.relpath(new, posixpath.dirname(moved))
                    fix = (rel if rel.startswith(".") else f"./{rel}") + (
                        "#" + raw.split("#", 1)[1] if "#" in raw else ""
                    )
                events.append(
                    {
                        "from": referrer,
                        "moved_to": moved,
                        "line": line,
                        "link": raw,
                        "target": target,
                        "fix": fix,
                    }
                )
            elif not target and kind == "link":
                if lands_now:
                    repaired += 1
                else:
                    still[referrer].add(f"{line}:{raw}")
    return {
        "still": still,
        "lost": lost,
        "broke": broke,
        "stale": stale,
        "events": events,
        "repaired": repaired,
    }


def _survey(root: Path, base: str, moves: dict[str, str | None] | None) -> dict:
    """Everything the rows and the report are built from. Reads the repository, writes nothing."""
    top = Path(git(root, "rev-parse", "--show-toplevel").decode().strip())
    commit = resolve_base(top, base)
    old = baseline(top, commit)
    old_digest = digests(top, old.values())
    now = existing(top)
    plan = expand_moves({path for path in now if path.startswith(PREFIXES)}, moves)
    data: dict[str, bytes] = {}
    for path in sorted(now):
        if path.startswith(PREFIXES):
            try:
                data[path] = (top / path).read_bytes()
            except OSError:
                pass
    scope = set(data)
    texts = {path: text_of(blob) for path, blob in data.items()}
    tree = Tree(now)
    graph = _references(scope, texts, now, top, tree)
    made = generators(
        {
            path: Code(texts[path], path.endswith(".py"))
            for path in sorted(scope)
            if path.endswith(CODE) and texts.get(path)
        },
        tree,
        scope,
    )
    # A literal such as package.json may be just an input. Only a resolved
    # destination can mark a file for regeneration.
    possible = {path: found for path, found in made.items() if found[1] == "names"}
    made = {path: found for path, found in made.items() if path not in possible}
    kinds = {path: kind_of(path, texts[path], path in made) for path in scope}
    numbered = defaultdict(list)
    for path in sorted(scope):
        if BRIEF.fullmatch(posixpath.basename(path)):
            numbered[posixpath.basename(path).lower()].append(path)
    pinned: dict[str, list[tuple[str, bool]]] = defaultdict(list)
    differences = defaultdict(list)
    for path in sorted(scope):
        if path.endswith(TABLES) and texts.get(path):
            for target, hashes in pins(path, texts[path], tree, scope):
                matches = sha256(data[target]) in hashes
                pinned[target].append((path, matches))
                if not matches:
                    differences[target].append(
                        {
                            "table": path,
                            "expected": hashes,
                            "baselineMatched": old_digest.get(old.get(target)) in hashes
                            if target in old
                            else None,
                        }
                    )
    callers, by_scripts = graph["callers"], graph["scripts"]
    # Byte-identical documents fold into the one that more files refer to.
    same: dict[str, list[str]] = defaultdict(list)
    for path in sorted(scope, key=lambda p: (-len(callers.get(p, ())), p)):
        if kinds[path][0] == "doc" and data[path].strip():
            same[sha256(data[path])].append(path)
    merge = {path: group[0] for group in same.values() for path in group[1:]}
    # The rehearsal points every reference again with the mapped files in their new places.
    after = Tree((tree.files - plan.keys()) | {new for new in plan.values() if new})
    show = _rehearse(graph["refs"], plan, after) if plan else None
    changed = changes(top, commit)
    untracked = set(
        zlist(
            git(top, "ls-files", "-z", "--others", "--exclude-standard", "--", *TREES)
        )
    )
    rows, gone = (
        [],
        {former: path for path, (letter, former) in changed.items() if letter == "R"},
    )
    for path in sorted(scope | set(old)):
        was, former = old.get(path), None
        letter, former = changed.get(path, ("", None))
        if (
            letter == "R" and former in old
        ):  # arrived since the baseline under a new name
            status = "renamed"
        elif not was:
            status = "untracked" if path in untracked else "added"
        elif path not in scope:
            status = "deleted"
        else:
            status = (
                "untracked" if path in untracked else STATUS.get(letter, "unchanged")
            )
        inside = path in scope
        kind, protected = kinds[path] if inside else kind_of(path, None, False, True)
        digest = (
            old_digest.get(old.get(former))
            if status == "renamed"
            else old_digest.get(was)
        )
        current = sha256(data[path]) if inside else None
        broken = sorted(
            {
                f"{line}:{raw}"
                for k, line, raw, target in graph["refs"].get(path, ())
                if k == "link" and not target
            }
        )
        after = (
            {key: show[key].get(path, set()) for key in ("broke", "stale", "lost")}
            if show
            else defaultdict(set)
        )
        text = texts.get(path, "")
        action, target, why = "KEEP", path, KIND[kind]
        if status == "deleted" and path in gone:  # the former name of a rename
            action, target, why = "MOVE", gone[path], "renamed in the working tree"
        elif status == "deleted":
            action, target, why = (
                "REMOVE",
                None,
                "deleted in the working tree, nothing committed yet",
            )
        elif path in plan:
            target = plan[path]
            action = "REMOVE" if target is None else "MOVE"
            why = (
                "removal requested by the mapping"
                if target is None
                else "move requested by the mapping"
            )
        elif kind == "generated":
            action, why = "GENERATE", f"generated file, written by {made[path][0]}"
        elif kind == "doc" and not text.strip():
            action, target, why = "REMOVE", None, "empty document"
        elif kind == "doc" and path in merge:
            action, target, why = "MERGE", merge[path], f"identical to {merge[path]}"
        elif (
            kind == "doc" and not by_scripts.get(path) and SUPERSEDED.search(text[:600])
        ):
            action, target, why = "ARCHIVE", None, "declares itself superseded"
        elif kind == "doc" and (broken or after["broke"] or after["stale"]):
            action = "REWRITE"
            why = f"{len(broken)} broken link(s) to repair"
            if show:
                why += f", {len(after['broke']) + len(after['stale'])} more stop resolving after the mapped moves"
        conflict = action == "MOVE" and target in scope and target not in plan
        tail = [
            _referenced(
                len(callers.get(path, ())),
                len(graph["links"].get(path, ())),
                len(by_scripts.get(path, ())),
                len(graph["outside"].get(path, ())),
            ),
            NOTE.get(status, ""),
        ]
        if status == "deleted" and protected:
            tail.append("protected: confirm that the deletion is intended")
        if conflict:
            tail.append(
                f"target already exists with {'identical' if current == sha256(data[target]) else 'different'} content"
            )
        row = {
            "path": path,
            "target": target,
            "action": action,
            "reason": "; ".join(part for part in (why, *tail) if part),
            "digest": digest,
            "broken": broken,
            "status": status,
            "kind": kind,
            "protected": protected,
            "size": len(data[path]) if inside else None,
        }
        if inside and current != digest:
            row["digest_current"] = current
        if status == "renamed":
            row["orig"] = former
        other = [
            p
            for p in numbered.get(posixpath.basename(path).lower(), ())
            if p.split("/")[1] != path.split("/")[1]
        ]
        if other:
            row["same_id_in_other_project"] = other
        if path in possible:
            row["possible_generator"] = possible[path][2]
        if path in made:
            row["generator"], row["generator_evidence"] = (
                made[path][0],
                f"{made[path][1]} {made[path][2]}",
            )
        if callers.get(path):
            row["referrers"] = {
                "total": len(callers[path]),
                "links": len(graph["links"][path]),
                "scripts": len(by_scripts[path]),
                "outside": len(graph["outside"][path]),
            }
        if by_scripts.get(path):
            row["referrers_scripts"] = sorted(by_scripts[path])
        if pinned.get(path):
            row["pinned_by"] = sorted({ledger for ledger, _ in pinned[path]})
            row["pin_ok"] = all(ok for _, ok in pinned[path])
            if differences.get(path):
                row["pin_differences"] = differences[path]
        if conflict:
            row["conflict"] = True
        if show:
            row["broken_after"] = sorted(
                show["still"].get(path, set()) | after["broke"]
            )
            for key, name in (
                ("broke", "new_broken"),
                ("stale", "new_stale"),
                ("lost", "breaks"),
            ):
                if after[key]:
                    row[name] = sorted(after[key])
        rows.append(row)
    return {
        "top": str(top),
        "base": base,
        "commit": commit,
        "moves": moves,
        "plan": plan,
        "rows": rows,
        "events": show["events"] if show else [],
        "repaired": show["repaired"] if show else 0,
    }


def inventory(
    root: Path, base: str = "HEAD", moves: dict[str, str | None] | None = None
) -> list[dict]:
    """One disposition row per file of the two trees, checked against `base` and rehearsed through `moves`.

    `moves` maps an old repository path (a file, or a folder for every file under it) to its new
    path, or to None to rehearse a removal. A path outside the two trees cannot be a key.
    """
    return _survey(Path(root), base, moves)["rows"]


# compare and report


def diff(before: list[dict], after: list[dict]) -> dict:
    """What changed between two inventories of the same baseline.

    Rows are paired by path or by the former path of a rename. `unpredicted` broke although the
    rehearsal in `before` did not expect it; `expected_but_fine` is the other way round.
    """
    by_path = {row["path"]: row for row in after}
    by_orig = {row["orig"]: row for row in after if "orig" in row}
    gone, broke, repaired, matched, still = [], [], [], set(), 0

    def links_of(row: dict) -> set[str]:
        return {entry.split(":", 1)[1] for entry in row["broken"]}

    for old in before:
        new = by_path.get(old["path"]) or by_orig.get(old["path"])
        if new is None:
            gone.append(old["path"])
            continue
        matched.add(new["path"])
        was, now = links_of(old), links_of(new)
        still += len(was & now)
        broke += [{"path": new["path"], "link": link} for link in sorted(now - was)]
        repaired += [{"path": new["path"], "link": link} for link in sorted(was - now)]
    predicted = {
        (row["target"], entry.split(":", 1)[1])
        for row in before
        for entry in row.get("new_broken", ())
    }
    actual = {(item["path"], item["link"]) for item in broke}
    return {
        "files": {
            "before": len(before),
            "after": len(after),
            "matched": len(matched),
            "gone": gone,
            "arrived": sorted(set(by_path) - matched),
        },
        "new_broken": broke,
        "repaired": repaired,
        "still_broken": still,
        "unpredicted": sorted(actual - predicted),
        "expected_but_fine": sorted(predicted - actual),
    }


def _table(
    out: list[str],
    title: str,
    head: list[str],
    body: list[list[object]],
    limit: int = 200,
) -> None:
    out += [f"## {title}", ""]
    if not body:
        out += ["None.", ""]
        return
    out += ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += [
        "| " + " | ".join(f"`{item}`".replace("|", "\\|") for item in row) + " |"
        for row in body[:limit]
    ]
    if len(body) > limit:
        out.append(f"\n… {len(body) - limit} more in `inventory.json`.")
    out.append("")


def markdown(report: dict, rows: list[dict]) -> str:
    """The report as a document a person can read, new broken links first."""
    meta, events, show = report["meta"], report["events"], report["rehearsal"]

    def count(key: str) -> Counter:
        return Counter(row[key] for row in rows)

    out = [
        "# Orchestration inventory and migration rehearsal",
        "",
        f"- Baseline `{meta['commit']}` (from `{meta['base']}`) in `{meta['root']}`: {len(rows)} files under {', '.join(TREES)}.",
        f"- Mapping: {'none, so nothing was rehearsed' if show is None else show['mapping']}.",
        f"- `inventory.json` sha256 `{meta['inventory_sha256']}`.",
        "",
    ]
    _table(
        out,
        "New broken links",
        ["File", "Line", "Link or mention", "Pointed at", "Fix"],
        [
            [
                event["from"]
                + (
                    f" -> {event['moved_to']}"
                    if event["moved_to"] != event["from"]
                    else ""
                ),
                event["line"],
                event["link"],
                event["target"],
                event["fix"] or "removed",
            ]
            for event in events
        ],
    )

    counts = [
        ["files", len(rows)],
        *[["action " + a, n] for a, n in sorted(count("action").items())],
        *[["status " + s, n] for s, n in sorted(count("status").items())],
        ["broken links now", sum(len(row["broken"]) for row in rows)],
        ["files pinned by SHA256", sum(1 for row in rows if row.get("pinned_by"))],
    ]
    if show is not None:
        counts += [
            [
                "broken links after the mapped moves",
                sum(len(row["broken_after"]) for row in rows),
            ],
            ["new broken links", sum(len(row.get("new_broken", ())) for row in rows)],
            [
                "path mentions that stop resolving",
                sum(len(row.get("new_stale", ())) for row in rows),
            ],
            ["links the moves repair", show["repaired"]],
        ]
    _table(out, "Counts", ["Count", "Value"], counts)
    _table(
        out,
        "Dispositions other than KEEP",
        ["Path", "Action", "Target", "Reason"],
        [
            [row["path"], row["action"], row["target"] or "", row["reason"]]
            for row in rows
            if row["action"] != "KEEP"
        ],
        300,
    )
    if show is not None:
        moved = [row for row in rows if row["action"] in ("MOVE", "REMOVE")]
        _table(
            out,
            "Protected files the mapping moves or removes",
            ["File"],
            [
                [f"{row['path']} -> {row['target'] or 'removed'} ({row['kind']})"]
                for row in moved
                if row["protected"]
            ],
        )
        _table(
            out,
            "Conflicts with files that stay",
            ["File"],
            [[row["path"]] for row in rows if row.get("conflict")],
        )
        _table(
            out,
            "Files outside the trees that lose a link or a path",
            ["File"],
            [
                [path]
                for path in sorted(
                    {
                        event["from"]
                        for event in events
                        if not event["from"].startswith(PREFIXES)
                    }
                )
            ],
        )
    _table(
        out,
        "Files changed since the baseline",
        ["Path", "Status"],
        [[row["path"], row["status"]] for row in rows if row["status"] != "unchanged"],
    )
    _table(
        out,
        "Broken links now",
        ["Path", "Line: link"],
        [[row["path"], entry] for row in rows for entry in row["broken"]],
        300,
    )
    _table(
        out,
        "Ledger pins that do not match",
        ["Path", "Table", "Matched the baseline file"],
        [
            [row["path"], item["table"], item["baselineMatched"]]
            for row in rows
            for item in row.get("pin_differences", [])
        ],
    )
    _table(
        out,
        "Possible generators requiring confirmation",
        ["Path", "Mention"],
        [
            [r["path"], r["possible_generator"]]
            for r in rows
            if "possible_generator" in r
        ],
    )
    out += [
        "## Verify",
        "",
        "```sh",
        f'git show "{meta["commit"]}:$relative_path" | shasum -a 256',
        'shasum -a 256 "$output/inventory.json"',
        "```",
        "",
    ]
    return "\n".join(out)


def write_inventory(root, base, moves, out):
    survey = _survey(root, base, moves)
    rows = survey["rows"]
    out = out or Path(survey["top"]) / ".tmp" / "inventory"
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(rows, ensure_ascii=False, indent=1) + "\n"
    (out / "inventory.json").write_text(text)
    moved = sum(1 for row in rows if row["action"] in ("MOVE", "REMOVE"))
    report = {
        "meta": {
            "root": ".",
            "base": survey["base"],
            "commit": survey["commit"],
            "moves": survey["moves"],
            "inventory_sha256": sha256(text.encode()),
        },
        "rehearsal": {
            "mapping": f"{moved} files moved or removed",
            "repaired": survey["repaired"],
        }
        if survey["plan"]
        else None,
        "events": survey["events"],
    }
    (out / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=1) + "\n"
    )
    (out / "report.md").write_text(markdown(report, rows))
    return rows, report, out


def _report(args: argparse.Namespace) -> int:
    moves = json.loads(args.moves.read_text()) if args.moves else None
    rows, survey, out = write_inventory(args.root, args.base, moves, args.out)
    print(
        f"{len(rows)} files: "
        + ", ".join(
            f"{n} {action}"
            for action, n in sorted(Counter(row["action"] for row in rows).items())
        )
    )
    print(
        f"{sum(len(row['broken']) for row in rows)} broken links now; {len(survey['events'])} links or paths break with the mapping"
    )
    print(f"Wrote {out}/inventory.json, report.json and report.md")
    return 2 if survey["events"] or any(row.get("conflict") for row in rows) else 0


def _compare(args: argparse.Namespace) -> int:
    result = diff(
        json.loads(args.before.read_text()), json.loads(args.after.read_text())
    )
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        (args.out / "diff.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=1) + "\n"
        )
    out: list[str] = []
    _table(
        out,
        "Links that broke",
        ["File", "Link"],
        [[item["path"], item["link"]] for item in result["new_broken"]],
    )
    out += [
        (
            f"Still broken: {result['still_broken']}. Repaired: {len(result['repaired'])}. "
            f"Broke without the rehearsal expecting it: {len(result['unpredicted'])}."
        ),
        "",
    ]
    files = result["files"]
    print(
        "\n".join(out)
        + f"Matched {files['matched']} of {files['before']}; gone: {', '.join(files['gone']) or 'none'}; "
        f"arrived: {', '.join(files['arrived']) or 'none'}."
    )
    return 2 if result["new_broken"] else 0


def main(argv: list[str] | None = None) -> int:
    """Command line entry. Exit status 2: the rehearsal or the comparison found new broken links."""
    parser = argparse.ArgumentParser(
        prog="inventory.py", description=__doc__.split("\n\n")[0]
    )
    parser.add_argument(
        "--root", type=Path, default=Path.cwd(), help="repository to read"
    )
    parser.add_argument(
        "--base", default="HEAD", help="commit the comparison starts from"
    )
    parser.add_argument(
        "--moves",
        type=Path,
        help="JSON object: old path -> new path, or null to remove",
    )
    parser.add_argument(
        "--out", type=Path, help="output folder (default: <root>/.tmp/inventory)"
    )
    parser.add_argument(
        "--before",
        type=Path,
        help="with --after: compare two saved inventories instead",
    )
    parser.add_argument("--after", type=Path)
    args = parser.parse_args(argv)
    try:
        return _compare(args) if args.before and args.after else _report(args)
    except (ValueError, OSError) as err:  # a JSONDecodeError is a ValueError
        print(f"error: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
