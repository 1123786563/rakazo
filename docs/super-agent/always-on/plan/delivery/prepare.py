"""Legacy entry point. Shared implementation is in tools/orchestration."""
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[5] / "tools/orchestration"
sys.path.insert(0, str(TOOLS))

if __name__ == "__main__":
    import argparse
    from cli import output, parser

    old = argparse.ArgumentParser()
    old.add_argument("--out",default=str(TOOLS.parents[1]/".tmp/delivery"))
    print(output(parser().parse_args(["plan","--live","--out",old.parse_args().out]))["folder"])
