"""Fill ``card["detail"]`` from task sheets and structured sources, in place.

Each value is plain text made of verbatim excerpts tagged ``【来源】``. Nothing
is paraphrased or invented; the only rewrite is ``/Users/<账号>/`` and
``/home/<账号>/`` becoming ``~`` so no host path reaches a portable report.
Where a task sheet and the card record disagree, the record (title, paths,
test) and its revision win and are listed first. A field no source covers says
so instead of being filled in.

The source kind follows ``book`` alone. A billing sheet also reads the
dispatch table, the decision table and joint acceptance; a Super Agent sheet
also reads ``backlog.json`` for the first stage of a two-stage task.
"""

import csv
import hashlib
import json
import os
import re
from collections import Counter, namedtuple
from pathlib import Path

from projects import FIELDS

GAP = {
    "goal": "原卡未单列任务目标，交接前核对。",
    "read": "原卡未单列开始前需要阅读的材料，交接前核对。",
    "steps": "原卡未单列实现步骤，交接前核对。",
    "positive": "原卡未单列正例，交接前核对。",
    "negative": "原卡未单列反例或拒绝条件，交接前核对。",
    "acceptance": "原卡未单列验收标准，当前记录亦无验证命令，交接前核对。",
    "decisions": "原卡未单列设计决策或接口契约，交接前核对。",
    "risk": "原卡未单列风险或阻塞处理，交接前核对。",
    "limits": "原卡未单列修改范围或边界限制，当前记录亦无写入路径，交接前核对。",
}
UNREADABLE = {
    "goal": "任务书不可读，拿不到任务目标，交接前核对。",
    "read": "任务书不可读，拿不到阅读清单，交接前核对。",
    "steps": "任务书不可读，拿不到实现步骤，交接前核对。",
    "positive": "任务书不可读，拿不到正例，交接前核对。",
    "negative": "任务书不可读，拿不到反例，交接前核对。",
    "acceptance": "任务书不可读，拿不到验收标准，交接前核对。",
    "decisions": "任务书不可读，拿不到设计决策或接口契约，交接前核对。",
    "risk": "任务书不可读，拿不到风险或阻塞处理，交接前核对。",
    "limits": "任务书不可读，拿不到修改范围或边界限制，交接前核对。",
}
BILL_PLAN = Path("docs/billing-cny/plan")
DECISIONS = Path("docs/billing-cny/14-product-decisions.md")
BACKLOG = Path("docs/super-agent/08-planning/backlog.json")
LIMIT = 10

Section = namedtuple("Section", "level title key lines")
HEADING = re.compile(r"(#{1,6})[ \t]+(.+)")
FENCE = re.compile(r"(`{3,}|~{3,})(.*)$")
ITEM = re.compile(r"^(?:[-*+]|\d+\.)\s+")
RULE_LINE = re.compile(r"[-*_]{3,}")
LABEL = re.compile(
    r"(?:[-*+]\s+)?(?:\*\*(?P<bold>[^*　\n]{1,24})\*\*|(?P<plain>[^*　\n。,，]{1,24}))[　]"
)
CODE_TAIL = re.compile(r"\s*`[^`]*`$")
HOME = re.compile(r"(?<![\w./])/(?:Users|home)/[^/\s`'\"，。；）)\]]+")
COMMAND = re.compile(
    r"\b(?:pnpm|npx|node|npm|yarn|vitest|pytest|python3?|pay-offline)\b|^git |^test "
)
CHECKBOX = re.compile(r"^\s*[-*]\s+\[[ xX]\]\s*(.+)$")
FILE_ITEM = re.compile(r"[-*]\s+`([^`]+)`")
NEGATIVE = re.compile(r"拒绝|报错|抛错|必须失败|失败|异常|无效|禁止|不得|不能")
EXCLUDE = re.compile(
    r"拒绝|报错|抛错|失败|异常|无效|禁止|不得|不能|不[\u4e00-\u9fff]|未[\u4e00-\u9fff]"
)
POSITIVE = re.compile(
    r"成功|正常|正确|保留|保持|允许|支持|返回|读回|回读|得到|恢复|通过|兼容|可用|预期|一致|确保"
)
NEG_CRITERION = re.compile(
    r"拒绝|抛|报错|失败|异常|无效|不得|不能|禁止|不显示|不注入|不触发|不更新|不回退|不可见|不一致|越界"
)
RISK = re.compile(r"风险|余险|隐患|时间炸弹|未决|待决")
EXAMPLE = re.compile("反例")

