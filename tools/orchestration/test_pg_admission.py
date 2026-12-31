"""Exercise billing admission in a disposable state directory, without a database."""

import json
import os
import select
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from pg_admission import check_selection, purpose, take_seat
from sources import HERE


class PostgresAdmissionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name).resolve()

    def test_malformed_selection_cannot_expand_to_the_full_suite(self):
        command = ["pnpm", "run", "test:integration"]
        allow = {"RAKAZO_PAY_FULL_SUITE": "1"}
        check_selection(command, allow)
        check_selection(command + ["--spec=a.ts", "--spec=another test.ts"], {})
        for args, env in [
            (command, {}),
            (command, {"RAKAZO_PAY_FULL_SUITE": "0"}),
            (command + ["--spec", "a.ts"], {}),
            (command + ["--spec=a.ts", "--spec="], allow),
            (command + ["--spec=   "], allow),
        ]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                check_selection(args, env)

    def test_unfiltered_cli_stops_before_admission(self):
        result = subprocess.run(
            [sys.executable, "-B", str(HERE / "pg_admission.py"), "pnpm", "test:integration"],
            cwd=self.state, capture_output=True, text=True, check=False,
            env={**os.environ, "RAKAZO_PAY_STATE": str(self.state), "RAKAZO_PAY_FULL_SUITE": "0"},
        )
        self.assertEqual(result.returncode, 64)
        self.assertIn("--spec=", result.stderr)
        self.assertEqual(list(self.state.iterdir()), [])

    def test_priority_may_borrow_a_free_slot_without_exceeding_capacity(self):
        with take_seat(self.state, True) as priority, take_seat(self.state, True) as extra:
            self.assertEqual(Path(priority.name).name, "pg-priority.lock")
            self.assertEqual(Path(extra.name).name, "pg-general-1.lock")
            self.assertEqual(purpose(["--spec=packages/db/src/billing/billing-orders.postgres.test.ts"], False), "order")
            self.assertEqual(purpose(["--spec=test/billing-orders.postgres.test.ts"], False), "general")
            self.assertEqual(purpose([], True), "integration")

    def child(self, *, integrating=False):
        script = self.state / "verify/docs/super-agent/always-on/plan/agents/pg.mjs"
        script.parent.mkdir(parents=True, exist_ok=True)
        script.write_text("""
import { execFileSync } from "node:child_process"
const { VITEST_MAX_WORKERS, RAYON_NUM_THREADS, GOMAXPROCS, RAKAZO_PAY_FULL_SUITE } = process.env
execFileSync(process.argv[4], ["--version"])
console.log(JSON.stringify(process.argv.slice(2)))
console.log(JSON.stringify([VITEST_MAX_WORKERS, RAYON_NUM_THREADS, GOMAXPROCS, RAKAZO_PAY_FULL_SUITE]))
process.stdin.resume()
""")
        (self.state / "receipts").mkdir(exist_ok=True)
        (self.state / "pg-only").mkdir(exist_ok=True)
        guard = self.state / "pg-only/docker"
        guard.write_text("#!/bin/sh\nexit 91\n")
        guard.chmod(0o700)
        # The entry point queues a job. Only the underlying executable may run inside that job.
        for folder, status in [("bin", 92), ("tools/node_modules/pnpm", 0)]:
            pnpm = self.state / folder / "pnpm"
            pnpm.parent.mkdir(parents=True, exist_ok=True)
            pnpm.write_text(f"#!/bin/sh\nexit {status}\n")
            pnpm.chmod(0o700)
        start = ("from pathlib import Path; import sys; from pg_admission import run; "
                 "run(Path(sys.argv[1]), sys.argv[3:], int(sys.argv[2]))")
        state = self.state
        if integrating:
            state = self.state / "alias"
            state.symlink_to(self.state, target_is_directory=True)
        proc = subprocess.Popen(
            [sys.executable, "-B", "-c", start, str(state), "1000000" if integrating else "0",
             "pnpm", "test:integration", "--spec=only this file.ts"],
            cwd=self.state / "verify" if integrating else self.state,
            env={**os.environ, "PYTHONPATH": str(HERE), "RAKAZO_PAY_FULL_SUITE": "1",
                 "PATH": str(self.state / "bin") + os.pathsep + os.environ["PATH"],
                 "RAKAZO_PAY_INTEGRATING": "1", "VITEST_MAX_WORKERS": "8",
                 "RAYON_NUM_THREADS": "8", "GOMAXPROCS": "8"},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
        )
        self.addCleanup(self.stop, proc)
        return proc

    @staticmethod
    def stop(proc):
        if proc.poll() is None:
            proc.kill()
        proc.communicate(timeout=10)

    def line(self, stream):
        self.assertTrue(select.select([stream], [], [], 10)[0], "admission timed out")
        return stream.readline().decode().strip()

    def test_integration_through_a_link_obeys_pressure_and_bounds_workers(self):
        worker = self.child(integrating=True)
        self.assertTrue(self.line(worker.stdout))
        self.assertEqual(json.loads(self.line(worker.stdout)), ["1", "1", "1", None])
        row = json.loads((self.state / "receipts/pg-priority.jsonl").read_text())
        self.assertEqual(row["purpose"], "integration")
        self.assertEqual(row["seat"], "pg-priority.lock")
        self.assertEqual(row["parallel"], 2)

    def test_out_of_order_release_exec_inheritance_and_interruption(self):
        with take_seat(self.state, False) as first, take_seat(self.state, False), take_seat(self.state, False) as third:
            # Keep the two oldest jobs alive. Only the last slot changes hands.
            waiting = self.child()
            self.assertIn("等候", self.line(waiting.stderr))
            third.close()
            expected = ["PayBilling", "run", "pnpm", "test:integration", "--spec=only this file.ts"]
            self.assertEqual(json.loads(self.line(waiting.stdout)), expected)
            next_job = self.child()
            self.assertIn("等候", self.line(next_job.stderr))
            waiting.kill()
            waiting.wait(timeout=10)
            self.assertEqual(json.loads(self.line(next_job.stdout)), expected)
            self.assertFalse(first.closed)
        history = (self.state / "receipts/pg-priority.jsonl").read_text()
        self.assertNotIn("only this file", history)
        records = [json.loads(line) for line in history.splitlines()]
        self.assertEqual([r["seat"] for r in records], ["pg-general-3.lock"] * 2)
