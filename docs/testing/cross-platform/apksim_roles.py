"""Assert the organization role changes on a dedicated APKsim instance."""

import json


def role_screen(action, run, code, *, open_link, tap, wait_for, find, screenshot):
    org, marker = f"Studio{code}", f"Review{code}"
    step = action.removeprefix("relay-role-")
    stage = {"activity": "invite", "limited": "member", "inventory": "admin",
             "denied": "demote", "personal": "remove"}[step]
    receipt = json.loads((run / f"role-{stage}.json").read_text())
    if receipt["name"] != org or receipt["marker"] != marker:
        raise ValueError("wrong synthetic organization")

    def shows_marker(nodes):
        return any(marker in (node.get(key) or "")
                   for node in nodes for key in ("text", "desc", "contentDescription"))

    if step == "activity":
        open_link("account")
        tap("organization menu", "Organization")
        tap("newly joined organization", org)
        wait_for("switched organizations", lambda nodes: find(nodes, ("Create", "Search", "Chief")))
    if step in ("activity", "inventory"):
        open_link("account")
        wait_for("selected organization", lambda nodes: find(nodes, (org,)) and find(nodes, ("Organization",)))
        tap("organization menu", "Organization")
        tap("current settings", "Organization settings")
        wait_for("organization settings", lambda nodes: find(nodes, ("Members",)))
    if step == "activity":
        tap("organization activity", "Activity log")
        wait_for("owner event", lambda nodes: find(nodes, ("Filters",)) and shows_marker(nodes))
    elif step == "limited":
        wait_for("member-only activity on the same screen", lambda nodes:
                 find(nodes, ("Filters",)) and find(nodes, ("Export",)) and not shows_marker(nodes))
    elif step == "inventory":
        tap("organization inventory", "Integrations")
        wait_for("connected app", lambda nodes: find(nodes, ("1 member",)))
    elif step == "denied":
        wait_for("inventory access removed on the same screen", lambda nodes:
                 find(nodes, ("Only owners and admins can view integrations.",))
                 and not find(nodes, ("1 member",)))
    elif step == "personal":
        open_link("account")
        wait_for("remaining organization", lambda nodes:
                 find(nodes, ("Personal",)) and find(nodes, ("Organization",)) and not find(nodes, (org,)))
    screenshot("role-" + step)
