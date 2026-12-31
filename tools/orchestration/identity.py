"""Resolve source names without confusing a provisional X number with a live one."""

import csv

from sources import check


def aliases(cards):
    routes = {}

    def add(name, c):
        if name:
            key = c["id"]
            check(routes.setdefault(name, key) == key, "任务别名冲突 " + name)

    for c in cards.values():
        add(c["id"], c)
        add(c["uid"], c)
        name = c["id"].partition("/")[2]
        if c["project"] == "billing-cny":
            add("billing-cny/" + name, c)
            if c.get("original"):
                add("billing-cny/" + c["original"], c)
        elif c["project"] == "always-on":
            for source in c["source"].split():
                add("super-agent/" + source, c)
        elif c["project"] == "super-agent":
            add("candidate/" + c["draft"], c)
            if c["id"].startswith("ao/"):
                add("always-on/" + name, c)
    return routes


def export_aliases(folder, data):
    with (folder / "aliases.tsv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, delimiter="\t", lineterminator="\n")
        writer.writerow(["查询编号", "稳定身份", "当前映射"])
        for name, key in sorted(data["aliases"].items()):
            writer.writerow([name, data["cards"][key]["uid"], key])
