"""Rebuild the workspace graph and workload allocation, or compare against the saved snapshot."""
import argparse
import json
import re
import subprocess
from collections import Counter, defaultdict
from graphlib import TopologicalSorter
from hashlib import sha256
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parents[3]
base = "884741e882d84edc8deecb49c66a3de045816034"
reviewed = "1c4d81f95db2c92e5f5f59e557d1828a6ede8afd"
unified = "1d0e1e05cf222567e1825ced1289dd323345a7c8"
first = "16b0fdafb452cc99d1d1a88a6212f21c837873c0"
sections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
outputs = {}


def command(*args):
    return subprocess.check_output(args, cwd=root, text=True)


def tsv(filename, rows):
    lines = []
    for row in rows:
        cells = [str(x) for x in row]
        assert not any(re.search(r"[\r\t\n]", x) for x in cells)
        lines.append("\t".join(cells))
    outputs[filename] = "\n".join(lines) + "\n"


def matrix(packages, edges):
    """A readable alternative to a 99-arrow layout. Sources with no internal edges stay visible."""
    by_source = defaultdict(dict)
    incoming = Counter()
    for source, field, target, _, kind in edges:
        if kind != "workspace":
            continue
        assert field in sections[:2] and target not in by_source[source]
        by_source[source][target] = field
        incoming[target] += 1
    columns = sorted(incoming, key=lambda name: (-incoming[name], name))
    rows = sorted(((str(path).split("/")[0], name) for path, name, *_ in packages))
    width, height = 402 + len(columns) * 47, 273 + len(rows) * 29
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="title description">',
        '<title id="title">Rakazo 工作区直接依赖</title>',
        '<desc id="description">每行一个声明者，每列一个被依赖的工作区包。实心圆为 dependencies，空心方块为 devDependencies。逐边数据见 dependencies.tsv。</desc>',
        '<style>text{font-family:Arial,"PingFang SC",sans-serif;font-size:15px;fill:#1b3340}.muted{fill:#476271;font-size:13px}.bold{font-weight:bold}</style>',
        '<rect width="100%" height="100%" fill="#fff"/>',
        '<text x="24" y="34" class="bold" style="font-size:22px">Rakazo 工作区直接依赖</text>',
        '<circle cx="626" cy="28" r="7" fill="#006c68"/><text x="641" y="33">dependencies</text>',
        '<rect x="796" y="22" width="12" height="12" fill="none" stroke="#ac4d12" stroke-width="3"/><text x="818" y="33">devDependencies</text>',
        '<text x="24" y="66" class="muted">每行读取一份 package.json</text>',
        '<text x="24" y="85" class="muted">各列按被引用次数排序</text>',
        '<text x="24" y="201" class="muted">目录</text><text x="105" y="201" class="muted">声明者</text>',
        '<text x="268" y="201" class="muted">合计</text>',
    ]
    for col, name in enumerate(columns):
        x = 327 + 47 * col
        svg.append(f'<text transform="translate({x},203) rotate(-57)" class="bold">{name.split("/")[-1]}</text>')
    group = None
    for pos, (directory, name) in enumerate(rows):
        y = 227 + pos * 29
        label = "root" if directory == "package.json" else directory
        if pos % 2 == 0:
            svg.append(f'<rect x="16" y="{y-14}" width="{width-32}" height="29" fill="#f2f6f7"/>')
        if group != label:
            svg.append(f'<path d="M16 {y-14}H{width-16}" stroke="#adc3c7"/>')
            svg.append(f'<text x="24" y="{y+5}" class="muted">{label}</text>')
            group = label
        svg.append(f'<text x="105" y="{y+5}">{name.split("/")[-1]}</text>')
        svg.append(f'<text x="282" y="{y+5}" text-anchor="middle" class="muted">{len(by_source[name])}</text>')
        for col, target in enumerate(columns):
            field = by_source[name].get(target)
            if not field:
                continue
            x = 327 + 47 * col
            mark = (f'<circle cx="{x}" cy="{y}" r="7" fill="#006c68"/>' if field == "dependencies"
                    else f'<rect x="{x-6}" y="{y-6}" width="12" height="12" fill="none" stroke="#ac4d12" stroke-width="3"/>')
            svg.append(f'<g><title>{name} {field} {target}</title>{mark}</g>')
    svg.append(f'<text x="24" y="{height-20}" class="muted">作为工作区目标被引用的次数</text>')
    for col, name in enumerate(columns):
        svg.append(f'<text x="{327 + 47 * col}" y="{height-20}" text-anchor="middle" class="bold">{incoming[name]}</text>')
    outputs["workspace.svg"] = "\n".join([*svg, "</svg>", ""])


