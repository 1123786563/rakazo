"""Parse references against a Git baseline and rehearse path changes without touching files."""

from __future__ import annotations

import hashlib
import os
import posixpath
import re
import subprocess
from bisect import bisect_right
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import unquote

TREES = ("docs/billing-cny", "docs/super-agent")
PREFIXES = tuple(f"{tree}/" for tree in TREES)
CODE = (".mjs", ".cjs", ".js", ".ts", ".tsx", ".mts", ".jsx", ".py")
TABLES = (".csv", ".tsv")
DOCS = (".md", ".mdx", ".html", ".htm")
MACHINE = TABLES + (".json", ".jsonl", ".xlsx", ".html")
EXTERNAL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:|^//")
EXT = re.compile(r"\.[A-Za-z0-9]{1,8}$")

# Git and names


def git(
    root: Path, *args: str, stdin: bytes | None = None, ok: tuple[int, ...] = (0,)
) -> bytes:
    """Output of a read-only Git command. GIT_OPTIONAL_LOCKS=0 keeps it from touching the index."""
    proc = subprocess.run(
        ["git", "-C", str(root), *args],
        input=stdin,
        capture_output=True,
        check=False,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
    )
    if proc.returncode not in ok:
        raise ValueError(
            f"git {' '.join(args[:3])} failed: {proc.stderr.decode(errors='replace').strip()}"
        )
    return proc.stdout


def zlist(data: bytes) -> list[str]:
    return [
        item for item in data.decode("utf-8", "surrogateescape").split("\0") if item
    ]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def resolve_base(root: Path, base: str) -> str:
    """Full commit id of `base`, so a report stays reproducible after HEAD moves."""
    commit = (
        git(root, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}", ok=(0, 1))
        .decode()
        .strip()
    )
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


def existing(root: Path) -> set[str]:
    """Tracked and untracked (not ignored) files that are on disk, compared by exact name."""
    cache: dict[str, set[str]] = {}
    found = set()
    for path in zlist(
        git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    ):
        folder, _, name = path.rpartition("/")
        if folder not in cache:
            cache[folder] = (
                set(os.listdir(root / folder)) if (root / folder).is_dir() else set()
            )
        if name in cache[folder]:
            found.add(path)
    return found


def baseline(root: Path, commit: str) -> dict[str, str]:
    """Blob id of every file under the two trees at `commit`."""
    out = {}
    for entry in zlist(git(root, "ls-tree", "-r", "-z", commit, "--", *TREES)):
        meta, path = entry.split("\t", 1)  # "<mode> <type> <oid>\t<path>"
        if meta.split()[1] == "blob":
            out[path] = meta.split()[2]
    return out


def digests(root: Path, oids: Iterable[str]) -> dict[str, str]:
    """SHA256 of each blob, read in one `git cat-file --batch`."""
    out, data, at = (
        {},
        git(
            root,
            "cat-file",
            "--batch",
            stdin="".join(f"{oid}\n" for oid in set(oids)).encode(),
        ),
        0,
    )
    while at < len(data):
        end = data.index(b"\n", at)
        oid, _, size = data[at:end].split()
        out[oid.decode()] = sha256(data[end + 1 : end + 1 + int(size)])
        at = end + 2 + int(size)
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


def expand_moves(
    present: set[str], moves: dict[str, str | None] | None
) -> dict[str, str | None]:
    """File-to-file mapping behind `moves`: a folder key or value stands for every file under it."""
    if moves is None:
        return {}
    if not isinstance(moves, dict):
        raise TypeError("moves must map old paths to new paths or None")
    plan: dict[str, str | None] = {}
    for old, new in moves.items():
        root = old.rstrip("/") if isinstance(old, str) else ""
        hits = sorted(
            path for path in present if path == root or path.startswith(f"{root}/")
        )
        if not hits:
            raise ValueError(f"moves: {old!r} is not a file or folder in the two trees")
        for path in hits:
            tail = path[len(root) + 1 :] if path != root else ""
            if new is not None and (
                not isinstance(new, str)
                or not new
                or new.startswith("/")
                or ".." in new.split("/")
            ):
                raise ValueError(f"moves: {new!r} is not a repository path")
            plan[path] = (
                None
                if new is None
                else posixpath.normpath(f"{new.rstrip('/')}/{tail}" if tail else new)
            )
    taken: dict[str, str] = {}
    for path, new in sorted(plan.items()):
        if new is not None and new != path:
            if new in taken:
                raise ValueError(
                    f"moves: {taken[new]!r} and {path!r} both land on {new!r}"
                )
            taken[new] = path
    return {path: new for path, new in plan.items() if new != path}


