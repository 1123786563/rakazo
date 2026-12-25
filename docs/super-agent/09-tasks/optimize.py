"""可选的重新排程工具。日常校验只需标准库。"""
from collections import defaultdict, Counter
from graphlib import TopologicalSorter
import argparse
import json
from pathlib import Path
from ortools.sat.python import cp_model

def priority_schedule(rows, deps, successors):
    ordered = list(TopologicalSorter(deps).static_order())
    tail = {}
    for key in reversed(ordered):
        tail[key] = 1 + max((tail[s] for s in successors[key]), default=0)
    chosen = {}
    remaining = set(rows)
    clock = 0
    while remaining:
        candidates = [i for i in remaining if all(d in chosen for d in deps[i])]
        busy = set()
        for key in sorted(candidates, key=lambda k: (rows[k]['milestone'], -tail[k], k)):
            demand = set(resources(rows[key]))
            if demand.isdisjoint(busy):
                chosen[key] = clock
                remaining.remove(key)
                busy.update(demand)
        clock += 1
    return chosen

def resources(row):
    return ['owner/' + row['owner'], 'review/' + row['reviewer'], *row['writes']]

def solve(rows, sec):
    model = cp_model.CpModel()
    successors = defaultdict(list)
    deps = {k: [d for d in x['deps'] if d in rows] for k,x in rows.items()}
    by_file=defaultdict(list)
    for k,row in rows.items():
        for f in row['writes']:
            by_file[f].append(k)
    for group in by_file.values():
        for key in group:
            deps[key].extend(p for p in group if rows[p]['milestone']<rows[key]['milestone'] and p not in deps[key])
    for k, ds in deps.items():
        for d in ds:
            successors[d].append(k)
    hints = priority_schedule(rows, deps, successors)
    cap = max(hints.values()) + 1
    order=list(TopologicalSorter(deps).static_order())
    def bound(seq, prior):
        spans={}
        closure={}
        for k in seq:
            closure[k]=set(prior[k])
            for p in prior[k]:
                closure[k].update(closure[p])
            grouped=defaultdict(list)
            for d in closure[k]:
                grouped[rows[d]["owner"]].append(spans[d])
            offsets=[v+len(g)-i for g in grouped.values() for i,v in enumerate(sorted(g))]
            spans[k]=max(offsets,default=0)
        return spans
    earliest=bound(order,deps)
    tail=bound(reversed(order),successors)
    starts = {k: model.new_int_var(earliest[k],cap-1-tail[k],k) for k in rows}
    demands = defaultdict(list)
    for key, var in starts.items():
        model.add_hint(var,hints[key])
        job = model.new_fixed_size_interval_var(var,1,key)
        for resource in resources(rows[key]):
            demands[resource].append(job)
        for pred in deps[key]:
            model.add(var >= starts[pred]+1)
    for jobs in demands.values():
        if len(jobs)>1:
            model.add_no_overlap(jobs)
    finish = model.new_int_var(1,cap,'finish')
    model.add_max_equality(finish,[v+1 for v in starts.values()])
    # 保留早期可演示路径，不让局部最短工期拖延契约冻结。
    for n in range(8):
        current=[k for k in rows if rows[k]['milestone'] <= f'M{n}']
        for k in current:
            model.add(starts[k]<=max(hints[j] for j in current))
    lower=max(max(earliest[k]+1+tail[k] for k in rows),max(Counter(t['owner'] for t in rows.values()).values()))
    model.add(finish>=lower)
    print("初始排程",len(rows),lower,cap,flush=True)
    model.minimize(finish)
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 2
    solver.parameters.cp_model_presolve=False
    solver.parameters.random_seed = 19
    solver.parameters.max_time_in_seconds = sec
    status = solver.solve(model)
    if status not in (cp_model.OPTIMAL,cp_model.FEASIBLE):
        raise ValueError('排程器没有产生可用解')
    slots = {k:solver.value(v) for k,v in starts.items()}
    bound = max(lower,int(solver.best_objective_bound))
    print("已求解",bound,max(slots.values())+1,flush=True)
    # 在不延长工期的条件下提前里程碑和可独立动作。
    model.add(finish <= solver.value(finish))
    model.clear_hints()
    for k,v in starts.items():
        model.add_hint(v,slots[k])
    gates = []
    for n in range(8):
        gate = model.new_int_var(0,cap,f'M{n}')
        model.add_max_equality(gate,[starts[k] for k,t in rows.items() if int(t['milestone'][1])<=n])
        gates.append(gate)
    model.minimize(sum(gates)*len(rows)*2+sum(starts.values()))
    solver.parameters.max_time_in_seconds = min(12,sec)
    if solver.solve(model) in (cp_model.OPTIMAL,cp_model.FEASIBLE):
        slots = {k:solver.value(v) for k,v in starts.items()}
    # 保持选定顺序，把无必要的等待前移。
    last={}
    compact={}
    for k in sorted(slots,key=lambda key:(slots[key],key)):
        compact[k]=1+max([compact[d] for d in deps[k]]+[last.get(r,-1) for r in resources(rows[k])])
        for r in resources(rows[k]):
            last[r]=compact[k]
    return dict(slots=compact,lowerBound=bound,upperBound=max(compact.values())+1,heuristic=cap)

def optimize(data,seconds):
    rows = {t['id']:t for t in data['tasks']}
    for row in rows.values():
        row['deps']=row.setdefault('logicalDeps',row['deps'])
    full = solve(rows, seconds)
    # 将选中的共享文件顺序固化为可复查的 DAG 边。
    files = {}
    for key in sorted(rows,key=lambda k:(full['slots'][k],k)):
        t=rows[key]
        conflicts = {files[f] for f in t['writes'] if f in files}
        t['fileDeps']=sorted(conflicts-set(t['logicalDeps']))
        t['deps']=sorted(set(t['logicalDeps'])|conflicts)
        for f in t['writes']:
            files[f]=key
    increment = solve({k:t for k,t in rows.items() if t['scope']=='increment'},seconds)
    # 不让已交付上游的场景丢失两个增量写者之间由上游串起的互斥关系。
    previous = {}
    for key in sorted(rows,key=lambda k:(full['slots'][k],k)):
        t=rows[key]
        if t['scope']!='increment':
            continue
        for f in t['writes']:
            if f in previous and previous[f] not in t['deps']:
                t['fileDeps'].append(previous[f])
                t['deps'].append(previous[f])
            previous[f]=key
        t['deps']=sorted(set(t['deps']))
        t['fileDeps']=sorted(set(t['fileDeps']))
    if any(increment['slots'][d]>=increment['slots'][k] for k in increment['slots'] for d in rows[k]['deps'] if d in increment['slots']):
        increment=solve({k:rows[k] for k in increment['slots']},seconds)
    for result in (full,increment):
        print({k:v for k,v in result.items() if k!='slots'})
    data['allocation']=dict(full=full,increment=increment)
    return data

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('destination',type=Path)
    parser.add_argument('--seconds',type=float,default=60)
    options=parser.parse_args()
    if options.source.resolve()==options.destination.resolve():
        raise SystemExit('先输出到另一份 JSON，经校验后再更新正式规格。')
    result=optimize(json.loads(options.source.read_text()),options.seconds)
    options.destination.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
