"""离线核对只读来源与增量计划、候选反例、归档和派生文件，不会授予生产权限。"""
from __future__ import annotations
import argparse,csv,io,shlex,re,json,sys,subprocess
from collections import Counter,defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from functools import cache
from graphlib import CycleError,TopologicalSorter
from planning import ROOT,BASE,HERE,NAMES,ids,compact,hm,workdays,load,timetable,critical,digest,trace
from solve import graph,closure,native_inputs
from typed_examples import audit as compile_examples
from emit import timeline,files,row_hash,owners,windows,alternatives

def check(ok,why,*args):
    if not ok:raise ValueError(' '.join([why,*map(str,args)]))
def fixture(t):
    command=shlex.split(t['fixture'])
    check(command==['node','docs/super-agent/'+'08-planning/card.mjs',t['id'],'--fixture'],'fixture-command',t['id'])
    line=subprocess.run(command,cwd=ROOT,text=True,capture_output=True,check=True,timeout=45)
    record=json.loads(line.stdout)
    check(record['production']=='NOT_VERIFIED'and record['id']==t['id'],'fixture-mode',t['id'])
    given=record.get('input_example')
    outcome=record.get('expected_result')
    check(given==t['input_example']and outcome==t['expected_result'],'fixture-content',t['id'])
    check(record['pg_pool']==('always-on' if not t['upstream'] and t['test_path'].endswith('.postgres.test.ts') else None) and record['owner']==record['reviewer']==t['owner'] and record['review_slot']==t['review_slot'],'route',t['id'])
    check(record['scope']==t['scope'],'fixture-scope',t['id'])
    if t['id'] in ('TASK-1804','TASK-1908'):
        check(record['firstCmd'] and record['firstCmd'][-1] in t['allowed_files'] and
              record['firstCmd']!=record['cmd'],'split-command',t['id'])
    if t['upstream']:
        check(record['cmd'] is None and record['reviewCmd'] is None,'read-only',t['id'])
    elif t['mode']=='schema':
        check(record['cmd']==record['reviewCmd']==['pnpm','exec','vitest','run','--maxWorkers=2',t['test_path']],'schema-suite',t['id'])
    elif t['test_path'].endswith('.postgres.test.ts'):
        check(record['cmd']==['node','docs/super-agent/always-on/plan/agents/pg.mjs',None,'run','pnpm','test:integration','--spec='+t['test_path']],'database-command',t['id'])
        check(record['reviewCmd']==record['cmd'],'review-command',t['id'])
    return t['id']
def check_fixtures(b):
    with ThreadPoolExecutor(max_workers=4)as pool:
        keys=list(pool.map(fixture,b['tasks']))
    return dict(executed=len(keys),digest=digest('\n'.join(keys).encode()),mode='NOT_VERIFIED')
@cache
def manifests():
    return {v['name']:v['scripts'] for d in ['apps','packages']for path in ROOT.glob(d+'/*/package.json') if 'scripts' in (v:=json.loads(path.read_text()))}
@cache
def exists(path):
    # 源码引用允许行锚点。绝对路径、上级跳转与外部地址不得进入数据源。
    p=Path(path.split(' ',1)[0].split('#')[0])
    return not p.is_absolute()and '..'not in p.parts and (ROOT/p).is_file()
@cache
def anchored(ref):
    path,sep,detail=ref.partition('#L')
    if not sep:return True
    number,_,symbol=detail.partition(' ')
    lines=(ROOT/path).read_text().splitlines()
    return number.isdigit() and 0<int(number)<=len(lines) and bool(symbol) and symbol in lines[int(number)-1]
@cache
def checked_script(cmd):
    parts=shlex.split(cmd)
    if cmd in ('pnpm --filter @rakazo/db exec prisma validate','pnpm --filter @rakazo/db generate'):
        return 'generate' in manifests()['@rakazo/db']
    if parts[0]=='node':return len(parts)==3 and exists(parts[1])and bool(re.fullmatch(r'E\d{2}|TASK-\d{4}',parts[2]))
    if parts[:2]==['pnpm','--filter']:return len(parts)==4 and parts[3]=='check' and 'check'in manifests().get(parts[2],{})
    if parts==['pnpm','test:evals:compare']:return parts[1]in json.loads((ROOT/'package.json').read_text())['scripts']
    return bool(re.fullmatch(r'TZ=(UTC|Asia/Shanghai|America/Los_Angeles) pnpm exec vitest run --maxWorkers=2 packages/core/src/goals/notification\.test\.ts',cmd))
