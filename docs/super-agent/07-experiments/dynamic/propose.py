"""Local MLX generation. No expected outcome is loaded into the model."""
import sys, os, json, hashlib, subprocess
from pathlib import Path
from importlib.metadata import version
os.environ["HF_HUB_OFFLINE"]="1"
from mlx_lm import load,stream_generate
from mlx_lm.sample_utils import make_sampler

here=Path(__file__).parent
cases=json.loads(subprocess.check_output(["node",str(here/("branch.prompt.ts" if "--branch" in sys.argv else "goal.prompt.ts"))]))
for path in map(Path,[a for a in sys.argv[1:] if a!="--branch"]):
    model,tokenizer=load(str(path.resolve()))
    weights=[hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(path.glob("*.safetensors"))]
    assert weights
    for index in range(2):
        for case in (cases if index==0 else reversed(cases)):
            ctx=[{"role":"system","content":case["system"]},{"role":"user","content":case["prompt"]}]
            tokens=tokenizer.apply_chat_template(ctx, tokenize=True, add_generation_prompt=True, enable_thinking=False)
            out=list(stream_generate(model,tokenizer,prompt=tokens,max_tokens=90,sampler=make_sampler(temp=0)))
            print(json.dumps(dict(model=path.name,mlx=version("mlx"),lm=version("mlx-lm"),weights=weights,
                  case=case["id"],trial=index+1,input=out[-1].prompt_tokens,output=out[-1].generation_tokens,
                  finish=out[-1].finish_reason,value="".join(c.text for c in out)),ensure_ascii=False),flush=True)
