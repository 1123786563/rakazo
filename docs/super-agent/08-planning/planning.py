"""将已审查的任务图投放到上海工作日。仅使用标准库。"""
from collections import Counter,defaultdict
from datetime import date, timedelta
from pathlib import Path
from graphlib import TopologicalSorter
from functools import lru_cache
import json
from solve import graph,justify,closure,HERE,BOOK

ROOT=HERE.parents[2]
BASE=HERE.parent
NAMES={'increment':'交接后增量'}
PHASE={'preflight':'负责人准备','pilot':'先行装配','devices':'双设备验证','sign':'先行验收','build':'十线实施','rework':'集中返工','risk':'技术缓冲','release':'发布核验','observe':'发布观察'}
TL={
 'preflight':'锁定版本与数据权限，准备参考构建，确认上游和设备可用',
 'pilot':'检查测试连接白名单和两个读者的输入隔离，复核当日改动',
 'devices':'核对双端候选版本，复演允许、拒绝、重启、跨户拒绝与回收',
 'sign':'交叉核对手工证据与故障记录，签署或阻断十线扩展',
 'build':'复核当日共享写入和高风险权限，组织合并、故障与回退讨论',
 'rework':'重现最高风险缺陷，复核修复及回归范围',
 'risk':'等待独占环境、供应商或实机时复核风险，清理已解除的阻塞',
 'release':'确认测试签收、回退界限及未知效果核对清单',
 'observe':'审读试运行记录，核对告警和接收方，作出独立发布决定'}
def load():return json.loads(BOOK.read_text())
def compact(v):return json.dumps(v,ensure_ascii=False,separators=(',',':'))
def digest(raw):
    import hashlib
    return hashlib.sha256(raw).hexdigest()
def hm(s):
    h,m=map(int,s.split(':'));return h*60+m