def basic(b):
    team=set(b['team'])
    check(team=={f'D{i:02}'for i in range(1,11)},'team')
    fleet=b['agents'];review=fleet['review'];pools=fleet['pools']
    check(b['version']==5 and fleet['code']==list(b['team'])==[f'D{i:02}' for i in range(1,11)],'code-lanes')
    check(fleet['isolation']=='database-per-invocation' and pools==[
        dict(id='always-on',members=fleet['code'],port=5541,container='rakazo-always-on-pg')],'database-pools')
    check(review==dict(spawned_by='owner',mode='async',context='fresh',role='review',access='read-only',
        key=['id','revision','head'],blocking='dependents-and-shared-writes',reuse=False),'review-policy')
    check(fleet['actors']==dict(zip('ABCDEFGHIJ',fleet['code'])),'actor-aliases')
    check(set(b['allocation'])==set(b['critical'])=={'increment'},'increment-only')
    check(b['calendar']['anchor']=='next-workday-after-handoff' and 'start'not in b['calendar']
          and b['calendar']['handoff_date'] is None and b['calendar']['zone']=='Asia/Shanghai','handoff-calendar')
    runtime=b['source_rules'].get('runtime')
    check(runtime==dict(planner='pi',orchestrator='rakazo',enterprise='contract-only',sdkRequired=False)
          and runtime['sdkRequired'] is False,'native-runtime')
    ts=b['tasks'];table=ids(ts)
    check(len(ts)==len(table),'duplicate-id')
    check(b['calendar']['capacity']==480 and b['calendar']['review']==15 and b['calendar']['senior_signoff']==15 and b['calendar']['owner_cap']==45,'capacity')
    for t in ts:
        k=t['id']
        check(re.fullmatch(r'TASK-\d{4}',k),'identifier',k)
        check(t.get('owner')in team and t.get('reviewer')==t['owner'],'owner-reviewer',k)
        check(t.get('review_slot')=='R-'+k,'review-slot',k)
        check(any(t.get('pg_pool')==pool['id'] and t['owner'] in pool['members'] for pool in pools),'task-pool',k)
        check(t['acceptance_role']in [t['review_slot'],'TL'],'senior',k)
        check(t.get('scope')in ['increment','upstream'] and bool(t['upstream'])==(t['scope']=='upstream'),'scope',k)
        if t['scope']=='increment':
            requested = [t.get(x) for x in ['allowed_files','verification','implementation_steps','input_example','title']]
            check(not re.search(r'@mastra/|/agent/mastra/|\bmastra\b',json.dumps(requested,ensure_ascii=False),re.I),'native-task',k)
            if k in {'TASK-1223','TASK-1224','TASK-1225','TASK-1226','TASK-1235','TASK-1715'}:
                check(not t['original'] and all(f.endswith(('.ts','.tsx')) for f in t['allowed_files']),'native-runner',k)
        check(t['kind']in ['implementation','verification']and t['priority']in ['P0','P1'],'classification',k)
        check(t['module']in b['modules']and t['milestone']in {m['id']for m in b['milestones']},'module',k)
        for field in 'title objective background phase read_first allowed_files forbidden_changes implementation_steps input_contract input_example output_contract exceptions acceptance_criteria verification fixture deliverables integration_point commit escalation verify_note test_path'.split():
            value=t.get(field)
            check(value and (all(str(x).strip()for x in value)if type(value)==list else str(value).strip()),'empty-'+field,k)
        check('expected_result'in t and len(t['acceptance_criteria'])>=2 and len(t['implementation_steps'])>=3,'acceptance',k)
        check(all(exists(path)for path in t['read_first']),'read-first',k)
        check(all(anchored(r)for r in t['read_first']),'source-anchor',k)
        check(t['test_path']in t['allowed_files']and len(set(t['allowed_files']))==len(t['allowed_files']),'test-path',k)
        check(all((path=='pnpm-lock.yaml'or path.startswith(('packages/','apps/','infra/')) or
                   (t['upstream']=='A10' and path=='scripts/checks/no-hand-rolled-leases.test.mjs'))
                   and '..' not in path and '*'not in path for path in t['allowed_files']),'unsafe-path',k)
        if not t['upstream']:
            check(t['test_path'].endswith(('.test.ts','.test.tsx')),'executable-suite',k)
            if t['mode']=='schema':
                check(t['verification'][:2]==['pnpm --filter @rakazo/db exec prisma validate','pnpm --filter @rakazo/db generate'],'schema-check',k)
        check(any(t['test_path']in v for v in t['deliverables']),'deliverable-test',k)
        runner='node docs/super-agent/'+'08-planning/card.mjs'+' '+k
        check(runner in t['verification']and t['fixture']==runner+' --fixture' and any(' --filter 'in v for v in t['verification'])and all(checked_script(v)for v in t['verification']),'command',k)
        check(type(t['estimated_minutes'])==int and 0<t['estimated_minutes']<=45 and t['review_minutes']==15 and t['estimated_minutes']+t['review_minutes']<=60,'duration',k)
        parts=t['time_breakdown']
        check(set(parts)==set('reading coding testing correction submission'.split()) and all(type(v)==int and v>0 for v in parts.values())and sum(parts.values())==t['estimated_minutes'],'time-split',k)
        check(len(t['depends_on'])==len(set(t['depends_on']))and all(v in table for v in t['depends_on']),'unknown-dependency',k)
    try:order,deps,sons=graph(table)
    except CycleError as err:raise ValueError('cycle '+str(err))from err
    ancestors=closure(order,deps)
    for k,t in table.items():
        if t['upstream']:
            check(not t['parallel'] and all(table[q]['upstream'] for q in t['depends_on']),'upstream-isolation',k)
            check(not t['external_inputs'],'upstream-inputs',k)
        check(set(t['depends_on'])==set(t['logical_dependencies'])|set(t['file_dependencies'])and not set(t['logical_dependencies'])&set(t['file_dependencies']),'edge-kind',k)
        check(set(t['blocks'])==set(sons[k])and len(t['blocks'])==len(sons[k]),'reverse-edge',k)
    return table,ancestors
