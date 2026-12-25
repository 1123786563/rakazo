"""Read public pages without a user profile. Print selected, non-personal observations as TSV."""
import datetime
import html
import json
import re
import subprocess
import sys
from urllib.parse import urlsplit

base = "https://mira.pro"
store = "https://apps.apple.com/us/app/mira-100x-faster-agent-space/id6823032047"
lookup = "https://itunes.apple.com/lookup?id=6823032047&country=us"
checks = {
    "site": ("/", {"brand": "Mirasim is now Mira"}),
    "download": ("/download", {"ios": 'href="/d/ios"', "android": 'href="/d/android"'}),
    "entry": ("/spaces", {}),
    "form": ("/signin?next=%2Fspaces", {"email": "Email", "send": "Send code", "signin": "Sign in to Mira"}),
    "surfaces": ("/docs/surfaces", {
        "web": "mira.pro/spaces", "adaptive": "phone interface on a phone",
        "collab": "Make it a collab space", "mobileNav": "Work items, Members and More",
        "approval": "answer questions and permission requests", "deliveryFilter": "only for turns you started",
        "reconnect": "fresh data finishes syncing", "desktop": "Share desktop", "apk": "signed APK",
    }),
    "quickstart": ("/docs/quickstart", {"coordinator": "Mira Bot", "mobile": "Use it from your phone"}),
    "attach": ("/docs/attach", {"host": "My computer", "browser": "in a browser"}),
    "team": ("/docs/team", {"models": "desktop, web and mobile", "cloud": "Cloud spaces"}),
    "bots": ("/docs/bots", {"assistant": "Mira Bot"}),
    "sessions": ("/docs/sessions", {"sessions": "Sessions"}),
    "cloud": ("/docs/cloud-hosts", {"cloud": "Cloud"}),
    "apple": (store, {"brand": "MIRASIM", "product": "Mira"}),
    "itunes": (lookup, {}),
    "ios": ("/d/ios", {}),
    "android": ("/d/android", {}),
}
stamp = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
failed = []


def request(url, head):
    # Never follow arbitrary redirects, request bundles, send cookies or print response headers.
    args = ["curl", "-q", "-sS", "--proto", "=https", "--connect-timeout", "8", "--max-time", "25",
            "-H", "Accept-Language: en", "-w", "\n%{http_code}\t%{content_type}\t%{redirect_url}"]
    if head:
        args += ["--head", "-o", "/dev/null"]
    result = subprocess.run([*args, url], capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError("curl-" + str(result.returncode))
    body, meta = result.stdout.rsplit(b"\n", 1)
    code, mime, target = meta.decode().split("\t", 2)
    return code, mime.split(";")[0], urlsplit(target), body.decode(errors="replace")


def probe(key, path, markers, head=False):
    url = base + path if path.startswith("/") else path
    method = "HEAD" if head else "GET"
    try:
        code, mime, dest, body = request(url, head)
        ok = code == "200"
        if key == "entry":
            ok = code == "307" and dest.netloc == "mira.pro" and dest.path == "/signin" and dest.query == "next=%2Fspaces"
            evidence = "signin-next-spaces" if ok else "route-changed"
        elif key in ("ios", "android"):
            match = ((dest.netloc == "apps.apple.com" and dest.path.endswith("/id6823032047"))
                     if key == "ios" else (dest.netloc == "cdn-assets.mirasim.ai"
                                           and re.fullmatch(r"/mirasim/releases/v[0-9.]+/Mira-[0-9.]+\.apk", dest.path)))
            ok = code in ("301", "302", "307", "308") and dest.scheme == "https" and match
            evidence = dest.netloc + dest.path if ok else "route-changed"
        elif key == "itunes":
            row = json.loads(body)["results"][0]
            evidence = ",".join(str(row[k]) for k in ["trackId", "bundleId", "sellerName", "version", "minimumOsVersion"])
            ok = ok and row["trackId"] == 6823032047 and row["bundleId"] == "ai.mirasim.app"
        elif key == "apkHead":
            ok = ok and mime == "application/vnd.android.package-archive"
            evidence = "headers-only"
        else:
            cleaned = re.sub(r"<(script|style|svg)\b.*?</\1>", " ", body, flags=re.S | re.I)
            text = " ".join(html.unescape(re.sub("<[^>]+>", " ", cleaned)).split())
            source = cleaned if key == "download" else text
            matches = [name if word.lower() in source.lower() else "missing-" + name for name, word in markers.items()]
            ok = ok and not any(name.startswith("missing-") for name in matches)
            evidence = ",".join(matches)
        print(stamp, key, method, url, code, mime or "-", evidence, "ok" if ok else "changed", sep="\t", flush=True)
        if key == "android" and ok:
            probe("apkHead", "https://" + evidence, {}, True)
        if ok:
            return
    except (ValueError, RuntimeError, IndexError, KeyError) as error:
        detail = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        print(stamp, key, method, url, "-", "-", detail, "error", sep="\t", flush=True)
    failed.append(key)


print("utc", "check", "method", "url", "status", "type", "selectedFacts", "result", sep="\t")
for key, (path, markers) in checks.items():
    probe(key, path, markers, key in ("ios", "android"))
if failed:
    sys.exit("changed or unavailable: " + ", ".join(failed))
