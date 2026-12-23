from pathlib import Path
import subprocess
import json,csv,os,datetime as dt
from details import enrich, keyed
os.chdir(Path(__file__).parent)
root=Path('../../..')
rows=[]; owners=[]; deps=[]; last={}; specs=[]; paths={}
accept=Path('acceptance.txt').read_text().splitlines()
wire=Path('wiring.txt').read_text().splitlines()
connections=keyed('connections')
trials=keyed('trials')
for line in Path('spec.txt').read_text().splitlines():
 if line.startswith('@'):
  title,base,ref=line[1:].split()
  assert (root/ref).exists(),ref
  owners.append(title);specs.append([]);paths[len(owners)]=(base,ref)
 else:
  head,good,bad=line.split('|');e,key,label=head.split(' ',2)
  specs[-1].append(('E'+e,key,label,good,bad))
assert len(specs)==10 and all(len(x)==16 for x in specs)
def owner(i):return f'D{i:02}'
def add(i,stage,kind,title,ref,file,case,target,verify,extra=(),minutes=55,e=''):
 who=owner(i);ident=f'{who}-{1+sum(r["owner"]==who for r in rows):03}'
 need=list(dict.fromkeys(([last[i]] if i in last else [])+list(extra)))
 pred=max(need,key=lambda k:index[k]['end'],default=None)
 slot=index[pred]['end'] if pred else 0
 r=dict(id=ident,owner=who,module=owners[i-1],stage=stage,kind=kind,title=title,minutes=minutes,depends=need,after=pred,start=slot,end=slot+1,day=slot//5+1,slot=slot%5+1,read=ref,file=file,input=case,expected=target,verify=verify,scenario=e,review=owner(i%10+1),blocks=[])
 for p in need:index[p]['blocks'].append(ident)
 rows.append(r);index[ident]=r;last[i]=ident
index={}
desktop='apps/desktop/src/main/ipc/ipc.ts'
for i in range(1,11):
 base,ref=paths[i]
 for k,goal in enumerate(['标记调用入口和现有返回类型','记录可复用的错误与取消路径','列出四个接入点及参数来源','保存第一组脱敏输入和预期输出']):
  f=f'docs/super-agent/implementation/{owner(i)}-{k+1}.md'
  add(i,'M0','准备',goal+' · '+owners[i-1],ref,f,ref,'写出可定位的符号与行号，附'+specs[i-1][k][3],f'git diff --no-index /dev/null {f} | head -40',minutes=40)
initial=list(last.values())
for i,line in enumerate(Path('setup.txt').read_text().splitlines(),1):
 f,*items=line.split('|')
 for k,title in enumerate(items):
  target=f if k<3 and i not in (6,10) and not (i in (7,9) and k==2) else f'docs/super-agent/implementation/{owner(i)}-setup-{k}.md'
  if i==10 and k<2:target=f
  if i==1 and k==2:target='packages/contracts/src/index.ts'
  if i==2 and k==3:target='packages/db/prisma/migrations/20270104150000_agent_plan/migration.sql'
  validate=['cd docs/super-agent/poc && node check.mjs','pnpm --filter @rakazo/db exec prisma validate','cd docs/super-agent/poc && node compare.mjs','pnpm exec vitest run packages/adapters/src/tasks/background-helpers.test.ts','cd docs/super-agent/poc && node server.mjs','pnpm exec vitest run packages/adapters/src/providers/computer/e2b/e2b-sandbox.test.ts','cd docs/super-agent/poc && node lab.mjs','cd docs/super-agent/poc && node lab.mjs','cd docs/super-agent/poc && node ui.mjs','pnpm exec tsc --noEmit -p apps/mobile/tsconfig.json'][i-1]
  add(i,'M0','基础',title,paths[i][1],target,'已冻结设计与测试环境','完成'+title+'，保留可复查差异或脱敏运行记录',validate+'；另附本卡真实环境结果，基线通过不能代替验收',initial if not k else [])
gates=list(last.values())
for phase in range(4):
 tests={i:[] for i in range(1,11)}
 for i in range(1,11):
  for j in range(phase*4,phase*4+4):
   base,ref=paths[i];e,key,label,good,bad=specs[i-1][j]
   if i==9 and key in ('picker','bridge','worktree'):base='apps/desktop/src/main/ipc';ref=desktop
   f=base+'/super-agent/'+key
   src=f+('.tsx' if i>=8 and ref!=desktop else '.ts');test=f+'.test.ts'
   check='pnpm exec vitest run '+test
   static='pnpm exec tsc --noEmit -p '+ '/'.join(src.split('/')[:2])+'/tsconfig.json'
   assert (root/static.split()[-1]).exists(),static
   link=gates if j%4==0 else []
   if i!=1 and j%4==0:link=[frozen]
   m='M'+str(phase+1)
   add(i,m,'实现',label,ref,src,good.split('→')[0],good.split('→')[1],static,link,55,e)
   add(i,m,'边界',bad,src,src,bad,'保持 '+good+'，同时满足 '+bad,static,minutes=45,e=e)
   add(i,m,'验证','验证'+label,src,test,good+' / '+bad,'调用实际行为，断言 '+good+' 且 '+bad,check,minutes=50,e=e)
   tests[i].append(test)
   if i==1 and j%4==0:frozen=last[i]
 batch=list(last.values())
 for i in range(1,11):
  source,target,*_=connections[owner(i)+' '+m]
  entry=source.split('#')[0] if target=='=' else target
  text=wire[i-1].split('|')[phase]
  suites=sorted({str(Path(path).parent) for path in tests[i]})
  if i==9 and phase==3:
   suites+=['apps/desktop/src/main/ipc/ipc-channels.test.ts','apps/desktop/src/preload/preload.test.ts']
  verify='pnpm exec vitest run '+' '.join(suites)
  add(i,m,'接入',text,paths[i][1],entry,'第'+str(phase+1)+'组已通过的四项行为','在一个调用点接入，保留关闭开关后的旧路径',verify,batch)
  add(i,m,'联调','复核'+text,entry,f'docs/super-agent/implementation/{owner(i)}-M{phase+1}.md',specs[i-1][phase*4+3][3],'记录调用轨迹与关闭开关的对照；不靠单测推断跨端成功',verify,minutes=50)
 gates=list(last.values())
for j,a in enumerate(accept):
 name,case,want,fail,how=a.split('|');e=f'E{j+1:02}'
 lead,op=trials[e][0].split('.')
 group=[r for r in rows if r['owner']==lead and Path(r['file']).name.split('.')[0]==op and r['kind'] in ('实现','验证')]
 assert len(group)==2 and group[0]['scenario']==e, (e,group)
 for k in range(3):
  i=(j+k*3)%10+1
  dep=gates if not k else [prior]
  file=f'docs/super-agent/implementation/{e}-{k+1}.md'
  add(i,'M5',['准备','实测','复核'][k],['准备隔离样例','执行端到端场景','复核失败条件'][k]+' · '+name,group[0]['file'] if not k else index[prior]['file'],file,case,[how+'，记录初态与重置方式',want+'，附脱敏证据','确认未发生 '+fail+'，不通过则开缺陷'][k],'pnpm exec vitest run '+next(r['file'] for r in group if r['kind']=='验证')+'；人工核对 '+how,dep,50,e)
  prior=last[i]
final=list(last.values())
for i,line in enumerate(Path('release.txt').read_text().splitlines(),1):
 for k,title in enumerate(line.split('|')):
  add(i,'M6','发布验证',title,paths[i][1],f'docs/super-agent/implementation/{owner(i)}-release-{k+1}.md','隔离发布候选环境与固定样例','完成'+title+'，记录版本、结果、失败与回退','git rev-parse HEAD；按验收表复测并保留脱敏证据',final if not k else [])

def date(day):
 d=dt.date.fromisoformat(os.getenv('START','2027-01-04'))
 assert d.weekday()==0
 return str(d+dt.timedelta(days=(day-1)//5*7+(day-1)%5))
busy=set();files=set()
for r in rows:
 r['date']=date(r['day'])
 assert 0<r['minutes']<=60 and all(r[k] for k in ['owner','expected','verify','file','input'])
 for field,s in [('owner',busy),('file',files)]:
  key=r['start'],r[field];assert key not in s,key;s.add(key)
 assert all(p in index and index[p]['end']<=r['start'] for p in r['depends'])
assert len(rows)==len(index)
assert all(any(r['scenario']==f'E{j:02}' and r['kind']==k for r in rows) for j in range(1,16) for k in ['实现','验证','实测'])
assert all(any(r['module']==name and r['kind']=='接入' for r in rows) for name in owners)
for r in rows:
 r['depends']=','.join(r['depends']);r['blocks']=','.join(r['blocks'])
 r['after']=r['after'] or ''
 r.update(steps='',time='',limit='')
details,cases=enrich(rows,paths,specs,accept,root,connections,trials)
Path('walkthroughs.json').write_text(json.dumps(details,ensure_ascii=False,indent=1))
Path('backlog.json').write_text(json.dumps(rows,ensure_ascii=False,indent=1))
with open('backlog.csv','w',encoding='utf-8-sig') as f:
 w=csv.DictWriter(f,fieldnames=rows[0],lineterminator='\n');w.writeheader();w.writerows(rows)
with open('backlog.csv',encoding='utf-8-sig') as f: assert list(csv.DictReader(f))==[{k:str(v) for k,v in r.items()} for r in rows]
from render import render_plan
cards=Path('../tasks')
render_plan(rows,details,cases,accept,trials)
days=max(r['day'] for r in rows)
with open('daily.md','w') as f:
 print('# 工作日排期\n\n每格为本组卡号后缀，按 S1 至 S5 排列，— 表示可用于集成或等待。仅排周一至周五。\n\n|日期|'+'|'.join(f'[{owner(i)}](../tasks/{owner(i)}.md)' for i in range(1,11))+'|\n|'+'---|'*11,file=f)
 lookup={(r['owner'],r['start']):r['id'][-3:] for r in rows}
 for d in range(days): print('|'+date(d+1)+'|'+'|'.join(' '.join(lookup.get((owner(i),5*d+t),'—') for t in range(5)) for i in range(1,11))+'|',file=f)
chain=[];r=max(rows,key=lambda a:a['end'])
while r:
 chain.append(r['id']);r=index.get(r['after'])
assert len(chain)==max(a['end'] for a in rows)
with open('load.md','w') as f:
 print('# 资源与里程碑\n\n总计',len(rows),'卡，',round(sum(r['minutes'] for r in rows)/60,1),'人时，',days,'工作日，',len(busy),'个占用时段，',days*50-len(busy),'个空档。\n\n|范围|卡数|人时|首日|末日|\n|---|---:|---:|---|---|',file=f)
 for k in [owner(i) for i in range(1,11)]+['M'+str(i) for i in range(7)]:
  a=[r for r in rows if k in (r['owner'],r['stage'])]
  print(f"|{k}|{len(a)}|{sum(r['minutes'] for r in a)/60:.1f}|{min(r['date'] for r in a)}|{max(r['date'] for r in a)}|",file=f)
 print('\n## 一条资源约束下的最长路径\n\n'+' → '.join(reversed(chain)),file=f)
with open('acceptance.md','w') as f:
 print('# 验收追踪表\n\n|编号|场景|初态与输入|预期|失败条件|证据|实现示例|独立验收|\n|'+'---|'*8,file=f)
 for j,a in enumerate(accept):
  e=f'E{j+1:02}';print('|'+e+'|'+a+'|'+'|'.join(' '.join(r['id'] for r in rows if r['scenario']==e and r['kind']==k) for k in ['实现','实测'])+'|',file=f)
for r in rows:
 assert '## '+r['id']+' '+r['title'] in (cards/(r['owner']+'.md')).read_text()
 assert (Path('daily.md').read_text().splitlines()[5+r['day']].split('|')[int(r['owner'][1:])+1].split()[r['slot']-1]==r['id'][-3:])
print('PASS',len(rows),days)

# Embed data for direct file:// use without a server.
import runpy
prompts=runpy.run_path('../dispatch/prompts.py')['generate'](rows,details)
payload = {'prompts': prompts, 'rows': rows, 'details':details, 'scenarios': {f'E{i:02}': line.split('|') for i,line in enumerate(accept,1)}}
template = Path('board.template').read_text().replace('__CLIENT__',Path('../live/client.js').read_text())
assert template.count('__PAYLOAD__') == 1
serialized = json.dumps(payload,ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
Path('../board.html').write_text(template.replace('__PAYLOAD__',serialized))

biome = root / 'node_modules/.bin/biome'
if biome.is_file():
 subprocess.run([str(biome), 'format', '--write', '../tasks', 'acceptance.md', 'coverage.md',
                 'daily.md', 'flows.md', 'load.md', 'ownership.md', 'reviews.md', 'reviews.json'], check=True)
