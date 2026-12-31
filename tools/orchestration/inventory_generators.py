"""Identify generated outputs from actual script writes and their input paths."""

from __future__ import annotations

import posixpath
import re
from bisect import bisect_left, bisect_right
from collections import defaultdict

from inventory_paths import EXT, EXTERNAL, MACHINE, Tree

PY_LEX = re.compile(
    r"(?P<skip>\#[^\n]*)|(?P<lit>\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?'''|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*')"
)
JS_LEX = re.compile(
    r"(?P<skip>//[^\n]*|/\*[\s\S]*?\*/|(?<=[(=,:[!&|?{};])[ \t]*/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[a-z]*)"
    r"|(?P<lit>\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)"
)
PAIR = {"(": ")", "[": "]", "{": "}"}
CONTINUE = (".", "(", "[", "+", "-", "?", ":", "&", "|", "`", "=", ",")
IDENT = re.compile(r"(?<![\w$.])[A-Za-z_$][\w$]*")
JS_WRITE = re.compile(
    r"(?<![\w$.])(writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream|copyFileSync|cpSync|renameSync)\s*\("
)
JS_READ = re.compile(
    r"(?<![\w$.])(readFileSync|readFile|existsSync|statSync|lstatSync|accessSync|readdirSync|createReadStream|openSync|read|load)\s*\("
)
JS_IMPORT = re.compile(r"\b(?:from|import|require)\s*\(?\s*[\"']")
PY_OPEN = re.compile(r"(?<![\w.])open\s*\(")
PY_WRITE = re.compile(
    r"(\([^()\n]*\)|(?:[\w$]+(?:\([^()\n]*\))?\.)*[\w$]+(?:\([^()\n]*\))?)\.(?:write_text|write_bytes)\s*\("
)
PY_READ = re.compile(r"\.(?:read_text|read_bytes)\s*\(")
JS_FROM = re.compile(r"""import\s*\{([^}]*)\}\s*from\s*["'](\.[^"']*)["']""")
PY_FROM = re.compile(r"(?m)^\s*from\s+([\w.]+)\s+import\s+(.+)$")
PY_COPY = re.compile(
    r"\b(?:shutil\.(?:copy|copy2|copyfile|move)|os\.(?:replace|rename))\s*\("
)
ARROWS = re.compile(r"\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)")
HOME = re.compile(r"import\.meta|__dirname|__file__")
ANCESTOR = re.compile(
    r"\.\.|parents|parent\.parent"
)  # an anchor with a climb leads above the script's folder


class Code:
    """Script text with its string literals located, so the scans below can skip over them."""

    def __init__(self, text: str, python: bool):
        self.text, self.python = text, python
        self.lits = [
            m.span("lit") + (m["lit"],)
            for m in (PY_LEX if python else JS_LEX).finditer(text)
            if m["lit"] is not None
        ]
        self.starts = [lit[0] for lit in self.lits]
        self.newlines = [m.end() for m in re.finditer("\n", text)]

    def line(self, at: int) -> int:
        return bisect_right(self.newlines, at) + 1

    def literal(self, at: int) -> tuple[int, int, str] | None:
        """The literal that starts at `at`, if any."""
        n = bisect_left(self.starts, at)
        return self.lits[n] if n < len(self.starts) and self.starts[n] == at else None

    def inside(self, at: int) -> tuple[int, list[tuple[int, int]]]:
        """Just past the bracket that closes the one at `at` (-1 when unbalanced), and the spans of its items."""
        text, stack, spans, start, n = self.text, [], [], at + 1, at + 1
        while n < len(text):
            lit = self.literal(n)
            if lit:
                n = lit[1]
                continue
            c = text[n]
            if c in PAIR:
                stack.append(c)
            elif c in ")]}":
                if not stack:  # the bracket at `at` closes here
                    spans.append((start, n))
                    return n + 1, spans
                stack.pop()
            elif c == "," and not stack:
                spans.append((start, n))
                start = n + 1
            n += 1
        return -1, spans

    def until(self, at: int) -> int:
        """End of the expression that starts at `at`: ";", a line end outside brackets, or a bracket already open."""
        text, stack, n = self.text, [], at
        while n < len(text):
            lit = self.literal(n)
            if lit:
                n = lit[1]
            elif (c := text[n]) in PAIR:
                stack.append(c)
                n += 1
            elif c in ")]}" and stack:
                stack.pop()
                n += 1
            elif c in ")]}" or (not stack and c == ";"):
                break
            elif not stack and c == "\n":
                after = text[n + 1 :].lstrip(" \t")
                step = (len(text[n + 1 :]) - len(after)) if not self.python else 0
                if (self.python and text[n - 1] != "\\") or (
                    not self.python and after[:1] not in CONTINUE
                ):
                    break
                n += 1 + step
            else:
                n += 1
        return n


