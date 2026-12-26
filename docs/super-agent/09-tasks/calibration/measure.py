"""复测本地验证耗时。每个样本单独启动 Node，轮换先后次序。"""
import json,subprocess,time
from pathlib import Path
base=Path(__file__).resolve().parent
tasks=["TASK-1115","TASK-1402","TASK-1318","TASK-1720","TASK-1925","TASK-1520"]
measures={k:[] for k in tasks}
for order in [tasks,tasks[::-1],tasks[2:]+tasks[:2]]:
    for code in order:
        start=time.perf_counter()
        command=['node','--test','--test-name-pattern=^'+code+'$',str(base/'trials.mjs')]
        result=subprocess.run(command,capture_output=True,text=True,check=True)
        assert 'pass 1' in result.stdout and code in result.stdout
        measures[code].append(round(1000*(time.perf_counter()-start),1))
print(json.dumps(dict(node=subprocess.check_output(['node','-v'],text=True).strip(),rounds=3,elapsedMs=measures),indent=2))
