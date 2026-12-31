#!/usr/bin/env python3
"""Read-only inventory of the two orchestration doc trees, with a migration rehearsal.

`inventory(root)` compares every tracked file under docs/billing-cny and
docs/super-agent with a fixed Git baseline, then checks its internal links,
callers, generator and ledger pins. Each file gets one disposition:

KEEP      stays.                      MOVE      goes to the path given by `moves`.
MERGE     near-identical to another hand-written document; fold into `target`.
REWRITE   links or path mentions need repair.
GENERATE  written by a script: move the generator and regenerate.
ARCHIVE   declares itself superseded.
REMOVE    empty, already deleted, or mapped to None by the caller.

Missing references are never a reason to remove or archive anything. Scripts,
task briefs, ledgers and generated files move only when `moves` says so.

Rows always carry path, target, action, reason, digest (SHA256 of the content at
the baseline), broken, status, kind, protected and size. Other keys appear when
they have something to say; with `moves` every row also reports broken_after,
new_broken, new_stale and breaks.

Command line, writing only under .tmp:
    inventory.py [--root DIR] [--base REV] [--moves FILE] [--out DIR]
    inventory.py --before FILE --after FILE [--out DIR]
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import posixpath
import re
import subprocess
import sys
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import unquote

TREES = ("docs/billing-cny", "docs/super-agent")
PREFIXES = tuple(f"{tree}/" for tree in TREES)
CODE = (".mjs", ".cjs", ".js", ".ts", ".tsx", ".mts", ".jsx", ".py")
SCRIPTS = CODE + (".sh", ".sql", ".prisma")
TABLES = (".csv", ".tsv")
DATA = (".json", ".jsonl", ".xlsx", ".txt")
DOCS = (".md", ".mdx", ".html", ".htm")
MACHINE = TABLES + (".json", ".jsonl", ".xlsx", ".html")
BINARY = (".png", ".jpg", ".jpeg", ".gif", ".pdf", ".zip", ".xlsx", ".woff2", ".ttf", ".ico")
RECORDS = {"evidence", "results", "receipts"}
KIND = {
    "script": "orchestration script, treated as live",
    "brief": "task brief",
    "ledger": "ledger or status table",
    "data": "data file",
    "generated": "generated file",
    "asset": "binary or non-text asset",
    "doc": "hand-written document",
}
NOTE = {
    "modified": "modified since the baseline",
    "added": "added since the baseline",
    "untracked": "not tracked by Git yet",
    "renamed": "renamed in the working tree",
}
STATUS = {"M": "modified", "T": "modified", "R": "renamed"}
BRIEF = re.compile(r"^(?:TASK|T)-\d+.*\.md$|^brief\.md$", re.I)
TASK_FOLDER = re.compile(r"\d*-?tasks?$", re.I)
STATE_NAMES = {"status", "state", "result", "accepted", "verified", "sha256", "状态", "结果", "实耗", "签收"}
STATE_KEY = re.compile(r"""(?i)"(status|state|result|accepted|verified|sha256|状态|结果|实耗|签收)"\s*:""")
SUPERSEDED = re.compile(r"(?i)\bsuperseded\b|\bdeprecated\b|\bobsolete\b|不再维护|不再更新|已废弃|已过时|已归档|已被取代")
EXTERNAL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:|^//")
EXT = re.compile(r"\.[A-Za-z0-9]{1,8}$")
HEX64 = re.compile(r"[0-9a-f]{64}")
SAME = 0.9  # line overlap that makes two documents near-identical


# ----------------------------------------------------------------- Git and names


def git(root: Path, *args: str, stdin: bytes | None = None, ok: tuple[int, ...] = (0,)) -> bytes:
    """Output of a read-only Git command. GIT_OPTIONAL_LOCKS=0 keeps it from touching the index."""
    proc = subprocess.run(
        ["git", "-C", str(root), *args],
        input=stdin,
        capture_output=True,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
    )
    if proc.returncode not in ok:
        raise ValueError(f"git {' '.join(args[:3])} failed: {proc.stderr.decode(errors='replace').strip()}")
    return proc.stdout


def zlist(data: bytes) -> list[str]:
    return [item for item in data.decode("utf-8", "surrogateescape").split("\0") if item]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def resolve_base(root: Path, base: str) -> str:
    """Full commit id of `base`, so a report stays reproducible after HEAD moves."""
    commit = git(root, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}", ok=(0, 1)).decode().strip()
    if not commit:
        raise ValueError(f"base {base!r} is not a commit")
    return commit


def parents(path: str) -> Iterable[str]:
    """Proper ancestors of a repository path, nearest first."""
    while "/" in path:
        path = path.rpartition("/")[0]
        yield path


class Tree:
    """The files that exist, by exact name, and their parent folders."""

    def __init__(self, files: Iterable[str]):
        self.files = set(files)
        self.dirs = {folder for path in self.files for folder in parents(path)}

    def has(self, path: str) -> bool:
        return path in self.files or path in self.dirs

    def moved(self, plan: dict[str, str | None]) -> Tree:
        """The same tree once `plan` has moved or removed its files."""
        return Tree((self.files - plan.keys()) | {new for new in plan.values() if new})


def existing(root: Path) -> set[str]:
    """Tracked and untracked (not ignored) files that are on disk, compared by exact name."""
    cache: dict[str, set[str]] = {}
    found = set()
    for path in zlist(git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")):
        folder, _, name = path.rpartition("/")
        if folder not in cache:
            try:
                cache[folder] = set(os.listdir(root / folder))
            except OSError:
                cache[folder] = set()
        if name in cache[folder]:
            found.add(path)
    return found


def baseline(root: Path, commit: str) -> dict[str, str]:
    """Blob id of every file under the two trees at `commit`."""
    out = {}
    for entry in zlist(git(root, "ls-tree", "-r", "-z", commit, "--", *TREES)):
        meta, path = entry.split("\t", 1)
        mode, kind, oid = meta.split()
        if kind == "blob":
            out[path] = oid
    return out


def digests(root: Path, oids: Iterable[str]) -> dict[str, str]:
    """SHA256 of each blob, read in one `git cat-file --batch`."""
    proc = subprocess.run(
        ["git", "-C", str(root), "cat-file", "--batch"],
        input="".join(f"{oid}\n" for oid in sorted(set(oids))).encode(),
        capture_output=True,
        check=True,
    )
    out, data, at = {}, proc.stdout, 0
    while at < len(data):
        end = data.index(b"\n", at)
        oid, _, size = data[at:end].split()
        out[oid.decode()] = sha256(data[end + 1 : end + 1 + int(size)])
        at = end + 1 + int(size) + 1
    return out


def changes(root: Path, commit: str) -> dict[str, tuple[str, str | None]]:
    """Working-tree changes against `commit`: path -> (letter, former path when renamed)."""
    items = zlist(git(root, "diff", "--name-status", "-z", commit, "--", *TREES))
    out = {}
    n = 0
    while n < len(items):
        if items[n][0] in "RC":
            out[items[n + 2]] = (items[n][0], items[n + 1])
            n += 3
        else:
            out[items[n + 1]] = (items[n][0], None)
            n += 2
    return out


def expand_moves(present: set[str], moves: dict[str, str | None] | None) -> dict[str, str | None]:
    """File-to-file mapping behind `moves`: a folder key or value stands for every file under it."""
    if moves is None:
        return {}
    if not isinstance(moves, dict):
        raise ValueError("moves must map old paths to new paths or None")
    plan: dict[str, str | None] = {}
    for old, new in moves.items():
        root = old.rstrip("/") if isinstance(old, str) else ""
        hits = sorted(path for path in present if path == root or path.startswith(f"{root}/"))
        if not hits:
            raise ValueError(f"moves: {old!r} is not a file or folder in the two trees")
        for path in hits:
            if new is None:
                plan[path] = None
                continue
            tail = path[len(root) + 1 :] if path != root else ""
            if not isinstance(new, str) or not new or new.startswith("/") or ".." in new.split("/"):
                raise ValueError(f"moves: {new!r} is not a repository path")
            plan[path] = posixpath.normpath(f"{new.rstrip('/')}/{tail}" if tail else new)
    taken: dict[str, str] = {}
    for path, new in sorted(plan.items()):
        if new is not None and new != path:
            if new in taken:
                raise ValueError(f"moves: {taken[new]!r} and {path!r} both land on {new!r}")
            taken[new] = path
    return {path: new for path, new in plan.items() if new != path}


# ------------------------------------------------------------------------ text


def text_of(data: bytes) -> str | None:
    """UTF-8 text, or None for binary content."""
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


FENCE = re.compile(r" {0,3}(`{3,}|~{3,})")
INLINE = re.compile(r"(`+)([^\n]+?)\1")
DEST = re.compile(
    r"""\]\(\s*(?:<([^>\n]*)>|((?:\\.|[^()\s]|\([^()\n]*\))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)"""
)
HTML = re.compile(r"""<(?:a|img)\b[^>]*?\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""", re.I)
DEFINITION = re.compile(r"^ {0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]+>|\S+)", re.M)
EXPLICIT = re.compile(r"(?<!\\)\[((?:[^\[\]\\]|\\.)+)\]\[([^\]\n]*)\]")
SHORTCUT = re.compile(r"(?<!\\)\[([^\]\n]+)\](?![\(\[\]:])")


def strip_code(text: str) -> str:
    """Blank fenced blocks and inline code, keeping every character in place."""
    lines = text.split("\n")
    fence = None
    for n, line in enumerate(lines):
        mark = FENCE.match(line)
        if fence is None and mark:
            fence = (mark[1][0], len(mark[1]))
            lines[n] = " " * len(line)
        elif fence is not None:
            if mark and mark[1][0] == fence[0] and len(mark[1]) >= fence[1] and not line[mark.end() :].strip():
                fence = None
            lines[n] = " " * len(line)
    return INLINE.sub(lambda m: " " * len(m[0]), "\n".join(lines))


def _opening(text: str, close: int) -> bool:
    """Whether an unescaped "[" opens link text that ends at the "]" just before `close`."""
    depth = 0
    for at in range(close - 1, max(-1, close - 2001), -1):
        c = text[at]
        if c == "]":
            depth += 1
        elif c == "[":
            if not depth:
                return at == 0 or text[at - 1] != "\\"
            depth -= 1
    return False


def links(text: str) -> list[tuple[int, str]]:
    """(line, destination) of every Markdown, reference-style and HTML link outside code."""
    text = strip_code(text)
    starts = [0] + [m.end() for m in re.finditer("\n", text)]
    line = lambda at: bisect_right(starts, at)
    found = set()
    for m in DEST.finditer(text):
        if _opening(text, m.start()):
            found.add((line(m.start()), m[1] if m[1] is not None else m[2]))
    for m in HTML.finditer(text):
        found.add((line(m.start()), next(g for g in m.groups() if g is not None)))
    labels = {}
    for m in DEFINITION.finditer(text):
        labels[" ".join(m[1].split()).casefold()] = m[2]
        found.add((line(m.start()), m[2]))
    for pattern, name in ((EXPLICIT, lambda m: m[2] or m[1]), (SHORTCUT, lambda m: m[1])):
        for m in pattern.finditer(text) if labels else ():
            key = " ".join(name(m).split()).casefold()
            if key in labels:
                found.add((line(m.start()), labels[key]))
    return sorted(found)


def path_of(dest: str) -> str | None:
    """File part of a link destination; None for external and in-page links."""
    dest = re.sub(r"\\([!-/:-@\[-`{-~])", r"\1", dest.strip())
    path = unquote(dest.partition("#")[0].partition("?")[0])
    return path if path and not EXTERNAL.match(path) else None


def under(base: str, path: str) -> str | None:
    """Repository path of `path` written in the file `base`; None when it leaves the repository."""
    norm = posixpath.normpath(path[1:] if path.startswith("/") else posixpath.join(posixpath.dirname(base), path))
    return None if norm.startswith("..") else norm


# ------------------------------------------------------------------- references

TOKEN = re.compile(
    r"(?<![\w@/.-])[\w@+.%~/-]*\."
    r"(?:md|mdx|html?|mjs|cjs|js|jsx|ts|tsx|mts|py|sh|sql|prisma|csv|tsv|json|jsonl|xlsx|png|svg|txt)(?![\w/])",
    re.I,
)
PY_IMPORT = re.compile(r"^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import|import[ \t]+(\.*[\w.]*))", re.M)
MENTION = (
    r"docs/(billing-cny|super-agent)/[A-Za-z0-9._/@+%~-]+",
    r"(\.\./)+(billing-cny|super-agent)/[A-Za-z0-9._/@+%~-]+",
)


def bases_for(referrer: str, path: str) -> list[str]:
    """Files whose folder is a possible base for the relative `path` written in `referrer`."""
    if path.startswith("/"):
        return [""]
    if path.startswith("./") or path.startswith("../"):
        return [referrer]
    for tree in TREES:
        if referrer.startswith(f"{tree}/"):
            return [referrer, f"{tree}/."]
    return [referrer]


def locate(referrer: str, path: str, tree: Tree) -> str | None:
    """First existing repository path that `path` written in `referrer` can mean."""
    for base in bases_for(referrer, path):
        norm = under(base, unquote(path))
        if norm and tree.has(norm):
            return norm
    return None


def link_refs(referrer: str, text: str, tree: Tree, inside: bool) -> list[tuple]:
    """References of kind "link": those that resolve, and the broken ones worth reporting."""
    out = []
    for line, dest in links(text):
        path = path_of(dest)
        if path is None:
            continue
        norm = under(referrer, path)
        if norm and tree.has(norm):
            out.append(("link", line, dest, norm))
        elif inside or norm is None or norm.startswith(PREFIXES):
            out.append(("link", line, dest, None))
    return out


def token_refs(referrer: str, text: str, tree: Tree, scope: set[str]) -> list[tuple]:
    """References of kind "path": path mentions in prose, tables and code."""
    out = []
    starts = [0] + [m.end() for m in re.finditer("\n", text)]
    for m in TOKEN.finditer(text):
        hit = locate(referrer, m[0], tree)
        if hit in scope:
            out.append(("path", bisect_right(starts, m.start()), m[0], hit))
        elif not referrer.endswith(DOCS) and "/" in m[0] and any(
            (norm := under(base, m[0])) and norm.startswith(PREFIXES) for base in bases_for(referrer, m[0])
        ):
            out.append(("path", bisect_right(starts, m.start()), m[0], None))  # a file of the trees that is not there
    return out


def import_refs(referrer: str, text: str, scope: set[str]) -> list[tuple]:
    """References of kind "import": the local Python modules a script imports."""
    out = []
    starts = [0] + [m.end() for m in re.finditer("\n", text)]
    folder = posixpath.dirname(referrer)
    for m in PY_IMPORT.finditer(text):
        module = m[1] or m[2]
        dots = len(module) - len(module.lstrip("."))
        parts = module[dots:].split(".") if module[dots:] else []
        here = posixpath.normpath(posixpath.join(folder, *([".."] * (dots - 1)))) if dots else folder
        if here.startswith(".."):
            continue
        stems = [posixpath.join(here, *parts[:-1], f"{parts[-1]}.py")] if parts else []
        stems.append(posixpath.join(here, *parts, "__init__.py"))
        for stem in stems:
            if stem in scope:
                raw = posixpath.relpath(stem, folder)
                out.append(("import", bisect_right(starts, m.start()), f"./{raw}", stem))
                break
    return out


def outside_mentions(root: Path) -> list[tuple[str, int, str]]:
    """(file, line, path) of repository-path mentions in files outside the two trees."""
    excludes = [f":(exclude){tree}" for tree in TREES]
    names = zlist(
        git(root, "grep", "--untracked", "-l", "-I", "-F", "-z", "-e", "billing-cny/", "-e", "super-agent/", "--", ".", *excludes, ok=(0, 1))
    )
    pattern = re.compile("|".join(MENTION))
    out = []
    for name in names:
        path = root / name
        if path.is_symlink() or not path.is_file():
            continue
        with path.open(encoding="utf-8", errors="replace") as handle:
            out += [
                (name, n, unquote(m[0]).rstrip(".,;:")) for n, line in enumerate(handle, 1) for m in pattern.finditer(line)
            ]
    return out


def lands(referrer: str, kind: str, raw: str, tree: Tree) -> str | None:
    """Where a reference written in `referrer` points within `tree`; None when it no longer resolves."""
    if kind == "link":
        path = path_of(raw)
        norm = under(referrer, path) if path else None
        return norm if norm and tree.has(norm) else None
    return locate(referrer, raw, tree)


# -------------------------------------------------------------------- generators

LEX = {
    True: re.compile(
        r"(?P<skip>\#[^\n]*)|(?P<lit>\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?'''|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*')"
    ),
    False: re.compile(
        r"(?P<skip>//[^\n]*|/\*[\s\S]*?\*/|(?<=[(=,:[!&|?{};])[ \t]*/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[a-z]*)"
        r"|(?P<lit>\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)"
    ),
}
PAIR = {"(": ")", "[": "]", "{": "}"}
CONTINUE = (".", "(", "[", "+", "-", "?", ":", "&", "|", "`", "=", ",")
IDENT = re.compile(r"[A-Za-z_$][\w$]*")
JS_WRITE = re.compile(
    r"(?<![\w$.])(writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream|copyFileSync|cpSync|renameSync)\s*\("
)
JS_READ = re.compile(
    r"(?<![\w$.])(readFileSync|readFile|existsSync|statSync|lstatSync|accessSync|readdirSync|createReadStream|openSync)\s*\("
)
PY_OPEN = re.compile(r"(?<![\w.])open\s*\(")
PY_HANDLE = re.compile(r"((?:[\w$]+(?:\([^()\n]*\))?\.)*[\w$]+(?:\([^()\n]*\))?)\.(write_text|write_bytes)\s*\(")
PY_COPY = re.compile(r"\b(?:shutil\.(?:copy|copy2|copyfile|move)|os\.(?:replace|rename))\s*\(")


class Code:
    """Script text with its string literals located, so the scans below can skip over them."""

    def __init__(self, text: str, python: bool):
        self.text = text
        self.python = python
        self.lits = [m.span("lit") + (m["lit"],) for m in LEX[python].finditer(text) if m["lit"] is not None]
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
        text = self.text
        stack, spans, start, n = [], [], at + 1, at + 1
        while n < len(text):
            lit = self.literal(n)
            if lit:
                n = lit[1]
                continue
            c = text[n]
            if c in PAIR:
                stack.append(c)
            elif c in ")]}":
                if not stack:
                    break
                stack.pop()
                if not stack:
                    spans.append((start, n))
                    return n + 1, spans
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
                continue
            c = text[n]
            if c in PAIR:
                stack.append(c)
            elif c in ")]}":
                if not stack:
                    break
                stack.pop()
            elif not stack and c == ";":
                break
            elif not stack and c == "\n":
                k = n + 1
                while k < len(text) and text[k] in " \t":
                    k += 1
                if self.python:
                    if text[n - 1] == "\\":
                        n += 1
                        continue
                elif text[k : k + 1] in CONTINUE:
                    n = k
                    continue
                break
            n += 1
        return n


def literals(code: Code, start: int, end: int, binds: dict, seen: set[str] | None = None) -> list[tuple[int, str, str]]:
    """(line, kind, value) of the literals in code[start:end], following each bound name once."""
    seen = set() if seen is None else seen
    text = code.text
    n = bisect_left(code.starts, start)
    out = []
    while n < len(code.starts) and code.starts[n] < end:
        a, _, raw = code.lits[n]
        value = raw[1:-1]
        out.append((code.line(a), "tpl" if raw[0] == "`" else "str", value if raw[0] == "`" else re.sub(r"\\(.)", r"\1", value)))
        n += 1
    for m in IDENT.finditer(text, start, end):
        name = m[0]
        if name in binds and name not in seen:
            seen.add(name)
            for a, b in binds[name]:
                out += literals(code, a, b, binds, seen)
    return out


def bindings(code: Code) -> dict[str, list[tuple[int, int]]]:
    """What each name is bound to: `name = expression`, or a loop item with the literal cells it may take."""
    text = code.text
    out: dict[str, list[tuple[int, int]]] = defaultdict(list)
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
        out[m[1]].append((m.end(), code.until(m.end())))
    for m in loop.finditer(text):
        names = [re.split(r"[=:]", name.strip())[0].strip() for name in m[1].split(",")]
        start, end = m.end(), code.until(m.end())
        for k, name in enumerate(names):
            if not name.isidentifier():
                continue
            out[name].append((start, end))
            row = start
            while row < end and text[row] in " \t\n":
                row += 1
            if text[row : row + 1] == "[":  # a literal table: each row binds one item
                for item in code.inside(row)[1]:
                    cell = item[0]
                    while cell < item[1] and text[cell] in " \t\n":
                        cell += 1
                    if text[cell : cell + 1] == "[":
                        cells = code.inside(cell)[1]
                        if k < len(cells):
                            out[name].append(cells[k])
    return out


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
        for m in PY_HANDLE.finditer(text):
            dests.append((code.line(m.start()), *m.span(1)))
        for m in PY_COPY.finditer(text):
            args = code.inside(m.end() - 1)[1]
            if len(args) > 1:
                reads.append(args[0])
                dests.append((code.line(m.start()), *args[1]))
    else:
        for m in JS_WRITE.finditer(text):
            args = code.inside(m.end() - 1)[1]
            k = 1 if m[1].startswith(("copy", "cp", "rename")) else 0
            if len(args) > k:
                dests.append((code.line(m.start()), *args[k]))
        for m in JS_READ.finditer(text):
            args = code.inside(m.end() - 1)[1]
            if args:
                reads.append(args[0])
    return dests, reads


def generators(sources: dict[str, Code], tree: Tree, scope: set[str]) -> dict[str, tuple[str, str, str]]:
    """file -> (script, "writes" or "names", evidence) for the files a script produces.

    "writes" follows the destination of a write call. "names" only saw a script that writes
    somewhere and names this machine-readable file next to itself, so it needs a look.
    """
    by_folder: dict[str, list[str]] = defaultdict(list)
    for path in scope:
        by_folder[posixpath.dirname(path)].append(path)
    writes: dict[str, dict[str, str]] = defaultdict(dict)
    names: dict[str, dict[str, str]] = defaultdict(dict)
    for script, code in sources.items():
        folder = posixpath.dirname(script)
        dests, reads = write_sites(code)
        if not dests:
            continue
        binds = bindings(code)
        frags = []
        for _, a, b in dests:
            frags += literals(code, a, b, binds)
        dirs = []
        for _, _, value in frags:
            if "/" in value and not EXT.search(value) and tree.has(posixpath.normpath(posixpath.join(folder, value))):
                dirs.append(posixpath.normpath(posixpath.join(folder, value)))
        for line, kind, value in frags:
            if EXTERNAL.match(value):
                continue
            if kind == "tpl" and "${" in value:  # `TASK-${n}.md` names every matching file of a folder
                pattern = re.compile("[^/]+".join(re.escape(part) for part in re.split(r"\$\{.*?\}", value)))
                for base in dirs + [folder]:
                    for path in by_folder.get(base, ()):
                        if pattern.fullmatch(posixpath.basename(path)):
                            writes[path].setdefault(script, f"{script}:{line} writes {value}")
            elif EXT.search(value):
                for base in dirs + [folder, ""]:
                    path = posixpath.normpath(posixpath.join(base, value))
                    if path in scope:
                        writes[path].setdefault(script, f"{script}:{line} writes {value}")
                        break
        for a, _, raw in code.lits:
            if raw[0] == "`" or any(x <= a < y for x, y, _ in dests) or any(x <= a < y for x, y in reads):
                continue
            value = re.sub(r"\\(.)", r"\1", raw[1:-1])
            if not value.endswith(MACHINE) or EXTERNAL.match(value):
                continue
            for base in dirs + [folder] + ([""] if "/" in value else []):
                path = posixpath.normpath(posixpath.join(base, value))
                if path in scope:
                    names[path].setdefault(script, f"{script}:{code.line(a)} names {value}")
                    break
    out = {path: (min(claim), "writes", claim[min(claim)]) for path, claim in writes.items()}
    for path, claim in names.items():  # two scripts that only name a file leave it unattributed
        if path not in out and len(claim) == 1:
            out[path] = (min(claim), "names", claim[min(claim)])
    return out


# --------------------------------------------------------------- pins and kinds


def pins(path: str, text: str, tree: Tree, scope: set[str]) -> list[tuple[str, list[str]]]:
    """(file, digests of the row) for each table row that names one file of `scope` and carries a SHA256."""
    out = []
    try:
        rows = csv.reader(io.StringIO(text.lstrip("\ufeff")), delimiter="\t" if path.endswith(".tsv") else ",")
        for row in rows:
            named = {locate(path, m[0], tree) for m in TOKEN.finditer(" ".join(row))} & scope
            hashes = [cell.strip().lower() for cell in row if HEX64.fullmatch(cell.strip())]
            if len(named) == 1 and hashes:
                out.append((next(iter(named)), hashes))
    except csv.Error:
        pass
    return out


def has_state(path: str, text: str) -> bool:
    """Whether a table or JSON file records a status, a result or a content hash."""
    if not path.endswith(TABLES):
        return bool(STATE_KEY.search(text[:4000]))
    try:
        header = next(csv.reader(io.StringIO(text.lstrip("\ufeff")[:4000]), delimiter="\t" if path.endswith(".tsv") else ","))
    except (csv.Error, StopIteration):
        return False
    return any(cell.strip().strip('"').casefold() in STATE_NAMES for cell in header)


def kind_of(path: str, text: str | None, generated: bool, deleted: bool = False) -> tuple[str, bool]:
    """(kind, protected). On its own judgement the tool never removes, merges or archives a protected file."""
    name = posixpath.basename(path)
    folders = path.split("/")[:-1]
    if path.endswith(SCRIPTS) or name.startswith("Dockerfile"):
        return "script", True
    if BRIEF.match(name) or any(TASK_FOLDER.fullmatch(folder) for folder in folders):
        return "brief", True
    if generated:
        return "generated", True
    if path.endswith(TABLES + DATA) or RECORDS.intersection(folders):
        return ("ledger" if text and has_state(path, text) else "data"), True
    if text is None:
        return ("doc", False) if deleted and not path.endswith(BINARY) else ("asset", True)
    return "doc", False


def near_duplicates(texts: dict[str, str], threshold: float = SAME) -> list[tuple[str, str, float]]:
    """Pairs of documents whose lines overlap enough to be near-identical, most alike first."""
    lines = {path: {line.strip() for line in text.split("\n") if len(line.strip()) >= 16} for path, text in texts.items()}
    index: dict[str, list[str]] = defaultdict(list)
    for path, own in lines.items():
        for line in own:
            index[line].append(path)
    common = {line for line, paths in index.items() if len(paths) > 40}
    out = []
    for a, own in sorted(lines.items()):
        if own:
            for b in Counter(other for line in own - common for other in index[line] if other > a):
                score = len(own & lines[b]) / len(own | lines[b])
                if score >= threshold:
                    out.append((a, b, round(score, 3)))
    return sorted(out, key=lambda pair: -pair[2])


def _referenced(total: int, links: int, scripts: int, outside: int) -> str:
    if not total:
        return "nothing refers to it, which is not a reason to remove it"
    parts = [f"{n} {how}" for n, how in ((links, "by document links"), (scripts, "from scripts"), (outside, "from outside the trees")) if n]
    return f"{total} files refer to it ({', '.join(parts)})"


# ----------------------------------------------------------------------- survey


def _references(scope: set[str], texts: dict[str, str | None], now: set[str], top: Path, tree: Tree) -> dict:
    """Per file of `scope`: who refers to it, split by how, and every reference by every file."""
    refs: dict[str, list[tuple]] = defaultdict(list)
    for referrer in sorted(now):
        if referrer.endswith(DOCS):
            inside = referrer in scope
            try:
                text = texts[referrer] if inside else text_of((top / referrer).read_bytes())
            except OSError:
                continue
            if text:
                refs[referrer] += link_refs(referrer, text, tree, inside)
    for referrer in sorted(scope):
        text = texts[referrer]
        if text is None or len(text) > 4_000_000:
            continue
        refs[referrer] += token_refs(referrer, text, tree, scope)
        if referrer.endswith(".py"):
            refs[referrer] += import_refs(referrer, text, scope)
    for referrer, line, path in outside_mentions(top):
        if referrer not in scope and (hit := locate(referrer, path, tree)) in scope:
            refs[referrer].append(("path", line, path, hit))
    callers: dict[str, set[str]] = defaultdict(set)
    by_links: dict[str, set[str]] = defaultdict(set)
    by_scripts: dict[str, set[str]] = defaultdict(set)
    from_outside: dict[str, set[str]] = defaultdict(set)
    for referrer, items in refs.items():
        for kind, _, _, target in items:
            if target and target != referrer:
                callers[target].add(referrer)
                if kind == "link":
                    by_links[target].add(referrer)
                if referrer.endswith(SCRIPTS):
                    by_scripts[target].add(referrer)
                if not referrer.startswith(PREFIXES):
                    from_outside[target].add(referrer)
    return {"refs": refs, "callers": callers, "links": by_links, "scripts": by_scripts, "outside": from_outside}


def _rehearse(refs: dict, plan: dict, after: Tree) -> dict:
    """Point every reference again with the mapped files in their new places."""
    still: dict[str, set[str]] = defaultdict(set)  # referrer -> links broken before and after
    lost: dict[str, set[str]] = defaultdict(set)  # file -> referrers that no longer reach it
    broke: dict[str, set[str]] = defaultdict(set)  # referrer -> links that break
    stale: dict[str, set[str]] = defaultdict(set)  # referrer -> path mentions that stop resolving
    events: list[dict] = []
    repaired = 0
    for referrer in sorted(refs):
        moved = plan.get(referrer, referrer)
        for kind, line, raw, target in refs[referrer]:
            lands_now = lands(moved, kind, raw, after)
            if target and lands_now != plan.get(target, target):
                lost[target].add(referrer)
                (broke if kind == "link" else stale)[referrer].add(f"{line}:{raw}")
                fix = None
                new = plan.get(target, target)
                if new and after.has(new):
                    rel = posixpath.relpath(new, posixpath.dirname(moved))
                    fix = rel if rel.startswith(".") else f"./{rel}"
                    if "#" in raw:
                        fix += "#" + raw.split("#", 1)[1]
                events.append({"from": referrer, "moved_to": moved, "line": line, "link": raw, "target": target, "fix": fix})
            elif not target and kind == "link":
                if lands_now:
                    repaired += 1
                else:
                    still[referrer].add(f"{line}:{raw}")
    return {"still": still, "lost": lost, "broke": broke, "stale": stale, "events": events, "repaired": repaired}


def _survey(root: Path, base: str, moves: dict[str, str | None] | None) -> dict:
    """Everything the rows and the report are built from. Reads the repository, writes nothing."""
    top = Path(git(root, "rev-parse", "--show-toplevel").decode().strip())
    commit = resolve_base(top, base)
    old = baseline(top, commit)
    old_digest = digests(top, old.values())
    now = existing(top)
    plan = expand_moves({path for path in now if path.startswith(PREFIXES)}, moves)
    data: dict[str, bytes] = {}
    for path in sorted(now):
        if path.startswith(PREFIXES):
            try:
                data[path] = (top / path).read_bytes()
            except OSError:
                pass
    scope = set(data)
    texts = {path: text_of(blob) for path, blob in data.items()}
    tree = Tree(now)
    graph = _references(scope, texts, now, top, tree)
    made = generators(
        {path: Code(texts[path], path.endswith(".py")) for path in sorted(scope) if path.endswith(CODE) and texts.get(path)},
        tree,
        scope,
    )
    kinds = {path: kind_of(path, texts[path], path in made) for path in scope}
    pinned: dict[str, list[tuple[str, bool]]] = defaultdict(list)
    for path in sorted(scope):
        if path.endswith(TABLES) and texts.get(path):
            for target, hashes in pins(path, texts[path], tree, scope):
                pinned[target].append((path, sha256(data[target]) in hashes))
    callers, by_scripts = graph["callers"], graph["scripts"]
    merge: dict[str, tuple[str, float]] = {}
    for a, b, score in near_duplicates({path: texts[path] for path in sorted(scope) if kinds[path][0] == "doc"}):
        if a not in merge and b not in merge:  # the document more files refer to is the one to keep
            keep, drop = (a, b) if len(callers[a]) >= len(callers[b]) else (b, a)
            merge[drop] = (keep, score)
    briefs: dict[str, list[str]] = defaultdict(list)
    for path in sorted(scope):
        if kinds[path][0] == "brief" and BRIEF.match(posixpath.basename(path)):
            briefs[posixpath.basename(path).upper()].append(path)
    show = _rehearse(graph["refs"], plan, tree.moved(plan)) if plan else None

    changed = changes(top, commit)
    untracked = set(zlist(git(top, "ls-files", "-z", "--others", "--exclude-standard", "--", *TREES)))
    rows = []
    for path in sorted(scope | set(old)):
        was, former = old.get(path), None
        if not was:
            status = "untracked" if path in untracked else "added"
        elif path not in scope:
            status = "deleted"
        else:
            letter, former = changed.get(path, ("", None))
            status = "untracked" if path in untracked else STATUS.get(letter, "unchanged")
        inside = path in scope
        kind, protected = kinds[path] if inside else kind_of(path, None, False, True)
        digest = old_digest.get(old.get(former)) if status == "renamed" else old_digest.get(was)
        current = sha256(data[path]) if inside else None
        refs = graph["refs"].get(path, ())
        broken = sorted({f"{line}:{raw}" for k, line, raw, target in refs if k == "link" and not target})
        after = {key: show[key].get(path, set()) for key in ("broke", "stale", "lost")} if show else defaultdict(set)
        text = texts.get(path, "")
        action, target, why = "KEEP", path, KIND[kind]
        if status == "deleted":
            action, target, why = "REMOVE", None, "deleted in the working tree, nothing committed yet"
        elif path in plan:
            target = plan[path]
            action = "REMOVE" if target is None else "MOVE"
            why = "removal requested by the mapping" if target is None else "move requested by the mapping"
        elif kind == "generated":
            action, why = "GENERATE", f"generated file, written by {made[path][0]}"
        elif kind == "doc" and path in merge:
            action, target, why = "MERGE", merge[path][0], f"near-identical to {merge[path][0]} ({merge[path][1]})"
        elif kind == "doc" and not by_scripts.get(path) and SUPERSEDED.search(text[:600]):
            action, target, why = "ARCHIVE", None, "declares itself superseded"
        elif kind == "doc" and (broken or after["broke"] or after["stale"]):
            action = "REWRITE"
            why = f"{len(broken)} broken link(s) now, {len(after['broke']) + len(after['stale'])} more stop resolving after the mapped moves"
        elif kind == "doc" and not text.strip():
            action, target, why = "REMOVE", None, "empty document"
        conflict = action == "MOVE" and target in scope and target not in plan
        tail = [
            _referenced(
                len(callers.get(path, ())),
                len(graph["links"].get(path, ())),
                len(by_scripts.get(path, ())),
                len(graph["outside"].get(path, ())),
            ),
            NOTE.get(status, ""),
        ]
        if status == "deleted" and protected:
            tail.append("protected: confirm that the deletion is intended")
        if conflict:
            tail.append(f"target already exists with {'identical' if current == sha256(data[target]) else 'different'} content")
        row = {
            "path": path,
            "target": target,
            "action": action,
            "reason": "; ".join(part for part in (why, *tail) if part),
            "digest": digest,
            "broken": broken,
            "status": status,
            "kind": kind,
            "protected": protected,
            "size": len(data[path]) if inside else None,
        }
        if inside and current != digest:
            row["digest_current"] = current
        if status == "renamed":
            row["orig"] = former
        if path in made:
            row["generator"], row["generator_evidence"] = made[path][0], f"{made[path][1]} {made[path][2]}"
        if callers.get(path):
            row["referrers"] = {
                "total": len(callers[path]),
                "links": len(graph["links"][path]),
                "scripts": len(by_scripts[path]),
                "outside": len(graph["outside"][path]),
            }
        if by_scripts.get(path):
            row["referrers_scripts"] = sorted(by_scripts[path])
        if graph["outside"].get(path):
            row["referrers_outside"] = sorted(graph["outside"][path])
        if pinned.get(path):
            row["pinned_by"] = sorted({ledger for ledger, _ in pinned[path]})
            row["pin_ok"] = all(ok for _, ok in pinned[path])
        others = [other for other in briefs.get(posixpath.basename(path).upper(), ()) if other.split("/")[:2] != path.split("/")[:2]]
        if others:
            row["same_id"] = others
        if conflict:
            row["conflict"] = True
        if action == "MOVE" and not target.startswith(PREFIXES):
            row["leaves_scope"] = True
        if show:
            row["broken_after"] = sorted(show["still"].get(path, set()) | after["broke"])
            for key, name in (("broke", "new_broken"), ("stale", "new_stale"), ("lost", "breaks")):
                if after[key]:
                    row[name] = sorted(after[key])
        rows.append(row)
    return {
        "top": str(top),
        "base": base,
        "commit": commit,
        "moves": moves,
        "plan": plan,
        "rows": rows,
        "events": show["events"] if show else [],
        "repaired": show["repaired"] if show else 0,
    }


def inventory(root: Path, base: str = "HEAD", moves: dict[str, str | None] | None = None) -> list[dict]:
    """One disposition row per file of the two trees, checked against `base` and rehearsed through `moves`.

    `moves` maps an old repository path (a file, or a folder for every file under it) to its new
    path, or to None to rehearse a removal. A path outside the two trees cannot be a key.
    """
    return _survey(Path(root), base, moves)["rows"]


# ------------------------------------------------------------- compare and report


def diff(before: list[dict], after: list[dict]) -> dict:
    """What changed between two inventories of the same baseline.

    Rows are paired by path or by the former path of a rename. `new_broken` and `repaired` list the
    links per file; `unpredicted` broke although the rehearsal saved in `before` did not expect it,
    `expected_but_fine` is the other way round.
    """
    by_path = {row["path"]: row for row in after}
    by_orig = {row["orig"]: row for row in after if "orig" in row}
    gone, broke, repaired, matched, still = [], [], [], set(), 0
    links = lambda row: {entry.split(":", 1)[1] for entry in row["broken"]}
    for old in before:
        new = by_path.get(old["path"]) or by_orig.get(old["path"])
        if new is None:
            gone.append(old["path"])
            continue
        matched.add(new["path"])
        was, now = links(old), links(new)
        still += len(was & now)
        broke += [{"path": new["path"], "link": link} for link in sorted(now - was)]
        repaired += [{"path": new["path"], "link": link} for link in sorted(was - now)]
    predicted = {(row["target"], entry.split(":", 1)[1]) for row in before for entry in row.get("new_broken", ())}
    actual = {(item["path"], item["link"]) for item in broke}
    return {
        "files": {"before": len(before), "after": len(after), "matched": len(matched), "gone": gone, "arrived": sorted(set(by_path) - matched)},
        "new_broken": broke,
        "repaired": repaired,
        "still_broken": still,
        "unpredicted": sorted(actual - predicted),
        "expected_but_fine": sorted(predicted - actual),
    }


def _table(out: list[str], title: str, head: list[str], body: list[list[object]], limit: int = 200) -> None:
    out += [f"## {title}", ""]
    if not body:
        out += ["None.", ""]
        return
    cell = lambda item: f"`{item}`".replace("|", "\\|")
    out += ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(cell(item) for item in row) + " |" for row in body[:limit]]
    if len(body) > limit:
        out.append(f"\n… {len(body) - limit} more in `inventory.json`.")
    out.append("")


def markdown(report: dict, rows: list[dict]) -> str:
    """The report as a document a person can read, new broken links first."""
    meta, events, show = report["meta"], report["events"], report["rehearsal"]
    count = lambda key: Counter(row[key] for row in rows)
    out = [
        "# Orchestration inventory and migration rehearsal",
        "",
        f"- Baseline `{meta['commit']}` (from `{meta['base']}`) in `{meta['root']}`: {len(rows)} files under {', '.join(TREES)}.",
        f"- Mapping: {'none, so nothing was rehearsed.' if show is None else show['mapping']}.",
        f"- `inventory.json` sha256 `{meta['inventory_sha256']}`.",
        "",
    ]
    _table(
        out,
        "New broken links",
        ["File", "Line", "Link or mention", "Pointed at", "Fix"],
        [
            [
                event["from"] + (f" -> {event['moved_to']}" if event["moved_to"] != event["from"] else ""),
                event["line"],
                event["link"],
                event["target"],
                event["fix"] or "removed",
            ]
            for event in events
        ],
    )
    counts = [["files", len(rows)]]
    counts += [["action " + action, n] for action, n in sorted(count("action").items())]
    counts += [["status " + status, n] for status, n in sorted(count("status").items())]
    counts += [
        ["broken links now", sum(len(row["broken"]) for row in rows)],
        ["files pinned by SHA256", sum(1 for row in rows if row.get("pinned_by"))],
    ]
    if show is not None:
        counts += [
            ["broken links after the mapped moves", sum(len(row["broken_after"]) for row in rows)],
            ["new broken links", sum(len(row.get("new_broken", ())) for row in rows)],
            ["path mentions that stop resolving", sum(len(row.get("new_stale", ())) for row in rows)],
            ["links the moves repair", show["repaired"]],
        ]
    _table(out, "Counts", ["Count", "Value"], counts)
    _table(
        out,
        "Dispositions other than KEEP",
        ["Path", "Action", "Target", "Reason"],
        [[row["path"], row["action"], row["target"] or "", row["reason"]] for row in rows if row["action"] != "KEEP"],
        300,
    )
    if show is not None:
        moved = [row for row in rows if row["action"] in ("MOVE", "REMOVE")]
        _table(
            out,
            "Protected files the mapping moves or removes",
            ["File"],
            [[f"{row['path']} -> {row['target'] or 'removed'} ({row['kind']})"] for row in moved if row["protected"]],
        )
        _table(out, "Conflicts with files that stay", ["File"], [[row["path"]] for row in rows if row.get("conflict")])
        _table(
            out,
            "Files outside the trees that lose a link or a path",
            ["File"],
            [[path] for path in sorted({event["from"] for event in events if not event["from"].startswith(PREFIXES)})],
        )
    _table(
        out,
        "Files changed since the baseline",
        ["Path", "Status"],
        [[row["path"], row["status"]] for row in rows if row["status"] != "unchanged"],
    )
    _table(out, "Broken links now", ["Path", "Line: link"], [[row["path"], entry] for row in rows for entry in row["broken"]], 300)
    _table(out, "Ledger pins that do not match", ["Path"], [[row["path"]] for row in rows if row.get("pin_ok") is False])
    generated = Counter(row["generator"] for row in rows if row["action"] == "GENERATE")
    _table(out, "Generated files", ["Generator", "Files"], [[g, n] for g, n in sorted(generated.items())])
    _table(
        out,
        "Task ids that name a different brief in each tree",
        ["Path", "Same id elsewhere"],
        [[row["path"], " ".join(row["same_id"])] for row in rows if row.get("same_id")],
        100,
    )
    out += [
        "## Verify",
        "",
        "```sh",
        f"git -C {meta['root']} show {meta['commit']}:<path> | shasum -a 256  # the digest of a file unchanged since",
        f"shasum -a 256 {meta['root']}/.tmp/inventory/inventory.json",
        "```",
        "",
    ]
    return "\n".join(out)


def _report(args: argparse.Namespace) -> int:
    survey = _survey(args.root, args.base, json.loads(args.moves.read_text()) if args.moves else None)
    rows = survey["rows"]
    out = args.out or Path(survey["top"]) / ".tmp" / "inventory"
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(rows, ensure_ascii=False, indent=1) + "\n"
    (out / "inventory.json").write_text(text)
    moved = [row for row in rows if row["action"] in ("MOVE", "REMOVE")]
    report = {
        "meta": {
            "root": survey["top"],
            "base": survey["base"],
            "commit": survey["commit"],
            "moves": survey["moves"],
            "inventory_sha256": sha256(text.encode()),
        },
        "rehearsal": {"mapping": f"{len(moved)} files moved or removed", "repaired": survey["repaired"]}
        if survey["plan"]
        else None,
        "events": survey["events"],
    }
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n")
    (out / "report.md").write_text(markdown(report, rows))
    actions = ", ".join(f"{n} {action}" for action, n in sorted(Counter(row["action"] for row in rows).items()))
    print(f"{len(rows)} files: {actions}")
    print(f"{sum(len(row['broken']) for row in rows)} broken links now; {len(survey['events'])} links or paths break with the mapping")
    print(f"Wrote {out}/inventory.json, report.json and report.md")
    return 2 if survey["events"] or any(row.get("conflict") for row in rows) else 0


def _compare(args: argparse.Namespace) -> int:
    result = diff(json.loads(args.before.read_text()), json.loads(args.after.read_text()))
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        (args.out / "diff.json").write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n")
    out: list[str] = []
    _table(out, "Links that broke", ["File", "Link"], [[item["path"], item["link"]] for item in result["new_broken"]])
    out += [f"Still broken: {result['still_broken']}. Repaired: {len(result['repaired'])}.", ""]
    _table(out, "Broke although the rehearsal did not expect it", ["File", "Link"], [[p, l] for p, l in result["unpredicted"]])
    _table(out, "Expected to break, fine in fact", ["File", "Link"], [[p, l] for p, l in result["expected_but_fine"]])
    files = result["files"]
    print(
        "\n".join(out)
        + f"Matched {files['matched']} of {files['before']} files; gone: {', '.join(files['gone']) or 'none'}; "
        f"arrived: {', '.join(files['arrived']) or 'none'}."
    )
    return 2 if result["new_broken"] else 0


def main(argv: list[str] | None = None) -> int:
    """Command line entry. Exit status 2: the rehearsal or the comparison found new broken links."""
    parser = argparse.ArgumentParser(prog="inventory.py", description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=Path.cwd(), help="repository to read")
    parser.add_argument("--base", default="HEAD", help="commit the comparison starts from")
    parser.add_argument("--moves", type=Path, help="JSON object: old path -> new path, or null to remove")
    parser.add_argument("--out", type=Path, help="output folder (default: <root>/.tmp/inventory)")
    parser.add_argument("--before", type=Path, help="with --after: compare two saved inventories instead")
    parser.add_argument("--after", type=Path)
    args = parser.parse_args(argv)
    try:
        return _compare(args) if args.before and args.after else _report(args)
    except (ValueError, OSError) as err:  # a JSONDecodeError is a ValueError
        print(f"error: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