# A label at the start of a line names the field of that line, in any sheet kind.
EXTRACT = {
    "风险": ("risk",),
    "目标设计": ("decisions",),
    "接入位置": ("decisions",),
    "决策": ("decisions",),
    "关联条款": ("decisions",),
    "成功与回读": ("positive",),
    "错误与拒绝": ("negative",),
    "输入和预期": ("positive",),
    "反例和预期": ("negative",),
    "反例和故障对照": ("negative",),
    "手动复核与故障对照": ("negative",),
    "复核场景": ("steps",),
    "只读材料": ("read",),
    "关联接口契约": ("read",),
    "关联验证": ("read",),
    "能力与验收": ("read",),
    "只读依据": ("read",),
    "前置任务": ("limits",),
    "直接前置": ("limits",),
    "条件前置": ("limits",),
    "硬先后": ("limits",),
    "接入前置": ("limits",),
    "数据库": ("limits",),
    "审核方式": ("acceptance",),
    "签收条件": ("acceptance",),
}

# Heading prefix -> role. A role named like a field takes the whole section.
RULES = (
    ("基本信息", "meta"),
    ("任务目标", "goal"),
    ("背景", "bg"),
    ("开始前", "read"),
    ("分两次送验", "split"),
    ("两段文件总表", "limits"),
    ("允许修改的文件", "limits"),
    ("禁止修改", "limits"),
    ("修改范围", "limits"),
    ("允许写入", "limits"),
    ("写入边界", "limits"),
    ("最小修改", "limits"),
    ("实现步骤", "steps"),
    ("实施步骤", "steps"),
    ("数据结构", "decisions"),
    ("接口契约", "contract"),
    ("输入契约", "io"),
    ("输出契约", "io"),
    ("UI 要求", "limits"),
    ("边界情况", "boundary"),
    ("测试方法", "test"),
    ("测试要求", "test"),
    ("本地验证命令", "acceptance"),
    ("验证命令", "acceptance"),
    ("异常情况", "exc"),
    ("预期验证结果", "expected"),
    ("时间预算", "limits"),
    ("交付物", "acceptance"),
    ("提交要求", "steps"),
    ("阻塞处理", "risk"),
)
PRIMARY = {
    "bg": "goal",
    "contract": "decisions",
    "boundary": "limits",
    "test": "steps",
    "io": "decisions",
    "exc": "negative",
    "criteria": "acceptance",
    "expected": "acceptance",
    "split": "limits",
}
HEAD = ("goal", "steps", "decisions", "limits", "read")
LATER = ("io", "exc", "criteria", "expected", "test")
STAGE2 = "（任务书正文为第二段内容，供衔接参考）"
SHARED = "（共用任务书正文；本卡范围以当前记录写入范围与文首裁定为准）"
TITLE = "当前记录标题（以记录为准）"

# Free-form prose: words that make a paragraph a write limit, then per-field cues.
SCOPE = (
    "只允许",
    "只可修改",
    "仅可改",
    "只能改",
    "只写",
    "只改",
    "仅改",
    "只交付",
    "允许写入",
    "允许修改",
    "写入范围",
    "修改范围",
    "写入边界",
    "不得修改",
    "禁止修改",
    "不动",
    "不碰",
    "不改",
    "不在本卡",
)
WORDS = {
    "limits": (*SCOPE, "禁止", "不得", "不能", "范围", "边界", "限制"),
    "read": ("阅读", "先读", "参阅", "参考", "依据", "文档", ".md", "资料", "材料"),
    "decisions": (
        "沿用",
        "规则",
        "语义",
        "契约",
        "决策",
        "裁定",
        "设计",
        "接口",
        "不变",
        "铁律",
        "口径",
    ),
    "acceptance": ("验收", "签收", "判定", "放行", "声称", "通过"),
    "steps": (
        "步骤",
        "实现",
        "运行",
        "命令",
        "执行",
        "复现",
        "测试",
        "检查",
        "新增",
        "用例",
        "验证",
        "对照",
        "修复",
        "回归",
        "pnpm",
        "vitest",
        "biome",
    ),
    "goal": (
        "目标",
        "负责",
        "为了",
        "本卡",
        "提供",
        "支持",
        "保护",
        "确保",
        "需要",
        "缺口",
        "问题",
    ),
}


