"""Read-only projections. Native and rehearsal numbers belong to different namespaces."""

import csv
import hashlib
import itertools
import json
import math
import os
import re
import subprocess
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BILL = ROOT / "docs/billing-cny/plan"
SUPER = ROOT / "docs/super-agent/08-planning"
PAY = Path(os.environ.get("RAKAZO_PAY_STATE", Path.home() / ".local/state/rakazo-pay"))
SUPPLEMENT = Path("docs/projects/super-agent/supplements.json")
SUPPLEMENT_FIELDS = {
    "book",
    "bookHash",
    "dependencyCodes",
    "minutes",
    "specHash",
    "test",
    "title",
    "writes",
}
CARD_ID = re.compile(r"X[0-9]{4,}")
HASH = re.compile(r"[0-9a-f]{64}")
MAX_SAFE_INTEGER = (1 << 53) - 1


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def read(path):
    return json.loads(path.read_text())


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def safe_integer(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    if not -MAX_SAFE_INTEGER <= value <= MAX_SAFE_INTEGER:
        return False
    return isinstance(value, int) or (math.isfinite(value) and value.is_integer())


def check_history(actual, history, head, key):
    if head and actual.get("status") in {"accepted", "pendingCI"}:
        check(actual.get("head") in history, key + " 不在集成分支")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rows(path, delimiter=","):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f, delimiter=delimiter))


def billing(head=None):
    cp = read(PAY / "checkpoint.json") if head else None
    if head:
        manifest = read(PAY / "manifest.json")
        for path, digest in manifest["hashes"].items():
            check(sha(ROOT / path) == digest, "计费派工输入已变更 " + path)

    def local(name):
        return read(PAY / name) if head else {}

    check(
        not head or (cp["summary"]["head"] == head and not cp["summary"]["issues"]),
        "计费快照需要更新",
    )
    cards = cp["cards"] if cp else {}
    table = rows(BILL / "dispatch.csv")
    specs = {r["执行编号"]: r for r in table}
    extra = local("supplemental-cards.json")
    allocations = local("migration-allocations.json")
    ordered = sorted(allocations, key=lambda k: int(allocations[k]))
    check(
        set(ordered) <= cards.keys()
        and all(
            int(allocations[b]) == int(allocations[a]) + 1
            for a, b in itertools.pairwise(ordered)
        ),
        "迁移编号不连续",
    )
    previous = {current: previous for previous, current in itertools.pairwise(ordered)}
    scope = local("implementation-write-scope.json")
    added = local("implementation-deps.json")
    removed = local("implementation-deps-removed.json")
    check(
        (added.keys() | removed.keys() | scope.keys()) <= cards.keys(),
        "实施修订含未知卡",
    )
    check(
        len(specs) == len(table) == 387 and not specs.keys() & extra.keys(), "计费编号"
    )
    if head:
        selected = set(manifest["selected"])
        check(
            cp["summary"]["branch"] == manifest["integration"] == "pay/integration"
            and len(selected) == len(manifest["selected"]) == cp["summary"]["selected"]
            and {k for k, r in specs.items() if r["阶段"] != "M3"}
            <= selected
            <= specs.keys()
            and selected | extra.keys() == cards.keys(),
            "计费选项或补卡变化，先重核范围",
        )
    commits = set(git("rev-list", head).splitlines()) if head else set()
    for key, r in (specs | extra).items():
        book = (PAY if key in extra else BILL) / r["任务书"]
        check(
            book.resolve().is_relative_to(
                (PAY if key in extra else BILL.parent).resolve()
            ),
            key + " 任务书越界",
        )
        digest = sha(book)
        if key in specs or r.get("任务书SHA256"):
            check(digest == r["任务书SHA256"], key + " 任务书变化")
        record = cards.get(key)
        if record:
            check(record["card"] == key and record["phase"] == r["阶段"], key)
            status, deps = record["status"], record["dependencies"]
            original = r["dependencies"] if key in extra else r["直接前置"].split()
            expected = (set(original) | set(added.get(key, []))) - set(
                removed.get(key, [])
            )
            if r["阶段"] == "M2":
                expected.add("E40")
            check(set(deps) == expected, key + " 实施依赖与计费快照不符")
            commit = record["commit"]
            if status == "VERIFIED":
                check(
                    record["reviewVerdict"] == "PASS"
                    and record["postmergeEvidence"]
                    and (
                        (commit in commits and record["after"] in commits)
                        or (
                            not commit
                            and not record["files"]
                            and record["baseline"] in commits
                        )
                    ),
                    key,
                )
        else:
            status, commit = ("M3_OFF" if r["阶段"] == "M3" else "UNKNOWN"), None
            deps = (r["直接前置"] + " " + r["条件前置"]).split()
        yield {
            "id": "pay/" + key,
            "source": r.get("任务编号", key),
            "project": "billing-cny",
            "uid": "billing-cny/" + r.get("任务编号", key),
            "module": r.get("能力范围", "实施补卡"),
            "reviewer": r.get("独立复核"),
            "decisions": r.get("决策", "").split(),
            "journeys": r.get("联合验收", "").split(),
            "original": r.get("原卡号", ""),
            "verification": r.get("验证方式", ""),
            "readOnly": r.get("只读核对", "").split(),
            "title": r["交付"],
            "book": str(book.resolve().relative_to(ROOT))
            if key in specs
            else str(book),
            "digest": digest,
            "phase": r["阶段"],
            "dispatchHold": r.get("dispatchHold"),
            "owner": r["负责人"],
            "migration": allocations.get(key),
            "migrationAfter": "pay/" + previous[key] if key in previous else None,
            "status": status,
            "head": commit,
            "minutes": int(r.get("预计分钟") or 110),
            "estimated": key in extra,
            "paths": sorted(
                {
                    p.replace("<序号>", allocations.get(key, "<序号>"))
                    for p in r["允许写入"].split() + scope.get(key, [])
                }
            ),
            "test": r["验证命令或复核项"],
            "revision": r.get("范围修订", ""),
            "deps": sorted({"pay/" + d for d in deps}),
            "done": status == "VERIFIED",
        }