@cache
def manifest():
    return json.loads(subprocess.check_output(['node',ROOT/'tools/orchestration/reconcile.mjs','--baseline'],cwd=ROOT))
def coverage(b,table,anc):
    check(all(b['modules'].values())and set(b['modules'])=={f'K{i:02}'for i in range(1,21)}and {t['module'] for t in table.values() if t['kind']=='implementation'}==set(b['modules']),'modules')
    req,scens,stages=[ids(b[k])for k in ('requirements','scenarios','milestones')]
    for key,prefix,labels,cnt in [('requirements','R',req,46),('scenarios','E',scens,16),('milestones','M',stages,11)]:
        check(len(b[key])==cnt and set(labels)=={f'{prefix}{i:02}'if prefix!='M'else f'M{i-1}'for i in range(1,cnt+1)},key)
    pilot=b['pilot'];gate=pilot['gate'];mvp=b['mvp'][0]
    check(gate=='TASK-3016'and mvp=='TASK-3216'and set(pilot['participants'])=={'D02','D03','D04','D05'},'pilot-gate')
    check(pilot['build']in anc[pilot['receipts']]and pilot['receipts']in anc[gate],'pilot-evidence')
    check(len(anc['TASK-1534'])+1==len(table),'delivery-sink')
    check(mvp in anc['TASK-1530'] and all(gate in anc[k]if t['milestone']!='M0'else t['owner'] in pilot['participants'] for k,t in table.items() if not t['upstream']),'pilot-isolation')
    check({q['id']for q in req.values()if q['mvp']}and mvp in stages['M8']['gates'],'mvp-gate')
    ui=b['source_rules'].get('a2ui',{})
    check(ui==dict(phase=1,protocol='1.0',profile='rk-report-1',components=['Column','Text','Button'],
        actions=['chooseFormat'],sensitive=False,authority='rakazo',hosts=['web','electron','native'],
        scenario='E16',gate='TASK-3340') and ui.get('sensitive') is False,'surface-policy')
    rollout=scens['E16'];closing=ui['gate']
    check(set(rollout['requirements'])=={'R44','R45','R46'} and all(req[k]['mvp']for k in rollout['requirements'])
        and closing in anc[mvp] and closing in stages['M8']['gates'] and 'E16' in stages['M8']['cases'],'surface-phase')
    feature={*rollout['implementation'],*rollout['verification'],*rollout['prerequisite_checks']}
    check(feature=={f'TASK-{k}'for k in range(3301,3341)} and rollout['verification']==[closing]
        and feature-{closing}<=anc[closing] and all(gate in anc[q] and 'E16'in table[q]['scenarios'] for q in feature),'surface-chain')
    check({'TASK-3333','TASK-3337','TASK-3326','TASK-3338','TASK-3339'}==set(rollout['prerequisite_checks'])
        and all(table[q]['kind']=='verification'for q in rollout['prerequisite_checks'])
        and table['TASK-3326']['test_path'].endswith('.postgres.test.ts')
        and table['TASK-3337']['acceptance_role']==table[closing]['acceptance_role']=='TL','surface-evidence')
    check(all(any(m['card']==task and m['path']==path and m['check']==closing for m in b['mounts'])for task,path in [
        ('TASK-3325','apps/api/src/routes/threads.ts'),('TASK-3317','apps/api/src/super-agent/stream.ts'),
        ('TASK-3329','packages/chat-ui/src/super-agent/renderer.web.tsx'),('TASK-3336','apps/mobile/lib/assistant/messages.tsx')]),'surface-mount')
    for r in [*req.values(),*scens.values()]:
        rid=r['id'];e=rid.startswith('E')
        checks=r.get('verification'if e else 'checks')
        im=r.get('implementation')
        check(im and checks and all(table[k]['kind']=='implementation'for k in im)and all(table[k]['kind']=='verification'for k in checks),'coverage-types',rid)
        check(all(any(k in anc[q]for q in checks)for k in im)and all(any(k in anc[q]for k in im)for q in checks),'coverage-reachability',rid)
        check(all(rid in table[x]['scenarios'if e else 'requirements']for x in im+checks),'backlink',rid)
        if r.get('mvp'):check(all(x in anc[mvp]for x in checks+im),'mvp-missing',rid)
        if e:
            check(all(r.get(k)for k in 'title start input trace allowed result fail manual gap requirements measurements evidence'.split())and exists(r['evidence']),'scene-data',rid)
            check(set(r['requirements'])<=set(req)and r['automation']=='node docs/super-agent/10-acceptance/run.mjs '+rid and r['automation']in table[checks[0]]['verification'],'scene-command',rid)
            check(all(any(k in anc[q]for q in checks)for k in r['prerequisite_checks']),'scene-prior',rid)
            expected=[dict(scenario=rid,step=name,seq=i,value=val)for i,(name,val)in enumerate([('start',True),*r['measurements'].items()],1)]
            check(table[checks[0]]['input_example']==expected and table[checks[0]]['expected_result']==dict(accepted=True,facts=r['measurements']),'scene-observation',rid)
        else:check(r['story']and r['scenario']and r['expected'],'story',rid)
    for s in stages.values():
        check(s['cases']and set(s['cases'])<=set(scens)and s['journey']and s['acceptance']and s['gates']and all(k in table for k in s['gates'])and any(table[k]['kind']=='verification'for k in s['gates']),'milestone',s['id'])
    check(all(q['path']in table[q['card']]['allowed_files']and q['card'] in anc[q['check']]and table[q['check']]['kind']=='verification'for q in b['mounts']),'mount')
    check(all(t['id']in b['imports'][t['upstream']]['cards']for t in table.values()if t['scope']=='upstream'),'upstream')
    specs=manifest()
    check(set(specs)==set(b['imports']),'source-set')
    refs=b['source_rules']['direct_inputs']
    check(all(k in table and not table[k]['upstream'] and set(v)<=set(specs) for k,v in refs.items()),'direct-inputs')
    for k,expected in native_inputs(b):
        check(table[k]['external_inputs']==expected,'external-inputs',k)
    keys=set()
    for key,row in b['imports'].items():
        spec=specs[key]
        target={spec['test'],*spec['writes']}
        check(spec['dependencyCodes']==row['dependencyCodes'],'handoff-dependencies',key)
        check(all(k in row and row[k]==v for k,v in specs[key].items()),'source-version',key)
        check(row['cards']==[t['id'] for t in table.values() if t['upstream']==key],'handoff-order',key)
        if not row['cards']:
            check(key.startswith('X') and exists(row['path']),'direct-reference',key)
            continue
        check(target=={f for k in row['cards']for f in table[k]['allowed_files']},'handoff-write',key)
        check(row['cards'] and not keys.intersection(row['cards'])and exists(row['path'])and all(table[k]['upstream']==key for k in row['cards']),'handoff',key)
        keys.update(row['cards'])
        check(all(set(b['imports'][p]['cards'])<=anc[row['cards'][-1]]for p in row['dependencyCodes']),'handoff-graph',key)
    check(keys=={k for k,t in table.items() if t['upstream']},'handoff-size')
    for r in b['inputs']:check(digest((ROOT/r['path']).read_bytes())==r['sha256'],'input-version',r['path'])

