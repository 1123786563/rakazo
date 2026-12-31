"""Admit local billing jobs before they join the board's shared Postgres queue."""

import contextlib
import datetime
import fcntl
import json
import os
import select
import sys
import time
from pathlib import Path


def check_selection(args, env):
    """The harness treats a missing or empty filter as a request for the entire suite."""
    if not args:
        raise ValueError("Missing PostgreSQL command")
    if "test:integration" not in args:
        return
    selectors = [a[7:] for a in args if a.startswith("--spec=")]
    if "--spec" in args or any(not s.strip() for s in selectors):
        raise ValueError("Use a nonempty --spec=path for each integration suite")
    if not selectors and env.get("RAKAZO_PAY_FULL_SUITE") != "1":
        raise ValueError("Missing --spec=path. For a deliberate full run set RAKAZO_PAY_FULL_SUITE=1")


def purpose(args, integrating):
    if integrating:
        return "integration"
    if "--spec=packages/db/src/billing/cny-migration.postgres.test.ts" in args:
        return "migration"
    if "--spec=packages/db/src/billing/billing-orders.postgres.test.ts" in args:
        return "order"
    return "general"


def wait_for_release(handles):
    # The Node wrapper inherits both PID and descriptor across exec. Old workers
    # lack a PID record, so one queue head rechecks until those workers drain.
    if hasattr(select, 'kqueue'):
        with contextlib.closing(select.kqueue()) as queue:
            watches = []
            for handle in handles:
                handle.seek(0)
                value = handle.read(24).strip()
                if value.isdecimal() and 1 < int(value) < 2**31:
                    watches.append(select.kevent(
                        int(value), filter=select.KQ_FILTER_PROC, fflags=select.KQ_NOTE_EXIT,
                        flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                    ))
            if watches:
                try:
                    complete = len(watches) == len(handles)
                    event = queue.control(watches, 1, 2 if complete else 1)
                    if not event or not event[0].flags & select.KQ_EV_ERROR:
                        return
                except OSError:
                    pass
    select.select([], [], [], 0.5)


def take_seat(folder, priority_job, count=3):
    if not 1 <= count <= 3:
        raise ValueError('Expected one to three general Postgres jobs')
    group = 'priority' if priority_job else 'general'
    names = [f'pg-general-{n+1}.lock' for n in range(count)]
    if priority_job:
        names.insert(0, 'pg-priority.lock')
    with (folder / f'pg-{group}-turn.lock').open('a+') as turn:
        # Only the next arrival competes for slots. No waiter holds a DB lock.
        fcntl.flock(turn, fcntl.LOCK_EX)
        seats = []
        chosen = None
        announced = False
        try:
            for name in names:
                seats.append((folder / name).open('a+'))
            while True:
                for handle in seats:
                    try:
                        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        continue
                    handle.seek(0)
                    handle.truncate()
                    handle.write(f'{os.getpid()}\n')
                    handle.flush()
                    os.set_inheritable(handle.fileno(), True)
                    chosen = handle
                    return handle
                if not announced:
                    print(f'本地实库验证 {group} 等候任一可用位置', file=sys.stderr, flush=True)
                    announced = True
                wait_for_release(seats)
        finally:
            for handle in seats:
                if handle is not chosen:
                    handle.close()


def run(state, args, load):
    check_selection(args, os.environ)
    verify = state / "verify"
    script = verify / "docs/super-agent/always-on/plan/agents/pg.mjs"
    if not script.is_file() or not os.access(state / "pg-only/docker", os.X_OK):
        raise ValueError("Missing the billing checkout or the shared PostgreSQL guard")
    kind = purpose(args, Path.cwd().samefile(verify) and os.environ.get("RAKAZO_PAY_INTEGRATING") == "1")
    start = time.monotonic()
    count = 1 if load >= 6 * (os.cpu_count() or 10) else 3
    env = dict(os.environ, VITEST_MAX_WORKERS="1", RAYON_NUM_THREADS="1", GOMAXPROCS="1")
    env.pop("RAKAZO_PAY_FULL_SUITE", None)
    # bin/pnpm routes integration commands back through this gate. Once admitted, use
    # the underlying pnpm for both the command and any nested package scripts.
    pnpm = state / "tools/node_modules/pnpm/pnpm"
    entry = state / "bin/pnpm"
    if entry.is_file() and not os.access(pnpm, os.X_OK):
        raise ValueError("Missing the billing controller's pnpm executable")
    if Path(args[0]).is_absolute() and Path(args[0]).resolve() == entry.resolve():
        args = ["pnpm", *args[1:]]
    env["PATH"] = os.pathsep.join([str(state / "pg-only"), str(pnpm.parent), env["PATH"]])
    # A lower global PG_JOBS for one line would block the other at the shared queue head.
    # Billing concurrency is local. The existing pg.mjs owns the cross-line limit.
    with take_seat(state, kind != "general", count) as seat:
        row = {
            "at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "purpose": kind,
            "load": load,
            "parallel": count + 1,
            "dispatch": "any-free-v3",
            "specCount": sum(a.startswith("--spec=") for a in args),
            "queuedSeconds": round(time.monotonic() - start, 3),
            "seat": Path(seat.name).name,
        }
        with (state / "receipts/pg-priority.jsonl").open("a") as log:
            log.write(json.dumps(row) + "\n")
        os.execvpe("node", ["node", str(script), "PayBilling", "run", *args], env)


if __name__ == "__main__":
    from sources import PAY

    try:
        run(PAY, sys.argv[1:], os.getloadavg()[0])
    except ValueError as error:
        print(error, file=sys.stderr)
        sys.exit(64)
