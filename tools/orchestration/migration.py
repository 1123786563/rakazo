"""Check earlier delivery bundles using the same objects and published inputs."""

from collections import Counter
from pathlib import Path

from sources import BILL, PAY, SUPER, check, sha

REFERENCE = {
    p.name: p
    for p in (
        BILL / "dispatch.csv",
        SUPER / "backlog.json",
        SUPER / "unified/mapping.tsv",
    )
}
LEGACY = {
    "checkpoint.json",
    "implementation-write-scope.json",
    "implementation-deps.json",
    "implementation-deps-removed.json",
    "supplemental-cards.json",
    "migration-allocations.json",
    *REFERENCE,
}


def normalize(card, fixes):
    row = dict(card)
    if row.get("migration"):
        paths = sorted({p.replace("<序号>", row["migration"]) for p in row["paths"]})
        if row["paths"] != paths:
            row["paths"] = paths
            fixes["allocatedMigration"] += 1
    if Path(row["book"]).is_absolute():
        row["book"] = "local-billing/" + Path(row["book"]).name
        fixes["localBook"] += 1
    command = row["test"].replace(str(PAY) + "/bin/", "")
    if row["test"] != command:
        row["test"] = command
        fixes["localCommand"] += 1
    return row


def compare(previous, current):
    check(
        current["mode"] == "live" and current["heads"] == previous["heads"],
        "两次采集的开发线不同，请使用同一基线",
    )
    old, new = previous["cards"], current["cards"]
    check(
        set(old) == {k for k, c in new.items() if c["adapter"] != "tasks"},
        "原卡覆盖变化，请逐项核对增减",
    )
    inputs = {Path(path).name: digest for path, digest in previous["hashes"].items()}
    check(
        len(previous["hashes"]) == len(inputs) and LEGACY == set(inputs),
        "旧快照来源摘要不完整",
    )
    for name, digest in inputs.items():
        actual = sha(REFERENCE[name]) if name in REFERENCE else current["inputs"][name]
        check(digest == actual, name + " 输入已变，请勿替换旧快照")
    fixes = Counter()
    totals = Counter()
    for key, card in sorted(old.items()):
        check(
            {
                "id",
                "source",
                "book",
                "digest",
                "paths",
                "deps",
                "status",
                "done",
                "head",
                "test",
            }
            <= card.keys(),
            "缺少旧卡字段 " + key,
        )
        row = normalize(card, fixes)
        for field, value in row.items():
            check(
                field in new[key] and new[key][field] == value, f"{key} 的 {field} 变化"
            )
        totals.update(
            tasks=1,
            dependencies=len(row["deps"]),
            completed=int(row["done"]),
            commits=int(bool(row["head"])),
        )
    return {
        "verified": True,
        "heads": current["heads"],
        "totals": dict(totals),
        "normalizations": dict(fixes),
        "inputs": len(inputs),
    }