def literals(
    code: Code, start: int, end: int, binds: dict, seen: set[str] | None = None
) -> list[tuple[int, str]]:
    """(line, value) of the string literals in code[start:end], following each name once.

    A name expands to the value it was last given before `start`, so a name reused in another
    function brings nothing along.
    """
    seen = set() if seen is None else seen
    text = code.text
    n = bisect_left(code.starts, start)
    out = []
    while n < len(code.starts) and code.starts[n] < end:
        a, raw = code.lits[n][0], code.lits[n][2]
        out.append((code.line(a), re.sub(r"\\(.)", r"\1", raw[1:-1])))
        n += 1
    for m in IDENT.finditer(text, start, end):
        name = m[0]
        if name in binds and name not in seen:
            seen.add(name)
            before = [spans for at, spans in binds[name] if at <= start]
            for a, b in before[-1] if before else ():
                out += literals(code, a, b, binds, seen)
    return out


def bindings(code: Code) -> dict[str, list[tuple[int, list[tuple[int, int]]]]]:
    """name -> [(where it is bound, spans of what it is bound to)]: `name = value` (not a function),
    or a loop item with the iterable and the literal cells it may take."""
    text = code.text
    out: dict[str, list[tuple[int, list[tuple[int, int]]]]] = defaultdict(list)
    declared = (
        re.compile(r"(?m)^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=(?!=)\s*")
        if code.python
        else re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?!=)\s*")
    )
    loop = (
        re.compile(r"(?m)^[ \t]*for\s+([\w\s,]+?)\s+in\s+")
        if code.python
        else re.compile(r"\bfor\s*\(\s*(?:(?:const|let|var)\s+)?\[([^\]]*)\]\s+of\s*")
    )
    for m in declared.finditer(text):
        if not ARROWS.match(
            text[m.end() : m.end() + 200]
        ):  # a function's strings are not its value
            out[m[1]].append((m.start(), [(m.end(), code.until(m.end()))]))
    for m in loop.finditer(text):
        names = [re.split(r"[=:]", name.strip())[0].strip() for name in m[1].split(",")]
        start, end = m.end(), code.until(m.end())
        for k, name in enumerate(names):
            if not name.isidentifier():
                continue
            out[name].append((m.start(), [(start, end)]))
            row = start
            while row < end and text[row] in " \t\n":
                row += 1
            if text[row : row + 1] == "[":  # a literal table: each row binds one item
                for item in code.inside(row)[1]:
                    cell = item[0]
                    while cell < item[1] and text[cell] in " \t\n":
                        cell += 1
                    cells = code.inside(cell)[1] if text[cell : cell + 1] == "[" else []
                    if k < len(cells):
                        out[name][-1][1].append(cells[k])
    return out


def home_imports(script: str, code: Code, sources: dict[str, Code]) -> frozenset[str]:
    """Names a script imports from a module next to it whose value is that module's own folder."""
    folder, found = posixpath.dirname(script), []
    for m in (PY_FROM if code.python else JS_FROM).finditer(code.text):
        module = posixpath.normpath(
            posixpath.join(folder, f"{m[1]}.py" if code.python else m[2])
        )
        other = sources.get(module)
        if other and posixpath.dirname(module) == folder:
            for name in re.split(r"[,\s()]+", m[2] if code.python else m[1]):
                bound = re.search(
                    rf"(?m)^(?:export\s+(?:const|let|var)\s+)?{re.escape(name)}\s*=\s*([^\n]*)",
                    other.text,
                )
                if bound and HOME.search(bound[1]) and not ANCESTOR.search(bound[1]):
                    found.append(name)
    return frozenset(found)


def anchored(
    code: Code,
    start: int,
    end: int,
    binds: dict,
    imported: frozenset = frozenset(),
    seen: frozenset = frozenset(),
) -> bool:
    """Whether a destination is built on the folder of the script itself (`import.meta.dirname`, `__file__`)."""
    text = code.text
    for m in IDENT.finditer(text, start, end):
        if m[0] in imported:
            return True
        before = [spans for at, spans in binds.get(m[0], ()) if at <= start]
        for a, b in before[-1] if before else ():
            if (HOME.search(text[a:b]) and not ANCESTOR.search(text[a:b])) or (
                m[0] not in seen
                and anchored(code, a, b, binds, imported, seen | {m[0]})
            ):
                return True
    return False