def clock(m):return '%02d:%02d'%(m//60,m%60)
def hours(m):return str(m//60)+' 小时'+(' '+str(m%60)+' 分' if m%60 else '')
def ids(rows):return {x['id']:x for x in rows}

def trace(b):
    """Insert native references only in the trace graph, never in the work calendar."""
    rows={t['id']:{**t,'depends_on':t['depends_on'].copy()} for t in b['tasks']}
    def end(key):
        parts=b['imports'][key]['cards']
        return parts[-1] if parts else key
    for key,entry in b['imports'].items():
        if not entry['cards']:
            rows[key]=dict(id=key,upstream=key,owner='AO',scope='upstream',title=entry['title'],
                           allowed_files=[*entry['writes'],entry['test']],file_dependencies=[],depends_on=[])
        first=rows[entry['cards'][0] if entry['cards'] else key]
        for parent in entry['dependencyCodes']:
            if end(parent) not in first['depends_on']:first['depends_on'].append(end(parent))
    for t in rows.values():
        if t['upstream']:continue
        linked={rows[k]['upstream'] for k in t['depends_on']}
        for parent in t['external_inputs']:
            if parent not in linked:t['depends_on'].append(end(parent))
    return rows
def key(c):return int(c['id'][1:])
def sequence(b,scope):
    slots=b['allocation'][scope]['slots']
    return {row['id']:row for row in b['tasks'] if row['id']in slots}
def workdays(calendar):
    # Without an accepted handoff, no date is a commitment.
    if calendar['handoff_date'] is None:
        i=1
        while True:
            yield f'Day {i:02}',f'第 {(i-1)//5+1} 周'
            i+=1
    current=date.fromisoformat(calendar['handoff_date'])+timedelta(days=1)
    while True:
        if current.weekday()<5 and current.isoformat() not in calendar['closed']:
            yield current.isoformat(),(current-timedelta(days=current.weekday())).isoformat()
        current+=timedelta(days=1)
def kind(day):return PHASE[day['phase']]
def times(b,day,slot,t):
    raw=hm(day['starts'][slot-day['start']])
    return [clock(v)for v in [raw,raw+t['estimated_minutes'],raw+45,raw+60]]
def daymap(plan):
    return {s:d for d in plan['days']for s in range(d['start'],d['end'])}
def timetable(b,scope,case):
    cal=b['calendar'];opts=cal['cases'][case]
    selected=sequence(b,scope)
    slots=b['allocation'][scope]['slots']
    grouped=defaultdict(list)
    for k,at in slots.items():grouped[at].append(k)
    n=b['allocation'][scope]['length']
    phases=b['pilot']
    first=slots[phases['build']]+1
    launch=slots[phases['gate']]+1
    assert first<=slots[phases['receipts']]<launch
    final=slots['TASK-1530']
    assert slots[b['mvp'][0]]<final
    people=list(b['team']);pilot=phases['participants']
    weeks=workdays(cal)
    days=[];s=0;cycle=0;buildDays=0
    def add(phase,take=0,capacity=0):
        nonlocal s
        dt,week=next(weeks);i=len(days)+1
        start=s;starts=[];wait=[];checks={};locks=set()
        for when in cal['slots'][:capacity]:
            pos=start+len(starts)
            if pos>=s+take:break
            # 同日放行顺序按复核结束后的 15 分钟预约。等待期间也允许不相干的整个时段继续。
            if any(hm(checks[q][1])>hm(when) for k in grouped[pos] for q in selected[k]['depends_on'] if q in checks):
                wait.append(when)
                continue
            starts.append(when)
            signed=sorted(k for k in grouped[pos] if selected[k]['acceptance_role']=='TL')
            begin=hm(when)+60
            if begin==720:begin=780
            for k in signed:
                assert begin not in locks and begin<=(hm(when)+60 if hm(when)!=660 else 780)+45,(pos,k,begin)
                checks[k]=[clock(begin),clock(begin+15)];locks.add(begin);begin+=15
        end=start+len(starts)
        actual=pilot if phase in ('pilot','sign','devices') else [] if phase=='preflight' else people
        integration={'devices':120,'rework':60,'risk':0,'observe':120,'preflight':0}.get(phase,cal['integration'])
        repairs={'devices':0,'rework':300,'risk':0,'observe':0,'preflight':0}.get(phase,opts['correction'])
        lead={'preflight':360,'devices':360,'rework':180,'risk':60,'observe':240,'sign':180,'release':180}.get(phase,120)
        free=[m for m in range(540,1080,15)if m not in locks and (m<720 or m>=780)]
        chosen=sorted(sorted(free,key=lambda x:(x>=1020,-x))[:lead//15])
        assert 15*len(chosen)==lead
        admin=[]
        for m in chosen:
            if admin and admin[-1][1]==clock(m):admin[-1][1]=clock(m+15)
            else:admin.append([clock(m),clock(m+15)])
        days.append(dict(index=i,date=dt,week=week,phase=phase,
            start=start,end=end,cap=capacity,people=actual,integrate=integration,repair=repairs,
            starts=starts,blocked=wait,tl=lead+15*len(checks),tl_admin=admin,tl_checks=checks))
        s=end
    def phase(stop,name):
        nonlocal cycle,buildDays
        while s<stop:
            if name=='build' and opts['rework_every'] and buildDays and buildDays%opts['rework_every']==0:
                add('rework')
            limit=opts['capacity'][cycle%len(opts['capacity'])]
            add(name,min(stop-s,limit),limit)
            cycle+=1
            if name=='build':buildDays+=1
    for _ in range(opts['preflight']):add('preflight')
    phase(first,'pilot')
    for _ in range(opts['devices']):add('devices')
    phase(launch,'sign')
    phase(final,'build')
    for _ in range(opts['risk']):add('risk')
    phase(n,'release')
    for _ in range(opts['observation']):add('observe')
    time=daymap({'days':days})
    gates={m['id']:max(time[slots[k]]['date'] for k in m['gates'])for m in b['milestones']}
    gates['M10']=days[-1]['date']
    summary=Counter();load=defaultdict(Counter)
    # 仅主责占用开发线。按发起者另计独立审核预算。
    future=defaultdict(list)
    for k,t in selected.items():
        future[t['owner']].append(k)
        for field,m in t['time_breakdown'].items():summary[field]+=m
        load[t['owner']]['tasks']+=1;load[t['owner']]['minutes']+=t['estimated_minutes']
        load[t['owner']]['reviews']+=1;load[t['owner']]['review_minutes']+=t['review_minutes']
    for day in days:
        real=day['people'];summary['leader']+=day['tl']
        summary['leader_signoff']+=15*len(day['tl_checks'])
        for dev in real:
            load[dev]['integration']+=day['integrate'];load[dev]['repair']+=day['repair']
            load[dev]['signoff_wait']+=60*len(day['blocked'])
            load[dev]['active_days']+=1
        for pos in range(day['start'],day['end']):
            busy={selected[k]['owner']:k for k in grouped[pos]}
            for dev in real:
                if dev in busy:
                    load[dev]['slack']+=60-selected[busy[dev]]['estimated_minutes']
                    continue
                pending=[k for k in future[dev] if slots[k]>pos]
                if not pending:load[dev]['done']+=60;continue
                def ready(key):
                    return all(slots[j]<pos for j in selected[key]['depends_on'] if j in slots)
                label='contention' if any(ready(k)for k in pending) else 'waiting'
                load[dev][label]+=60
    for c in load.values():
        c['total']=c['minutes']+c['integration']+c['repair']
        for field in ['tasks','minutes','reviews','review_minutes','waiting','signoff_wait','contention','slack','done','integration','repair','total']:
            summary[field]+=c[field]
    summary['combined']=summary['total']+summary['review_minutes']+summary['leader']
    summary['execution_days']=sum(d['end']>d['start']for d in days)
    summary['risk_days']=opts['risk'];summary['rework_days']=sum(d['phase']=='rework'for d in days)
    summary['workdays']=len(days)
    summary['pilot_gate']=gates['M0']
    summary['ten_lanes']=next(d['date']for d in days if d['phase']=='build')
    summary['mvp']=time[slots[b['mvp'][0]]]['date']
    summary['finish']=days[-1]['date']
    summary['last_review']=time[max(slots.values())]['date']
    return dict(name=scope+'-'+case,scope=scope,case=case,days=days,gates=gates,totals=dict(summary),
        load={i:dict(load[i])for i in people})
def critical(b,scope):
    sample=sequence(b,scope)
    slots=b['allocation'][scope]['slots']
    assigned,parents=justify(sample,slots)
    assert slots==assigned
    order,deps,sons=graph(sample)
    head={};pred={}
    for k in order:
        selected=max(deps[k],key=lambda x:head[x],default=None)
        head[k]=head.get(selected,0)+1;pred[k]=(selected,'依赖')
    tail={}
    for k in reversed(order):tail[k]=1+max([tail[v] for v in sons[k]] or [0])
    def path(end,previous):
        chain=[]
        while end:
            prior,kind=previous[end]
            chain.append([end,kind if prior else '开工']);end=prior
        return chain[::-1]
    first=max(head.values())
    bridge=closure(order,deps)
    bottleneck=sorted(([k,len(bridge[k]),len(sons[k]),tail[k],first-head[k]-tail[k]+1]for k in order),
        key=lambda x:(x[4],-x[2],-x[3],x[0]))
    return dict(dependencies=path('TASK-1534',pred),resources=path('TASK-1534',parents),
        mvp=path('TASK-3216',parents),risks=bottleneck[:12])
def rebuild(b):
    b['schedules']=[timetable(b,k,v)for k in NAMES for v in b['calendar']['cases']]
    b['critical']={k:critical(b,k)for k in NAMES}
    return b

def main():
    import argparse
    ap=argparse.ArgumentParser()
    ap.add_argument('--write',action='store_true')
    args=ap.parse_args()
    b=rebuild(load())
    if args.write:BOOK.write_text(json.dumps(b,ensure_ascii=False,indent=2)+'\n')
    for p in b['schedules']:
        t=p['totals']
        print(p['name'],*[t[k]for k in ['tasks','minutes','review_minutes','integration','repair','waiting','leader','workdays','pilot_gate','ten_lanes','mvp','finish']])
if __name__=='__main__':main()
