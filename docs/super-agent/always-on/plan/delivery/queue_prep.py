"""Legacy entry point. Shared implementation is in tools/orchestration."""
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[5] / "tools/orchestration"
sys.path.insert(0, str(TOOLS))

if __name__ == "__main__":
    import runpy

    runpy.run_path(str(TOOLS/"queue_prep.py"),run_name="__main__")
