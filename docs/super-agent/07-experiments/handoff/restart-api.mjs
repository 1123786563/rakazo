import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { endpoint, trace } from "./boot.mjs";

function openHost() {
  const child = fork(new URL("api-host.mjs", import.meta.url), [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ended = once(child, "exit");
  const expect = async (type) => {
    const next = await Promise.race([
      once(child, "message"),
      ended.then(([code, signal]) => {
        throw Error("host exited before " + type + " " + (signal ?? code));
      }),
    ]);
    assert.equal(next[0].type, type);
    return next[0];
  };
  return { child, ended, expect };
}
export async function restart(dispatch, log) {
  const service = await endpoint(dispatch);
  const config = service.config;
  let host = openHost();
  const before = host.child.pid;
  const fault = process.argv.includes("--fault");
  const decision = process.argv.includes("--deny") ? "deny" : "allow";
  try {
    await host.expect("ready");
    host.child.send({ config, fault });
    const pending = await host.expect("waiting");
    const count = service.requests.length;
    const killed = host.child.kill("SIGKILL");
    assert(killed);
    const [code, signal] = await host.ended;
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
    trace("restart", pending.evidence.waiting, signal);
    host = openHost();
    assert.notEqual(host.child.pid, before);
    await host.expect("ready");
    host.child.send({ config, reconnect: pending.reconnect, fault: false });
    const recovered = await host.expect("reattached");
    assert.deepEqual(recovered.identity, pending.identity);
    assert.deepEqual(recovered.beforeDownload, pending.evidence.attachment);
    assert.equal(recovered.attempts, pending.evidence.attempts);
    assert.equal(recovered.waiting, pending.evidence.waiting);
    const during = service.requests.length - count;
    assert.equal(during, 0);
    host.child.send({ decision });
    const final = await host.expect("done");
    assert.deepEqual(await host.ended, [0, null]);
    assert.deepEqual(final.evidence.attachment, pending.evidence.attachment);
    service.check();
    log.experiment = "api-restart-at-approval";
    log.process = { signal, differentProcess: true, oldSessions: 4, restoredSameRefs: true };
    log.before = pending.evidence;
    log.restored = {
      attachment: recovered.beforeDownload,
      attempts: recovered.attempts,
      waiting: recovered.waiting,
    };
    log.after = final.evidence;
    log.modelRequests = {
      before: count,
      waiting: during,
      after: service.requests.length - count - during,
    };
  } finally {
    if (host.child.exitCode === null && !host.child.signalCode) {
      host.child.kill("SIGKILL");
      await host.ended;
    }
    await service.close();
  }
}