def heading_key(title):
    key = re.sub(r"^(?:[A-Z]|\d+(?:\.\d+)*)[\.、]?\s+", "", title.strip())
    return CODE_TAIL.sub("", key).strip()


def parse_book(text):
    """Split a sheet into heading-delimited sections; fenced code opens none."""
    titles, sections, cur, fence = [], [], Section(0, "", "", []), None
    for line in text.splitlines():
        stripped = line.lstrip()
        mark = FENCE.match(stripped) if stripped[:1] in ("`", "~") else None
        if fence:
            cur.lines.append(line)
            if (
                mark
                and mark[1][0] == fence[0]
                and len(mark[1]) >= len(fence)
                and not mark[2].strip()
            ):
                fence = None
            continue
        if mark:
            fence = mark[1]
            cur.lines.append(line)
            continue
        head = HEADING.match(line)
        if head:
            sections.append(cur)
            level, title = len(head[1]), head[2].strip()
            titles += [title] if level == 1 else []
            cur = Section(level, title, heading_key(title), [])
        elif not stripped.startswith("<!--"):
            cur.lines.append(line)
    sections.append(cur)
    return titles, sections


def blocks(lines):
    """Group body lines into (label, text): one block per item, paragraph or code."""
    out, buf, fence = [], [], None

    def flush():
        text = "\n".join(buf).strip()
        buf.clear()
        if not text:
            return
        found = LABEL.match(text)
        label = (
            CODE_TAIL.sub("", found["bold"] or found["plain"]).strip()
            if found
            else None
        )
        out.append((label, text))

    for line in lines:
        stripped = line.lstrip()
        mark = FENCE.fullmatch(stripped) if stripped[:1] in ("`", "~") else None
        if mark and fence is None:
            flush()
            fence = mark[1]
        elif fence is not None:
            if (
                mark
                and mark[1][0] == fence[0]
                and len(mark[1]) >= len(fence)
                and not mark[2].strip()
            ):
                buf.append(line)
                flush()
                fence = None
                continue
        elif not stripped or RULE_LINE.fullmatch(stripped):
            flush()
            if not stripped:
                continue
        elif ITEM.match(stripped) and buf:
            flush()
        buf.append(line)
    flush()
    return out


class Bag:
    """Tagged excerpts per field; neighbouring excerpts with one tag stay joined."""

    def __init__(self):
        self.items = {field: [] for field in FIELDS}
        self.seen = {field: set() for field in FIELDS}
        self.texts = []

    def add(self, field, tag, body, scan=True):
        body = HOME.sub("~", re.sub(r"\n{3,}", "\n\n", body)).strip()
        if not body or body in self.seen[field]:
            return
        self.seen[field].add(body)
        if scan:
            self.texts.append(body)
        items = self.items[field]
        if items and items[-1][0] == tag:
            items[-1][1] += "\n" + body
        else:
            items.append([tag, body])

    def has(self, field):
        return bool(self.items[field])

    def prepend(self, field, *pairs):
        clean = [
            [tag, HOME.sub("~", body).strip()] for tag, body in pairs if body.strip()
        ]
        self.items[field][:0] = clean

    def render(self, gap):
        return {
            field: "\n\n".join(
                [f"【{tag}】\n{body}" for tag, body in self.items[field]]
                or [gap[field]]
            )
            for field in FIELDS
        }


def book_key(book, root):
    """Identity of a sheet for sharing and table lookups; ``""`` when there is none."""
    if not isinstance(book, str) or not book:
        return ""
    path = Path(book)
    return os.path.normcase(
        os.path.abspath(path if path.is_absolute() else Path(root) / path)
    )


def read(path, digest=None):
    if path is None:
        return None
    try:
        raw = path.read_bytes()
        content = raw.decode("utf-8")
    except (OSError, UnicodeError) as exc:
        if digest:
            raise ValueError("固定任务书不可读 " + path.name) from exc
        return None
    if digest and hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("提取详情时任务书已变更 " + path.name)
    return content


