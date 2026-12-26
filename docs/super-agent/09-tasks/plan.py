"""从唯一任务源生成中文交接文件，验证内容、先后次序、资源和覆盖。"""
from __future__ import annotations
import argparse
from functools import cache
from hashlib import sha1

FROZEN = "1d0e1e05cf222567e1825ced1289dd323345a7c8"
import collections
from datetime import date,datetime,timedelta
import graphlib
import unicodedata
import json
from pathlib import Path
import re
import subprocess

DIR=Path(__file__).resolve().parent
BASE=DIR.parent
ROOT=BASE.parent.parent
FILE=DIR/"tasks.json"
ALL="ABCDEFGHIJ"
FULL="full"
INC="increment"
DATA={"full":"全量条件情形","increment":"上游已就绪情形"}
LABELS={"normal":"六时段","risk":"五时段"}
MODULE_KEYS=[f"K{v:02}" for v in range(1,21)]
HEADINGS="基本信息 任务目标 背景 开始前阅读 允许修改的文件 禁止修改的范围 输入契约 输出契约 实施步骤 异常情况 测试要求 本地验证命令 预期验证结果 验收标准 提交要求 阻塞处理".split()
def need(ok,message):
    if not ok:
        raise ValueError(message)

def json_text(value):
    return json.dumps(value,ensure_ascii=False,indent=2)+"\n"

def values(data):
    return {t["id"]:t for t in data["tasks"]}

def calendars(settings,length):
    cursor=date.fromisoformat(settings["start"])
    saved=[]
    while len(saved)<length:
        if cursor.weekday()<5 and cursor.isoformat() not in settings["closed"]:
            saved.append(cursor)
        cursor+=timedelta(days=1)
    return saved

