"""Check the seven reports against live package manifests, the original task data and local evidence."""
import csv
import json
import os
import re
import subprocess
import sys
from collections import Counter
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree

here = Path(__file__).resolve().parent
root = here.parents[3]
files = ["rakazo-architecture", "rakazo-feature-inventory", "rakazo-reuse-matrix",
         "mira-desktop", "mira-web", "mira-mobile", "feature-comparison"]


def table(filename):
    with (here / filename).open() as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def rows(name, pattern):
    lines = (here.parent / (name + ".md")).read_text().splitlines()
    return [[s.strip() for s in line[1:-1].split("|")] for line in lines if re.match(pattern, line)]


def check_links():
    counts = Counter()
    known = {row["url"] for row in table("mira-public-1.tsv")}
    for name in files:
        text = (here.parent / (name + ".md")).read_text()
        assert text.count("\n# ") == 0 and text.startswith("# ") and text.count("```") % 2 == 0
        for label, target in re.findall(r"\[([^\]]*)\]\(([^)]+)\)", text):
            link = urlsplit(target)
            if link.scheme:
                assert target in known, (name, target)
                counts["public"] += 1
                continue
            assert not link.path.startswith("/")
            path = (here.parent / link.path).resolve()
            assert path.is_relative_to(root) and path.exists(), (name, target)
            counts["local"] += 1
            if link.fragment:
                line = int(link.fragment.removeprefix("L"))
                content = path.read_text().splitlines()
                assert 1 <= line <= len(content), (name, target)
                marker = re.match(r"([SMWDBCP]\d+)", label)
                if marker and (path.name == "timeline.json" or path.stem in files):
                    assert marker[1] in content[line-1], (name, target, label)
                counts["lines"] += 1
    return dict(counts)


def check_assets():
    costs = Counter()
    cards = Counter()
    for item in table("effort.tsv"):
        costs[item["asset"]] += int(item["implementationMinutes"]) + int(item["reviewMinutes"])
        cards[item["asset"]] += 1
    assets = rows("rakazo-reuse-matrix", r"^\| R\d\d ")
    assert {row[1] for row in assets} == {"KEEP", "ADAPT", "NEW", "REPLACE", "REMOVE", "REFACTOR"}
    assert len(assets) == 29 and sum(cards.values()) == 366 and sum(costs.values()) == 20980
    for i, row in enumerate(assets, 1):
        key = f"R{i:02d}"
        assert len(row) == 7 and row[0].startswith(key + " ") and all(row)
        original = i if i <= 25 else {26: 8, 27: 19, 28: 22, 29: 5}[i]
        assert f"reuse-matrix.md#L{original + 6})" in row[0]
        assert row[-1] == f"{cards[key]} / {costs[key]}", (key, row[-1])
    features = rows("feature-comparison", r"^\| F\d\d ")
    expected = [f"F{i:02d}" for i in range(1, 21)]
    assert [row[0][:3] for row in features] == expected * 2
    assert all(len(row) == 7 and all(row) for row in features)
    return {"assets": len(assets), "features": len(expected), "minutes": sum(costs.values())}


def check_graph():
    edges = [row for row in table("dependencies.tsv") if row["kind"] == "workspace"]
    xml = ElementTree.parse(here / "workspace.svg")
    labels = [item.text for item in xml.findall("{*}g/{*}title")]
    assert sorted(labels) == sorted(" ".join(row[k] for k in ("source", "section", "target")) for row in edges)
    manifests = {p["manifest"]: p for p in table("workspace.tsv")}
    graph_rows = rows("rakazo-architecture", r"^\| \[.*?\]\(\.\./\.\./\.\./[^)]*package\.json\) \s*\|")
    # The same app manifest can also be cited in the launch table.
    graph_rows = graph_rows[:len(manifests)]
    seen = set()
    for row in graph_rows:
        path = row[0].split("../../../")[1].rstrip(")")
        name = manifests[path]["name"]
        seen.add(name)
        for field, cell in zip(("dependencies", "devDependencies"), row[1:3]):
            expected = [item["target"].split("/")[-1] for item in edges if item["source"] == name and item["section"] == field]
            assert cell == ("、".join(expected) or "无"), (path, field, cell)
    assert len(seen) == len(manifests) == 26
    return {"manifests": len(seen), "edges": len(edges)}


