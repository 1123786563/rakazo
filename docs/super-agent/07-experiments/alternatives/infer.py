"""Local MLX worker. One model, no prompt cache, a fresh context per request."""
import hashlib
import json
import os
import platform
import sys
from importlib.metadata import version
from pathlib import Path
from time import perf_counter_ns

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")


def block_network(event, _):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
        raise RuntimeError("offline")


sys.addaudithook(block_network)
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler


def emit(**row):
    print(json.dumps(row, ensure_ascii=False), flush=True)


root = Path(sys.argv[1]).resolve(strict=True)
manifest = json.loads(Path("docs/super-agent/07-experiments/product/weights.json").read_text())
for name, digest in manifest["files"].items():
    with (root / name).open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != digest:
            raise RuntimeError(name)
model, tokenizer = load(str(root))
emit(python=platform.python_version(), mlx=version("mlx"), lm=version("mlx-lm"),
     transformers=version("transformers"), revision=manifest["revision"],
     weights=manifest["files"]["model.safetensors"], files=len(manifest["files"]),
     temperature=0, maximum=140, thinking=False)
for line in sys.stdin:
    start = perf_counter_ns()
    messages = json.loads(line)
    encoded = tokenizer.apply_chat_template(messages, tokenize=True,
                                            add_generation_prompt=True, enable_thinking=False)
    chunks = []
    for chunk in stream_generate(model, tokenizer, prompt=encoded, max_tokens=140,
                                 sampler=make_sampler(temp=0)):
        if chunk.text:
            if not chunks:
                emit(first=chunk.text)
            chunks.append(chunk.text)
    emit(text="".join(chunks), finish=chunk.finish_reason, input=chunk.prompt_tokens,
         output=chunk.generation_tokens, service=round((perf_counter_ns() - start) / 1e6, 3))