class Sources:
    """Structured sources under the repo root, each read once per ``enrich`` call."""

    def __init__(self, root):
        self.root = root
        self.cache = {}

    def _table(self, name, build):
        if name not in self.cache:
            try:
                self.cache[name] = build()
            except (OSError, ValueError, KeyError, TypeError, IndexError):
                self.cache[name] = {}
        return self.cache[name]

    def dispatch(self, key):
        def build():
            base = self.root / BILL_PLAN
            with base.joinpath("dispatch.csv").open(
                encoding="utf-8-sig", newline=""
            ) as f:
                return {book_key(row["任务书"], base): row for row in csv.DictReader(f)}

        return self._table("dispatch", build).get(key)

    def decision(self, code):
        def build():
            doc = self.root / DECISIONS
            rows = {}
            for line in doc.read_text(encoding="utf-8").splitlines():
                cells = [c.strip() for c in line.strip().strip("|").split("|")]
                if line.startswith("| D") and cells:
                    rows[cells[0].split()[0]] = " ｜ ".join(c for c in cells if c)
            return rows

        return self._table("decisions", build).get(code)

    def joint(self, code):
        def build():
            doc = self.root / BILL_PLAN / "acceptance.md"
            sections, current = {}, None
            for line in doc.read_text(encoding="utf-8").splitlines():
                head = HEADING.match(line)
                if head:
                    current = head[2].strip() if len(head[1]) == 2 else None
                    sections[current] = []
                elif current:
                    sections[current].append(line)
            return {k: "\n".join(v).strip() for k, v in sections.items() if k and v}

        return self._table("joint", build).get(code)

    def stage(self, stem):
        def build():
            backlog = json.loads((self.root / BACKLOG).read_text(encoding="utf-8"))
            return backlog["splits"]

        return self._table("splits", build).get(stem)


def role(key):
    """Role of a heading; ``None`` leaves it to the free-form router."""
    for prefix, found in RULES:
        if key.startswith(prefix):
            return found
    if key in ("目标", "实施目标"):
        return "goal"
    if key == "实施":
        return "steps"
    if "边界" in key:
        return None
    if "验收" in key:
        return "criteria"
    if "交接" in key or key == "交付" or key.startswith("验证"):
        return "acceptance"
    return None


def free_fields(key):
    """Candidate fields for a heading outside every template, most likely first."""
    if "阅读" in key or "开始前" in key:
        return ("read",)
    if any(
        word in key
        for word in ("限制", "写入", "不在本卡", "范围外", "权限", "分工", "派工")
    ):
        return ("limits", "decisions", "read")
    if any(word in key for word in ("证据", "依据", "材料", "资料", "范围")):
        return ("decisions", "steps", "limits", "read", "acceptance", "goal")
    if any(word in key for word in ("规则", "裁定", "约束", "契约", "结构", "不变量")):
        return ("decisions", "limits", "goal")
    return ("goal", "steps", "decisions", "limits", "acceptance")


def sentences(texts, pattern):
    """Verbatim sentences that mention ``pattern``, in sheet order; code is skipped."""
    out = []
    for text in texts:
        fence = False
        for line in text.splitlines():
            stripped = line.lstrip()
            if stripped[:3] in ("```", "~~~"):
                fence = not fence
            if fence or not stripped or stripped[0] in "#|>":
                continue
            found = ITEM.sub("", stripped)
            found = [s.strip() for s in re.split(r"(?<=[。；])", found)]
            out += [s for s in found if len(s) > 7 and pattern.search(s)]
    return out


def commands(lines):
    """Fenced shell blocks, verbatim."""
    out, buf, fence, lang = [], None, None, ""
    for line in lines:
        stripped = line.lstrip()
        mark = FENCE.fullmatch(stripped) if stripped[:1] in ("`", "~") else None
        if buf is None and mark:
            buf, fence, lang = [], mark[1], mark[2].strip().lower()
        elif buf is not None:
            if (
                mark
                and mark[1][0] == fence[0]
                and len(mark[1]) >= len(fence)
                and not mark[2].strip()
            ):
                body = "\n".join(buf).strip("\n")
                if lang in ("", "sh", "bash", "shell", "zsh") and COMMAND.search(body):
                    out.append(body)
                buf, fence = None, None
            else:
                buf.append(line)
    return out


