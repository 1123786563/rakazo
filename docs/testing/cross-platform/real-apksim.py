#!/usr/bin/env python3
"""Drive a dedicated headless APKsim instance with private local QA fixtures."""
import argparse
from contextlib import contextmanager
import fcntl
from hashlib import file_digest
from urllib.parse import urlsplit
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

CLI = ["android", "apksim", "--"]
ENV = dict(os.environ, ANDROID_CLI_APKSIM="1")


class CheckFailed(Exception):
    pass


def sim(*args):
    # Report the command, never its arguments (which can include a password).
    operation = args[0]
    if operation == "ctl" or (operation == "input" and args[2] in ("tap", "swipe", "key", "text")):
        operation += f" {args[2]}"
    started = time.monotonic()
    try:
        result = subprocess.run(
            [*CLI, *args], env=ENV, capture_output=True, text=True, timeout=15
        )
    except subprocess.TimeoutExpired:
        raise CheckFailed(f"apksim {operation} timed out") from None
    if result.returncode:
        elapsed = time.monotonic() - started
        raise CheckFailed(f"apksim {operation} failed after {elapsed:.1f}s (status {result.returncode})")
    return result.stdout


def control(*args):
    return sim("ctl", INSTANCE, *args)


def send_input(*args):
    sim("input", INSTANCE, *args)


def elements(value):
    if isinstance(value, list):
        for entry in value:
            yield from elements(entry)
    elif isinstance(value, dict):
        if value.get("shown") is not False and not value.get("hidden") and not value.get("off-screen"):
            yield value
            for child in value.values():
                yield from elements(child)


def bounds(node):
    if node.get("visible") is False or node.get("visibleToUser") is False:
        return None
    raw = node.get("boundsInScreen") or node.get("screenBounds") or node.get("bounds")
    if isinstance(raw, str):
        raw = [int(value) for value in re.findall(r"-?\d+", raw)]
    if isinstance(raw, dict):
        raw = [raw.get(key) for key in ("left", "top", "right", "bottom")]
    if isinstance(raw, list) and len(raw) == 4 and all(isinstance(x, int) for x in raw):
        if raw[2] > raw[0] and raw[3] > raw[1]:
            return raw
    return None


def matches(node, labels, resource=None):
    keys = ("text", "label", "hint", "hintText", "contentDescription", "contentDesc", "content-desc", "desc")
    if any(node.get(key) in labels for key in keys):
        return True
    ids = ("resourceId", "resource-id", "testID", "tag")
    return resource is not None and any(
        isinstance(node.get(key), str) and node[key].rsplit("/", 1)[-1] == resource
        for key in ids
    )


def read_tree():
    try:
        return visible_nodes(json.loads(control("dump-views")))
    except (KeyError, TypeError, ValueError):
        raise CheckFailed("invalid view tree from apksim ctl dump-views") from None


def visible_nodes(tree):
    # Scroll containers in APKsim can expose children entirely outside the display.
    width, height = tree["display"]["width"], tree["display"]["height"]
    visible = []
    for node in elements(tree):
        rect = bounds(node)
        if not rect:
            continue
        left, top, right, bottom = rect
        left, top = max(left, 0), max(top, 0)
        right, bottom = min(right, width), min(bottom, height)
        if right > left and bottom > top:
            visible.append({**node, "boundsInScreen": [left, top, right, bottom]})
    return visible


def screenshot(name):
    path = HERE / f"{name}.png"
    sim("screenshot", INSTANCE, str(path))
    with path.open("rb") as image:
        if image.read(8) != b"\x89PNG\r\n\x1a\n":
            raise CheckFailed("APKsim did not save a PNG")


def find(tree, labels, resource=None):
    return [
        rect for node in tree
        if matches(node, labels, resource) and (rect := bounds(node))
    ]


def wait_for(description, predicate, seconds=45):
    deadline = time.monotonic() + seconds
    while True:
        result = predicate(read_tree())
        if result:
            return result
        if time.monotonic() >= deadline:
            raise CheckFailed(f"timed out waiting for {description}")
        time.sleep(0.6)