def native(head):
    ledger = (
        Path(git("rev-parse", "--path-format=absolute", "--git-common-dir"))
        / "always-on-plan.sqlite"
    )
    return json.loads(
        subprocess.check_output(["node", HERE / "native.mjs", ledger, head], cwd=ROOT)
    )


def published():
    # Compiled from the checkout only. A local database must not be necessary in CI.
    data = json.loads(
        subprocess.check_output(
            ["node", HERE / "reconcile.mjs", "--manifest"], cwd=ROOT
        )
    )
    for row in data.values():
        extras = ROOT / Path(row["path"]).parent / "spec.json"
        row.update(status="UNKNOWN", head=None)
        if extras.exists():
            row["source"] = read(extras)["deliver"].split(" ")[0]
    return data


def supplements():
    """Explicit manifest for native extensions registered beyond the frozen rows."""
    path = ROOT / SUPPLEMENT
    if not path.exists():
        return {}
    data = read(path)
    check(
        isinstance(data, dict)
        and set(data) == {"version", "cards"}
        and safe_integer(data["version"])
        and data["version"] == 1
        and isinstance(data["cards"], dict),
        "增补清单格式不符",
    )
    for key, entry in data["cards"].items():
        check(
            isinstance(key, str) and CARD_ID.fullmatch(key),
            "增补清单编号无效 " + str(key),
        )
        check(
            isinstance(entry, dict)
            and set(entry) == SUPPLEMENT_FIELDS
            and isinstance(entry["title"], str)
            and isinstance(entry["test"], str)
            and isinstance(entry["book"], str)
            and safe_integer(entry["minutes"])
            and all(
                isinstance(entry[field], str)
                and HASH.fullmatch(entry[field])
                for field in ("specHash", "bookHash")
            )
            and all(
                isinstance(entry[field], list)
                and all(isinstance(value, str) for value in entry[field])
                for field in ("writes", "dependencyCodes")
            ),
            key + " 增补登记字段不符",
        )
        check(len(set(entry["writes"])) == len(entry["writes"]), key + " 写权重复")
        check(
            len(set(entry["dependencyCodes"])) == len(entry["dependencyCodes"]),
            key + " 依赖重复",
        )
    return data["cards"]


