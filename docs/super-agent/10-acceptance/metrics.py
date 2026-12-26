"""从七项完整受控记录重新计算指标，失败的预备运行单独披露。"""
import json,statistics,subprocess
from pathlib import Path
from collections import Counter
HERE=Path(__file__).resolve().parent
P=HERE.parent/'07-experiments/handoff'
E=P/'evidence'
def read(file):return json.loads((E/file).read_text())
def audit(file,names):
    r=subprocess.run(['node',str(P/'audit.mjs'),*[str(E/(k+'.json'))for k in names]],capture_output=True,text=True,check=True)
    parsed=json.loads(r.stdout)
    assert parsed==read(file)
    return parsed['rows']
groups=['pilot','deny','ios','repeat','deny-repeat','kill-deny','kill-first']
rows=audit('check.json',groups[:5])+audit('restart-journey.json',groups[5:])
assert len(rows)==len(groups)
agg={}
for key in ('firstResponse','elapsed','overlap','approvalWait','tokenInput','tokenOutput','logicalRequests'):
    nums=[r[key]for r in rows]
    agg[key]=dict(min=min(nums),median=statistics.median(nums),max=max(nums),total=sum(nums))
calls=Counter();succeeded=0;faults=0;unneeded=0;badProposal=0
tokens=Counter()
for name,row in zip(groups,rows):
    trace=read(name+'.json');seen=set()
    if len(trace['generations'][0]['text'])>0:
        proposed=json.loads(trace['generations'][0]['text'])
        badProposal+=int(len(proposed.get('groups',[]))!=2)
    for g in trace['generations']:tokens[g['role']]+=g['input']+g['output']
    for item in trace['reads']:
        calls[item['name']]+=1
        unneeded+=int(item['name']in seen)
        if item['fault']:faults+=1
        else:
            seen.add(item['name']);succeeded+=1
    assert len(seen)==3
    assert trace['effects']==int(row['outcome']=='allow')
assert sum(tokens.values())==agg['tokenInput']['total']+agg['tokenOutput']['total']
print(json.dumps(dict(fixtureRuns=len(groups),proposalPartitionNotTwo=badProposal,
    outcomes=Counter(r['outcome']for r in rows),readCalls=calls,readSuccess=succeeded,failedReads=faults,
    redundantReads=unneeded,roles=tokens,measurements=agg,liveSandboxCost=None,permissionPromptsIndependentJudgment=None),indent=2))
