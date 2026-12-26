"""Compile the added and revised card examples without executing user-supplied TypeScript."""
from pathlib import Path
import json
import re
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def literal(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def arguments(n, example, signature):
    if n == 3012:
        return "new Uint8Array(" + literal(example["bytes"]) + ")," + literal(example["sha256"])
    if n == 3024:
        return "app," + literal(example["scope"])
    if n == 3101:
        return "db"
    if n == 3105:
        return literal(example["stage"])
    # A comma in a tuple or object must not split one argument into many.
    fields = []
    depth = 0
    i = 0
    for j, char in enumerate(signature + ","):
        if depth == 0 and char == ",":
            fields.append(signature[i:j].strip().split(":", 1)[0])
            i = j + 1
        depth += int(char in "<{[(") - int(char in ">}])")
    if len(fields) == 1:
        return literal(example)
    if type(example) is not dict or set(example) != set(fields):
        raise ValueError("example-arguments " + str(n))
    return ",".join(literal(example[name]) for name in fields)


def audit(plan):
    additions = [t for t in plan["tasks"] if not t["original"] and t["scope"] == "increment"]
    raw = [
        'import type {TrialObservation} from "../10-acceptance/observation.ts";',
        'type TestApp = {readonly test: unique symbol};',
        'type PrismaClient = {readonly db: unique symbol};',
        'type TrialScope = {synthetic: true, readers: number};',
        'declare const app: TestApp, db: PrismaClient;',
    ]
    raw.append('import type {SurfaceScope,SurfaceAnswer,SurfaceRequest} from "'+(HERE.parent / "05-contracts/surface.ts").as_posix()+'";')
    # Ambient handles stand for factory arguments. Only serializable data is checked.
    for card in additions:
        n = int(card["id"][5:])
        match = re.fullmatch(r"\w+\((.+)\) → (.+)", card["input_contract"])
        if not match:
            raise ValueError("example-signature " + str(n))
        params, result = match.groups()
        args = arguments(n, card["input_example"], params)
        raw.append(f"declare function check{n}({params}): {result};")
        raw.append(f"check{n}({args});")
        if result == "void":
            if card["scenarios"] and 3201 <= n <= 3215:
                if card["expected_result"].get("accepted") is not True:
                    raise ValueError("example-trace " + str(n))
            elif card["expected_result"] is not None:
                raise ValueError("example-void " + str(n))
        else:
            if card["output_contract"] != result:
                raise ValueError("example-output " + str(n))
            raw.append(f"const out{n}: {result} = {literal(card['expected_result'])};")
    with TemporaryDirectory(prefix="sa-example-") as name:
        path = Path(name) / "samples.ts"
        actual = (HERE.parent / "10-acceptance/observation.ts").as_posix()
        path.write_text("\n".join(raw).replace("../10-acceptance/observation.ts", actual))
        config = Path(name) / "tsconfig.json"
        config.write_text(json.dumps({
            "extends": str(HERE.parent / "05-contracts/tsconfig.json"),
            "compilerOptions": {"noUnusedLocals": False, "types": [], "target": "es2023"},
            "files": [str(path)], "include": [],
        }))
        process = subprocess.run(
            [ROOT / "node_modules/.bin/tsc", "--project", config],
            cwd=ROOT, text=True, capture_output=True, timeout=120,
        )
        if process.returncode:
            raise ValueError("example-types " + (process.stdout + process.stderr)[:800])
    return len(additions)


if __name__ == "__main__":
    print(json.dumps({"compiled": audit(json.loads((HERE / "backlog.json").read_text()))}))
