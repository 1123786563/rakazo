"""Read-only dependency check and self-contained asynchronous review brief."""
import argparse
from dataclasses import dataclass, replace
from hashlib import sha256
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
PLAN = json.loads((ROOT / "backlog.json").read_text())
TASKS = {card["id"]: card for card in PLAN["tasks"]}
SLOTS = PLAN["allocation"]["full"]["slots"]


def require(value, why):
    if not value:
        raise ValueError(why)


@dataclass(frozen=True)
class Revision:
    id: str
    revision: int
    base: str
    head: str
    agent: str


def brief(r):
    t = TASKS[r.id]
    require(r.agent == t["owner"] == t["reviewer"], "owner")
    require(t["review_slot"] == "R-" + r.id, "review slot")
    require(type(r.revision) is int and r.revision > 0, "revision")
    require(r.base != r.head and all(re.fullmatch(r"[0-9a-f]{40}", s) for s in [r.base, r.head]), "commit")
    key = f"{t['review_slot']}-v{r.revision}-{r.head}"
    commands = [s + (" --review" if s.startswith("node docs/super-agent/08-planning/card.mjs ") else "")
                for s in t["verification"]]
    body = [
        "只读独立审核。仅使用本次说明、仓库约定和可复核证据。禁止改动源码、发起下级任务或发布。",
        f"审核编号 {key}。核对基线 {r.base} 与提交 {r.head}。先检查实际 HEAD，若不匹配则报告无法审核。",
        f"任务卡 docs/super-agent/09-tasks/{r.agent}/{r.id}.md。检查 git diff {r.base} {r.head}。",
        f"目标 {t['objective']}", "允许的改动文件", *t["allowed_files"], "验收条件", *t["acceptance_criteria"],
        "命令", *commands,
        f"数据库组 {t['pg_pool']}。若需独立 SQL 验证，使用 node docs/super-agent/08-planning/agents/pg.mjs {r.agent} review 和已审核的测试文件。",
        "禁止启动新容器。用独立反例验证关键分支。只返回审核编号、提交、结论、复现步骤和脱敏结果。"
    ]
    return {"clientRequestId": key, "role": "review", "mode": "async", "isolation": "worktree",
            "task": "\n".join(body)}


def candidates(owner, accepted, in_flight, transferred):
    require(owner in PLAN["team"], "unknown owner")
    require(accepted <= TASKS.keys(), "unknown acceptance")
    require(not (accepted & in_flight.keys()), "already accepted")
    require(all(TASKS[x]["scope"] == "increment" or TASKS[x]["upstream"] in transferred
                for x in in_flight), "handoff")
    require(all(set(TASKS[q]["depends_on"]) <= accepted for q in accepted | in_flight.keys()),
            "unreleased input")
    files = set()
    writing = set()
    for k, state in in_flight.items():
        t = TASKS[k]
        require(state in ("coding","review","signoff","ci","changes"), "state")
        require(not files.intersection(t["allowed_files"]), "overlap")
        files.update(t["allowed_files"])
        if state == "coding":
            require(t["owner"] not in writing, "occupied")
            writing.add(t["owner"])
    if owner in writing:
        return []
    return sorted([k for k,t in TASKS.items() if t["owner"] == owner and k not in in_flight
                   and k not in accepted and set(t["depends_on"]) <= accepted
                   and (t["scope"] == "increment" or t["upstream"] in transferred)
                   and not files.intersection(t["allowed_files"])], key=lambda k: (SLOTS[k], k))


def apply_review(current, result, used, issued):
    request = brief(current)
    require(result["request"] == request["clientRequestId"] and result["head"] == current.head, "stale")
    child = result.get("review_agent_id")
    require(isinstance(child, str) and child.strip() == child and bool(child), "identity")
    require(result["initiator"] == current.agent and child not in PLAN["team"]
            and child != "TL" and not child.startswith("R-TASK-"), "separation")
    require(child not in used and result["context"] == "fresh", "reuse")
    # Compare the receipt to the dispatcher record, independently of the child's own claims.
    require(issued.get(request["clientRequestId"]) == (current.agent, child, "fresh"), "assignment")
    require(result["evidence"] and result["decision"] in ("pass","changes"), "evidence")
    used.add(child)
    if result["decision"] == "changes":
        return "changes"
    return "signoff" if TASKS[current.id]["acceptance_role"] == "TL" else "ci"