def free(bag, sec, tag, allowed):
    """Route a section outside every template one paragraph at a time."""
    name = tag if sec.level <= 1 else sec.key
    for label, body in blocks(sec.lines):
        if body.lstrip().startswith(">"):
            # A quoted block is a ruling or a caveat named by its first line; never drop it.
            head = body.splitlines()[0]
            if "裁定" in head:
                bag.add("decisions", f"{name} · 裁定", body)
                continue
            if "范围" in head or "边界" in head:
                bag.add("limits", name, body)
                continue
            if "为准" in head:
                bag.add("decisions", f"{name} · 补充说明（声明优先者以该段为准）", body)
                continue
        fields = EXTRACT.get(label)
        if fields:
            for field in fields:
                bag.add(field, f"{name} · {label}", body)
            continue
        scoped = (
            sec.level > 1
            and "limits" in allowed
            and any(word in body for word in SCOPE)
        )
        if scoped:
            field = "limits"
        else:
            field = max(
                allowed,
                key=lambda f: (sum(body.count(w) for w in WORDS[f]), -allowed.index(f)),
            )
        bag.add(field, f"{name} · {label}" if label else name, body)
    for command in commands(sec.lines):
        bag.add("acceptance", f"{name} · 命令", command, scan=False)


def checkbox(chunks):
    items = []
    for _, body in chunks:
        for line in body.splitlines():
            found = CHECKBOX.match(line)
            if found:
                items.append(found[1].strip())
    return items


def classify(bag, text, tag):
    """Expected-result prose carries both a success and a failure sentence."""
    for sentence in sentences([text], POSITIVE):
        if not EXCLUDE.search(sentence):
            bag.add("positive", f"{tag} · 成功判定", sentence, scan=False)
    for sentence in sentences([text], NEGATIVE):
        bag.add("negative", f"{tag} · 失败或禁止句", sentence, scan=False)


def route(bag, sec, kind, plan):
    """Place one templated section; ``plan["later"]`` marks text of another stage."""
    key, whole = sec.key, "\n".join(sec.lines).strip()
    if kind == "meta":
        for label, body in blocks(sec.lines):
            for field in EXTRACT.get(label, ()):
                bag.add(field, f"{key} · {label}", body)
        return
    if kind in FIELDS:
        later = plan["later"] if key in ("实现步骤", "实施步骤") else ""
        bag.add(kind, key + later, whole)
        return
    if kind is None:
        free(bag, sec, key, free_fields(key))
        return
    tag = key + plan["later"] if kind in LATER else key
    chunks = blocks(sec.lines)
    bag.add(PRIMARY[kind], tag, whole)
    for label, body in chunks:
        for field in EXTRACT.get(label, ()):
            if field != PRIMARY[kind]:
                bag.add(field, f"{tag} · {label}", body)
    if kind == "io" and not (plan["segment"] == 1 and plan["row"]):
        bag.add("positive", f"{tag}（正例样本）", whole)
    elif kind == "test":
        for sentence in sentences(
            [body for label, body in chunks if label is None], EXAMPLE
        ):
            bag.add("negative", f"{tag} · 反例要求", sentence, scan=False)
    elif kind == "expected":
        classify(bag, whole, tag)
    elif kind == "criteria" and plan["agent"]:
        for item in checkbox(chunks):
            field = "negative" if NEG_CRITERION.search(item) else "positive"
            bag.add(field, f"{tag} · 验收项", item, scan=False)
    other_stage = kind == "split" and plan["segment"] == 2
    if PRIMARY[kind] != "acceptance" and not other_stage:
        for command in commands(sec.lines):
            bag.add("acceptance", f"{tag} · 命令", command, scan=False)


def segments(lines):
    """Both file lists and the numbered steps of a ``分两次送验`` section."""
    groups, steps, bullet = [], [], False
    for line in lines:
        stripped = line.strip()
        item = FILE_ITEM.fullmatch(stripped)
        if item:
            if not bullet:
                groups.append([])
            groups[-1].append(item[1])
            bullet = True
        else:
            bullet = False
            if re.match(r"\d+\.\s", stripped):
                steps.append(stripped)
    return (groups[0] if groups else []), (groups[1] if len(groups) > 1 else []), steps