def periods(data,scenario,kind):
    config=data["calendar"]
    n=len(config["slots"])-(kind=="risk")
    opt=data["allocation"][scenario]
    slots=opt["slots"]
    count=max(slots.values())//n+1
    reserve=config["riskPilotDays" if kind=="risk" else "pilotDays"]
    days=calendars(config,count+reserve)
    rows=values(data)
    result={}
    for key in sorted(slots,key=lambda i:(slots[i],rows[i]["owner"])):
        pos=slots[key]
        day=days[pos//n]
        start=datetime.fromisoformat(day.isoformat()+"T"+config["slots"][pos%n])
        review=start+timedelta(minutes=45)
        row=rows[key]
        stamp=lambda dt:dt.isoformat(timespec="minutes")+"+08:00"
        result[key]={"start":stamp(start),"end":stamp(start+timedelta(minutes=row["minutes"])),
                     "review":stamp(review),"done":stamp(review+timedelta(minutes=config["reviewMinutes"]))}
    gates={}
    for gate in data["milestones"]:
        ids=[k for k in result if rows[k]["milestone"]<=gate["id"]]
        gates[gate["id"]]=max(result[k]["done"] for k in ids)
    return dict(days=count,release=days[-1].isoformat(),pilot=[x.isoformat() for x in days[count:]],
                slotsPerDay=n,completion=gates,items=result)

def path_data(data,scenario,resource):
    rows=values(data)
    slots=data["allocation"][scenario]["slots"]
    predecessors={}
    prior={}
    finish={}
    links={}
    for k in sorted(slots,key=lambda i:(slots[i],i)):
        row=rows[k]
        p={d:("文件" if d in row["fileDeps"] else "前置") for d in row["deps"] if d in slots}
        if resource:
            owner=row["owner"]
            if owner in prior:
                p.setdefault(prior[owner],"负责人")
            prior[owner]=k
        predecessors[k]=p
        before=max(p,key=lambda d:finish[d],default=None)
        links[k]=(before,p.get(before,"开始"))
        finish[k]=1+(finish[before] if before else 0)
    end=max(finish,key=finish.get)
    chain=[]
    while end:
        chain.append([end,links[end][1]])
        end=links[end][0]
    return list(reversed(chain))

def enrich(data):
    rows=values(data)
    children=collections.defaultdict(list)
    for t in rows.values():
        for d in t["deps"]:
            children[d].append(t["id"])
    slots=data["allocation"][FULL]["slots"]
    peers=collections.defaultdict(list)
    for k,pos in slots.items():
        peers[pos].append(k)
    for k,t in rows.items():
        t["next"]=sorted(children[k])
        t["parallel"]=sorted(i for i in peers[slots[k]] if i!=k)
    data["schedule"]={s:{p:periods(data,s,p) for p in LABELS} for s in DATA}
    data["critical"]={s:{"precedence":path_data(data,s,False),"resources":path_data(data,s,True)} for s in DATA}
    return data

def validate_rows(data):
    items=data["tasks"]
    rows=values(data)
    ids=list(rows)
    need(len(ids)==len(items),"重复编号")
    need(len({t["code"] for t in items})==len(items),"重复短码")
    need(set(data["owners"])==set(ALL),"团队不完整")
    need(set(data["modules"])==set(MODULE_KEYS),"模块目录")
    need(set(t["module"] for t in items if t["scope"]==INC and t["phase"]!="验收")==set(MODULE_KEYS),"模块覆盖")
    need(all(t.get("owner") in ALL if t.get("owner") else False for t in items),"负责人缺失")
    need({t["owner"] for t in items if t["scope"]==INC}==set(ALL),"开发线覆盖")
    ms={m["id"] for m in data["milestones"]}
    need(ms=={f"M{i}" for i in range(8)} and len(data["milestones"])==8,"里程碑目录")
    for t in items:
        k=t["id"]
        need(re.fullmatch(r"TASK-\d{4}",k),"编号格式 "+k)
        need(t.get("owner") in data["owners"] and t.get("reviewer")==t["owner"],"复核开发者必须为负责人 "+k)
        need(t.get("review_slot")=="R-"+k,"审核编号 "+k)
        need(type(t["minutes"]) is int and 0<t["minutes"]<=60,"超时 "+k)
        need(len(t["parts"])==5 and all(v>0 for v in t["parts"]) and t["minutes"]==sum(t["parts"]),"工时拆分 "+k)
        need(t.get("acceptance") and len(t["acceptance"])>=2 and all(a.strip() for a in t["acceptance"]),"验收缺失 "+k)
        need(t.get("verify") and t["verify"][0]=="node docs/super-agent/09-tasks/run-card.mjs "+k,"命令缺失 "+k)
        need(not set(t["deps"])-rows.keys(),"依赖缺失 "+k)
        need(t["milestone"] in ms and t["module"] in MODULE_KEYS,"范围 "+k)
        need(t["scope"] in (INC,"upstream") and t["phase"] and t["priority"],"状态 "+k)
        need(all(str(t.get(a,"")).strip() for a in ("title","reason","contract","input","example","positive","negative","exception","output","commit")),"字段缺失 "+k)
        need(t["positive"]!=t["negative"] and len(t.get("steps",[]))>=3 and all(s.strip() for s in t["steps"]),"步骤与对照 "+k)
        if t["scope"]==INC:
            sample=t.get("sample")
            need(isinstance(sample,dict) and set(sample)=={"given","then"} and isinstance(sample["given"],dict) and sample["given"],"样例不完整 "+k)
            need("productionSigned" not in json_text(sample) or not sample["then"].get("productionSigned"),"合成样例越权 "+k)
        else:
            try:json.loads(t["input"])
            except (ValueError,TypeError) as err:raise ValueError("上游样例格式 "+k) from err
        need(t["test"] in t["writes"] and len(t["writes"])==len(set(t["writes"])),"交付范围 "+k)
        for path in t["writes"]:
            need(not Path(path).is_absolute() and ".." not in Path(path).parts and "*" not in path and path.startswith(("apps/","packages/","infra/","pnpm-lock.yaml")),"文件越界 "+k)
            need(any((ROOT/a).is_dir() and a.as_posix()!="." for a in Path(path).parents) or path=="pnpm-lock.yaml","不存在的根目录 "+k)
        if t["commandKind"] in ("vitest","postgres"):
            need(t["test"].endswith((".test.ts",".test.tsx")),"无可运行测试 "+k)
            need((".postgres.test." in t["test"])==(t["commandKind"]=="postgres"),"数据库开关 "+k)
    try:
        order=list(graphlib.TopologicalSorter({k:t["deps"] for k,t in rows.items()}).static_order())
    except graphlib.CycleError as err:
        raise ValueError("循环依赖 "+str(err.args[-1])) from err
    ancestors={}
    writers=collections.defaultdict(list)
    for k in order:
        t=rows[k]
        need(set(t["logicalDeps"]+t["fileDeps"])==set(t["deps"]),"依赖来源 "+k)
        need(len(t["deps"])==len(set(t["deps"])),"重复依赖 "+k)
        need(all(rows[d]["milestone"]<=t["milestone"] for d in t["logicalDeps"]),"跨期前置 "+k)
        a=set(t["deps"])
        for d in t["deps"]:
            a.update(ancestors[d])
        ancestors[k]=a
        for name in t["writes"]:
            need(not writers[name] or writers[name][-1] in a,"无序文件冲突 "+k+" "+name)
            writers[name].append(k)
    # 共享文件带来的串行顺序不能用作业务验收凭据。
    business={}
    for k in order:
        business[k]={k}
        for dep in rows[k]["logicalDeps"]:
            business[k].update(business[dep])
    def covered(keys):
        return set().union(*(business[key] for key in keys))
    checks=[k for k,t in rows.items() if t["scope"]==INC and t["phase"]=="验收"]
    missed={k for k,t in rows.items() if t["scope"]==INC}-covered(checks)
    need(not missed,"实施未接验收 "+",".join(sorted(missed)))
    stories=data["requirements"]
    need({r["id"] for r in stories}=={f"R{i:02}" for i in range(1,44)} and len(stories)==43,"产品目录")
    for r in stories:
        need(r["checks"] and all(key in rows and rows[key]["phase"]=="验收" for key in r["checks"]),"需求无验收 "+r["id"])
        need(r["implementation"] and all(key in rows for key in r["implementation"]) and r["scenario"] and r["expected"],"需求无实施 "+r["id"])
        need(r["target"] in ms and r["gate"]==max(rows[key]["milestone"] for key in r["checks"]),"需求阶段 "+r["id"])
        gap=set(r["implementation"])-covered(r["checks"])
        need(not gap,"需求验收漏项 "+r["id"]+" "+",".join(sorted(gap)))
    for m in data["milestones"]:
        need(m.get("journey") and m.get("probe") and m.get("checks") and m.get("command")=="node docs/super-agent/11-acceptance/run.mjs "+m["id"],"里程碑场景 "+m["id"])
        need(all(c in rows and rows[c]["milestone"]<=m["id"] for c in m["checks"]),"里程碑依赖 "+m["id"])
        need(any(t["milestone"]==m["id"] and t["scope"]==INC and t["phase"]=="验收" for t in items),"里程碑缺验收卡 "+m["id"])
    final=next(m for m in data["milestones"] if m["id"]=="M7")
    gap=rows.keys()-covered(final["checks"])
    need(not gap,"最终验收漏项 "+",".join(sorted(gap)))
    mounts=data.get("mounts",[])
    need(mounts and len({(m["card"],m["path"]) for m in mounts})==len(mounts),"装配目录缺失或重复")
    for m in mounts:
        card,path,check=m["card"],m["path"],m["check"]
        need(card in rows and path in rows[card]["writes"] and path!=rows[card]["test"],"装配写集 "+card)
        need(check in checks and card in business[check] and check!=card,"装配验收 "+card)
    need(len(data["legacy"])==len({l["id"] for l in data["legacy"]})==158,"旧任务映射")
    need(all(l["cards"] and set(l["cards"])<=rows.keys() for l in data["legacy"]),"旧任务指向不存在")
    freeze=data["upstreamFreeze"]
    need(len(data["upstream"])==freeze["baseCount"]+len(freeze["extensionNumbers"]),"上游目录")
    need(freeze["baseCount"]==175 and len(set(freeze["extensionNumbers"]))==len(freeze["extensionNumbers"]),"上游快照")
    mapped=[]
    for code,a in data["upstream"].items():
        need((ROOT/a["path"]).is_file() and len(a["cards"])>=3 and all(c in rows and rows[c].get("upstream")==code for c in a["cards"]),"上游映射 "+code)
        for pred in a["dependencyCodes"]:
            need(data["upstream"][pred]["cards"][-1] in ancestors[a["cards"][0]],"上游依赖 "+code)
        mapped.extend(a["cards"])
    need(sorted(mapped)==sorted(t["id"] for t in items if t["scope"]=="upstream"),"上游重派")
    return rows
def check_calendar(data,scenario,kind,rows):
    plan=data["schedule"][scenario][kind]
    records=plan["items"]
    expected={k for k,t in rows.items() if scenario==FULL or t["scope"]==INC}
    need(set(records)==expected and set(data["allocation"][scenario]["slots"])==expected,"遗漏排期")
    resources=collections.defaultdict(list)
    files=collections.defaultdict(list)
    for k,event in records.items():
        t=rows[k]
        start,end,review,done=[datetime.fromisoformat(event[a]) for a in ("start","end","review","done")]
        need(end-start==timedelta(minutes=t["minutes"]) and end<=review and done-review==timedelta(minutes=15),"工时或复核时间 "+k)
        need(start.date()==done.date() and start.weekday()<5 and event["start"][:10] not in data["calendar"]["closed"],"非工作日 "+k)
        resources[t["owner"]].append((start,end,k))
        resources[t["review_slot"]].append((review,done,k))
        for f in t["writes"]:
            files[f].append((start,done,k))
    for field,label in [(resources,"人员重叠"),(files,"文件重叠")]:
        for name,slots in field.items():
            seq=sorted(slots)
            for prev,after in zip(seq,seq[1:]):
                need(prev[1]<=after[0],f"{label} {name} {prev[2]} {after[2]}")
    for key,event in records.items():
        for dep in rows[key]["deps"]:
            if dep in records:
                need(records[dep]["done"]<=event["start"],"前置未完成 "+key+" "+dep)
    need(plan==periods(data,scenario,kind),"日历或汇总漂移 "+scenario+"/"+kind)
    opt=data["allocation"][scenario]
    need(0<opt["lowerBound"]<=opt["upperBound"]==max(opt["slots"].values())+1 and min(opt["slots"].values())==0,"工期边界")
    for a in opt["slots"].values():
        need(type(a) is int and a>=0,"时段编号")

def sources(data,rows):
    cache={}
    for key,t in rows.items():
        src=t["source"]
        path=ROOT/src["path"]
        if path not in cache:
            need(path.is_file(),"阅读路径不存在 "+key)
            cache[path]=subprocess.check_output(["git","show","884741e882d84edc8deecb49c66a3de045816034:"+src["path"]],cwd=ROOT,text=True).splitlines()
        n=src["line"]-1
        need(0<=n<len(cache[path]) and src["symbol"] in cache[path][n],"符号或行号变化 "+key)
    # Replay the historical 916-card plan against its original spec set.
    # Current dispatch validates the live sources separately in 08-planning/verify.py.
    revision = "884741e882d84edc8deecb49c66a3de045816034"
    def baseline(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT, text=True)
    def spec(relative):
        return json.loads(baseline("show", f"{revision}:{relative}"))
    upstream={}
    folder="docs/super-agent/always-on/plan/specs"
    for f in baseline("ls-tree","-r","--name-only",revision,"--",folder).splitlines():
        if f.endswith(".json"):
            for item in spec(f):
                upstream[item["id"]]=item
    for number in data["upstreamFreeze"]["extensionNumbers"]:
        code=f"X{number:04d}"
        item=spec(f"docs/super-agent/always-on/08-tasks/extensions/{code}/spec.json")
        need(item["id"]==code,"上游增补代码 "+code)
        upstream[code]=item
    need(upstream.keys()==data["upstream"].keys(),"上游编号变化")
    for code,a in data["upstream"].items():
        raw=upstream[code]
        group=[rows[x] for x in a["cards"]]
        need((a["number"],a["title"],a["dependencyCodes"],a["minutes"])==(raw["number"],raw["title"],raw["deps"],sum(raw["costs"])),"上游变更 "+code)
        need({f for t in group for f in t["writes"]}=={raw["test"],*(w[1:] for w in raw["writes"])},"上游写集变化 "+code)
        if "groupChecks" in a:
            need(a["groupChecks"]=={"good":raw["good"],"bad":raw["bad"]} and raw.get("existingTest") and not raw["writes"],"上游测试组变化 "+code)
            need(all(t["mode"]=="anti" and t["test"]==raw["test"] and t["contract"]==raw["contract"] for t in group),"上游测试组越界 "+code)
        else:
            need(group[-1]["negative"]==raw["bad"] and group[-1]["positive"]==raw["good"],"上游反例变化 "+code)
    prev={t["id"]:t["title"] for lane in ALL for t in json.loads(baseline("show", f"{FROZEN}:docs/super-agent/09-tasks/specs/{lane}.json"))}
    need(prev=={t["id"]:t["title"] for t in data["legacy"]},"旧卡变动")
    for row in data["milestones"]:
        path=BASE/"11-acceptance/run.mjs"
        need(path.is_file() and row["probe"] in path.read_text(),"里程碑命令未登记 "+row["id"])
    need((DIR/"run-card.mjs").is_file(),"缺少运行器")

def validate(data,source=True):
    rows=validate_rows(data)
    for scenario in DATA:
        for kind in LABELS:
            check_calendar(data,scenario,kind,rows)
        for field,r in (("precedence",False),("resources",True)):
            need(data["critical"][scenario][field]==path_data(data,scenario,r),"关键路径漂移")
    nexts=collections.defaultdict(set)
    parallel=collections.defaultdict(set)
    slots=data["allocation"][FULL]["slots"]
    for k,t in rows.items():
        for d in t["deps"]:
            nexts[d].add(k)
        parallel[slots[k]].add(k)
    for k,t in rows.items():
        need(t["next"]==sorted(nexts[k]),"后续任务漂移 "+k)
        need(t["parallel"]==sorted(parallel[slots[k]]-{k}),"并行任务漂移 "+k)
        need(t["requirements"]==[r["id"] for r in data["requirements"] if k in r["implementation"]+r["checks"]],"需求引用漂移 "+k)
    if source:
        sources(data,rows)
    return rows

def words(items):
    return "、".join(items) or "无"

def table(titles,rows):
    def width(cell):
        return sum(2 if unicodedata.east_asian_width(c) in ("F","W") else 1 for c in cell)
    cells=[[str(s).replace("|","\\|").replace("\n"," ") for s in row] for row in [titles,*rows]]
    sizes=[max(3,*map(width,column)) for column in zip(*cells)]
    cells.insert(1,["-"*size for size in sizes])
    def line(fields):
        return "| "+" | ".join(field+" "*(size-width(field)) for field,size in zip(fields,sizes))+" |"
    return "\n".join(map(line,cells))+"\n"

def linked(row,base=""):
    return "["+row["id"]+"]("+base+row["owner"]+"/"+row["id"]+".md)"

def links(keys,rows,base=""):
    return words([linked(rows[k],base) for k in keys])

def hour(minutes):
    h,m=divmod(minutes,60)
    return f"{h} 小时"+(f" {m} 分" if m else "")

def render_card(t,rows,data):
    k=t["id"]
    r=t["source"]
    shadow=t["scope"]=="upstream"
    route="上游条件拆分" if shadow else "增量实施"
    related=words(t["requirements"])
    initial=data["schedule"][FULL]["risk"]["items"][k]
    timing=initial["start"][:10]+" "+initial["start"][11:16]+"–"+initial["end"][11:16]+"，子 Agent 复核至 "+initial["done"][11:16]
    parts=" / ".join(map(str,t["parts"]))
    peers=links(t["parallel"],rows,"../") if t["parallel"] else "本时段无同批工作，其他线可提前准备夹具"
    phase=t["phase"]
    with_source=""
    if shadow:
        a=data["upstream"][t["upstream"]]
        with_source="\n- [原团队 "+t["upstream"]+" 任务书](../../../../"+a["path"]+")。仅用于估算或正式交接，已认领、在审或已并入的原卡不重复领取。"
    spec={"A":"06-contracts/database","B":"02-product/assistant-behavior","C":"03-architecture/agent-runtime","D":"03-architecture/recovery","E":"06-contracts/events","F":"04-integrations/assistant-ui","G":"04-integrations/cubesandbox","H":"04-integrations/open-connector","I":"05-platforms/web","J":"05-platforms/mobile"}[t["owner"]]
    ref="["+r["symbol"]+"](../../../../"+r["path"].replace("(", "%28").replace(")", "%29")+"#L"+str(r["line"])+")"
    target=t["title"]
    condition=t["requires"]
    marker=("本卡需要"+condition+"。缺少时保留未验状态并转做同线未受阻的夹具或离线反例。" if condition else "")
    purpose={"red":"用最小正例揭示缺少的行为","schema":"提交一组可验证的 Prisma 关系","boundary":"提供一个默认关闭的内部入口","green":"使已冻结的主行为用例通过","anti":"证明反例会揭示不正确的实现"}.get(t["mode"],target if phase=="验收" else "完成并验证"+target)
    expected={"red":"只有预定入口缺失或目标业务断言失败能报告 RED。正式合入前在实现卡和反例卡重新跑绿。","schema":"Prisma validate 退出码为 0，非预期关系变更为零。","boundary":"所属包类型检查成功。只有后续装配卡可以开放此入口。"}.get(t["mode"],"指定行为测试全部实际执行且无跳过，退出码为 0。"+("对接真实环境的签收还需要对应实测记录。" if condition else ""))
    forbidden="清单以外的文件、原台账、其他提供方、无关配置和数据。"
    if shadow:forbidden+="不得另起与原团队冲突的实现或提交未通过测试的中间分支。"
    steps="\n".join(f"{i}. {step}" for i,step in enumerate(t["steps"],1))
    tests="\n".join("- [ ] "+v for v in t["acceptance"])
    files="\n".join("- `"+v+"`" for v in t["writes"])
    commands="\n".join(t["verify"])
    def code(v):
        return chr(96)+json.dumps(v,ensure_ascii=False,separators=(",",":"))+chr(96)
    demo_in="" if shadow else "\n\n场景输入　"+code(t["sample"]["given"])
    demo_out="" if shadow else "\n\n应核对的值　"+code(t["sample"]["then"])
    body=f"""# {k} — {target}

## 基本信息

- 所属阶段　{route} · {phase} · {t['module']} {data['modules'][t['module']]}
- 所属里程碑　{t['milestone']} · 需求直连 {related}
- 负责开发者　{t['owner']}
- 复核开发者　{t['reviewer']}
- 审核方式　{t['owner']} 每次提交后新开一个空白上下文子 Agent 异步只读审核，编号 {t['review_slot']}。禁止自行通过或转给其他开发者。
- 预计耗时　{t['minutes']} 分钟，阅读、实现、测试、验证、提交各 {parts} 分钟
- 优先级　{t['priority']}
- 前置任务　{links(t['deps'],rows,'../')}
- 后续任务　{links(t['next'],rows,'../')}
- 可并行任务　{peers}
- 全量条件排期　{timing}，上海时间。其他情形见[日历](../../10-plan/schedule.md)

## 任务目标

{purpose}。

## 背景

{t['reason']}

## 开始前阅读

- 仓库参照　{ref}，`{r['path']}` 第 {r['line']} 行
- [类型与示例](../../06-contracts/types.ts) · [领域约束](../../{spec}.md) · [复核约定](../../10-plan/integration.md){with_source}

## 允许修改的文件

{files}

## 禁止修改的范围

{forbidden}

## 输入契约

`{t['contract']}`

合成输入片段　`{t['input']}`。完整身份与必填域沿用[夹具](../../06-contracts/fixtures.ts)。{demo_in}

## 输出契约

`{t['output']}`

预期样本　{t['example']}{demo_out}

## 实施步骤

{steps}

## 异常情况

{t['exception']}

## 测试要求

- 正例　{t['positive']}
- 反例　{t['negative']}

## 本地验证命令

在仓库根目录、交付文件就绪后执行。加 `--describe` 查看底层命令，`--fixture` 提取[场景样本](../fixtures.md)。

```sh
{commands}
```

## 预期验证结果

{expected}

## 验收标准

{tests}

## 提交要求

`{t['commit']}`。仅提交上述范围，附运行编号与去敏结果。

## 阻塞处理

{marker}若{t['disallow']}与冻结契约冲突，或第 45 分钟仍未得到预期结果，在满一小时之前停止扩展。记录最小输入和差异。由 {t['owner']} 发起独立复核，契约冲突或拆卡交架构负责人处理。不得自行扩大授权或更改共同接口。
"""
    need(re.findall(r"^## (.+)$",body,re.M)==HEADINGS,"卡片章节 "+k)
    return body
def render(data):
    rows=values(data)
    output={}
    def doc(rel,body):
        output[BASE/rel]=body.strip()+"\n"
    def refs(keys):
        return links(keys,rows,"../09-tasks/")
    for key,t in rows.items():
        doc("09-tasks/"+t["owner"]+"/"+key+".md",render_card(t,rows,data))
    inc=[t for t in rows.values() if t["scope"]==INC]
    extra=len(rows)-len(inc)
    intro=f"""# 一小时实施卡

**本页保留 A–J 历史估算。实际派工请使用[现行任务卡](../08-planning/tasks.md)。** 新增 {len(inc)} 张，开始前核对上游交付记录。另有 {extra} 张把 {len(data["upstream"])} 份在研 Always-on 原卡拆成可独立验证的小时工作量，只用于保守测算和经确认的交接。已做过的工作直接验收，不创建第二个实现。两者合计 {len(rows)} 张。编号从 1001 开始，避开原台账。原 A01 等短码只能在所属目录内解释。

[任务与排期唯一数据源](tasks.json) · [每日安排](../10-plan/schedule.md) · [责任与复核](../10-plan/ownership.md) · [实施依赖](../10-plan/dependencies.md) · [试做](calibration.md) · [上游交接](upstream.md) · [旧稿逐项去向](legacy.md) · [校验说明](validation.md)

每卡包含阅读、实现、测试、本地验证和提交。[场景样本](fixtures.md)可按卡号离线提取。复核开发者与负责开发者相同。每个版本由本人新开空白上下文子 Agent 异步审核，另计 15 分钟。所有时间为估算。[原型复播](../11-acceptance/overview.md)可在现有仓库执行，卡内实施命令在完成卡片后运行，缺少交付文件会明确失败。环境型卡先完成自动核对，再在获准环境取证。外部等待计入发布风险。

"""
    intro+=table(["线","责任","增量","条件拆分","复核开发者"],[(a,data["owners"][a],sum(x["owner"]==a for x in inc),sum(x["owner"]==a and x["scope"]!=INC for x in rows.values()),a) for a in ALL])
    for scope,label in [(INC,"增量实施"),("upstream","上游未交付时的条件拆分")]:
        intro+=f"\n## {label}\n"
        for owner in ALL:
            subset=[x for x in rows.values() if x["scope"]==scope and x["owner"]==owner]
            intro+="\n### "+owner+" · "+data["owners"][owner]+"\n\n"
            intro+=table(["任务","里程碑","交付","分钟","复核开发者","上游原卡"],[(linked(x),x["milestone"],x["title"],x["minutes"],x["reviewer"],x.get("upstream","—")) for x in subset])
    doc("09-tasks/index.md",intro)
    mounts=data["mounts"]
    def location(path,existing):
        return f"[`{path}`](../../../{path.replace('(', '%28').replace(')', '%29')})" if existing else f"`{path}`"
    doc("10-plan/wiring.md",f"""# 从产品入口到验收

以下 {len(mounts)} 处是实施时需要特别检查的接线位置。链接指向当前仓库已有文件。未链接的路径属于本计划或在研上游要新增的模块。每行由[唯一任务源](../09-tasks/tasks.json)的 mounts 生成，验收卡必须沿业务依赖到达实现卡，且该卡确实有权改动对应文件。文件互斥顺序不能代替业务依赖。

表中是未来实现与测试的责任分配。提交时应以该入口调用的实际结果验收。仅在测试中直接导入一个未接入的函数无法证明整条路径可用。新增公开出口只导出消费方所需的最小方法，敏感方法继续校验成员、当前版本及权限。

"""+table(["实际或拟建入口","实施卡","改动","验收卡"],[(location(m["path"],m["atBaseline"]),refs([m["card"]]),rows[m["card"]]["title"],refs([m["check"]])) for m in mounts]))
    doc("09-tasks/legacy.md","# 原 158 项去向\n\n[原始分线规格](specs/README.md)仅保留用于追溯。旧工时、短码箭头、版本和路径不能用于派工。不同原项归并到同一验收时，只计一次工作量。\n\n"+table(["旧编号","原范围","处理","新卡"],[(x["id"],x["title"],x["outcome"],links(x["cards"],rows)) for x in data["legacy"]]))
    counts=collections.Counter(a["state"] for a in data["upstream"].values())
    doc("09-tasks/upstream.md",f"""# 消费在研交付

基础 175 项截至 {data["upstreamFreeze"]["baseAt"]} 的只读采样，{counts['review']} 项在 review、{counts['claimed']} 项在 claimed、{counts['unseen']} 项未见事件。另按 {data["upstreamFreeze"]["extensionsAt"]} 的文件快照纳入 {counts["extension"]} 项增补，extension 只说明存在规格，未判断领取人。只保存业务短码与状态，不提取操作人。状态可以变化。按[在研台账](../always-on/plan/README.md)的最新证据验收，不能把待审当成已合入。本计划不写入该台账。

每一行是一个交付边界。完整范围只计右侧拆分。X0178 仅补齐原数据库测试，私聊、所有者删除、空间删除和初始值各有一张独立断言卡。预置正例、受限实现、故障反例和少量独立模型映射在同一原卡分支依序交接，只有整组通过后才能合入。读到已交付版本时直接核对接口与反例，删去该组剩余排期，沿用同一接口。若有人在做，等待原交付，禁止从本表另开竞争分支。新计划里原卡的后继依赖该组最后一张测试。

"""+table(["原卡","当时状态","原分钟","小时拆分","拆后分钟"],[(f"[{code} {a['title']}](../../../{a['path']})",a["state"],a["minutes"],links(a["cards"],rows),sum(rows[k]["minutes"] for k in a["cards"])) for code,a in data["upstream"].items()]))
    doc("02-product/user-stories.md","# 可以被验收的用户故事\n\n每项先给出用户承诺。目标里程碑表示功能首次可用的阶段，严苛的环境核对可晚于该阶段。实施入口外还有[依赖图](../10-plan/dependencies.md)中的上游任务。\n\n"+table(["编号","用户需要","首个阶段","实施入口"],[(r["id"],r["story"],r["target"],refs(r["implementation"])) for r in data["requirements"]]))
    doc("02-product/acceptance-scenarios.md","# 产品承诺的验收对照\n\n先验收可观察行为，再签署指定环境的生产证据。[可运行的局部场景](../11-acceptance/overview.md)不会替代真机、真实第三方或真实服务的验收。\n\n"+table(["编号","操作与条件","必须观察到","最终核对","验收卡"],[(r["id"],r["scenario"],r["expected"],r["gate"],refs(r["checks"])) for r in data["requirements"]]))
    doc("10-plan/coverage.md","# 模块覆盖\n\n[逻辑边界](../03-architecture/overview.md) · [用户承诺](../02-product/acceptance-scenarios.md)\n\n"+table(["模块","增量实施","直接验收","在研拆分数"],[(code+" "+name,refs([t["id"] for t in inc if t["module"]==code and t["phase"]!="验收"]),refs([t["id"] for t in inc if t["module"]==code and t["phase"]=="验收"]),sum(t["scope"]!=INC and t["module"]==code for t in rows.values())) for code,name in data["modules"].items()]))
    nfile=sum(len(t["fileDeps"]) for t in rows.values())
    ndep=sum(len(t["logicalDeps"]) for t in rows.values())
    doc("10-plan/dependencies.md",f"""# 完整依赖 DAG

{len(rows)} 个节点，{ndep} 条逻辑边，另有 {nfile} 条文件顺序边。每行表示从左侧前置到本卡的有向边，空集为可独立开始。可直接用 [tasks.json](../09-tasks/tasks.json) 的 tasks[].deps 建图，logicalDeps 存需求先后，fileDeps 存写集互斥，next 为精确反向索引。表中保留传递边以便跨团队定位。上游若已交付，已验收原卡直接满足，不排重复任务。

"""+table(["逻辑前置","文件前置","本卡","后继"],[(words(t["logicalDeps"]),words(t["fileDeps"]),linked(t,"../09-tasks/"),words(t["next"])) for t in rows.values()]))
    paths="# 关键路径与排程限制\n\n每段包含开发与独立子 Agent 的复核预算。第一条只看逻辑与同文件前置。第二条再计入同一开发者的连续任务。依赖和同文件写入等待复核，无关任务可继续。每行右侧原因说明它为何紧跟上一行。若多条同长，保留一条可复查的最长链。\n"
    for scenario,name in DATA.items():
        allocation=data["allocation"][scenario]
        paths+=f"\n## {name}\n\n初始贪心 {allocation['heuristic']} 时段。CP-SAT 给出的下界 {allocation['lowerBound']}，已排入 {allocation['upperBound']}。仅针对锁定的负责人、独立审核时段、同文件按阶段写入、早期里程碑不晚于初排与统一时段的约束。对真实研发工期没有最优保证。\n"
        for mode,label in [("precedence","前置"),("resources","含开发者时段")]:
            chain=data["critical"][scenario][mode]
            paths+=f"\n### {label} · {len(chain)} 时段\n\n"+table(["任务","负责人","原因","交付"],[(linked(rows[k],"../09-tasks/"),rows[k]["owner"],desc,rows[k]["title"]) for k,desc in chain])
    doc("10-plan/critical-path.md",paths)
    s=data["schedule"]
    doc("10-plan/milestones.md","""# 按用户流程验收

以下时间为上海时间。表内日期取全量情形，按当前及全部较早阶段完成复核的时刻累计，允许不同流程同日验收。所有时间都以实际测试资源就绪为前提。日期表示最早可组织验收，未签署的门槛继续关闭。M0 评审本轮证据并冻结生产契约，下列原型命令均可先在研究目录运行。M1 以后还要查正式验收卡。M4 先验证受控的读和电脑路径，真实 KVM、跨端和生产开关最晚在 M7 签收。

"""+table(["阶段","用户可验收流程","六时段","五时段","签收入口"],[(m["id"]+" "+m["title"],m["journey"],s[FULL]["normal"]["completion"][m["id"]][:16].replace("T"," "),s[FULL]["risk"]["completion"][m["id"]][:16].replace("T"," "),refs(m["checks"])) for m in data["milestones"]])+"\n## 可执行演练\n\n"+table(["阶段","当前原型命令","增量情形五时段完成"],[(m["id"],"`"+m["command"]+"`",s[INC]["risk"]["completion"][m["id"]][:16].replace("T"," ")) for m in data["milestones"]]))
    sched="""# 十人实施日历

以下保留 A–J 历史方案，派工请用[现行日历](../08-planning/daily-schedule.md)。假定全员已配好工程，上海时间 2026-12-28 09:00 启动。星期一至五，项目自行预留 2027-01-01 与 02-05 至 02-12 不排工，不含法定日历判断和调休。若日期、可用人力或前置证据变化，重新排程。环节验收有单独工时，外部等待无法用人时保证。

"""
    totals=[]
    loads=[]
    for scenario,name in DATA.items():
        subset=[rows[k] for k in s[scenario]["normal"]["items"]]
        effort=sum(x["minutes"] for x in subset)
        test_mins=sum(x["parts"][2]+x["parts"][3] for x in subset)
        reviews=15*len(subset)
        totals.append([name,len(subset),hour(effort),hour(test_mins),hour(reviews),hour(effort+reviews),s[scenario]["normal"]["release"],s[scenario]["risk"]["release"]])
        for owner in ALL:
            mine=[t for t in subset if t["owner"]==owner]
            minutes=sum(t["minutes"] for t in mine)
            loads.append([name,owner,len(mine),hour(minutes),len(mine),hour(len(mine)*15),hour(minutes+len(mine)*15)])
        for kind,label in LABELS.items():
            meta=s[scenario][kind]
            daily=f"# {name} · {label}\n\n所有时间均为上海本地。开发区间含阅读、测试、验证和提交。复核开发者负责派审。审核窗口由该卡独立的空白上下文子 Agent 使用，开发者可继续无关工作。原团队已验收的前置在增量表仍列出以便核对，不再安排开发。\n"
            days=collections.defaultdict(list)
            for key,event in meta["items"].items():
                r=rows[key]
                days[event["start"][:10]].append([event["start"][:10],r["owner"],event["start"][11:16]+"–"+event["end"][11:16],linked(r,"../09-tasks/"),words(r["deps"]),r["title"],r["reviewer"],r["review_slot"],event["review"][11:16]+"–"+event["done"][11:16]])
            for day,batch in days.items():
                daily+="\n## "+day+"\n\n"+table(["日期","开发者","时间段","任务编号","前置依赖","交付物","复核开发者","审核编号","子 Agent 复核"],batch)
                daily+="\n16:30–17:15 合并已复核项，运行当前阶段的集成场景。17:15–18:00 处理失败与回退。"+("15:30–16:30 额外保留返工窗口。" if kind=="risk" else "")+"\n"
            daily+="\n## 发布观察窗口\n\n"+table(["日期","参与者","活动","验收"],[(day,"A–J","09:00–12:00 复核隔夜记录，13:30–16:30 走查高风险旅程","各线独立子 Agent 复核与架构负责人签收，异常沿原卡修复") for day in meta["pilot"]])
            doc(f"10-plan/daily-{scenario}-{kind}.md",daily)
    sched+=table(["情形","卡数","卡内总人时","其中测试验证","子 Agent 复核","合计","最早交付","风险调整"],totals)
    sched+=f"\n增量情形假定上游 {len(data['upstream'])} 项均已复核合入。全量情形保守地将其全部重新估算一次，代表没有原交付可用时的容量，不重复派发。现实开工日按[上游映射](../09-tasks/upstream.md)移除已签收工作。在研团队另有排期，未取得真实交付日期前不能把增量日期当承诺。\n\n"
    sched+=table(["执行表","实施工作日","观察日","观察结束","每日时段"],[(f"[{name} · {label}](daily-{scenario}-{kind}.md)",s[scenario][kind]["days"],len(s[scenario][kind]["pilot"]),s[scenario][kind]["release"],s[scenario][kind]["slotsPerDay"]) for scenario,name in DATA.items() for kind,label in LABELS.items()])
    sched+="""
## 工时口径

每小时最多 45 分钟承担一张卡，提交后由本人新开空白上下文子 Agent 异步审核。每段末 15 分钟是独立审核预算，分列在发起人名下，不占任何开发者工时。依赖与同文件后继等审核通过，主责可接其他已就绪任务。普通日有 09:00、10:00、11:00、13:30、14:30、15:30 六个时段。12:00 至 13:30 不排工作。16:30 至 17:15 为每日集成，17:15 至 18:00 专门处理返工。审查失败不进入合并队列，涉及权限、数据丢失或收费的卡另由负责人在集成窗口核验。风险日只排前五段，多留一个小时消化问题。共计每人每工作日额外返工容量 45 或 105 分钟，不占卡内工时。下列合计不含空档、集成、额外返工和观察窗口。观察按普通 2 天、风险 5 天预留，覆盖夜间运行、恢复和回退，无新功能任务。团队日历假设为工作量预算，未使用初级开发者真实速度分布估算概率。

## 每人分配

"""
    sched+=table(["情形","人","卡数","卡内工时","派审数","子 Agent 工时","合计预算"],loads)
    sched+="\n[逐项依赖](dependencies.md) · [关键路径](critical-path.md) · [合并窗口](integration.md) · [外部条件](risks.md)\n"
    doc("10-plan/schedule.md",sched)
    return output
@cache
def archived_blobs():
    raw=subprocess.check_output(["git","ls-tree","-r",FROZEN,"--","docs/super-agent"],cwd=ROOT,text=True)
    return {line.split("\t",1)[1]:line.split()[2] for line in raw.splitlines()}

def compare(output):
    # Historical generated views live in Git. Never materialize a second set of cards.
    blobs=archived_blobs()
    for p,s in output.items():
        raw=s.encode()
        actual=sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
        need(blobs.get(str(p.relative_to(ROOT)))==actual,"Markdown 漂移 "+str(p.relative_to(ROOT)))

def main():
    p=argparse.ArgumentParser(description="仅重放首轮存档，禁止据此派工")
    p.add_argument("--from-json",type=Path,default=FILE)
    options=p.parse_args()
    data=json.loads(options.from_json.read_text())
    rows=validate(data)
    output=render(data)
    compare(output)
    print(json.dumps(dict(ok=True,tasks=len(rows),increment=sum(t["scope"]==INC for t in rows.values()),
        upstreamCards=len(data["upstream"]),developers=len(data["owners"]),files=len(output),
        edges=sum(len(t["deps"]) for t in rows.values()),modules=len(data["modules"]),requirements=len(data["requirements"]),
        milestones=len(data["milestones"]),calendars=len(DATA)*len(LABELS),longest=max(t["minutes"] for t in rows.values()))))

if __name__=="__main__":
    main()
