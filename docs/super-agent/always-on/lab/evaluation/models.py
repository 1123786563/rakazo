"""Run only on synthetic fixtures. Pass one or more local MLX model directories."""
import hashlib
from importlib import metadata
import json
import os
from pathlib import Path
import subprocess
import sys

os.environ["HF_HUB_OFFLINE"]="1"
import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler


def run(folder, requests):
    folder = Path(folder).resolve(strict=True)
    weights = sorted(folder.glob("*.safetensors"))
    if not weights:
        raise ValueError("Local safetensors weights required")
    model, tokenizer = load(str(folder))
    yield {"model":folder.name, "device":str(mx.default_device()),
           "python":sys.version.split()[0], "versions":{p:metadata.version(p) for p in ("mlx", "mlx-lm", "transformers")},
           "weights":{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in weights},
           "rounds":5, "temperature":0, "maxOutput":10, "instructions":"quality.prompt.ts"}
    for round_no in range(1,6):
        for entry in (requests if round_no % 2 else reversed(requests)):
            messages = [{"role":"system", "content":entry["system"]},
                        {"role":"user", "content":entry["payload"]}]
            prompt=tokenizer.apply_chat_template(messages,tokenize=True,add_generation_prompt=True,
                                                 enable_thinking=False)
            out=[]
            response=None
            for response in stream_generate(model,tokenizer,prompt=prompt,max_tokens=10,sampler=make_sampler(temp=0)):
                out.append(response.text)
            if not response or response.prompt_tokens==0 or response.generation_tokens==0:
                raise ValueError("Missing inference")
            observed="".join(out).strip()
            yield {"model":folder.name,"round":round_no,"id":entry["id"],"arm":entry["arm"],
                   "input":response.prompt_tokens,"generated":response.generation_tokens,
                   "raw":observed,"label":entry["label"],"exact":observed==entry["label"],
                   "stop":response.finish_reason}

if __name__=="__main__":
    if not sys.argv[1:]:
        raise SystemExit("python lab/evaluation/models.py MODEL_FOLDER [MODEL_FOLDER...]")
    holdout="--holdout" in sys.argv
    inputs=json.loads(subprocess.check_output(["node",str(Path(__file__).with_name("quality.mjs")),"--holdout" if holdout else "--prompts"]))
    for folder in (arg for arg in sys.argv[1:] if arg!="--holdout"):
        for record in run(folder, inputs):
            print(json.dumps(record,ensure_ascii=False),flush=True)