def supplement_record(sid, entry, actual, head=None):
    check(actual is not None, sid + " 缺原生规格")
    check(entry["specHash"] == actual["specHash"], sid + " 规格摘要不符")
    check(entry["title"] == actual["title"], sid + " 标题不符")
    check(entry["minutes"] == actual["minutes"], sid + " 工时不符")
    check(entry["test"] == actual["test"], sid + " 测试路径不符")
    check(sorted(entry["writes"]) == sorted(actual["writes"]), sid + " 写权不符")
    check(
        sorted(entry["dependencyCodes"]) == sorted(actual["dependencyCodes"]),
        sid + " 依赖不符",
    )
    book = actual["path"]
    check(entry["book"] == book, sid + " 任务书路径不符")
    check(
        (ROOT / book).resolve().is_relative_to(SUPER.parent.resolve()),
        sid + " 任务书越界",
    )
    if head:
        try:
            digest = hashlib.sha256(
                subprocess.check_output(
                    ["git", "show", f"{head}:{book}"],
                    cwd=ROOT,
                    stderr=subprocess.DEVNULL,
                )
            ).hexdigest()
        except subprocess.CalledProcessError:
            raise ValueError(sid + " 缺任务书") from None
    else:
        check((ROOT / book).is_file(), sid + " 缺任务书")
        digest = sha(ROOT / book)
    check(digest == entry["bookHash"], sid + " 任务书摘要不符")
    paths = []
    extras = [
        *actual["writes"],
        actual["test"],
        *([actual["regression"]] if actual.get("regression") else []),
        *(actual.get("companions") or []),
    ]
    for path in extras:
        if path not in paths:
            paths.append(path)
    command = (
        "pnpm test:integration --spec="
        if actual["test"].endswith(".postgres.test.ts")
        else "pnpm exec vitest run "
    ) + actual["test"]
    status = actual.get("status", "UNKNOWN")
    return {
        "id": "ao/" + sid,
        "project": "always-on",
        "uid": "always-on/" + sid,
        "module": Path(book).parts[-2],
        "requirements": [],
        "journeys": [],
        "owner": actual.get("owner"),
        "reviewer": actual.get("reviewer"),
        "history": actual.get("history", []),
        "evidence": actual.get("evidence", {}),
        "draft": sid,
        "mapping": "SUPPLEMENT",
        "priorWriters": [],
        "source": sid,
        "title": actual["title"],
        "phase": "增补登记",
        "status": status,
        "head": actual.get("head"),
        "minutes": actual["minutes"],
        "paths": paths,
        "test": command,
        "book": book,
        "digest": digest,
        "nativeBook": book,
        "revision": "",
        "deps": sorted({"ao/" + d for d in actual["dependencyCodes"]}),
        "done": status == "accepted",
    }