def workspace():
    projects = json.loads(command("pnpm", "-r", "list", "--depth", "-1", "--json"))
    files = {p["name"]: Path(p["path"]).relative_to(root) / "package.json" for p in projects}
    assert len(projects) == len(files) and Path("package.json") in files.values()
    packages = [["manifest", "name", "version", "private", "sha256", *sections, "internal", "external"]]
    edges = [["source", "section", "target", "range", "kind"]]
    graph = ["flowchart LR"]
    names = {name: f"n{i}" for i, name in enumerate(sorted(files))}
    arrows = dict(zip(sections, ["-->", "-. dev .->", "-. peer .->", "-. optional .->"]))
    targets = defaultdict(set)
    for name, path in sorted(files.items(), key=lambda t: str(t[1])):
        raw = (root / path).read_bytes()
        manifest = json.loads(raw)
        assert manifest["name"] == name
        graph.append(f'  {names[name]}["{name}"]')
        targets[name] = set()
        external = internal = 0
        for section in sections:
            for target, version in sorted(manifest.get(section, {}).items()):
                member = target in files
                if version.startswith("workspace:") or target.startswith("@rakazo/"):
                    assert member, (path, target)
                assert not re.search(r"://|file:|link:|/Users/", version)
                edges.append([name, section, target, version, "workspace" if member else "external"])
                if member:
                    internal += 1
                    targets[name].add(target)
                else:
                    external += 1
        packages.append([path, name, manifest.get("version", "-"), manifest.get("private", False),
                         sha256(raw).hexdigest(), *(len(manifest.get(s, {})) for s in sections), internal, external])
    assert len(list(TopologicalSorter(targets).static_order())) == len(files)
    counts = Counter()
    for source, section, target, _, kind in edges[1:]:
        if kind == "workspace":
            graph.append(f"  {names[source]} {arrows[section]} {names[target]}")
            counts[section] += 1
    print("packages", len(projects), "direct", len(edges)-1, "internal", dict(counts),
          "external", len(edges)-1-sum(counts.values()), "acyclic")
    matrix(packages[1:], edges[1:])
    tsv("workspace.tsv", packages)
    tsv("dependencies.tsv", edges)
    outputs["workspace.mmd"] = "\n".join(graph) + "\n"


def allocate(task):
    # One home per card. Prefer the concrete boundary over the planning module's broad heading.
    number = int(task["id"].split("-")[1])
    if number in {1018, 1029, 1420, 1427, 1434}:
        return "R01"
    if number in {1007, 1321, 1322, 1525, 1720, 1721}:
        return "R14"
    if number in {1627, 1628, 1633}:
        return "R16"
    if number in {1418, 1817, 1820}:
        return "R20"
    if number in {1501, 1502, 1503, 1506, 1507, 1514}:
        return "R28"
    if number in {1801, 1802, 1803, 1804, 1805, 1828, 1832}:
        return "R22"
    if number == 1835 or (task["module"] in {"K01", "K06"} and number >= 1819):
        return "R23"
    if task["module"] == "K01":
        return "R22" if 1500 < number < 1600 else "R02"
    if task["module"] == "K06":
        return "R21" if number >= 1400 else "R07"
    return {
        "K02": "R05", "K03": "R06", "K04": "R07", "K05": "R07", "K07": "R08",
        "K08": "R05", "K09": "R09", "K10": "R10", "K11": "R12", "K12": "R17",
        "K13": "R16", "K14": "R13", "K15": "R25", "K16": "R27", "K17": "R15",
        "K18": "R19", "K19": "R20", "K20": "R24",
    }[task["module"]]