def check_trace(b):
    rows=trace(b)
    order,deps,_=graph(rows)
    prior=closure(order,deps)
    check(len(prior['TASK-1534'])==len(rows)-1,'native-delivery-sink')
    check('X0198' in prior['TASK-1333'],'renewal-handoff')
    migrations=sorted((Path(path).parent.name.split('_')[0],t['id'])
                      for t in b['tasks'] if not t['upstream']
                      for path in t['allowed_files'] if '/migrations/' in path)
    latest=max(path.name[:14] for path in (ROOT/'packages/db/prisma/migrations').glob('[0-9]*'))
    for version,key in migrations:
        check(re.fullmatch(r'\d{14}',version) and version>latest,'migration-version',key)
        latest=version
    for (_,left),(_,right) in zip(migrations,migrations[1:]):
        check(left in prior[right],'migration-order',left,right)
    for path,_,writers in owners(b):
        check(all(left['id']in prior[right['id']]for left,right in zip(writers,writers[1:])),'write-order',path)
    return rows

def check_business(b,table):
    logical={k:t['logical_dependencies'] for k,t in table.items()}
    coverage(b,table,closure(TopologicalSorter(logical).static_order(),logical))

def check_sections(b,table):
    expected={k for k,t in table.items() if not t['upstream'] and len(t['allowed_files'])>4}
    check(set(b['splits'])==expected,'split-required')
    for key,part in b['splits'].items():
        row=table[key]
        first=set(part['allowed_files'])
        rest=set(row['allowed_files'])-first
        check(first<=set(row['allowed_files']) and len(first)==len(part['allowed_files'])
              and max(len(first),len(rest))<=4 and part['test_path'] in first
              and row['test_path'] in rest,'split-files',key)
        check(sum(part['time_breakdown'].values())==part['estimated_minutes']<=45,'split-duration',key)

