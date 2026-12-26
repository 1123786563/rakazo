"""Offline only. Labels never enter the inference prompt."""
import hashlib
import json
import os
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler

base = Path(__file__).parent
cases = json.loads(subprocess.check_output(["node", str(base / "route.prompt.ts")]))
if len(sys.argv) < 2:
    sys.exit("Pass one or more local MLX model directories")
for folder in map(Path, sys.argv[1:]):
    weights = sorted(folder.glob("*.safetensors"))
    assert weights
    model, tokenizer = load(str(folder.resolve()))
    print(json.dumps({"model": folder.name, "weights": [hashlib.sha256(f.read_bytes()).hexdigest() for f in weights],
                      "versions": {p: version(p) for p in ("mlx", "mlx-lm", "transformers")}}), flush=True)
    for trial in range(1, 6):
        for case in cases if trial % 2 else reversed(cases):
            context = [{"role": "system", "content": case["system"]},
                       {"role": "user", "content": case["query"]}]
            tokens = tokenizer.apply_chat_template(context, tokenize=True, add_generation_prompt=True, enable_thinking=False)
            chunks = list(stream_generate(model, tokenizer, prompt=tokens, max_tokens=8, sampler=make_sampler(temp=0)))
            assert chunks and chunks[-1].generation_tokens and chunks[-1].prompt_tokens
            print(json.dumps({"model":folder.name, "trial":trial, "id":case["id"], "arm":case["arm"],
                              "input":chunks[-1].prompt_tokens, "output":chunks[-1].generation_tokens,
                              "value":"".join(c.text for c in chunks).strip(),
                              "stop":chunks[-1].finish_reason}, ensure_ascii=False), flush=True)
