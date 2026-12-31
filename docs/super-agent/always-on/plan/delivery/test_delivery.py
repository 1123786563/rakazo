"""Legacy entry point. Shared implementation is in tools/orchestration."""
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[5] / "tools/orchestration"
sys.path.insert(0, str(TOOLS))

def load_tests(loader, tests, pattern):
    import runpy

    case = runpy.run_path(str(TOOLS/"test_delivery.py"))["Delivery"]
    return loader.loadTestsFromTestCase(case)
