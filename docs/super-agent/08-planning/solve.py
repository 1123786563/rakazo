"""使用 OR-Tools 只分配交接后增量卡的执行时段。复核按提交独立派发。仅在计划变化时重算。"""
from __future__ import annotations
import argparse
import json
from collections import Counter,defaultdict
from graphlib import TopologicalSorter
from pathlib import Path

HERE=Path(__file__).resolve().parent
BOOK=HERE/'backlog.json'

def resources(t):
    return ['owner/'+t['owner'],*t['allowed_files']]

def graph(tasks):
    deps={k:[p for p in t['depends_on'] if p in tasks] for k,t in tasks.items()}
    topo=list(TopologicalSorter(deps).static_order())
    children=defaultdict(list)
    for j in topo:
        for p in deps[j]:children[p].append(j)
    return topo,deps,children

def closure(topo,deps):
    prior={}
    for k in topo:prior[k]=set(deps[k]).union(*(prior[q] for q in deps[k]))
    return prior

def justify(tasks,assigned):
    _,deps,_=graph(tasks)
    last={}; result={};parent={};reviewed=defaultdict(list)
    for k in sorted(tasks,key=lambda v:(assigned[v],v)):
        choices=[(result[p]+1,p,'依赖')for p in deps[k]]
        keys=resources(tasks[k])
        for res in keys:
            if res in last:
                p=last[res]
                assert assigned[p]<assigned[k],(res,k,p)
                reason='编码' if res.startswith('owner/') else '写权'
                choices.append((result[p]+1,p,reason))
            last[res]=k
        best=max(choices or [(0,'','开工')],key=lambda v:(v[0],v[2]=='依赖',v[1]))
        if tasks[k]['acceptance_role']=='TL':
            while len(reviewed[best[0]])>=4:best=(best[0]+1,reviewed[best[0]][0],'负责人签收')
            reviewed[best[0]].append(k)
        result[k]=best[0];parent[k]=best[1:]
        for p in deps[k]:assert assigned[p]<assigned[k],(p,k)
    return result,parent

def heuristic(tasks):
    topo,deps,children=graph(tasks)
    tail={}; level={}
    for k in reversed(topo):
        tail[k]=1+max((tail[j] for j in children[k]),default=0)
        level[k]=min([int(tasks[k]['milestone'][1:]),*(level[p] for p in children[k])])
    mvp=closure(topo,deps)['TASK-3216']|{'TASK-3216'}
    best=None
    for candidate in range(4):
        slots={}
        counts={k:len(ds) for k,ds in deps.items()}
        ready={k for k,d in counts.items() if not d}
        def rank(k):
            flags=(k not in mvp,level[k],-tail[k],k)
            if candidate==0:return (flags[2],flags[0],flags[1],k)
            if candidate==1:return flags
            if candidate==2:return (flags[0],flags[2],flags[1],k)
            return (flags[1],flags[2],flags[0],k)
        now=0
        while ready:
            busy=set();signatures=0
            for k in sorted(ready,key=rank):
                keys=set(resources(tasks[k]))
                extra=int(tasks[k]["acceptance_role"]=="TL")
                if keys & busy or signatures+extra>4:continue
                signatures+=extra
                busy.update(keys);ready.remove(k);slots[k]=now
                for j in children[k]:
                    counts[j]-=1
                    if not counts[j]:ready.add(j)
            now+=1
        score=(now,slots['TASK-3216'],sum(slots.values()))
        if best is None or score<best[0]:best=score,slots
    return best[1]

def lower_bounds(seq,previous,tasks):
    spans={};before=closure(seq,previous)
    for k in seq:
        h=max([0,*[1+spans[p] for p in previous[k]]])
        for field in ['owner']:
            by=defaultdict(list)
            for p in before[k]:by[tasks[p][field]].append(spans[p])
            for g in by.values():
                h=max(h,max(t+len(g)-i for i,t in enumerate(sorted(g))))
        spans[k]=h
    return spans