def assign(b,table,scope):
    a=b['allocation'][scope];at=a['slots']
    check(set(at)=={k for k,t in table.items() if t['scope']=='increment'},'scope-members',scope)
    check(all(type(x)==int and x>=0 for x in at.values())and max(at.values())+1==a['length']and a['lower']<=a['length'],'span',scope)
    occupied={};by=defaultdict(list)
    for k,pos in at.items():
        t=table[k];by[pos].append(k)
        for res in ['owner/'+t['owner'],'review/'+t['review_slot'],*t['allowed_files']]:
            pair=(res.lower(),pos)
            check(pair not in occupied,'slot-conflict',res,k,occupied.get(pair))
            occupied[pair]=k
    for k,pos in at.items():
        t=table[k]
        check(all(p not in at or at[p]<pos for p in t['depends_on']),'precedence',k)
        check(set(t['parallel'])==set(by[pos])-{k},'parallel',k)
    check(all(sum(table[k]['acceptance_role']=='TL'for k in seq)<=4 for seq in by.values()),'senior-cap')
def audit_day(b,p):
    jobs=defaultdict(list);end={};begin={};count=0;hours=Counter()
    def book(d,person,a,z,label):
        a,z=hm(a),hm(z)
        check(540<=a<z<=1080 and (z<=720 or a>=780),'working-time',d,person,label)
        item=(d,person);hours[item]+=z-a
        jobs[item].append((a,z,label))
    def ranges(raw):
        return []if raw=='无'else [v.split('–')for v in raw.split('，')]
    stream=workdays(b['calendar']);tl=set();data=b['allocation'][p['scope']]['slots']
    for i,d in enumerate(p['days'],1):
        dt=d['date']
        check(i==d['index']and (dt,d['week'])==next(stream),'calendar-date',dt)
        check(d['end']-d['start']==len(d['starts'])and len(d['starts'])+len(d['blocked'])<=d['cap']<=6 and len(set(d['starts']))==len(d['starts']),'daily-slots',i)
        for a,z in d['tl_admin']:book(dt,'TL',a,z,'admin')
        for k,(s,z)in d['tl_checks'].items():
            check(hm(z)-hm(s)==15 and k not in tl,'signoff-minutes',k)
            book(dt,'TL',s,z,k);tl.add(k)
        check(hours[dt,'TL']==d['tl'],'leader-hours',i)
        _,sessions,fixes=windows(d)
        for who in d['people']:
            for raw,key in [(sessions,'integrate'),(fixes,'repair')]:
                intervals=ranges(raw)
                check(sum(hm(z)-hm(s)for s,z in intervals)==d[key],'window-minutes',dt)
                for s,z in intervals:book(dt,who,s,z,key)
    for d,t,a,z,s,r in timeline(b,p):
        k=t['id'];dt=d['date'];own=t['owner'];rev=t['review_slot'];count+=1
        check(own in d['people']and t['reviewer']==own and rev=='R-'+k and k not in end,'day-roles',k)
        book(dt,own,a,z,k);book(dt,rev,s,r,k)
        check(hm(z)<=hm(s)and hm(z)-hm(a)==t['estimated_minutes']and hm(r)-hm(s)==t['review_minutes'],'independent-review-time',k)
        begin[k]=dt+' '+a;end[k]=dt+' '+r
        if t['acceptance_role']=='TL':
            check(k in d['tl_checks']and d['tl_checks'][k][0]>=r,'signoff-time',k)
            end[k]=dt+' '+d['tl_checks'][k][1]
        else:check(k not in tl,'signoff-unexpected',k)
        for q in t['depends_on']:
            if q in data:check(q in end and end[q]<=begin[k],'release-order',k,q)
    for key,events in jobs.items():
        events.sort()
        check(hours[key]<=480,'daily-hours',key)
        for x,y in zip(events,events[1:]):check(x[1]<=y[0],'person-conflict',key,x,y)
    check(count==len(data) and sum(hours.values())==p['totals']['combined']==p['totals']['total']+p['totals']['review_minutes']+p['totals']['leader'],'budget',p['name'])
    check(p==timetable(b,p['scope'],p['case']),'calendar-stale',p['name'])
    return max(hours.values())