def placement(card, sections, sources, path, shared):
    """Where the sheet places this card: one stage of a split, a shared sheet, or all."""
    first, second, steps, split = [], [], [], False
    split_at = next((sec for sec in sections if role(sec.key) == "split"), None)
    if split_at:
        split = True
        first, second, steps = segments(split_at.lines)
    paths = {p for p in card.get("paths") or [] if isinstance(p, str)}
    hit = [bool(paths & set(files)) for files in (first, second)]
    number = (1 if hit[0] else 2) if hit[0] != hit[1] else None
    later = STAGE2 if number == 1 else SHARED if shared > 1 and not split else ""
    return {
        "agent": any(sec.key.startswith("输入契约") for sec in sections),
        "segment": number,
        "split": split,
        "first": first,
        "second": second,
        "steps": steps,
        "row": sources.stage(path.stem) if number == 1 else None,
        "later": later,
    }


def stages(plan):
    """This card's stage: its files go before the shared text, the other stage is named."""
    if plan["segment"] is None:
        hint = "当前记录的写入路径对应不到任务书两段文件清单中的唯一一段，以“当前记录写入范围”为准。"
        return {"limits": [("分两次送验 · 分段提示", hint)]}
    own = "第一段" if plan["segment"] == 1 else "第二段"
    both = (("第一段", plan["first"]), ("第二段", plan["second"]))
    out = {"limits": []}
    for name, files in both if own == "第一段" else both[::-1]:
        if files:
            mine = "本段" if name == own else "属同书另一段"
            body = "\n".join(f"- `{path}`" for path in files)
            out["limits"].append((f"分两次送验 · {name}文件（{mine}）", body))
    if plan["segment"] != 1:
        return out
    if plan["steps"]:
        out["steps"] = [("分两次送验 · 第一段步骤", "\n".join(plan["steps"]))]
    row = plan["row"]
    if row:
        numbered = "\n".join(
            f"{n}. {step}" for n, step in enumerate(row["implementation_steps"], 1)
        )
        out["goal"] = [("第一段目标（backlog.json · splits）", row["title"])]
        out["steps"].append(("第一段实施步骤（backlog.json · splits）", numbered))
        out["acceptance"] = [
            (
                "第一段验收标准（backlog.json · splits）",
                "\n".join(f"- [ ] {c}" for c in row["acceptance_criteria"]),
            )
        ]
        out["negative"] = [
            ("第一段异常情况（backlog.json · splits）", row["exceptions"])
        ]
        out["positive"] = [
            (
                "第一段输入输出样本（backlog.json · splits）",
                "\n".join(
                    (
                        f"输入契约：{row['input_contract']}",
                        f"输出契约：{row['output_contract']}",
                        "输入样本："
                        + json.dumps(row["input_example"], ensure_ascii=False),
                        "预期结果："
                        + json.dumps(row["expected_result"], ensure_ascii=False),
                    )
                ),
            )
        ]
    return out


def sheet(bag, card, text, path, sources, shared):
    """Route every section of one task sheet; return its H1 titles."""
    titles, sections = parse_book(text)
    plan = placement(card, sections, sources, path, shared)
    parent = None
    for sec in sections:
        if sec.level <= 1:
            free(bag, sec, "文首说明" if sec.level == 0 else "文首正文", HEAD)
            continue
        kind = role(sec.key) or (parent if sec.level >= 3 else None)
        parent = kind
        route(bag, sec, kind, plan)
    if plan["split"]:
        for field, pairs in stages(plan).items():
            bag.prepend(field, *pairs)
    return titles


def tables(bag, row, sources):
    """Billing sheets: the decisions and joint acceptance the dispatch table names."""
    for code in row["决策"].split() if row and row.get("决策") else []:
        body = sources.decision(code) or f"{code}（决策表无此编号）"
        bag.add(
            "decisions", "派工表关联决策 · " + DECISIONS.as_posix(), body, scan=False
        )
    for code in row["联合验收"].split() if row and row.get("联合验收") else []:
        body = sources.joint(code) or f"{code}（验收文档无此节）"
        bag.add(
            "acceptance",
            "派工表联合验收 · " + (BILL_PLAN / "acceptance.md").as_posix(),
            body,
            scan=False,
        )