def check_units():
    runs = {"unit-1": {}, "clean-1": {}, "clean-2": {}}
    for row in table("unit-results.tsv"):
        source = root / row["file"]
        assert source.resolve().is_relative_to(root)
        assert sha256(source.read_bytes()).hexdigest() == row["sourceSha256"]
        group = runs[row["round"]]
        assert row["file"] not in group and row["failed"] == row["skipped"] == "0"
        if row["round"] == "unit-1":
            assert row["status"] == "failed" and row["setupError"] == "Invalid URL" and row["passed"] == "0"
        else:
            assert row["status"] == "passed" and row["setupError"] == "-"
        group[row["file"]] = int(row["passed"])
    assert runs["clean-1"] == runs["clean-2"]
    assert len(runs["clean-1"]) == 6 and runs["unit-1"].keys() == runs["clean-1"].keys()
    assert sum(runs["clean-1"].values()) == 339
    return {"recordedUnitPassesPerCleanRound": 339}


def check_product():
    trials = here.parents[1] / "07-experiments"
    delivery = json.loads((trials / "product/delivery.json").read_text())["output"]
    assert delivery["sendRequests"] == 2 and delivery["sameRun"] and delivery["gaps"] == [7, 8]
    notice, artifact = delivery["notification"], delivery["artifact"]
    assert not notice["hasRunId"] and notice["sameThread"] and notice["sameRunAfterRead"]
    report = (trials / "live/report.md").read_bytes()
    assert len(report) == artifact["bytes"] == 210 and sha256(report).hexdigest() == artifact["digest"]
    assert artifact["secondSession"] == artifact["download"] == 200
    assert artifact["foreignThread"] == artifact["foreignWithEtag"] == 404 and artifact["anonymous"] == 401
    approvals = json.loads((trials / "product/approval.json").read_text())
    races = [trial for batch in approvals for trial in batch if trial["mode"] == "race"]
    assert len(races) == 2 and all(sorted(r["requests"]) == [200, 409] for r in races)
    assert {(r["decision"], r["writes"]) for r in races} == {("deny", 0), ("allow", 1)}
    return {"recordedRaces": len(races), "recordedReportBytes": len(report)}


def check_observations():
    first, second = [table(f"mira-public-{n}.tsv") for n in (1, 2)]
    assert len(first) == len(second) == 16 and first[0]["utc"] != second[0]["utc"]
    for a, b in zip(first, second):
        a.pop("utc")
        b.pop("utc")
        assert a == b and a["result"] == "ok", a
    mira = here.parent / "mira"
    actual = json.loads(subprocess.check_output(["node", mira / "verify.mjs"], cwd=root))
    assert actual == json.loads((mira / "verdict.json").read_text())
    assert actual["days"] == [7, 8] and actual["verdict"] == "needs_correction"
    output = subprocess.check_output(["node", "--import", "tsx", here / "routing.mjs"],
                                     cwd=root, env={**os.environ, "TSX_DISABLE_CACHE": "1"})
    assert output == (here / "routing.txt").read_bytes()
    return {"anonymousChecksPerRound": len(first), "routing": len(output.splitlines()), "mira": actual["verdict"]}


if __name__ == "__main__":
    subprocess.run([sys.executable, "-B", here / "collect.py"], cwd=root, stdout=subprocess.DEVNULL, check=True)
    print(json.dumps({**check_links(), **check_assets(), **check_graph(), **check_units(), **check_product(), **check_observations()}, sort_keys=True))
