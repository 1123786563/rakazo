"""Rebuild evidence indexes and reject release claims that exceed the observations."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
ROOT = BASE.parents[1]
LAB = BASE / "07-experiments"
PLAN = BASE / "08-planning"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def run(*args, code=0, parse=True):
    proc = subprocess.run(args, cwd=ROOT, text=True, capture_output=True, timeout=600)
    if proc.returncode != code:
        raise RuntimeError(f"{Path(args[0]).name} {Path(args[1]).name} exit {proc.returncode} "
                           + proc.stderr[-1200:] + proc.stdout[-350:])
    return json.loads(proc.stdout) if parse else proc.stdout.strip()


def py(path, *args):
    return run(sys.executable, "-B", BASE / path, *args)


def js(path, *args, **kwargs):
    return run("node", BASE / path, *args, **kwargs)


def load(path):
    return json.loads((BASE / path).read_text())


def same(actual, path):
    require(actual == load(path), "evidence changed: " + str(path))
    return actual


def check_agents(book):
    folder = "07-experiments/agents/"
    signed = js(folder+"isolation.mjs", "--offline")
    require(signed == {"sources":10,"reviews":11,"revisions":1}, "review receipts")
    proof = load(folder+"dispatch.json")
    active=len(book["allocation"]["increment"]["slots"])
    require(proof["requests"]==proof["completed"]==active and proof["pendingDenied"] and proof["upstream"]==sum(bool(r["cards"]) for r in book["imports"].values()) and proof["simulated"] and
            set(proof["concurrent"])==set(book["team"]), "dispatch")
    require(set(proof["mappingRejections"]) == {"B10.dependencyCodes", "A03.regression", "X0177.stage",
            "X0179.path", "E09.cards", "E09.allowed_files"}, "handoff mapping drift")
    require(proof["foreignInitiatorsRejected"] == active * (len(book["team"])-1)
            and {"assignment", "identity", "separation", "reuse"} <= set(proof["rejected"]),
            "independent review")
    repeats = [load(folder+path+".json") for path in ["parallel", "replay"]]
    for attempt in repeats:
        require(attempt["simultaneous"]==20 and attempt["deniedCrossDatabase"]==40 and
                attempt["continuedWhileReviewHeld"]==19 and attempt["faultCleanup"] and
                attempt["after"]==attempt["pools"], "database isolation")
        require([(p["key"], p["databases"], p["roles"]) for p in attempt["peak"]]==
                [("PG1",10,10),("PG2",10,10)],"pool packing")
    require(repeats[0]["results"]==repeats[1]["results"] and
            set(repeats[0]["results"])==set(book["team"]),"replay")
    crash = load(folder+"crash.json")
    require([crash[k]["removed"] for k in ("whileRunning","afterExit","replay")]==[0,1,0] and
            crash["remaining"]=={"databases":0,"roles":0},"recovery")
    suite=load(folder+"suites.json")
    require([r["outcome"]for r in suite]==["passed","limited","limited","passed","passed"] and
            [r["roleCap"] for r in suite]==[4,4,4,8,8] and
            [r["pool"] for r in suite[3:]]==["PG1","PG2"] and
            all(r["summary"].endswith("25 passed (25)") for r in suite[3:]), "RLS evidence")
    return dict(**signed,reviewBriefs=proof["requests"],foreignInitiatorsRejected=proof["foreignInitiatorsRejected"],
                handoffSimulation=dict(upstream=proof["upstream"],mappingRejections=proof["mappingRejections"],
                    rejected=len(proof["gateRejections"]),pendingDenied=proof["pendingDenied"],
                    first=proof["first"],completed=proof["completed"]),
                pools=2,concurrency=20,blockedAccess=40,
                crashRecovery=True,independentJobs=19,product="NOT_VERIFIED")


def check_unified(book):
    folder = "08-planning/unified/"
    plan = js(folder+"catalog.mjs", "--check")
    proof = load(folder+"evidence.json")
    require(plan == proof["catalog"] and proof["isolated"] and proof["production"]=="NOT_IMPORTED", "catalog drift")
    require(plan["mapped"] == len(book["allocation"]["increment"]["slots"]), "source coverage")
    audit = py(folder+"inventory.py")
    require(audit["removed"]==1506 and audit["relocated"]==3, "inventory drift")
    registered = proof["original"]["registered"]
    tail = proof["original"]["tail"]
    require(registered + tail == plan["candidates"], "registered split")
    expected_paths = [] if plan["pathBlocked"] else book["source_rules"]["path_gates"]
    require(sorted(proof["original"]["nativePaths"]) == sorted(expected_paths) and
            len(proof["original"]["rejected"]) == plan["pathBlocked"], "native paths")
    model = proof["graph"]
    require(model["graph"]==plan["upstream"]+plan["candidates"] and model["childCards"]==tail
            and model["maxMinutes"]<=60, "unified graph")
    candidates = sorted((line.split("\t") for line in (PLAN/"unified"/"mapping.tsv").read_text().splitlines()[1:]
                         if line.split("\t")[3] in {"MIGRATE","REBASE","SPLIT"}),
                        key=lambda row: int(row[1][1:]))
    require(len(candidates)==plan["candidates"], "mapping rows")
    prefix_edges = sum(0 if row[5]=="—" else len(row[5].split(" ")) for row in candidates[:registered])
    require(model["rawEdges"]==plan["before"] and model["reducedEdges"]+prefix_edges==plan["after"], "edge counts")
    require(sum(proof["probe"].values())==plan["probes"] and len(model["roots"])==10, "preparation")
    x=proof["experiment"]
    require(x["books"]==plan["candidates"] and x["added"]==tail and sum(x["waves"])==tail
            and not x["reimport"], "round trip")
    require(x["flow"]["crash"]=="SIGKILL" and x["flow"]["restart"] and
            x["flow"]["ops"]==["claim","submit","reject","claim","submit","review-local"], "recovery")
    require(len(x["flow"]["rejected"])==6 and x["rollback"] and x["mismatch"], "fault injection")
    require(len(proof["pool"]["checks"])>=19 and
            [sum(c!="idle" for c in proof["pool"][k]) for k in ["oneCard","moreCards"]]==[1,4], "contention")
    require(not proof["preview"]["firstDisplaced"] and not proof["snapshot"]["sourceChanges"], "original team")
    by_name={s["scenario"]:s for s in proof["scenarios"]}
    complete = lambda name: plan["candidates"] if name in {"serial","pilot"} else tail
    require(len(by_name)==12 and all(s["busy"]+s["idle"]==10*s["minutes"] and s["completed"]==complete(s["scenario"])
            and s["peak"]<=10 and round(10*s["busy"]/s["minutes"],2)==s["utilization"] for s in by_name.values()),"replay")
    trials={(x["variation"],x["name"]):x for x in proof["sensitivity"]}
    require(len(trials)==9 and by_name["afterG6"]["aoEnd"]==by_name["serial"]["aoEnd"] and
            all(trials[i,"afterG6"]["aoEnd"]==trials[i,"serial"]["aoEnd"] for i in (1,2,3)), "sensitivity")
    # Review identity is versioned, database ownership comes from the claim.
    target="08-planning/card.mjs"
    sample=js(target,"TASK-3018","--fixture","--actor=F")
    require(sample["cmd"][2]==sample["reviewCmd"][2]=="F","pgOwner")
    run("node",BASE/target,"TASK-3018","--fixture","--actor=review-X0183-r2",code=1,parse=False)
    # Old budget rows cannot execute product tests or acquire a test database.
    run("node",BASE/"09-tasks/run-card.mjs","TASK-1115",code=1,parse=False)
    require(js("09-tasks/run-card.mjs","TASK-1115","--describe")["task"]=="TASK-1115","historical description")
    return dict(**plan,inventory=audit,scenarios=len(by_name),sensitivity=len(trials),reviewGuard=True,archiveReadOnly=True)


def check_planning(book, options):
    args = ["--mutations"]
    if options.fixtures:
        args.append("--fixtures")
    shift = py("08-planning/forecast.py", "--self-test")
    require(shift == dict(simulated=True, anchors=4, calendars=12), "handoff date shift")
    actual = py("08-planning/verify.py", *args)
    archive = load("08-planning/verified.json")
    if not options.fixtures:
        archive.pop("fixtures")
    require(actual == archive, "planned outputs")
    require(len(actual["rejected_mutations"]) == 79 and
            {"pilot-isolation","migration-version","source-anchor","split-files","executable-suite"}
            <=set(actual["rejected_mutations"]), "planning guard coverage")
    require(actual["typed_additions"] == 102, "sample compilation")
    trials = js("08-planning/trials/try.mjs")
    recorded = load("08-planning/trials/measured.json")
    require([i["id"] for i in trials["trials"]] == [i["id"] for i in recorded["trials"]], "trials")
    require(len(trials["trials"]) == 9 and all(i["ms"] > 0 for i in trials["trials"]), "trial timing")
    home = (BASE / "README.md").read_text()
    summary = (BASE / "00-executive-summary.md").read_text()
    dates = {}
    for item in book["schedules"]:
        t = item["totals"]
        require(t["workdays"] == len(item["days"]), "workdays")
        dates[item["name"]] = dict(days=t["workdays"], mvp=t["mvp"], finish=t["finish"])
        if item["case"] == "normal":
            work = t["minutes"] + t["review_minutes"]
            columns = [str(t["tasks"]), f"{work//60} 小时 {work%60} 分", t["pilot_gate"], t["mvp"],
                       t["finish"], f"{t['leader']//60} 小时"]
            require(any(all(v in line for v in columns) for line in home.splitlines()), "home dates")
            budget = t["total"] + t["leader"] + t["review_minutes"]
            require(f"{budget//60} 小时 {budget%60} 分" in summary, "budget")
            require(all(x in summary for x in [t["mvp"], t["finish"]]), "summary dates")
    require({x["id"] for x in book["tasks"] if not x["upstream"] and not x["depends_on"]} ==
            {"TASK-3001", "TASK-3003", "TASK-3004"}, "pilot roots")
    require([m["id"] for m in book["milestones"]] == ["M"+str(i) for i in range(11)], "milestones")
    return dict(verified=actual, shift=shift, dates=dates, workbookSha256=sha256((PLAN / "project-plan.xlsx").read_bytes()).hexdigest())


def check_prototypes():
    handoff = "07-experiments/handoff/"
    def probe(name, record, *args):
        return same(js(handoff+name+".mjs", *args), handoff+"evidence/"+record+".json")
    interaction = probe("audit", "check")
    reports = js("07-experiments/assistant/check-reports.mjs")
    challenge = js(handoff+"challenge.mjs")
    recovery = js("07-experiments/authority/replay.mjs")
    control = run("node", "--import", "tsx", LAB/"computer/check-control.mjs")
    join = probe("restart-check", "restart")
    api = probe("api-check", "api-recovery")
    regression = probe("audit", "regression-check", LAB/"handoff/evidence/after-reboot-change.json",
                       LAB/"handoff/evidence/deny.json")
    require(interaction["digest"] == regression["digest"] == api["download"]["sha256"], "artifact")
    require(len(api["runs"]) == 4 and api["rejected"] == 14, "process restart")
    part = handoff+"partition/"
    split = same(js(part+"score.mjs"),part+"result.json")
    require(split["identical"]==36 and split["requests"]==72 and split["rejectedMutations"]==12,"paired proposals")
    source_modes = ["allow","deny","original"]
    compiled = same(js(handoff+"audit.mjs",*[BASE/(part+n+".json") for n in source_modes]),part+"check.json")
    require(compiled["digest"]==interaction["digest"] and compiled["rejected"]==8,"repartitioned delivery")
    for mode,effect in zip(source_modes,[1,0,1],strict=True):
        rec=load(part+mode+".json")
        expected=["A.json","B.json","C.json"]
        shape={"files":expected} if mode!="original" else {"groups":[expected]}
        require(rec["proposal"]==dict(shape,output="report") and rec["groups"]==[expected[::2],expected[1::2]],"proposal and partition")
        require(rec["effects"]==effect and rec["retry"]["scope"]=="single-read","cumulative writes")
        require(json.loads(rec["generations"][0]["text"])==rec["proposal"],"raw planner trace")
    counts_by_mode = {k:v["afterCode"] for k,v in split["variants"].items()}
    require(counts_by_mode==dict(cap=8,exact=6,sources=9),"scoped file selection")
    metrics = same(py("10-acceptance/metrics.py"), "10-acceptance/metrics.json")
    require(metrics["fixtureRuns"] == 7 and metrics["proposalPartitionNotTwo"] == 7, "proposal caveat")
    require(metrics["redundantReads"] == 0 and metrics["failedReads"] == 6, "read repetition")
    transport = js("07-experiments/transport/check.mjs", parse=False)
    patch = same(js("07-experiments/patch/check.mjs"), "07-experiments/patch/checked.json")
    require(transport == "PASS PoC-01 PoC-03 24 cases 4 runs "+patch["trace"], "transport")
    layout = js("07-experiments/layout/compare.mjs")
    require(layout == patch["summary"] and layout["host"] == "shared typography changed", "host CSS")
    require(js("07-experiments/layout/tokens.mjs", "--check", parse=False) ==
            "Semantic slots match Rakazo 21", "tokens")
    cases = js("07-experiments/alternatives/check.mjs")
    counts = {k: r["n"] for k,r in cases["live"].items()}
    require(counts == {"A":12, "B":12, "C":12}, "runtime alternatives")
    require(set(cases["behavior"]) >= {"supervisor","planner","handoff","dag","durable","hybrid"},
            "orchestration alternatives")
    for file in ["first","repeat"]:
        gate = load(f"07-experiments/contention/{file}.json")
        require(gate["exit"] == "SIGKILL" and gate["control"] == "loopback-fixture", "sandbox scope")
        require(sorted(gate["cleanupClaims"]) == [0,1] and gate["remaining"] == 0 and
                gate["released"] == 1 and gate["inputs"] == [0,0,1,0,0,1], "sandbox contention")
    return dict(reports=reports, handoffChecks=challenge, recovery=recovery, computer=control,
                uiJourneys=metrics["fixtureRuns"], singleGroupProposals=metrics["proposalPartitionNotTwo"],
                proposalComparison=dict(inputs=split["distinct"],inferences=split["requests"],
                    accepted=counts_by_mode,rejections=split["rejectedMutations"],additionalJourneys=len(compiled["rows"])),
                artifact=api["download"], joinInterruptions=len(join["runs"]),
                apiInterruptions=len(api["runs"]), apiMutations=api["rejected"], modelRuns=counts,
                layout=layout, transport=transport, control="loopback-fixture")


def check_contracts(options):
    args = []
    if options.postgres:
        args.append("--postgres")
    if options.bridge:
        args.extend(["--bridge", str(options.bridge.resolve())])
    result = js("05-contracts/check.mjs", *args)
    prior = load("05-contracts/verification.json")
    for k in ("behavior","strict","cli","samplesSha256"):
        require(prior[k] == result[k], "contract "+k)
    if options.bridge:
        require(prior["bridge"] == result["bridge"], "AG-UI round trip")
    db = result["database"]
    require(all(prior["database"].get(k) == v for k,v in db.items()), "schema or SQL changed")
    if options.postgres:
        require(db == prior["database"], "PostgreSQL evidence")
    for path in ["clean-a","clean-b"]:
        r = load(f"07-migration/{path}.json")
        require(r["before"] and r["legacy"] == ["23503","23503"] and r["concurrent"] == "55P03",
                "migration reference")
        require([r[k] for k in ["active","step","uncertain","pending","unsettled"]] ==
                ["active","step","action","outbox","funds"], "premature cleanup")
        require(r["first"]=="removed" and r["repeated"]=="absent" and r["receiptRetained"] and
                r["after"]["receipts"]==1 and all(v==0 for k,v in r["after"].items() if k!="receipts")
                and all(v>0 for v in r["rollback"].values()), "retention")
    sm = same(js("03-architecture/transition-test.mjs"), "03-architecture/transition-results.json")
    require(sm["calls"]==49152 and len(sm["edges"])==13,"state edges")
    return dict(contracts=result["behavior"], operationalDatabase=bool(options.postgres),
                bridge=bool(options.bridge), checks=sm["calls"], edges=len(sm["edges"]),
                migrationArchives=2, types=result["strict"])


def acceptance(book):
    def cases(*args, **kwargs):
        return js("10-acceptance/run.mjs", *args, **kwargs)
    raw = same(cases("all"),"10-acceptance/results.json")
    rows = {r["id"]:r for r in raw["results"]}
    require(list(rows) == [s["id"] for s in book["scenarios"]], "scenario list")
    for k,r in rows.items():
        require(cases(k)["results"] == [r] and r["production"]=="NOT_VERIFIED", k)
    for m in book["milestones"]:
        expected = [rows[k] for k in m["cases"]]
        require(expected and cases(m["id"])["results"] == expected, "milestone "+m["id"])
    require(cases("all","--strict",code=3) == raw,"strict acceptance")
    require(cases("all","--production",code=2)["production"]=="NOT_VERIFIED","release refusal")
    states = Counter(r["status"] for r in rows.values())
    require(states == {"PARTIAL":9,"ISSUES":2,"OBSERVED":5}, "scope changed")
    require([k for k,r in rows.items() if r["status"]=="ISSUES"]==["E04","E05"],"known risks")
    mutations = sum(r["counterexamples"] for r in rows.values())
    require(mutations==64,"scenario mutations")
    pilot = same(js("10-acceptance/pilot.mjs","--self-test"),"10-acceptance/pilot-result.json")
    require(js("10-acceptance/pilot.mjs",code=2)["bundle"]=="MISSING","missing pilot receipts")
    require(js("10-acceptance/pilot.mjs",HERE,HERE/"pilot-result.json","unknown",code=3)["bundle"]
            =="INVALID","bad pilot receipts")
    require(pilot["rejected"]==35 and pilot["physicalDevicesVerified"]==0,"no real devices")
    review = (HERE/"design-review.md").read_text()
    require(re.findall(r"^\|\s*(\d\d)\s*\|",review,re.M)==[f"{i:02}" for i in range(1,18)],"review rows")
    return dict(coverage=states,milestones=len(book["milestones"]),mutations=mutations,
                strictExit=3,productionExit=2,devicePreflight=pilot,reviewRows=17)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--fixtures",action="store_true",help="逐卡启动样例读取进程")
    p.add_argument("--postgres",action="store_true",help="在现有共享实例的一次性库重测 SQL")
    p.add_argument("--bridge",type=Path,help="已安装的独立 AG-UI 桥目录")
    scope=p.add_mutually_exclusive_group()
    scope.add_argument("--prototypes-only", action="store_true", help="仅离线重判原型存档，跳过排期和发布检查")
    scope.add_argument("--planning-only", action="store_true", help="仅复核当前任务、依赖、排期、工作簿与隔离回放存档")
    args=p.parse_args()
    if args.prototypes_only:
        if args.fixtures or args.postgres or args.bridge:
            p.error("--prototypes-only cannot run fixtures, PostgreSQL or the installed bridge")
        result = {"production": "NOT_VERIFIED", "evidence": check_prototypes()}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return
    book=load("08-planning/backlog.json")
    if args.planning_only:
        if args.postgres or args.bridge:
            p.error("--planning-only cannot run PostgreSQL or the installed bridge")
        print(json.dumps(dict(production="NOT_VERIFIED",unified=check_unified(book),
                              plan=check_planning(book,args)),ensure_ascii=False,indent=2))
        return
    report = {"production":"NOT_VERIFIED","research":py("01-research/evidence/verify.py")}
    report["native"] = js("07-experiments/pi-first/check.mjs")
    require(report["native"]["native"]["sdkResolutions"]==0 and report["native"]["portCases"]>=43,"native and enterprise")
    report["a2ui"]=run("node","--import","tsx",LAB/"a2ui/check.mjs")
    require(report["a2ui"]["guards"]==46 and report["a2ui"]["production"]=="NOT_VERIFIED","surface evidence")
    compat=run("node","--import","tsx",LAB/"a2ui/compat.mjs")
    require(compat==load("07-experiments/a2ui/evidence/compat.json") and compat["oldRejectedNested"],"surface compatibility")
    report["a2ui"]["legacy"]=compat
    report["evidence"] = check_prototypes()
    report["contracts"] = check_contracts(args)
    report["acceptance"] = acceptance(book)
    report["historicalAgents"] = check_agents(book)
    report["unified"] = check_unified(book)
    report["plan"] = check_planning(book,args)
    previous=py("11-acceptance/verify.py")
    require(previous["decisions"]==22 and previous["links"]["errors"]==0, "archive")
    require(previous["diagrams"]["manifestGraphs"]==1,"package graph")
    report["documentation"]={k:previous[k] for k in ["diagrams","links","records","decisions"]}
    report["history"]={"tasks":previous["plan"]["tasks"],"dispatch":False}
    print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__=="__main__":
    main()