def record(card, row, shared, titles):
    """Overlay from the card record. It wins over the sheet, so it comes first."""
    out = {"goal": [], "read": [], "limits": [], "acceptance": []}

    def text(key):
        found = card.get(key)
        return found.strip() if isinstance(found, str) else ""

    paths = [p for p in card.get("paths") or [] if isinstance(p, str) and p.strip()]
    if text("revision"):
        kind = (
            f"（派工表范围修订，修订类别：{row['修订类别']}）"
            if row and row.get("修订类别")
            else ""
        )
        out["limits"].append(
            (f"卡上 revision{kind}（与任务书原文冲突时以此为准）", text("revision"))
        )
        out["acceptance"].append(("卡上 revision（验收时一并核对）", text("revision")))
    if paths:
        out["limits"].append(
            (
                "当前记录写入范围（与任务书不一致时以此为准）",
                "\n".join(f"- {p}" for p in paths),
            )
        )
    if shared > 1:
        out["limits"].append(
            (
                "共用任务书",
                f"本任务书被 {shared} 张卡共用。本卡只负责“当前记录写入范围”列出的路径，书中其他文件清单属于同书其他卡。",
            )
        )
    if row and row.get("只读核对", "").strip():
        out["limits"].append(("派工表只读核对路径（只读不写）", row["只读核对"]))
    if text("test"):
        way = (
            f"，派工表验证方式：{row['验证方式']}"
            if row and row.get("验证方式")
            else ""
        )
        out["acceptance"].append((f"当前记录验证命令（以记录为准{way}）", text("test")))
    if text("title") and not any(text("title") in found for found in titles):
        out["goal"].append((TITLE, text("title")))
    needs = [
        r for r in card.get("requirements") or [] if isinstance(r, str) and r.strip()
    ]
    if needs:
        out["goal"].append(("关联需求（当前记录）", "、".join(needs)))
    native = card.get("nativeBook")
    if isinstance(native, str) and native.strip() and native != card.get("book"):
        out["read"].append(("原生登记任务书（当前记录 nativeBook）", native))
    return out


def examples(bag):
    """Sheets that label no examples fall back on matching verbatim sentences."""
    if not bag.has("negative"):
        for sentence in sentences(bag.texts, NEGATIVE)[:LIMIT]:
            bag.add("negative", "任务书原文 · 反例或禁止句", sentence, scan=False)
    if not bag.has("positive"):
        plain = [
            sentence
            for sentence in sentences(bag.texts, POSITIVE)
            if not EXCLUDE.search(sentence)
            and not any(word in sentence for word in SCOPE)
        ]
        for sentence in plain[:LIMIT]:
            bag.add("positive", "任务书原文 · 正向行为句", sentence, scan=False)
    if not bag.has("risk"):
        for sentence in sentences(bag.texts, RISK)[:LIMIT]:
            bag.add("risk", "任务书原文 · 风险句", sentence, scan=False)


def detail(card, root, sources, shared):
    bag = Bag()
    book = card.get("book")
    path = Path(book) if isinstance(book, str) and book else None
    if path is not None and not path.is_absolute():
        path = root / path
    text = read(path, card.get("digest"))
    titles = sheet(bag, card, text, path, sources, shared) if text else []
    row = sources.dispatch(book_key(book, root))
    if text:
        tables(bag, row, sources)
    examples(bag)
    for field, pairs in record(card, row, shared, titles).items():
        bag.prepend(field, *pairs)
    if not bag.has("positive") and bag.has("goal"):
        # The sheet's own goal statement is the positive case; a record title only stands in for it.
        goal = next(
            (body for tag, body in bag.items["goal"] if tag != TITLE),
            bag.items["goal"][0][1],
        )
        bag.add("positive", "任务目标（正例依据）", goal, scan=False)
    if not text:
        bag.prepend(
            "goal",
            ("任务书不可读", f"拿不到任务书（book={book}），以下内容只来自当前记录。"),
        )
    result = bag.render(GAP if text else UNREADABLE)
    if result["positive"] == result["negative"]:
        result["positive"] = "原卡只把目标写成一句拒绝条件，未另列正例，交接前核对。"
    return result


def enrich(cards, root):
    """Add ``detail`` to every card in place; a card that already has one is left alone."""
    root = Path(root)
    sources = Sources(root)
    used = Counter(
        book_key(card.get("book"), root)
        for card in cards.values()
        if isinstance(card, dict)
    )
    for card in cards.values():
        if isinstance(card, dict) and not isinstance(card.get("detail"), dict):
            key = book_key(card.get("book"), root)
            card["detail"] = detail(card, root, sources, used[key] if key else 0)
