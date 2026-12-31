"""Portable project registry and card format. Runtime state never lives in these files."""

import json
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath

from sources import ROOT, check, read, sha

DESTINATION = "integration/unified"
BUILTINS = {"billing-cny": "billing", "always-on": "native", "super-agent": "increment"}
FIELDS = (
    "goal",
    "read",
    "steps",
    "positive",
    "negative",
    "acceptance",
    "decisions",
    "risk",
    "limits",
)
SLUG = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}")
BASE = {"version", "id", "title", "goal", "branch", "adapter"}
TASK = {
    "version",
    "id",
    "title",
    "phase",
    "module",
    "minutes",
    "deps",
    "paths",
    "resources",
    "test",
    "detail",
    "requirements",
    "checks",
}
CHECKS = {
    "behavior",
    "unit",
    "postgres",
    "contract",
    "authorization",
    "concurrency",
    "recovery",
    "platform",
    "joint",
    "regression",
    "ci",
    "external",
}


def dump(data):
    return json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def text(value):
    return isinstance(value, str) and bool(value.strip()) and "\0" not in value


def clean_path(value):
    path = PurePosixPath(value)
    check(
        not path.is_absolute()
        and str(path) == value
        and path.parts
        and "\\" not in value
        and ":" not in value
        and all(
            s.casefold() not in {"..", ".git", ".tmp", ".env"}
            and not s.casefold().startswith(".env.")
            for s in path.parts
        )
        and not any(ch in value for ch in "*?[]\t\r\n"),
        "需要仓库内的确切文件路径 " + value,
    )


def registry(root=ROOT):
    projects = {}
    base = root / "docs/projects"
    for file in sorted(base.glob("*/project.json")):
        row = read(file)
        name = file.parent.name
        check(
            file.resolve().is_relative_to(base.resolve())
            and SLUG.fullmatch(name)
            and name not in {"pay", "ao", "candidate", "prep"},
            str(file),
        )
        check(
            set(row) == BASE
            and row["id"] == name
            and type(row["version"]) is int
            and row["version"] == 1,
            f"项目格式或版本无效 {name}",
        )
        check(
            row["adapter"] == BUILTINS.get(name, "tasks")
            and all(text(row[k]) for k in ("title", "goal", "branch")),
            name + " 项目声明不完整",
        )
        check(
            subprocess.run(
                ["git", "check-ref-format", "refs/heads/" + row["branch"]], check=False
            ).returncode
            == 0,
            name + " 分支名无效",
        )
        check(
            row["adapter"] != "tasks" or row["branch"].startswith("integration/"),
            "通用项目使用专用 integration/* 分支",
        )
        check((file.parent / "README.md").is_file(), name + " 缺少项目说明")
        projects[name] = row
    return projects


def validate_task(task):
    check(
        isinstance(task, dict)
        and set(task) == TASK
        and task["version"] == 1
        and type(task["version"]) is int,
        "任务字段与版本须符合模板",
    )
    check(
        all(text(task[k]) for k in ("id", "title", "phase", "module", "test"))
        and NAME.fullmatch(task["id"]),
        "任务编号或说明无效",
    )
    check(
        type(task["minutes"]) is int and 0 < task["minutes"] <= 24 * 60,
        "必须估算分钟数，超过一天的任务请拆分",
    )
    for k in ("deps", "paths", "resources", "requirements", "checks"):
        xs = task[k]
        check(
            isinstance(xs, list)
            and all(text(x) for x in xs)
            and len(set(xs)) == len(xs),
            k + " 须是无重复的文本列表",
        )
    check(task["checks"] and set(task["checks"]) <= CHECKS, "请声明适用的测试类别")
    check(task["requirements"], "请关联至少一项需求")
    for path in task["paths"]:
        clean_path(path)
    for key in task["deps"]:
        project, _, name = key.partition("/")
        check(
            SLUG.fullmatch(project) and NAME.fullmatch(name),
            "依赖须用 项目/任务 编号 " + key,
        )
    detail = task["detail"]
    check(
        isinstance(detail, dict)
        and set(detail) == set(FIELDS)
        and all(text(v) for v in detail.values()),
        "请填完任务详情和验收边界",
    )
    check(
        detail["negative"].strip() != detail["positive"].strip(), "正例和反例不能相同"
    )


def authored(projects, root=ROOT):
    for key, project in projects.items():
        base = root / "docs/projects" / key
        for file in sorted((base / "tasks").glob("*.json")):
            check(project["adapter"] == "tasks", "不能给旧项目建立第二套任务册")
            check(file.resolve().is_relative_to(base.resolve()), "任务路径越界")
            try:
                task = read(file)
                validate_task(task)
            except ValueError as exc:
                raise ValueError(f"{file.name} {exc}") from exc
            check(task["id"] == file.stem, "文件名和任务编号不一致 " + str(file))
            uid = key + "/" + task["id"]
            yield {
                **task,
                "uid": uid,
                "id": uid,
                "project": key,
                "source": task["id"],
                "branch": project["branch"],
                "book": str(file.relative_to(root)),
                "digest": sha(file),
                "status": "PLANNED",
                "head": None,
                "done": False,
                "revision": "",
                "adapter": "tasks",
            }


def init_project(name, title=None, goal=None, branch=DESTINATION, root=ROOT):
    check(
        SLUG.fullmatch(name)
        and name not in {*BUILTINS, "pay", "ao", "candidate", "prep"},
        "项目名请使用小写单词和连字符",
    )
    check(
        subprocess.run(
            ["git", "check-ref-format", "refs/heads/" + branch], check=False
        ).returncode
        == 0,
        "集成分支名无效",
    )
    check(branch.startswith("integration/"), "请使用专用 integration/* 分支")
    base = root / "docs/projects"
    base.mkdir(parents=True, exist_ok=True)
    dest = base / name
    check(not dest.exists(), "项目目录已存在")
    project = {
        "version": 1,
        "id": name,
        "title": title or name,
        "goal": goal or "创建首张任务之前明确交付目标。",
        "branch": branch,
        "adapter": "tasks",
    }
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        folder = Path(tmp)
        (folder / "tasks").mkdir()
        (folder / "project.json").write_text(dump(project))
        (folder / "README.md").write_text(
            f"# {project['title']}\n\n{project['goal']}\n\n"
            "## 需求\n\n为每种可观察行为分配需求编号，写清适用端和拒绝条件。\n\n"
            "## 决策与验收\n\n记录已确认的取舍、生产入口、回退方法和外部验收条件。\n\n"
            "[工程流程](../../engineering/README.md) · [任务模板](../../engineering/templates/task.json)\n"
        )
        folder.rename(dest)
    return dest


def add_task(key, task, root=ROOT):
    projects = registry(root)
    check(
        key in projects and projects[key]["adapter"] == "tasks",
        "只接受通用项目，旧项目须走原生登记",
    )
    validate_task(task)
    base = root / "docs/projects" / key
    path = base / "tasks" / (task["id"] + ".json")
    check(path.resolve().is_relative_to(base.resolve()), "任务文件越界")
    uid = key + "/" + task["id"]
    known = {c["uid"] for c in authored(projects, root)}
    check(uid not in known and uid not in task["deps"], "重复任务或自引用 " + uid)
    check(
        set(task["deps"]) <= known,
        "新任务须先登记其前置。涉及旧项目的业务需通过正式交接",
    )
    path.parent.mkdir(exist_ok=True)
    with path.open("x", encoding="utf-8") as out:
        out.write(dump(task))
    return uid
