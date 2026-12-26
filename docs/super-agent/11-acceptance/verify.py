"""Recheck the design offline. Never signs a production release."""
import csv
import json
import re
import subprocess
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
ROOT = BASE.parents[1]
TASK = BASE / "09-tasks"
ACCEPT = BASE / "11-acceptance"
DECISIONS = BASE / "08-decisions"


def require(value, reason):
    if not value:
        raise ValueError(reason)


def run(*args, code=0):
    result = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=300)
    if result.returncode != code:
        raise RuntimeError(f"{Path(args[0]).name} returned {result.returncode}\n"
                           f"{result.stderr[-1200:]}\n{result.stdout[-400:]}")
    return result.stdout


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def ledger(name):
    with (DECISIONS / name).open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    require(len(rows) == len({r["phase"] for r in rows}), name + " phase")
    for r in rows:
        require(all(r.values()) and None not in r, name + " shape")
        evidence = r["evidence"]
        if "@" in evidence:
            # An original record refers to an intentionally superseded validator.
            path, revision = evidence.rsplit("@", 1)
            require(re.fullmatch("[a-f0-9]{7,40}", revision) and not path.startswith("/") and ".." not in Path(path).parts, evidence)
            run("git", "cat-file", "-e", f"{revision}:docs/super-agent/{path}")
        else:
            target = (DECISIONS / evidence).resolve()
            require(target.is_relative_to(BASE) and target.is_file(), evidence)
    return {r["phase"] for r in rows}


def main():
    check = json.loads(run("node", TASK / "validate-tasks.mjs"))
    require(check["ok"], "plan")
    ready = json.loads(run(sys.executable, "-B", TASK / "ready.py", "--check"))
    require(ready["independent"] + ready["pending"] == check["increment"], "handover")
    data = load(TASK / "tasks.json")
    cases = json.loads(run(sys.executable, "-B", TASK / "test_plan.py"))
    require(cases == load(TASK / "mutations.json"), "mutation ledger")
    samples = json.loads(run("node", TASK / "check-fixtures.mjs"))
    require(samples == load(TASK / "fixture-results.json"), "fixture ledger")
    require(samples["decoded"] == len(data["tasks"]), "sample count")
    run(ROOT / "node_modules/.bin/tsc", "--ignoreConfig", "--strict", "--noEmit",
        "--target", "es2023", "--module", "nodenext", "--skipLibCheck",
        "--allowImportingTsExtensions", BASE / "06-contracts/types.ts",
        BASE / "06-contracts/fixtures.ts", TASK / "calibration/slices.ts")
    trials = run("node", "--test", "--test-reporter=tap", TASK / "calibration/trials.mjs")
    require("# pass 6" in trials and "# skipped 0" in trials, "calibration count")
    live = [json.loads(line) for line in run("node", ACCEPT / "run.mjs", "all").splitlines()]
    frozen = [json.loads(line) for line in (ACCEPT / "prototype.jsonl").read_text().splitlines()]
    require(live == frozen, "milestone evidence")
    require([r["id"] for r in live] == [m["id"] for m in data["milestones"]], "milestone ids")
    require(all(r["prototype"] == "PASS" and r["production"] == "NOT_VERIFIED" for r in live),
            "production overclaim")
    refused = run("node", ACCEPT / "run.mjs", "M0", "--production", code=2)
    require(json.loads(refused)["production"] == "NOT_VERIFIED", "production refusal")
    diagrams = json.loads(run("node", ACCEPT / "diagrams.mjs"))
    links = json.loads(run(sys.executable, "-B", ACCEPT / "links.py"))
    require(links["errors"] == 0 and diagrams["formal"] == 17, "links and diagrams")
    decisions = ledger("decisions.tsv")
    records = ledger("verification.tsv")
    for name, count, folder, width, ids in [
        ("ADR", 22, DECISIONS, 3, decisions),
        ("EXP", 12, BASE / "07-experiments", 2, records),
    ]:
        expected = {f"{name}-{n:0{width}}" for n in range(1, count + 1)}
        require(expected <= ids, name + " ledger")
        require({f.stem for f in folder.glob(name + "-*.md")} == expected, name + " files")
        require(all(key in (folder / "index.md").read_text() for key in expected), name + " links")
    review = (ACCEPT / "design-review.md").read_text()
    require(re.findall(r"^\|\s*(\d\d)\s*\|", review, re.M) == [f"{n:02}" for n in range(1,18)], "review")
    summary = (BASE / "baseline.md").read_text()
    for scenario, count in (("increment", check["increment"]), ("full", check["tasks"])):
        rows = [t for t in data["tasks"] if scenario == "full" or t["scope"] == scenario]
        work = sum(t["minutes"] + data["calendar"]["reviewMinutes"] for t in rows)
        dates = [data["schedule"][scenario][kind]["release"] for kind in ("normal", "risk")]
        cells = [str(count), f"{work//60} 小时 {work%60} 分", *dates]
        require(any(all(cell in line for cell in cells) for line in summary.splitlines()), "dates "+scenario)
    print(json.dumps(dict(plan=check, ready=ready, rejected=cases["rejected"], samples=samples["decoded"],
                          executed=len(samples["executed"]), trials=6, strictTypes=True,
                          milestones=len(live), production="NOT_VERIFIED", productionExit=2,
                          diagrams=diagrams, links=links, records=len(records), decisions=22,
                          designReview=17, mounts=len(data["mounts"])), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
