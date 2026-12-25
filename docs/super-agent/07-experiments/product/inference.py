"""Keep one local model resident. The input protocol contains no grading labels."""
import hashlib
import json
import os
import sys
from importlib.metadata import version
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler

root = Path(sys.argv[1]).resolve(strict=True)
with (root / "model.safetensors").open("rb") as stream:
    fingerprint = hashlib.file_digest(stream, "sha256").hexdigest()
assert fingerprint == "2a73c6c248601ab904e035548abd8e6abb65ea27dcb5f342fb0a8910eb44173f"
model, tokenizer = load(str(root))
print(json.dumps(dict(weights=fingerprint, mlx=version("mlx"), lm=version("mlx-lm"))), flush=True)
for line in sys.stdin:
    query = json.loads(line)
    assert [v["role"] for v in query] == ["system", "user"] + ["assistant", "user"] * ((len(query)-2)//2)
    encoded = tokenizer.apply_chat_template(query, tokenize=True, add_generation_prompt=True,
                                            enable_thinking=False)
    result = list(stream_generate(model, tokenizer, prompt=encoded, max_tokens=140,
                                  sampler=make_sampler(temp=0)))
    last = result[-1]
    print(json.dumps(dict(text="".join(v.text for v in result), finish=last.finish_reason,
                          input=last.prompt_tokens, output=last.generation_tokens),
                     ensure_ascii=False), flush=True)