def validate(b):
    table,_=basic(b)
    # File serialization cannot serve as evidence of business coverage.
    check_business(b,table)
    check_sections(b,table)
    traced=check_trace(b)
    for name in NAMES:
        assign(b,table,name)
        check(b['critical'][name]==critical(b,name),'critical',name)
    check({(s['scope'],s['case'])for s in b['schedules']}=={(s,c)for s in NAMES for c in b['calendar']['cases']}and len(b['schedules'])==3,'three-calendars')
    all_files=list(owners(b))
    meetings={p['name']:audit_day(b,p)for p in b['schedules']}
    routes=Counter(t['pg_pool'] for t in table.values()if not t['upstream'] and t['test_path'].endswith('.postgres.test.ts'))
    return dict(review_policy=b['agents']['review'],owner_reviewers=sum(t['reviewer']==t['owner']for t in table.values()),
        review_slots=len({t['review_slot']for t in table.values()}),pools={p['id']:p['members']for p in b['agents']['pools']},postgres_routes=dict(routes),
        tasks=len(table),increment=len(b['allocation']['increment']['slots']),conditional=sum(v['scope']=='upstream'for v in table.values()),upstream=len(b['imports']),
        active_edges=sum(len([q for q in t['depends_on'] if not table[q]['upstream']])for t in table.values()),
        direct_consumers=sum(bool(t['external_inputs'])for t in table.values()),
        sources_used=len({q for t in table.values()for q in t['external_inputs']}),
        trace_nodes=len(traced),external_edges=sum(sum(bool(traced[q]['upstream'])for q in t['depends_on'])for t in traced.values() if not t['upstream']),
        edges=sum(len(t['depends_on'])for t in traced.values()),file_edges=sum(len(t['file_dependencies'])for t in table.values()),files=len(all_files),owners=len(b['team']),modules=len(b['modules']),mounts=len(b['mounts']),requirements=len(b['requirements']),mvp_requirements=sum(v['mvp']for v in b['requirements']),scenarios=len(b['scenarios']),milestones=len(b['milestones']),appointments=sum(len(p['days'])for p in b['schedules']),card_bookings=sum(p['totals']['tasks']for p in b['schedules']),max_minutes=meetings,
        allocations={k:[v['lower'],v['length']]for k,v in b['allocation'].items()})