def solve(tasks,data,seconds):
    from ortools.sat.python import cp_model
    import ortools
    order,deps,children=graph(tasks)
    seed=heuristic(tasks);cap=1+max(seed.values())
    first=lower_bounds(order,deps,tasks)
    tail=lower_bounds(order[::-1],children,tasks)
    loads=Counter(r for c in tasks.values() for r in resources(c))
    lower=max(max(first[k]+1+tail[k]for k in order),max(loads.values()))
    print('范围、硬下界、初始时段',len(tasks),lower,cap,flush=True)
    model=cp_model.CpModel()
    starts={k:model.new_int_var(first[k],cap-1-tail[k],k)for k in order}
    finish=model.new_int_var(lower,cap,'finish')
    all_jobs=defaultdict(list);risk=[]
    for key in order:
        x=starts[key];model.add_hint(x,seed[key])
        interval=model.new_fixed_size_interval_var(x,1,key)
        if tasks[key]["acceptance_role"]=="TL":risk.append(interval)
        for resource in resources(tasks[key]): all_jobs[resource].append(interval)
        for prior in deps[key]:model.add(x>starts[prior])
    model.add_cumulative(risk,[1]*len(risk),4)
    for units in all_jobs.values():
        if len(units)>1:model.add_no_overlap(units)
    model.add_max_equality(finish,[x+1 for x in starts.values()])
    model.add_hint(finish,cap)
    solver=cp_model.CpSolver()
    solver.parameters.num_search_workers=2
    solver.parameters.random_seed=23
    solver.parameters.cp_model_presolve=False
    solver.parameters.max_time_in_seconds=seconds
    model.minimize(finish)
    st=solver.solve(model)
    current=seed
    if st in (cp_model.FEASIBLE,cp_model.OPTIMAL):
        current={k:solver.value(v) for k,v in starts.items()}
        lower=max(lower,int(solver.best_objective_bound))
    current,_=justify(tasks,current)
    cap=max(current.values())+1
    print('首轮下界与可排时段',lower,cap,flush=True)
    model.add(finish<=cap)
    model.clear_hints()
    for k in order:model.add_hint(starts[k],current[k])
    model.add_hint(finish,cap)
    mvp=starts[data['mvp'][0]]
    gates=[]
    for g in data['milestones']:
        ids=[k for k in g['gates'] if k in tasks]
        z=model.new_int_var(0,cap-1,g['id'])
        model.add_max_equality(z,[starts[k]for k in ids]);gates.append(z)
        model.add_hint(z,max(current[k]for k in ids))
    factor=cap*len(starts)+1
    # 同一时段上限内先缩短先行批次，再优先 MVP 与可演示的早期流程。
    model.minimize((starts[data['pilot']['gate']]*10000+mvp*500+sum(z*(11-i) for i,z in enumerate(gates)))*factor+sum(starts.values()))
    solver.parameters.max_time_in_seconds=max(10,seconds*0.7)
    status=solver.solve(model)
    if status in (cp_model.FEASIBLE,cp_model.OPTIMAL):
        current={k:solver.value(v)for k,v in starts.items()}
    current,_=justify(tasks,current)
    cap=max(current.values())+1
    print('最终下界、可行、试点、MVP',lower,cap,current[data['pilot']['gate']]+1,current[data['mvp'][0]]+1,flush=True)
    assert lower<=cap
    return dict(ortools=ortools.__version__,lower=lower,length=cap,slots=dict(sorted(current.items())))

def write_order(cards,allocation):
    # Upstream owns every file until handoff. Its topological order is for evidence only.
    upstream={k:t for k,t in cards.items() if t['scope']=='upstream'}
    order=graph(upstream)[0]
    return order+sorted(allocation['slots'],key=lambda k:(allocation['slots'][k],k))

def native_inputs(data):
    # Unsplit upstream cards have no TASK id. Pin the last holder of each
    # shared file and explicit handoffs even when no downstream file is shared.
    imports=data['imports']
    last={}
    for key in TopologicalSorter({k:r['dependencyCodes'] for k,r in imports.items()}).static_order():
        row=imports[key]
        for path in [*row['writes'],row['test'],row['regression'],*row['companions']]:
            if path:last[path]=key
    tasks={t['id']:t for t in data['tasks']}
    for k,t in tasks.items():
        if t['upstream']:continue
        refs={tasks[q]['upstream'] for q in t['depends_on'] if tasks[q]['upstream']}
        refs.update(data['source_rules']['direct_inputs'].get(k,[]))
        refs.update(last[path] for path in t['allowed_files'] if path in last)
        yield k,sorted(refs)

def chain_files(cards,allocation):
    file_changes=defaultdict(list)
    for key in write_order(cards,allocation):
        task=cards[key]
        for path in task['allowed_files']:file_changes[path].append(key)
    for seq in file_changes.values():
        for pred,k in zip(seq,seq[1:]):
            c=cards[k]
            if pred in c['depends_on']:continue
            c['file_dependencies']=sorted(set([*c['file_dependencies'],pred]))
            c['depends_on']=sorted([*c['depends_on'],pred])
    for task in cards.values():
        task['blocks']=[]
    for key,row in sorted(cards.items()):
        for pred in row['depends_on']:cards[pred]['blocks'].append(key)

def main():
    args=argparse.ArgumentParser()
    args.add_argument('--input',type=Path,default=BOOK)
    args.add_argument('--output',type=Path,required=True)
    args.add_argument('--seconds',type=float,default=60)
    opts=args.parse_args()
    if opts.input.resolve()==opts.output.resolve():raise SystemExit('请使用单独的候选文件。')
    data=json.loads(opts.input.read_text())
    cards={t['id']:t for t in data['tasks']}
    if any(c['upstream'] and any(not cards[q]['upstream'] for q in c['depends_on']) for c in cards.values()):
        raise ValueError('Always-on 不得依赖下游增量卡')
    delta=solve({k:c for k,c in cards.items()if c['scope']=='increment'},data,opts.seconds)
    chain_files(cards,delta)
    for key,refs in native_inputs(data):cards[key]['external_inputs']=refs
    data['allocation']={'increment':delta}
    for c in data['tasks']:
        current={} if c['scope']=='upstream' else delta['slots']
        c['parallel']=sorted(q for q in current if q!=c['id'] and current[q]==current[c['id']])
    opts.output.parent.mkdir(parents=True,exist_ok=True)
    opts.output.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
if __name__=='__main__':main()