def prove():
    # A synthetic prefix of the real DAG. No claim or verdict is written to any real board.
    transferred = set(PLAN["imports"])
    first = {k for k,t in TASKS.items() if not t["depends_on"]}
    require(first == {"TASK-3001", "TASK-3003", "TASK-3004"}, "roots")
    available = {}
    for slot in sorted(set(SLOTS.values())):
        accepted = {k for k,n in SLOTS.items() if n < slot}
        for k in sorted(q for q,n in SLOTS.items() if n == slot):
            owner = TASKS[k]["owner"]
            choices = {who: candidates(who, accepted, {k:"review"}, transferred) for who in PLAN["team"]}
            if choices[owner] and all(choices.values()) and TASKS[k]["blocks"]:
                require(all(not set(rows).intersection(TASKS[k]["blocks"]) for rows in choices.values()),"pending")
                available = {who: rows[0] for who,rows in choices.items()}
                break
        if available:
            break
    require(len(available)==10,"missing independent work")
    occupied = {k:"review", **{q:"coding" for q in available.values()}}
    require(not candidates(owner,accepted,occupied,transferred),"overlap")
    require(not candidates(owner,accepted,{k:"coding"},transferred),"double claim")
    require(all(TASKS[q]["scope"]=="increment" for who in PLAN["team"]
                for q in candidates(who,accepted,{k:"review"},set())), "handoff")
    r = Revision(k, 1, "a"*40, "b"*40, owner)
    verdict = {"request":brief(r)["clientRequestId"], "head":r.head, "initiator":owner,
               "review_agent_id":"test-review-1", "context":"fresh", "decision":"changes", "evidence":["negative"]}
    seen=set()
    issued={brief(r)["clientRequestId"]:(owner, "test-review-1", "fresh")}
    require(apply_review(r,verdict,seen,issued)=="changes", "reject")
    next_r = replace(r, revision=2, head="c"*40)
    new = dict(verdict, request=brief(next_r)["clientRequestId"], head=next_r.head, decision="pass")
    issued[new["request"]] = (owner, "test-review-2", "fresh")
    bad=[]
    for test,why in [(verdict,"stale"),(new,"reuse"),(dict(new,review_agent_id=owner),"separation"),
                     (dict(new,review_agent_id=next(a for a in PLAN["team"] if a!=owner)),"separation"),
                     (dict(new,review_agent_id=TASKS[k]["review_slot"]),"separation"),
                     (dict(new,review_agent_id=new["request"]),"separation"),
                     (dict(new,review_agent_id="TL"),"separation"),
                     (dict(new,review_agent_id="unknown-child"),"assignment"),
                     (dict(new,review_agent_id=" "),"identity"),
                     (dict(new,initiator=next(a for a in PLAN["team"] if a!=owner)),"separation"),
                     (dict(new,head=r.head),"stale"),(dict(new,review_agent_id="test-review-2",context="inherited"),"reuse"),
                     (dict(new,review_agent_id="test-review-2",evidence=[]),"evidence")]:
        try:
            apply_review(next_r,test,seen,issued)
        except ValueError as ex:
            require(str(ex)==why,"wrong guard")
            bad.append(why)
        else:
            raise ValueError("missed negative")
    state=apply_review(next_r,dict(new,review_agent_id="test-review-2"),seen,issued)
    require(state in ("ci","signoff"),"premature release")
    tl=next(k for k,t in TASKS.items() if t["acceptance_role"]=="TL")
    high=Revision(tl,1,"1"*40,"2"*40,TASKS[tl]["owner"])
    issued[brief(high)["clientRequestId"]] = (high.agent, "test-review-3", "fresh")
    require(apply_review(high,dict(new,request=brief(high)["clientRequestId"],head=high.head,initiator=high.agent,
                                   review_agent_id="test-review-3"),seen,issued)=="signoff","senior")
    requests=[]
    refused=0
    for key, task in TASKS.items():
        revision=Revision(key,1,"1"*40,"2"*40,task["owner"])
        requests.append(brief(revision))
        for other in PLAN["team"]:
            if other==revision.agent:
                continue
            try:
                brief(replace(revision,agent=other))
            except ValueError as ex:
                require(str(ex)=="owner","wrong refusal")
                refused+=1
            else:
                raise ValueError("foreign initiator "+key)
    require(len({s["clientRequestId"]for s in requests})==len(TASKS),"uniqueness")
    return dict(simulated=True,held=k,initiator=owner,concurrent=available,afterReview=state,rejected=bad,
                requests=len(requests),foreignInitiatorsRejected=refused,
                proof=sha256(json.dumps(requests,sort_keys=True).encode()).hexdigest())


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--brief",nargs=5,metavar=("AGENT","TASK","VERSION","BASE","HEAD"))
    p.add_argument("--next",nargs=2,metavar=("AGENT","STATE_JSON"))
    options=p.parse_args()
    if options.brief:
        who,key,version,base,head=options.brief
        result=brief(Revision(key,int(version),base,head,who))
    elif options.next:
        who,filename=options.next
        state=json.loads(Path(filename).read_text())
        result=candidates(who,set(state["accepted"]),state["in_flight"],set(state["transferred"]))
    else:
        result=prove()
    print(json.dumps(result,ensure_ascii=False,indent=2))