def estimates():
    data = json.loads((here / "../../09-tasks/tasks.json").read_bytes())
    cards = [t for t in data["tasks"] if t["scope"] == "increment"]
    rows = [["asset", "card", "module", "implementationMinutes", "reviewMinutes", "title"]]
    counts = Counter()
    totals = Counter()
    assert len(cards) == len({t["id"] for t in cards})
    for card in cards:
        asset = allocate(card)
        assert card["minutes"] == sum(card["parts"]) and card["owner"] == card["reviewer"]
        assert card["review_slot"] == "R-" + card["id"]
        rows.append([asset, card["id"], card["module"], card["minutes"], 15, card["title"]])
        counts[asset] += 1
        totals[asset] += card["minutes"] + 15
    tsv("effort.tsv", rows[:1] + sorted(rows[1:]))
    print("increment", sum(counts.values()), "minutes incl. review", sum(totals.values()))
    for n in range(1, 30):
        asset = f"R{n:02d}"
        print(asset, counts[asset], totals[asset], sep="\t")


def sources():
    product = ["apps", "packages", "infra", "package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "turbo.json"]
    assert not command("git", "diff", "--name-only", first, base, "--", *product)
    assert command("git", "diff", "--name-only", base, reviewed, "--", *product).splitlines() == [
        "apps/api/src/cli/bot-email-policy.ts"
    ]
    # Rebuild today's graph while keeping the exact difference from the first study visible.
    changes = command("git", "diff", "--name-only", reviewed, unified, "--", *product).splitlines()
    assert not command("git", "diff", "--name-only", unified, "--", *product), "产品源码变化，请核对研究基线"
    diff = [["path", "before", "after"]]
    for name in changes:
        pair = [command("git", "ls-tree", commit, "--", name).split() for commit in (reviewed, unified)]
        diff.append([name, *(item[2] if item else "-" for item in pair)])
    tsv("research-delta.tsv", diff)
    inputs = ["baseline.md", "README.md", "01-research/rakazo-codebase.md", "01-research/rakazo-capabilities.md",
              "01-research/reuse-matrix.md", "01-research/gap-analysis.md", "01-research/mira-observations.json",
              "01-research/mira-user-journeys.md", "01-research/mira-product-analysis.md",
              "01-research/mira/timeline.json", "01-research/mira/AXLAB27.md.txt", "01-research/mira/verdict.json",
              "02-product/product-definition.md", "03-architecture/overview.md", "07-experiments/product/approval.json",
              "07-experiments/product/delivery.json", "09-tasks/tasks.json", "10-plan/schedule.md"]
    files = [here.parents[1] / path for path in inputs] + [root / name for name in product if (root / name).is_file()]
    rows = [["path", "baseBlob", "diskSha256", "sameAsBase"]]
    for path in files:
        name = str(path.relative_to(root))
        info = command("git", "ls-tree", base, "--", name).split()
        blob = info[2] if info else "-"
        if name == "docs/super-agent/10-plan/schedule.md":
            saved = unified + ":" + name
            content = subprocess.check_output(["git","show",saved],cwd=root)
            actual = command("git","rev-parse",saved).strip()
        else:
            content = path.read_bytes()
            actual = command("git", "hash-object", name).strip()
        rows.append([name, blob, sha256(content).hexdigest(), blob == actual])
    tsv("inputs.tsv", rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--emit", type=Path, help="write artifacts in a fresh directory, never overwrite")
    args = parser.parse_args()
    workspace()
    estimates()
    sources()
    if args.emit:
        args.emit.mkdir(parents=True, exist_ok=False)
    for filename, data in outputs.items():
        if args.emit:
            (args.emit / filename).write_bytes(data.encode())
        elif data.encode() != (here / filename).read_bytes():
            raise SystemExit("snapshot changed: " + filename)


if __name__ == "__main__":
    main()
