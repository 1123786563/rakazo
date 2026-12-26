"""Compare all visible interactions while keeping random paths and screenshots outside the repository."""
import json, sys, hashlib
from pathlib import Path
def read(path):
    return json.loads(path.read_text())
def digest(data):
    return hashlib.sha256(json.dumps(data,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
runs=[]
for folder in map(Path,sys.argv[1:]):
    summary={}
    for mode in ['first','last','disabled']:
        build=read(folder/(mode+'.json'))
        assert build['vite']=='8.4.4' and all(build[key] for key in ('reactPart','tailwind','localized'))
        assert build['stylexLayout']==(mode!='disabled')
        if mode!='disabled':
            interactions=read(folder/mode/'interactions.json')
            orders=[dict(name=item['name'],effects=len(item['received'])) for item in interactions if 'name' in item]
            assert len(orders)==7
            build['observations']=digest(interactions)
            build['cases']=orders
        summary[mode]=build
    assert summary['first']['observations']==summary['last']['observations']
    runs.append(summary)
assert len(runs)>=2 and all(run==runs[0] for run in runs)
print(json.dumps(dict(rounds=len(runs),results=runs[0]),indent=2,ensure_ascii=False))
