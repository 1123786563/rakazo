"""Conservative read-only gates. These are propagated annotations, never native edges."""

from collections import Counter

from projects import DESTINATION
from schedule import graph

RESTRICTED = {
    "pnpm-lock.yaml",
    "infra/sandboxes/cubesandbox/template.Dockerfile",
    "apps/mobile/app/(settings)/integrations.tsx",
}


def annotate(cards, *, cutover=None):
    impact = Counter()
    for key in graph(cards):
        c = cards[key]
        gates = {g for d in c["deps"] for g in cards[d]["holds"]}
        if (
            not cutover
            and c.get("adapter") == "tasks"
            and c["branch"] == DESTINATION
            and not c["done"]
        ):
            gates.add("joint-handoff")
        if c["status"] == "UNREGISTERED":
            gates.add("native-registration")
            if c["source"] == "TASK-3025":
                gates.add("pilot-restart")
            if RESTRICTED.intersection(c["paths"]):
                gates.add("writer-compatibility")
            if c["phase"] in ("交接后", "负责人凭据"):
                gates.add("upstream-handoff")
            if c["phase"] == "负责人凭据":
                gates.add("owner-proof")
        if c.get("dispatchHold"):
            gates.add("dispatch-hold")
        if c["status"] == "M3_OFF":
            gates.add("M3")
        c["holds"] = sorted(gates)
        impact.update(gates)
    return dict(impact)


def first_wave(packs):
    # Prioritize live blockers from both lines before speculative downstream work.
    return sorted(packs, key=lambda p: (not p["focus"], -p["priority"], p["id"]))
