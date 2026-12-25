"""Only a single authorized prompt is sent to this local process."""
import json, os, sys
from pathlib import Path
from importlib.metadata import version
os.environ["HF_HUB_OFFLINE"]="1"
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler

path=Path(sys.argv[1]).resolve(strict=True)
messages=json.load(sys.stdin)
assert [item['role'] for item in messages]==['system','user']
model,tokenizer=load(str(path))
tokens=tokenizer.apply_chat_template(messages,tokenize=True,add_generation_prompt=True,enable_thinking=False)
chunks=list(stream_generate(model,tokenizer,prompt=tokens,max_tokens=90,sampler=make_sampler(temp=0)))
assert chunks and chunks[-1].finish_reason=='stop'
print(json.dumps(dict(model=path.name,mlx=version('mlx'),lm=version('mlx-lm'),
    input=chunks[-1].prompt_tokens,output=chunks[-1].generation_tokens,
    text=''.join(c.text for c in chunks)),ensure_ascii=False))