def write_sites(code: Code) -> tuple[list[tuple[int, int, int]], list[tuple[int, int]]]:
    """(line, start, end) of each destination a script writes, and the spans it reads instead."""
    text, dests, reads = code.text, [], []
    if code.python:
        for m in PY_OPEN.finditer(text):
            args = code.inside(m.end() - 1)[1]
            mode = text[slice(*args[1])].strip("\"'") if len(args) > 1 else ""
            if args and any(c in mode for c in "wax+"):
                dests.append((code.line(m.start()), *args[0]))
            elif args:
                reads.append(args[0])
        for m in PY_WRITE.finditer(text):
            dests.append((code.line(m.start()), *m.span(1)))
        for m in PY_READ.finditer(text):
            end = text.find("\n", m.end())
            reads.append(
                (text.rfind("\n", 0, m.start()) + 1, len(text) if end < 0 else end)
            )  # the whole line
        for m in PY_COPY.finditer(text):
            args = code.inside(m.end() - 1)[1]
            if len(args) > 1:
                reads.append(args[0])
                dests.append((code.line(m.start()), *args[1]))
    else:
        for m in JS_IMPORT.finditer(
            text
        ):  # a module or asset a script loads is an input
            if lit := code.literal(m.end() - 1):
                reads.append(lit[:2])
        for m in JS_WRITE.finditer(text):
            args = code.inside(m.end() - 1)[1]
            k = 1 if m[1].startswith(("copy", "cp", "rename")) else 0
            if len(args) > k:
                dests.append((code.line(m.start()), *args[k]))
            if m[1].startswith(("copy", "cp")) and args:
                reads.append(args[0])
        for m in JS_READ.finditer(text):
            args = code.inside(m.end() - 1)[1]
            if args:
                reads.append(args[0])
    return dests, reads


def generators(
    sources: dict[str, Code], tree: Tree, scope: set[str]
) -> dict[str, tuple[str, str, str]]:
    """file -> (script, "writes" or "names", evidence) for the files a script produces.

    "writes" follows the destination of a write call whose base is a literal folder or the folder
    of the script itself. "names" only saw a script that writes somewhere and names this
    machine-readable file next to itself, so it needs a look. A file the script reads is never claimed.
    """
    writes: dict[str, dict[str, str]] = defaultdict(dict)
    names: dict[str, dict[str, str]] = defaultdict(dict)
    for script, code in sources.items():
        folder = posixpath.dirname(script)
        dests, reads = write_sites(code)
        if not dests:
            continue
        binds, imported = bindings(code), home_imports(script, code, sources)
        read_values = {
            value for a, b in reads for _, value in literals(code, a, b, {})
        }  # named, not read back
        frags = [
            (line, a, b, value)
            for line, a, b in dests
            for _, value in literals(code, a, b, binds)
        ]
        dirs = []
        for value in {value for _, _, _, value in frags}:
            if (
                "/" in value
                and not EXT.search(value)
                and tree.has(posixpath.normpath(posixpath.join(folder, value)))
            ):
                dirs.append(posixpath.normpath(posixpath.join(folder, value)))
        for line, a, b, value in frags:
            if value in read_values or EXTERNAL.match(value) or not EXT.search(value):
                continue
            if value.startswith(".") and not value.startswith(("./", "../")):
                continue  # ".json" is a suffix, not a path
            literal = not IDENT.search(code.text, a, b)
            # Base: a folder the expression names, else a literal path, else the script's own folder.
            bases = dirs or (
                [folder, ""]
                if literal
                else [folder]
                if anchored(code, a, b, binds, imported)
                else []
            )
            for base in bases:
                path = posixpath.normpath(posixpath.join(base, value))
                if path in scope:
                    writes[path].setdefault(script, f"{script}:{line} writes {value}")
                    break
        for a, _, raw in code.lits:
            if (
                raw[0] == "`"
                or any(x <= a < y for _, x, y in dests)
                or any(x <= a < y for x, y in reads)
            ):
                continue
            value = re.sub(r"\\(.)", r"\1", raw[1:-1])
            if (
                value in read_values
                or not value.endswith(MACHINE)
                or EXTERNAL.match(value)
            ):
                continue
            for base in dirs + [folder] + ([""] if "/" in value else []):
                path = posixpath.normpath(posixpath.join(base, value))
                if path in scope:
                    names[path].setdefault(
                        script, f"{script}:{code.line(a)} names {value}"
                    )
                    break
    out = {
        path: (min(claim), "writes", claim[min(claim)])
        for path, claim in writes.items()
    }
    for (
        path,
        claim,
    ) in names.items():  # two scripts that only name a file leave it unattributed
        if path not in out and len(claim) == 1:
            out[path] = (min(claim), "names", claim[min(claim)])
    return out
