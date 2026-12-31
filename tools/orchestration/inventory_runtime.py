"""Resolve inputs loaded by a directory walk or staged in a disposable experiment."""

import json
import re

AO = "docs/super-agent/always-on"
LAYOUT = "docs/super-agent/07-experiments/layout"


def extension_inputs(texts, refs):
    """Only credit the actual loader when the directory ID matches its specification."""
    loader = AO + "/plan/extensions.mjs"
    plan = AO + "/plan/plan.mjs"
    source = texts.get(loader) or ""
    read = 'join(folder, entry.name, "spec.json")'
    if "readdirSync(folder" not in source or read not in source:
        return
    line = source.count("\n", 0, source.index(read)) + 1
    prefix = AO + "/08-tasks/extensions/"
    for path in sorted(texts):
        if not path.startswith(prefix) or not path.endswith("/spec.json"):
            continue
        try:
            spec = json.loads(texts[path] or "{}")
        except ValueError:
            continue
        if not isinstance(spec, dict):
            continue
        name = spec.get("id")
        if (
            not isinstance(name, str)
            or not re.fullmatch(r"X\d{4,}", name)
            or path != f"{prefix}{name}/spec.json"
        ):
            continue
        refs[loader].append(("runtime", line, path, path))
        number = spec.get("number")
        if type(number) is not int or "writeBook(plan, c, true)" not in source:
            continue
        book = f"{prefix}{name}/TASK-{number:04d}.md"
        if book in texts and 'taskName(c) + ".md"' in (texts.get(plan) or ""):
            refs[loader].append(("runtime", line, book, book))


def staged_inputs(texts, refs):
    """The layout harness copies two groups of files into the same temporary site."""
    recipe = LAYOUT + "/reproduce.sh"
    index = LAYOUT + "/index.html"
    script = texts.get(recipe) or ""
    if index not in refs or 'src="$lab/layout"' not in script:
        return
    staged = {}
    for line, command in enumerate(script.splitlines(), 1):
        match = re.fullmatch(
            r'cp "\$src"/(e2e/)?\{([\w.,-]+)\} "\$run/web/"', command.strip()
        )
        if match:
            for name in match.group(2).split(","):
                path = LAYOUT + "/" + (match.group(1) or "") + name
                if path in texts:
                    staged[name] = path
                    refs[recipe].append(("runtime", line, path, path))
    if staged.get("index.html") != index:
        return
    for i, (kind, line, raw, dest) in enumerate(refs[index]):
        path = staged.get(raw.removeprefix("./"))
        if kind == "link" and not dest and path:
            refs[index][i] = ("runtime", line, path, path)
