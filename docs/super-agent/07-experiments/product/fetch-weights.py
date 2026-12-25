"""Fetch only the public, pinned local model into an isolated directory."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

manifest = json.loads(Path(__file__).with_name("weights.json").read_text())
target = Path(sys.argv[1])
target.mkdir(exist_ok=False, parents=True)
for name, expected in manifest["files"].items():
    if Path(name).name != name:
        raise ValueError("invalid filename")
    path = target / name
    url = f'https://huggingface.co/{manifest["repo"]}/resolve/{manifest["revision"]}/{name}?download=true'
    subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--retry", "2",
                    "--proto", "=https", "--max-time", "1200", "--output", str(path), url], check=True)
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(name)
    print(name, "OK")