def verify_artifacts(b):
    outputs={(HERE/file).resolve():content.encode()for file,content in files(b)}
    report=Counter()
    for path,content in outputs.items():
        check(path.read_bytes()==content,'drift',path.name)
        report[path.suffix]+=1
    for who in b['team']:
        folder=BASE/'09-tasks'/who
        check(set(folder.glob('TASK-*.md'))=={file for file in outputs if file.parent==folder and file.name.startswith('TASK-')},'extra-card',who)
    with (HERE/'backlog.csv').open(encoding='utf-8-sig',newline='')as f:
        rows=list(csv.DictReader(f))
    check(len(rows)==len(b['tasks']),'csv-length')
    for row,t in zip(rows,b['tasks']):
        check(set(row)==set(t)|{'sha256'}and row['sha256']==row_hash(t),'csv-digest')
        for key,value in t.items():
            expected=compact(value)if not isinstance(value,str)else value
            if expected[:1]in ('+','-','=','@'):expected="'"+expected
            check(row[key]==expected,'csv-field',t['id'],key)
    return dict(derived=dict(report),csv_fields=len(rows[0]),source=digest((HERE/'backlog.json').read_bytes()))
def mutations(b):
    # 只在内存改变一个事实，指定需命中的保护。每轮恢复原值后才继续。
    table,anc=basic(b);base=b['tasks'][0];done=[]
    def probe(obj,key,val,reason,fn=None):
        prior=obj[key];obj[key]=val
        try:
            (fn or (lambda:basic(b)))()
        except ValueError as err:check(str(err).split()[0]==reason,'mutation-wrong-guard',reason,str(err)[:75])
        else:raise ValueError('escaped-mutation '+reason)
        finally:obj[key]=prior
        done.append(reason)
    def check_links():coverage(b,table,anc)
    probe(table['TASK-1121'],'logical_dependencies',[],'pilot-isolation',lambda:check_business(b,table))
    probe(table['TASK-1333'],'external_inputs',['E35'],'external-inputs',check_links)
    probe(table['TASK-1014'],'allowed_files',['packages/db/prisma/migrations/20200101000000_old/migration.sql'],'migration-version',lambda:check_trace(b))
    probe(table['TASK-1033'],'test_path','packages/db/prisma/schema.prisma','executable-suite')
    probe(table['TASK-1033'],'read_first',['packages/db/prisma/schema.prisma#L1 RemovedSymbol'],'source-anchor')
    probe(b,'splits',{},'split-required',lambda:check_sections(b,table))
    probe(b['splits']['TASK-1804'],'test_path',table['TASK-1804']['test_path'],'split-files',lambda:check_sections(b,table))
    probe(b['source_rules']['a2ui'],'sensitive',True,'surface-policy',check_links)
    probe(b['source_rules']['a2ui'],'actions',['chooseFormat','approve'],'surface-policy',check_links)
    probe(b['source_rules']['a2ui'],'hosts',['web','electron'],'surface-policy',check_links)
    probe(ids(b['requirements'])['R46'],'mvp',False,'surface-phase',check_links)
    probe(ids(b['scenarios'])['E16'],'prerequisite_checks',[],'surface-chain',check_links)
    probe(table['TASK-3337'],'acceptance_role','R-TASK-3337','surface-evidence',check_links)
    probe(b,'mounts',[m for m in b['mounts']if m['card']!='TASK-3325'],'surface-mount',check_links)
    probe(b['source_rules']['runtime'],'planner','enterprise','native-runtime')
    probe(b['source_rules']['runtime'],'sdkRequired',True,'native-runtime')
    probe(table['TASK-1223'],'implementation_steps',['install @mastra/core','load','assert'],'native-task')
    probe(table['TASK-1224'],'original','C24','native-runner')
    probe(table['TASK-1223'],'allowed_files',[*table['TASK-1223']['allowed_files'],'pnpm-lock.yaml'],'native-runner')
    for field,value in [('mode','wait'),('context','parent'),('spawned_by','peer'),('reuse',True),('key',['id']),('blocking','all'),('access','write')]:
        probe(b['agents']['review'],field,value,'review-policy')
    probe(b['agents']['pools'][0],'members',b['agents']['code'][:6],'database-pools')
    probe(b['agents']['pools'][0],'port',5542,'database-pools')
    probe(b['agents'],'pools',b['agents']['pools']*2,'database-pools')
    probe(base,'pg_pool','invalid','task-pool')
    probe(base,'id',b['tasks'][1]['id'],'duplicate-id')
    for key,value,why in [('owner','','owner-reviewer'),('reviewer',next(who for who in b['team'] if who!=base['owner']),'owner-reviewer'),('review_slot',base['owner'],'review-slot'),('acceptance_role',base['owner'],'senior'),('depends_on',['TASK-9999'],'unknown-dependency'),('depends_on',[base['id']],'cycle'),('estimated_minutes',61,'duration'),('review_minutes',16,'duration'),('deliverables',[],'empty-deliverables'),('acceptance_criteria',[],'empty-acceptance_criteria'),('verification',[],'empty-verification'),('read_first',['packages/missing.ts'],'read-first'),('verification',[base['verification'][0],'pnpm --filter @rakazo/invalid check'],'command'),('blocks',[],'reverse-edge'),('test_path','missing','test-path'),('module','K99','module')]:
        probe(base,key,value,why)
    probe(base['time_breakdown'],'reading',9,'time-split')
    probe(table['TASK-3016'],'expected_result','true','example-types',lambda:compile_examples(b))
    probe(table['TASK-3007'],'expected_result',True,'example-void',lambda:compile_examples(b))
    probe(table['TASK-3106'],'expected_result',dict(scenario='E03',seq=2,step='read',value=2),'example-types',lambda:compile_examples(b))
    probe(b['modules'],'K06','', 'modules',check_links)
    probe(b['requirements'][0],'implementation',[],'coverage-types',check_links)
    probe(b['scenarios'][0],'verification',[],'coverage-types',check_links)
    probe(b['scenarios'][0],'measurements',{'wrong':0},'scene-observation',check_links)
    probe(b['scenarios'][0],'manual','','scene-data',check_links)
    probe(b['milestones'][1],'cases',[],'milestone',check_links)
    probe(b['mounts'][0],'path','unknown','mount',check_links)
    probe(b['pilot'],'gate','TASK-1012','pilot-gate',check_links)
    probe(ids(b['requirements'])['R43'],'mvp',True,'mvp-missing',check_links)
    probe(b['inputs'][0],'sha256','0'*64,'input-version',check_links)
    probe(b['agents'],'actors',{},'actor-aliases')
    probe(b['calendar'],'handoff_date','2027-01-01','handoff-calendar')
    probe(b,'allocation',dict(b['allocation'],full={}), 'increment-only')
    probe(table['TASK-2005'],'depends_on',['TASK-3016'],'upstream-isolation')
    probe(table['TASK-3001'],'external_inputs',['A01'],'external-inputs',check_links)
    probe(b['imports']['E09'],'specHash','0'*64,'source-version',check_links)
    probe(b['imports']['B10'],'dependencyCodes',['B09','B05','A15'],'handoff-dependencies',check_links)
    probe(b,'imports',dict(b['imports'],X9999={}), 'source-set',check_links)
    a=b['allocation']['increment']['slots'];key='TASK-3001';peer=next(k for k in a if k!=key and a[k]==a[key])
    assign_now=lambda:assign(b,table,'increment')
    probe(table[key],'owner',table[peer]['owner'],'slot-conflict',assign_now)
    probe(table[key],'review_slot',table[peer]['review_slot'],'slot-conflict',assign_now)
    probe(table[key],'allowed_files',table[peer]['allowed_files'],'slot-conflict',assign_now)
    probe(table[key],'depends_on',['TASK-3016'],'precedence',assign_now)
    p=b['schedules'][1];check_day=lambda:audit_day(b,p)
    day=next(d for d in p['days']if len(d['tl_checks'])>=2)
    k=next(iter(day['tl_checks']))
    probe(day['tl_checks'],k,['09:00','09:30'],'signoff-minutes',check_day)
    probe(day['tl_checks'],k,['09:00','09:15'],'signoff-time',check_day)
    probe(day,'date','2027-01-03','calendar-date',check_day)
    probe(day,'tl',479,'leader-hours',check_day)
    probe(day,'starts',[*day['starts'],day['starts'][0]],'daily-slots',check_day)
    probe(p['totals'],'total',0,'budget',check_day)
    return done
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--fixtures',action='store_true')
    ap.add_argument('--mutations',action='store_true')
    ap.add_argument('--data-only',action='store_true')
    args=ap.parse_args()
    b=load();summary=validate(b)
    summary['typed_additions']=compile_examples(b)
    if args.mutations:summary['rejected_mutations']=mutations(b)
    if args.fixtures:summary['fixtures']=check_fixtures(b)
    summary.update(verify_artifacts(b))
    if not args.data_only:
        from workbook_check import audit
        summary['xlsx']=audit(b,HERE/'project-plan.xlsx')
    print(json.dumps(summary,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