def super_agent(head=None):
    live = native(head) if head else published()
    table = rows(SUPER / "unified/mapping.tsv", "\t")
    history = set(git("rev-list", head).splitlines()) if head else set()
    backlog = read(SUPER / "backlog.json")
    extra = supplements()
    for k, spec in backlog["imports"].items():
        check(
            k in live
            and all(
                live[k][field] == v
                for field, v in spec.items()
                if field not in {"cards", "groupChecks"}
            ),
            k + " 上游规格变化",
        )
    tasks = {t["id"]: t for t in backlog["tasks"]}
    increments = {t["id"] for t in backlog["tasks"] if t["scope"] == "increment"}
    split_ids = set(backlog["splits"])
    increment_rows = [r for r in table if r["处理"] not in ("MERGE", "KEEP")]
    counts = Counter(r["来源或只读分片"] for r in increment_rows)
    check(
        split_ids <= increments
        and {source for source, count in counts.items() if count == 2} == split_ids,
        "拆分来源不一致",
    )
    expected = Counter({source: 1 for source in increments})
    expected.update(split_ids)
    check(counts == expected, "来源覆盖不完整")
    upstream = Counter(
        r["目标编号（增量未分配）"]
        for r in table
        if r["处理"] in ("MERGE", "KEEP")
    )
    check(
        upstream == Counter(backlog["imports"].keys())
        and len(table) == len(increments) + len(split_ids) + len(backlog["imports"]),
        "映射行数不符",
    )
    registered = {
        (v["source"], v["test"]): k
        for k, v in live.items()
        if k not in backlog["imports"] and k not in extra
    }
    names = {}
    for r in table:
        source, draft, _, action, _, _, _, paths, *_ = r.values()
        actual = draft if action in ("KEEP", "MERGE") else None
        for path in paths.split():
            if (source, path) in registered:
                check(actual is None, draft)
                actual = registered[source, path]
        names[draft] = "ao/" + actual if actual else "candidate/" + draft
    check(len(names) == len(set(names.values())) == len(table), "重复映射")
    for sid in extra:
        check(sid in live, sid + " 缺原生规格")
    mapped = {key for key in names.values() if key.startswith("ao/")}
    check(
        {"ao/" + k for k in live} == mapped | {"ao/" + k for k in extra}
        and not mapped & {"ao/" + k for k in extra},
        "未映射登记",
    )
    for r in table:
        (
            source,
            draft,
            title,
            action,
            phase,
            deps,
            prior,
            paths,
            minutes,
            test,
            reason,
            book,
        ) = r.values()
        key = names[draft]
        code = key.split("/")[1]
        actual = live[code] if key.startswith("ao/") else None
        direct = {names[d] for d in deps.split() if d != "—"}
        if actual:
            check(
                direct == {"ao/" + d for d in actual["dependencyCodes"]},
                key + " 依赖偏移",
            )
            if action not in ("MERGE", "KEEP"):
                check(
                    set(paths.split()) == set(actual["writes"] + [actual["test"]]),
                    key + " 范围偏移",
                )
            check_history(actual, history, head, key)
        status = actual["status"] if actual else "UNREGISTERED"
        upstream = action in ("KEEP", "MERGE")
        if upstream:
            origin = backlog["imports"][code]
            check(
                book == origin["path"]
                and (origin["cards"] or [code]) == source.split(),
                key + " 来源错配",
            )
        project = "always-on" if upstream else "super-agent"
        task = tasks.get(source, {}) if not upstream else {}
        suffix = ""
        if counts[source] == 2:
            suffix = (
                ".1"
                if backlog["splits"][source]["test_path"] in paths.split()
                else ".2"
            )
        check(
            (ROOT / book).resolve().is_relative_to(SUPER.parent.resolve()),
            "任务书越界 " + book,
        )
        if not upstream:
            check(Path(book).stem == source and task, "任务书来源变化 " + key)
        meta = actual or {}
        yield {
            "id": key,
            "project": project,
            "uid": project + "/" + (code if upstream else source + suffix),
            "module": backlog["modules"].get(
                task.get("module"), Path(book).parts[-2] if upstream else phase
            ),
            "requirements": task.get("requirements", []),
            "journeys": task.get("scenarios", []),
            "owner": meta.get("owner"),
            "reviewer": meta.get("reviewer"),
            "history": meta.get("history", []),
            "evidence": meta.get("evidence", {}),
            "draft": draft,
            "mapping": action,
            "priorWriters": [names[d] for d in prior.split() if d != "—"],
            "source": source,
            "title": title,
            "phase": phase,
            "status": status,
            "head": actual["head"] if actual else None,
            "minutes": int(minutes),
            "paths": paths.split(),
            "test": test,
            "book": book,
            "digest": sha(ROOT / book),
            "nativeBook": actual["path"] if actual else None,
            "revision": reason,
            "deps": sorted(direct | {names[d] for d in prior.split() if d != "—"}),
            "done": status == "accepted",
        }
    for sid, entry in extra.items():
        check(sid not in backlog["imports"], sid + " 已在历史清单")
        actual = live.get(sid)
        record = supplement_record(sid, entry, actual, head)
        check_history(actual, history, head, record["id"])
        check(
            all(dep in live for dep in actual["dependencyCodes"]),
            sid + " 前置未登记",
        )
        yield record