def tap(description, *labels, resource=None):
    left, top, right, bottom = wait_for(
        description, lambda nodes: find(nodes, labels, resource)
    )[0]
    send_input("tap", str((left + right) // 2), str((top + bottom) // 2))


def enter(value):
    send_input("text", value)


def local_server_visible(tree):
    return find(tree, SERVERS) or (
        find(tree, ("Custom server", "自定义服务器"))
        and find(tree, (urlsplit(URL).netloc,))
    )


def configure():
    tree = read_tree()
    if local_server_visible(tree):
        return
    if not find(tree, ("Save", "保存")):
        existing = tuple(
            node["text"] for node in tree
            if isinstance(node.get("text"), str)
            and node["text"].startswith(("Custom server ", "自定义服务器 "))
        )
        tap("custom server", "Use a custom server", "使用自定义服务器", *existing)
    tap("server address", "Server", "服务器", resource="server-address")
    send_input("key", "CTRL+A", "DEL")
    enter(URL)
    wait_for("typed loopback URL", lambda tree: find(tree, (URL,)))
    tap("save server address", "Save", "保存")
    def saved_or_unreachable(nodes):
        if find(nodes, ("Could not reach that server",)):
            raise CheckFailed(f"server form reached with {URL}; app reports Could not reach that server")
        return local_server_visible(nodes)

    wait_for("saved loopback server", saved_or_unreachable, 15)


def timezone_prompt(nodes):
    return any(re.fullmatch(r"Switch to .+ time[?]", node.get("text") or "") for node in nodes)


def support_prompt(nodes):
    return find(nodes, ("Support Rakazo", "支持 Rakazo")) and find(nodes, ("Not now", "暂不"))


def dismiss_optional_prompt(screen):
    if timezone_prompt(screen):
        # A second client can settle the prompt while Android is still positioning the actions.
        last = None
        def ready(nodes):
            nonlocal last
            if not timezone_prompt(nodes):
                return nodes
            keep = find(nodes, ("Keep",))
            if keep and keep == last and find(nodes, ("Switch",)):
                return nodes
            last = keep
        screen = wait_for("stable timezone action or settled prompt", ready)
        if timezone_prompt(screen):
            tap_rect(find(screen, ("Keep",))[0])
            screen = wait_for("closed timezone prompt", lambda nodes: nodes if not timezone_prompt(nodes) else None)
    if support_prompt(screen):
        tap("dismiss optional support prompt", "Not now", "暂不")
        wait_for("dismissed support prompt", lambda nodes: not support_prompt(nodes))


def open_chat(bot):
    composer = (f"Message {bot}", f"给 {bot} 发消息")
    # The inbox can draw before the account prompts. Revisit a row only after a modal intervened.
    opened = False
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        screen = read_tree()
        if timezone_prompt(screen) or support_prompt(screen):
            dismiss_optional_prompt(screen)
            opened = False
        elif find(screen, composer):
            return composer
        elif not opened and (row := find(screen, (bot,))):
            tap_rect(row[0])
            opened = True
        else:
            time.sleep(0.6)
    raise CheckFailed("timed out waiting for a chat composer without account prompts")


def prepare_login():
    configure()
    tree = read_tree()
    if find(tree, ("Continue with email", "通过邮箱继续")):
        tap("email sign-in entry", "Continue with email", "通过邮箱继续")
    signup = ("Sign up for Rakazo", "注册 Rakazo", "Create your account", "创建你的账户")
    signin = ("Sign in to Rakazo", "登录 Rakazo", "Welcome back", "欢迎回来")
    screen = wait_for("email form", lambda nodes: nodes if find(nodes, (*signup, *signin)) else None)
    if find(screen, signup):
        tap("switch from sign-up to sign-in", "Sign in", "登录")
    wait_for("sign-in form on verified loopback server",
             lambda nodes: find(nodes, signin) and local_server_visible(nodes))


def tap_rect(rect):
    left, top, right, bottom = rect
    send_input("tap", str((left + right) // 2), str((top + bottom) // 2))


def login(account, before="server-before-login"):
    prepare_login()
    screenshot(before)
    for index, key in enumerate(("email", "password")):
        fields = sorted(
            (node for node in read_tree()
             if "selection" in node and node.get("focusable") and bounds(node)),
            key=lambda node: bounds(node)[1],
        )
        if len(fields) != 2:
            raise CheckFailed("expected two editable sign-in fields")
        field = fields[index]
        tap_rect(bounds(field))
        wait_for("focused sign-in field", lambda nodes: any(
            node.get("resourceId") == field.get("resourceId")
            and "selection" in node and node.get("focused") is True for node in nodes
        ))
        send_input("key", "CTRL+A", "DEL")
        enter(account[key])
        if key == "email":
            wait_for("exact email input", lambda nodes: find(nodes, (account["email"],)))
    candidates = find(read_tree(), ("Sign in", "登录"))
    if not candidates:
        raise CheckFailed("sign-in button is missing")
    tap_rect(max(candidates, key=lambda rect: rect[1]))


def goal_trial():
    tap("activity", "Activity")
    wait_for("trial available", lambda nodes: find(nodes, ("New goal",)))
    screenshot("01-goal-entry")
    tap("create goal", "New goal")
    choose = ("Choose a private chat", "CHOOSE A PRIVATE CHAT")
    wait_for("private chat picker", lambda nodes: find(nodes, choose))
    tap("private chat", "Chief")
    denied = ("No authorized sources available in this chat.",)
    wait_for("no source permission", lambda nodes: find(nodes, denied)
             and find(nodes, ("Try again",)) and find(nodes, ("Cancel",)))
    screenshot("02-no-sources")
    tap("close error", "Cancel")
    wait_for("returned to picker", lambda nodes: not find(nodes, denied) and find(nodes, choose))
    tap("close picker", "Cancel")
    wait_for("returned to activity", lambda nodes: not find(nodes, choose) and find(nodes, ("New goal",)))


def smoke(message):
    screenshot("01-signed-in")
    tap("create menu", "Create")
    tap("new bot", "New bot")
    # Android's already focused name field exposes no hint in APKsim.
    def name_field(nodes):
        fields = [node for node in nodes if "selection" in node and node.get("focused")]
        if find(nodes, ("New bot",)) and find(nodes, ("Cancel",)) and len(fields) == 1:
            return fields[0]

    wait_for("empty focused name field", lambda nodes: (field := name_field(nodes)) and not field.get("text"))
    enter("Smoke")
    wait_for("entered bot name", lambda nodes: (field := name_field(nodes)) and field.get("text") == "Smoke")
    send_input("key", "ENTER")
    editor = ("Message Smoke",)
    tap("Smoke composer", *editor)
    enter(message)
    wait_for("exact message in composer", lambda nodes: any(
        "selection" in node and node.get("focused") and node.get("text") == message for node in nodes
    ))
    with (HERE / "send-attempt").open("x"):
        pass
    tap("send", "Send")
    wait_for("one sent message above empty composer", lambda nodes: (
        len(exact_visible_text(nodes, message)) == 1 and not find(nodes, ("Send",))
        and precedes(exact_visible_text(nodes, message), find(nodes, editor))
    ))
    screenshot("02-sent")
    tap("chat actions", "Chat actions")
    tap("profile", "View profile")
    tap("computer settings", "Computer")
    release = ("Hand back control",)
    close = ("Close computer",)
    def toolbar_release(nodes):
        # The profile under the screen also exposes a release action.
        return next((button for button in find(nodes, release)
                     for x, top, _, bottom in find(nodes, close)
                     if button[2] <= x and button[1] < bottom and button[3] > top), None)

    for action, holding, released in (
        (close, "03-holding", "04-closed"),
        (release, "05-holding-again", "06-released"),
    ):
        tap("take control", "Take control")
        wait_for("holding control in the screen toolbar", toolbar_release, 90)
        screenshot(holding)
        if action == close:
            tap("close computer", *close)
        else:
            tap_rect(wait_for("hand back control in the screen toolbar", toolbar_release))
        wait_for("released control", lambda nodes: find(nodes, ("Take control",))
                 and not find(nodes, release + close))
        screenshot(released)


def scroll_to(labels):
    for _ in range(6):
        tree = json.loads(control("dump-views"))
        screen = visible_nodes(tree)
        if timezone_prompt(screen) or support_prompt(screen):
            dismiss_optional_prompt(screen)
            continue
        if find(screen, labels):
            return
        x = str(tree["display"]["width"] // 2)
        height = tree["display"]["height"]
        send_input("swipe", x, str(height * 4 // 5), x, str(height // 5), "420")
    raise CheckFailed("settings item did not scroll into view")


def organizations():
    # APKsim cannot run the Android instrumentation used by .maestro/organizations.yaml.
    def type_work():
        def focused(nodes, expected):
            fields = [node for node in nodes if "selection" in node and node.get("focused")]
            return len(fields) == 1 and (fields[0].get("text") or "") == expected
        wait_for("empty organization field", lambda nodes: focused(nodes, ""))
        enter("Work")
        wait_for("entered organization name", lambda nodes: focused(nodes, "Work"))

    def pick(old, new):
        # APKsim exposes the inbox behind the native popup. "Work" is also a
        # section title, and "Personal" is on the personal bot rows.
        choices = ("All organizations", "Personal", "Work")
        before = read_tree()
        original = {label: find(before, (label,)) for label in choices}
        tap("organization filter", f"Filter by organization, {old}")
        def option(nodes):
            menu = {label: [rect for rect in find(nodes, (label,)) if rect not in original[label]]
                    for label in choices}
            return menu[new][0] if all(menu.values()) else None
        rect = wait_for("organization filter options", option)
        if old == "Work":
            screenshot("43-organization-menu")
        tap_rect(rect)
        wait_for("filtered inbox", lambda nodes:
                 find(nodes, (f"Filter by organization, {new}",)) and
                 bool(find(nodes, ("Researcher",))) == (new == "Personal"))

    wait_for("original personal bot", lambda nodes: find(nodes, ("Researcher",)))
    open_link("account")
    tap("organization menu", "Organization")
    wait_for("create organization action", lambda nodes: find(nodes, ("New organization",)))
    screenshot("40-account-organization")
    tap("new organization", "New organization")
    type_work()
    screenshot("41-new-organization")
    send_input("key", "ENTER")
    wait_for("both organizations", lambda nodes:
             find(nodes, ("Filter by organization, All organizations",)) and find(nodes, ("Researcher",)))
    pick("All organizations", "Work")
    screenshot("42-organization-inbox")
    pick("Work", "Personal")
    screenshot("44-organization-switched")
    pick("Personal", "Work")
    open_link("account")
    wait_for("new organization selected", lambda nodes: find(nodes, ("Work",)) and find(nodes, ("Organization",)))
    tap("organization menu", "Organization")
    tap("organization settings", "Organization settings")
    wait_for("settings for Work", lambda nodes: find(nodes, ("Work",)))
    scroll_to(("Delete organization",))
    screenshot("45-organization")
    tap("confirm deletion of Work", "Delete organization")
    type_work()
    screenshot("46-organization-delete-confirm")
    scroll_to(("Delete",))
    tap("delete test organization", "Delete")
    wait_for("unfiltered original inbox", lambda nodes: find(nodes, ("Researcher",)) and not any(
        str(node.get(key, "")).startswith("Filter by organization")
        for node in nodes for key in ("desc", "contentDescription", "text")
    ))
    screenshot("47-restored")


def run_native(apk, run, flow):
    prefix, email = {
        "goal-trial": ("goals-ui", r"pilot[a-f0-9]{12}"),
        "smoke": ("mobile-smoke-android", r"rakazo-smoke-[a-f0-9]{10}"),
        "organizations": ("org-qa", r"org[a-f0-9]{12}"),
    }[flow]
    if not re.fullmatch(prefix + r"\.[A-Za-z0-9]+", run.name) or URL != "http://127.0.0.1:3110":
        raise CheckFailed("use the isolated native QA server")
    account = json.load(sys.stdin)
    if not re.fullmatch(email + r"@example\.test", account["email"]):
        raise CheckFailed("expected a synthetic native QA account")
    if flow == "smoke" and not re.fullmatch(r"Mobile[a-f0-9]{8}", account["message"]):
        raise CheckFailed("expected a synthetic mobile smoke message")
    HERE.mkdir()
    try:
        control("ping")
    except CheckFailed:
        pass
    else:
        raise CheckFailed("use a new, dedicated native QA instance")
    launch(apk)
    signed_in = False
    try:
        login(account)
        wait_for("signed-in inbox", lambda nodes: find(nodes, ("Chief",)) and find(nodes, ("Activity",)))
        signed_in = True
        dismiss_optional_prompt(read_tree())
        if flow == "goal-trial":
            goal_trial()
        elif flow == "organizations":
            organizations()
        else:
            smoke(account["message"])
    except CheckFailed:
        if signed_in:
            try:
                screenshot("failure")
                (HERE / "failure.json").write_text(json.dumps(read_tree(), ensure_ascii=False))
            except CheckFailed as error:
                print(f"Could not capture failure evidence: {error}", file=sys.stderr)
        raise
    finally:
        failure = sys.exception()
        try:
            control("quit")
        except CheckFailed as error:
            if not failure:
                raise
            print(f"Could not quit APKsim: {error}", file=sys.stderr)


def precedes(first, second):
    return any(a[3] <= b[1] for a in first for b in second)


def exact_visible_text(tree, value):
    # APKsim includes a virtual accessibility mirror for each rendered React Native text view.
    return [rect for node in tree if not node.get("virtual")
            and node.get("text") == value and (rect := bounds(node))]


def check_reply(composer, phone, expected):
    def matches_order(tree):
        outgoing = exact_visible_text(tree, phone)
        reply = exact_visible_text(tree, expected)
        return (len(outgoing) == len(reply) == 1
                and precedes(outgoing, reply)
                and precedes(reply, find(tree, composer)))

    wait_for("exact new reply below outgoing message", matches_order, 180)


def send(composer, previous, phone, expected):
    def previous_reply(tree):
        history = exact_visible_text(tree, previous)
        return len(history) == 1 and precedes(history, find(tree, composer))

    wait_for("exact previous-client reply above composer", previous_reply)
    tree = read_tree()
    if find(tree, (expected, phone)):
        raise CheckFailed("test message or expected new reply is already visible")
    submit_once(tree, composer, phone)
    check_reply(composer, phone, expected)
    screenshot("live")


def submit_once(tree, composer, phone):
    editors = [node for node in tree if "selection" in node and matches(node, composer) and bounds(node)]
    if len(editors) != 1 or editors[0].get("text"):
        raise CheckFailed("expected one empty chat composer")
    screenshot("previous-client")
    editor = editors[0]
    tap_rect(bounds(editor))

    def focused_composer(nodes):
        return next((node for node in nodes
                     if node.get("resourceId") == editor.get("resourceId")
                     and "selection" in node and node.get("focused") is True
                     and bounds(node)), None)

    wait_for("focused chat composer", focused_composer)
    enter(phone)
    wait_for("exact focused composer input", lambda nodes: (
        (field := focused_composer(nodes)) and field.get("text") == phone
    ))
    # Seal the attempt before tapping. A timeout cannot authorize a retry.
    with (HERE / "send-attempt").open("x"):
        pass
    tap("send", "Send", "发送")


def restart(apk):
    control("quit")
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            control("ping")
        except CheckFailed:
            break
        time.sleep(0.2)
    else:
        raise CheckFailed("instance did not quit")

    launch(apk, installed=True)


def library_path():
    # This macOS pack ships the Android system libraries under their host names.
    packs = Path.home() / ".android/cli/packs"
    libraries = list(packs.glob("*/apksim/lib/apksim/host/lib64"))
    selected = os.environ.get("APKSIM_HOST_LIB64")
    if selected:
        libraries = [Path(selected).resolve(strict=True)]
    if len(libraries) != 1:
        raise CheckFailed("set APKSIM_HOST_LIB64 to this APKsim pack's host/lib64 directory")
    base = libraries[0]
    aliases = HERE / "bionic-aliases"
    aliases.mkdir(exist_ok=True)
    if aliases.is_symlink():
        raise CheckFailed("library aliases must stay in this run")
    for source in [*(base / "droidsim/bionic").glob("*.dylib"), base / "liblog.dylib"]:
        link = aliases / source.with_suffix(".so").name
        if not link.is_symlink():
            link.symlink_to(source.resolve(strict=True))
        if not link.samefile(source):
            raise CheckFailed("APKsim pack changed during this run")
    return str(aliases)


def launch(apk, *, installed=False):
    if not apk.is_file():
        raise CheckFailed("QA APK is missing")
    try:
        control("ping")
    except CheckFailed:
        pass
    else:
        return
    os.umask(0o077)
    launch_env = dict(ENV)
    renderer = os.environ.get("APKSIM_RENDERER", "auto")
    if renderer not in ("auto", "software"):
        raise CheckFailed("expected an auto or software renderer")
    if sys.platform == "darwin":
        launch_env["LD_LIBRARY_PATH"] = library_path()
    # A restart must exercise the existing install and its retained app data.
    target = ["run", "com.rakazo.app"] if installed else [str(apk)]
    with (HERE / f"launch-{time.time_ns()}.log").open("xb") as log:
        process = subprocess.Popen(
            [*CLI, *target, "--instance", INSTANCE, "--headless", "--renderer", renderer],
            env=launch_env, stdin=subprocess.DEVNULL, stdout=log,
            stderr=subprocess.STDOUT, start_new_session=True,
        )
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise CheckFailed(f"relaunch exited ({process.returncode})")
        try:
            # The control socket answers ping before Android has a window to inspect.
            if read_tree():
                return
        except CheckFailed:
            pass
        time.sleep(0.5)
    raise CheckFailed("APKsim did not expose a visible activity before the launch deadline")


def open_link(route):
    sim("am", "--instance", INSTANCE, "start", "-W", "-a", "android.intent.action.VIEW",
        "-d", f"rakazo:///{route}", "-n", "com.rakazo.app/.MainActivity")


def sign_out(code):
    open_link("account")
    labels = ("Sign out", "退出登录")
    wait_for("account settings", lambda nodes: find(nodes, (*labels, "Settings", "设置")))
    scroll_to(labels)
    tap("end this session", *labels)
    wait_for("signed out", lambda nodes: find(nodes, (
        "Sign in to Rakazo", "登录 Rakazo", "Welcome back", "欢迎回来",
    )) and not find(nodes, (f"Sync{code}", f"Retained{code}", "Message Chief", "给 Chief 发消息")))
    screenshot("signed-out")


def relay(action, apk, run):
    if not re.fullmatch(r"relay-qa\.[A-Za-z0-9]+", run.name) or URL != "http://127.0.0.1:3197":
        raise CheckFailed("use the dedicated Android relay origin")
    plan = json.loads((run / "plan.json").read_text())
    code = plan["code"]
    if not re.fullmatch("[a-f0-9]{6}", code) or INSTANCE != f"rakazo-qa-relay-{code}":
        raise CheckFailed("unexpected reconnect run or instance")
    bot = f"Relay{code}"
    composer = (f"Message {bot}", f"给 {bot} 发消息")
    marker = f"Gapandroid{code}"

    def seen(text):
        def visible(nodes):
            rows = exact_visible_text(nodes, text)
            return len(rows) == 1 and precedes(rows, find(nodes, composer))
        wait_for("one exact message above the composer", visible)

    def preview_file():
        body = f"Sample{code}"
        def file_card(nodes):
            names = exact_visible_text(nodes, f"📎 Proof{code}.txt")
            sizes = exact_visible_text(nodes, f"{len(body)} B")
            if len(names) == len(sizes) == 1 and names[0][0] == sizes[0][0] and precedes(names, sizes):
                return names[0]

        tap_rect(wait_for("uploaded file and size", file_card))
        wait_for("exact attachment body", lambda nodes: find(nodes, (body,)))
        screenshot("preview")

    if action == "relay-launch":
        # Reopen only a previous, stopped instance. The failed step still needs to run.
        if not (HERE / "actions.jsonl").exists():
            raise CheckFailed("initial login is required before recovery")
        try:
            control("ping")
        except CheckFailed:
            launch(apk, installed=True)
        else:
            raise CheckFailed("refusing to replace an active QA instance")
    elif action in ("relay-login", "relay-confirm-login", "relay-return"):
        account = json.loads((run / "private/account.json").read_text())
        if not re.fullmatch(r"qa[a-f0-9]{16}@example\.test", account["email"]):
            raise CheckFailed("expected a synthetic relay account")
        if action == "relay-login":
            launch(apk)
            login(account)
        elif action == "relay-return":
            if not (run / "account-changed.json").is_file():
                raise CheckFailed("verify the Web password change first")
            restart(apk)
            wait_for("signed out on restart", lambda nodes:
                     local_server_visible(nodes)
                     and find(nodes, ("Sign in to Rakazo", "登录 Rakazo", "Welcome back", "欢迎回来"))
                     and not find(nodes, (*composer, f"Browser{code}")), 60)
            login(account, before="expired")
        else:
            if (HERE / "actions.jsonl").exists() or (HERE / "send-attempt").exists():
                raise CheckFailed("login or send already recorded")
            with (HERE / "server-before-login.png").open("rb") as before:
                if before.read(8) != b"\x89PNG\r\n\x1a\n":
                    raise CheckFailed("missing pre-login server evidence")
            # A crash after authentication must not submit a second set of credentials.
            try:
                control("ping")
            except CheckFailed:
                launch(apk, installed=True)
            wait_for("signed-in relay account", lambda nodes:
                     (find(nodes, (bot,)) and find(nodes, ("Chief",)))
                     or (find(nodes, composer) and exact_visible_text(nodes, f"Browser{code}")))
        open_chat(bot)
        seen(f"Browser{code}")
        screenshot("returned" if action == "relay-return" else "web-message")
    elif action == "relay-send":
        seen(f"Browser{code}")
        prompt = f"Android{code}"
        submit_once(read_tree(), composer, prompt)
        seen(prompt)
        screenshot("sent")
    elif action == "relay-retry":
        restart(apk)
        open_chat(bot)
        seen(f"Android{code}")
        if find(read_tree(), ("Send", "发送")):
            raise CheckFailed("a draft remains after the accepted send")
        screenshot("recovered-send")
    elif action == "relay-restore":
        label = f"Sync{code}"
        composer = (f"Message {label}", f"给 {label} 发消息")
        for stage in ("live-update", "restored"):
            if stage == "restored":
                restart(apk)
                open_chat(label)
            seen(f"Gapweb{code}")
            tree = read_tree()
            phone = exact_visible_text(tree, f"Android{code}")
            desktop = exact_visible_text(tree, f"Gapweb{code}")
            if len(phone) != 1 or len(desktop) != 1 or not precedes(phone, desktop):
                raise CheckFailed("the phone message must precede the desktop reply")
            screenshot(stage)
    elif action == "relay-end-session":
        restart(apk)
        wait_for("only Chief after deleting the renamed chat", lambda nodes:
                 find(nodes, ("Chief",)) and not find(nodes, (bot, f"Sync{code}")))
        screenshot("removed-after-restart")
        composer = open_chat("Chief")
        seen(f"Retained{code}")
        screenshot("retained")
        sign_out(code)
    elif action == "relay-offline":
        seen(f"Gapios{code}")
        if exact_visible_text(read_tree(), marker):
            raise CheckFailed("the offline device has already received the new message")
        screenshot("offline")
    elif action == "relay-read":
        seen(marker)
        screenshot("live-catch-up")
    elif action == "relay-reopen":
        restart(apk)
        open_chat(bot)
        seen(marker)
        screenshot("restored-catch-up")
    elif action == "relay-rename":
        composer = (f"Message Sync{code}", f"给 Sync{code} 发消息")
        seen(marker)
        screenshot("renamed")
    elif action == "relay-before-remove":
        extra = json.loads((run / "remove.json").read_text())
        if not all(re.fullmatch(r"[a-zA-Z0-9_-]+", extra[key]) for key in ("spaceId", "botId")):
            raise CheckFailed("unexpected deletion fixture")
        label = f"Clean{code}"
        composer = (f"Message {label}", f"给 {label} 发消息")
        open_link(f"thread?spaceId={extra['spaceId']}&botId={extra['botId']}&name={label}")
        seen(f"Transient{code}")
        screenshot("before-remove")
    elif action in ("relay-removed", "relay-restored"):
        if action == "relay-restored":
            restart(apk)
        deleted = (f"Clean{code}", f"Transient{code}", f"Message Clean{code}", f"给 Clean{code} 发消息")
        wait_for("inbox without the deleted chat", lambda nodes:
                 find(nodes, (f"Sync{code}",)) and find(nodes, ("Chief",)) and not find(nodes, deleted), 60)
        if action == "relay-removed":
            screenshot("removed")
        else:
            screenshot("removed-after-restart")
            composer = open_chat("Chief")
            seen(f"Retained{code}")
            screenshot("retained")
    elif action == "relay-sign-out":
        sign_out(code)
    elif action == "relay-file":
        composer = open_chat(f"Sync{code}")
        seen(f"File{code}")
        preview_file()
    elif action in ("relay-authorized", "relay-revoked"):
        shared = json.loads((run / "shared.json").read_text())
        if (shared["name"] != f"Access{code}" or shared["text"] != f"Shared{code}"
                or not all(re.fullmatch(r"[a-zA-Z0-9_-]+", shared[key]) for key in ("spaceId", "botId"))):
            raise CheckFailed("unexpected shared chat")
        label = shared["name"]
        composer = (f"Message {label}", f"给 {label} 发消息")
        link = f"thread?spaceId={shared['spaceId']}&botId={shared['botId']}&name={label}"

        def no_access(nodes):
            return not find(nodes, (*composer, shared["text"], f"Sample{code}",
                                    f"Proof{code}.txt", f"📎 Proof{code}.txt"))

        if action == "relay-revoked":
            wait_for("shared thread removed", no_access)
            if shared.get("file"):
                screenshot("shared-closed")
        open_link(link)
        if action == "relay-authorized":
            seen(shared["text"])
            screenshot("authorized")
            if shared.get("file"):
                preview_file()
        else:
            denied = ("Could not switch spaces", "Could not open this chat", "无法切换空间", "无法打开此聊天")
            wait_for("old chat link rejected", lambda nodes: no_access(nodes) and find(nodes, denied))
            screenshot("revoked")
            tap("personal inbox", "Return to inbox", "返回收件箱")
            wait_for("only personal bot retained", lambda nodes: find(nodes, (f"Sync{code}",))
                     and not find(nodes, (label,)))
            screenshot("personal")
    elif action.startswith("relay-role-"):
        from apksim_roles import role_screen

        try:
            role_screen(action, run, code, open_link=open_link, tap=tap,
                        wait_for=wait_for, find=find, screenshot=screenshot)
        except ValueError as error:
            raise CheckFailed(str(error)) from None
    elif action == "relay-quit":
        control("quit")
    else:
        raise CheckFailed("unknown relay operation")


@contextmanager
def bound_action(apk, action, start):
    HERE.mkdir(exist_ok=True)
    if HERE.is_symlink():
        raise CheckFailed("Android evidence directory must be inside the QA run")
    with apk.open("rb") as artifact:
        binding = {"instance": INSTANCE, "server": URL, "apkSha256": file_digest(artifact, "sha256").hexdigest()}
    with (HERE / "driver.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        record = HERE / "instance.json"
        if not record.exists():
            if action not in ("launch", "relay-login"):
                raise CheckFailed("launch the dedicated instance first")
            try:
                control("ping")
            except CheckFailed:
                pass
            else:
                raise CheckFailed("the instance is already running outside this QA run")
            with record.open("x") as handle:
                json.dump(binding, handle)
        if json.loads(record.read_text()) != binding:
            raise CheckFailed("QA instance, server or APK differs from the launch binding")

        with (HERE / "attempts.jsonl").open("a") as attempts:
            attempts.write(json.dumps(action) + "\n")
        yield
        with (HERE / "actions.jsonl").open("a") as log:
            log.write(json.dumps({
                "action": action,
                "endedAtMs": time.time_ns() // 1_000_000,
                "elapsedMs": round((time.monotonic() - start) * 1000),
                **binding,
            }) + "\n")


def main():
    global HERE, INSTANCE, URL, SERVERS
    start = time.monotonic()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("launch", "login", "confirm-login", "inspect", "send", "restart", "verify",
                     "goal-trial", "smoke", "organizations", "relay-login", "relay-send", "relay-offline", "relay-read", "relay-reopen",
                     "relay-rename", "relay-authorized", "relay-revoked", "relay-file", "relay-before-remove",
                     "relay-removed", "relay-restored", "relay-sign-out", "relay-quit",
                     "relay-retry", "relay-restore", "relay-end-session", "relay-confirm-login",
                     "relay-role-activity", "relay-role-limited", "relay-role-inventory",
                     "relay-role-denied", "relay-role-personal", "relay-launch", "relay-return"))
    parser.add_argument("--run", required=True, type=Path, help="dedicated local QA directory")
    parser.add_argument("--instance", required=True, help="dedicated rakazo-qa-* instance")
    parser.add_argument("--url", required=True, help="explicit HTTP IPv4 loopback origin and port")
    parser.add_argument("--apk", required=True, type=Path)
    args = parser.parse_args()
    INSTANCE, URL = args.instance, args.url
    if not re.fullmatch(r"rakazo-qa-[a-z0-9-]+", INSTANCE):
        parser.error("a dedicated rakazo-qa-* instance is required")
    origin = urlsplit(URL)
    if origin.scheme != "http" or not origin.port or URL != f"http://127.0.0.1:{origin.port}":
        parser.error("supply an explicit HTTP 127.0.0.1 origin")
    SERVERS = (f"Custom server {origin.netloc}", f"自定义服务器 {origin.netloc}")
    run = args.run.resolve(strict=True)
    if run.parent != Path(".tmp").resolve():
        raise CheckFailed("run must be a local QA directory")
    apk = args.apk.resolve(strict=True)
    os.umask(0o077)
    HERE = run / "android"
    if args.action.startswith("relay-"):
        if not re.fullmatch(r"relay-qa\.[A-Za-z0-9]+", run.name):
            raise CheckFailed("expected a local reconnect run")
        with bound_action(apk, args.action, start):
            return relay(args.action, apk, run)
    if args.action in ("goal-trial", "smoke", "organizations"):
        return run_native(apk, run, args.action)
    if not re.fullmatch(r"real-agent\.[A-Za-z0-9]+", run.name):
        raise CheckFailed("run must be a local real-agent QA directory")
    account = json.loads((run / "private/account.json").read_text())
    if account["bot"] != "Chief" or not re.fullmatch(r"qa[a-f0-9]+@example\.test", account["email"]):
        raise CheckFailed("expected the synthetic account from the test server")
    rounds = {row["client"]: row for row in json.loads((run / "rounds.json").read_text())}
    previous = rounds["ios"]["expectedReply"]
    prompt, expected = (rounds["android"][key] for key in ("prompt", "expectedReply"))
    if (not re.fullmatch(r"[A-Za-z0-9]+(?: [A-Za-z0-9]+)*", prompt)
            or any(not re.fullmatch(r"[A-Za-z0-9]+", value) for value in (previous, expected))
            or previous == expected or expected in prompt or previous in prompt):
        raise CheckFailed("invalid synthetic Android or iOS fixture")

    with bound_action(apk, args.action, start):
        bot = account["bot"]
        if args.action == "launch":
            launch(apk)
        elif args.action in ("login", "confirm-login"):
            recovering = args.action == "confirm-login"
            if recovering:
                # A process may exit after authentication, before the inbox is drawn.
                # Require evidence from both sides of that interruption without re-submitting.
                if (HERE / "login.json").exists() or (HERE / "send-attempt").exists():
                    raise CheckFailed("login or send already recorded")
                with (HERE / "server-before-login.png").open("rb") as before:
                    if before.read(8) != b"\x89PNG\r\n\x1a\n":
                        raise CheckFailed("missing pre-login server evidence")
                if len(json.loads((run / "sends.json").read_text())) not in (2, 3):
                    raise CheckFailed("expected a prior desktop turn and no Android send")
            else:
                login(account)
            open_chat(bot)
            if recovering:
                visible = read_tree()
                if not any(len(exact_visible_text(visible, rounds[client]["expectedReply"])) == 1
                           for client in ("desktop", "ios")):
                    raise CheckFailed("missing this run's previous-client reply")
                screenshot("recovered-login")
            (HERE / "login.json").write_text(json.dumps({
                **json.loads((HERE / "instance.json").read_text()),
                "customServerVerifiedBeforeCredentials": True,
                "personalChatComposerVisible": True, "recoveredAfterLogin": recovering,
            }, indent=2) + "\n")
        elif args.action == "restart":
            restart(apk)
            open_chat(bot)
        else:
            composer = (f"Message {bot}", f"给 {bot} 发消息")
            if not (HERE / "login.json").is_file():
                raise CheckFailed("verified local login receipt is missing")
            wait_for("personal chat composer", lambda nodes: find(nodes, composer))
            if args.action == "inspect":
                tree = read_tree()
                if not find(tree, (bot,)) or not find(tree, composer):
                    raise CheckFailed("chat title or composer is missing")
                report = {
                    "chatTitleVisible": True,
                    "composerVisible": True,
                    "composerEmpty": any("selection" in node and not node.get("text")
                                         and matches(node, composer) and bounds(node) for node in tree),
                    "previousReplyVisibleCount": len(exact_visible_text(tree, previous)),
                    "androidPromptVisibleCount": len(exact_visible_text(tree, prompt)),
                    "androidReplyVisibleCount": len(exact_visible_text(tree, expected)),
                }
                (HERE / "inspect.json").write_text(json.dumps(report, indent=2) + "\n")
            elif args.action == "send":
                accepted = json.loads((run / "sends.json").read_text())
                if len(accepted) != 3 or len(set(accepted)) != 3:
                    raise CheckFailed("Android requires three distinct prior sends")
                if (HERE / "send-attempt").exists():
                    raise CheckFailed("send already attempted for this run")
                send(composer, previous, prompt, expected)
            elif args.action == "verify":
                check_reply(composer, prompt, expected)
                screenshot(f"verified-{time.time_ns()}")
    print(f"{args.action} passed")


if __name__ == "__main__":
    try:
        main()
    except CheckFailed as error:
        raise SystemExit(str(error)) from None
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        raise SystemExit("could not read the QA fixture, lock the run, or communicate with APKsim") from None