# text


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
HTML = re.compile(
    r"""<[a-z][\w:-]*\b[^>]*?\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""",
    re.IGNORECASE,
)
DEFINITION = re.compile(r"^ {0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]+>|\S+)", re.MULTILINE)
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
        elif fence is not None:
            if (
                mark
                and mark[1][0] == fence[0]
                and len(mark[1]) >= fence[1]
                and not line[mark.end() :].strip()
            ):
                fence = None
        else:
            continue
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
    found = {
        (bisect_right(starts, m.start()), m[1] if m[1] is not None else m[2])
        for m in DEST.finditer(text)
        if _opening(text, m.start())
    }
    found |= {
        (bisect_right(starts, m.start()), next(g for g in m.groups() if g is not None))
        for m in HTML.finditer(text)
    }
    labels = {}
    for m in DEFINITION.finditer(text):
        labels[" ".join(m[1].split()).casefold()] = m[2]
        found.add((bisect_right(starts, m.start()), m[2]))
    for m in EXPLICIT.finditer(text):  # [text][id] and [text][]
        key = " ".join((m[2] or m[1]).split()).casefold()
        if key in labels:
            found.add((bisect_right(starts, m.start()), labels[key]))
    for m in SHORTCUT.finditer(text):  # [id]
        key = " ".join(m[1].split()).casefold()
        if key in labels:
            found.add((bisect_right(starts, m.start()), labels[key]))
    return sorted(found)


def path_of(dest: str) -> str | None:
    """File part of a link destination; None for external and in-page links."""
    dest = re.sub(r"\\([!-/:-@\[-`{-~])", r"\1", dest.strip())
    path = unquote(dest.partition("#")[0].partition("?")[0])
    return path if path and not EXTERNAL.match(path) else None


def under(base: str, path: str) -> str | None:
    """Repository path of `path` written in the file `base`; None when it leaves the repository."""
    norm = posixpath.normpath(
        path[1:]
        if path.startswith("/")
        else posixpath.join(posixpath.dirname(base), path)
    )
    return None if norm.startswith("..") else norm


# references

TOKEN = re.compile(
    r"(?<![\w@/.-])[\w@+.%~/-]*\."
    r"(?:md|mdx|html?|mjs|cjs|js|jsx|ts|tsx|mts|py|sh|sql|prisma|csv|tsv|json|jsonl|xlsx|png|svg|txt)(?![\w/])",
    re.IGNORECASE,
)
PY_IMPORT = re.compile(
    r"^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import|import[ \t]+(\.*[\w.]*))",
    re.MULTILINE,
)
MENTION = (
    r"docs/(billing-cny|super-agent)/[A-Za-z0-9._/@+%~-]+",
    r"(\.\./)+(billing-cny|super-agent)/[A-Za-z0-9._/@+%~-]+",
)


def bases_for(referrer: str, path: str) -> list[str]:
    """Files whose folder is a possible base for the relative `path` written in `referrer`."""
    if path.startswith("/"):
        return [""]
    if path.startswith(("./", "../")):
        return [referrer]
    for tree in TREES:
        if referrer.startswith(f"{tree}/"):
            return [
                referrer,
                f"{tree}/.",
                "",
            ]  # its own folder, its tree, the repository
    return [referrer, ""]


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
        elif (
            not referrer.endswith(DOCS)
            and "/" in m[0]
            and any(
                (norm := under(base, m[0])) and norm.startswith(PREFIXES)
                for base in bases_for(referrer, m[0])
            )
        ):
            out.append(
                ("path", bisect_right(starts, m.start()), m[0], None)
            )  # a file of the trees that is not there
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
        here = (
            posixpath.normpath(posixpath.join(folder, *([".."] * (dots - 1))))
            if dots
            else folder
        )
        if here.startswith(".."):
            continue
        stems = [posixpath.join(here, *parts[:-1], f"{parts[-1]}.py")] if parts else []
        stems.append(posixpath.join(here, *parts, "__init__.py"))
        for stem in stems:
            if stem in scope:
                raw = posixpath.relpath(stem, folder)
                out.append(
                    ("import", bisect_right(starts, m.start()), f"./{raw}", stem)
                )
                break
    return out


def outside_mentions(root: Path) -> list[tuple[str, int, str]]:
    """(file, line, path) of repository-path mentions in files outside the two trees."""
    excludes = [f":(exclude){tree}" for tree in TREES]
    names = zlist(
        git(
            root,
            "grep",
            "--untracked",
            "-l",
            "-I",
            "-F",
            "-z",
            "-e",
            "billing-cny/",
            "-e",
            "super-agent/",
            "--",
            ".",
            *excludes,
            ok=(0, 1),
        )
    )
    pattern = re.compile("|".join(MENTION))
    out = []
    for name in names:
        path = root / name
        if path.is_symlink() or not path.is_file():
            continue
        with path.open(encoding="utf-8", errors="replace") as handle:
            out += [
                (name, n, unquote(m[0]).rstrip(".,;:"))
                for n, line in enumerate(handle, 1)
                for m in pattern.finditer(line)
            ]
    return out
