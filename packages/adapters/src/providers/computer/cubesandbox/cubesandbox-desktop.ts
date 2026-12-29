import { randomUUID } from "node:crypto";
import type { Sandbox } from "@cubesandbox/sdk";
import { SandboxFileTooLargeError, SandboxRateLimitError } from "@rakazo/adapter-kit";
import {
  deadlineSignal,
  ResponseTooLargeError,
  readResponseWithin,
  retry,
  withAbort,
} from "@rakazo/core";
import { boundedSandboxCommandTimeoutMs } from "@rakazo/core/node/sandbox-command";
import type {
  CommandResult,
  CommandStartOpts,
  RemoteDesktop,
} from "../../../computers/sandbox/remote-desktop-sandbox.js";
import {
  listRemoteEntries,
  remoteEntryInfo,
} from "../../../computers/sandbox/remote-desktop-sandbox.js";
import { pauseAfterUnsafeCommand } from "../../../computers/sandbox/sandbox-errors.js";
import { shellQuote } from "../../../computers/screens/computer-support.js";

const GUEST = "user";
const ABORTED = { exitCode: 130, stdout: "", stderr: "command aborted\n" };
const STOP_MS = 5_000;

export function cubeDesktop(
  box: Sandbox,
  setTimeout: (ms: number) => Promise<void>,
  safetyPause: () => Promise<void>,
): RemoteDesktop {
  const run = (command: string, options: CommandStartOpts = {}) =>
    runCommand(box, command, options, safetyPause);
  return {
    sandboxId: box.sandboxId,
    getHost: (port) => box.getHost(port),
    trafficAccessToken: box.trafficAccessToken ?? undefined,
    setTimeout,
    commands: { run },
    files: {
      // The SDK's directory RPCs use the daemon's default user, which may be root.
      makeDir: async (path) => {
        const result = await run(`mkdir -p -- ${shellQuote(path)}`);
        if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `cannot create ${path}`);
        return true;
      },
      list: (path, { signal }) => listRemoteEntries((command) => run(command, { signal }), path),
      getInfo: (path, { signal }) => remoteEntryInfo((command) => run(command, { signal }), path),
      read: async (path, { signal, maxBytes = 1024 ** 3 }) => {
        signal?.throwIfAborted();
        const stream = await withAbort(
          box.files.read(path, { format: "stream", user: GUEST }),
          signal,
        );
        // Stop buffering as soon as a file grows past the size checked before the read.
        try {
          return await readResponseWithin(new Response(stream), {
            maxBytes,
            signal,
            tooLargeMessage: "CubeSandbox file exceeded the read limit",
          });
        } catch (error) {
          if (error instanceof ResponseTooLargeError)
            throw new SandboxFileTooLargeError(maxBytes, { cause: error });
          throw error;
        }
      },
      write: async (files, { signal }) => {
        // Finish an in-flight write before handing control back to the next workspace owner.
        for (const file of files) {
          signal?.throwIfAborted();
          await box.files.write(file.path, new Uint8Array(file.data), { user: GUEST });
        }
        signal?.throwIfAborted();
      },
    },
  };
}

// envd's SendSignal kills only the shell. GNU timeout leads a separate group, so a
// cancellation also stops its children without touching another command or display.
async function stopCommand(box: Sandbox, name: string, finished: () => boolean) {
  const signal = deadlineSignal(STOP_MS);
  const stop = [
    `pid=$(/usr/bin/pgrep -u "$UID" -f '^${name} ')`,
    '[[ "$pid" =~ ^[1-9][0-9]*$ ]]',
    'kill -KILL -- "-$pid"',
  ].join(" && ");
  await retry(
    async () => {
      if (finished()) return;
      const result = await withAbort(
        box.commands.run(stop, { user: GUEST, timeoutMs: STOP_MS }),
        signal,
      );
      // Cancellation may arrive before exec. A missing group alone does not confirm exit.
      if (result.exitCode !== 0 && !finished())
        throw new Error("CubeSandbox did not confirm the command stopped");
    },
    { attempts: 3, delayMs: [100, 300], retryable: () => true, signal },
  );
}

async function runCommand(
  box: Sandbox,
  command: string,
  { signal, cwd, envs, timeoutMs }: CommandStartOpts,
  safetyPause: () => Promise<void>,
): Promise<CommandResult> {
  if (signal?.aborted) return ABORTED;
  const ms = boundedSandboxCommandTimeoutMs(timeoutMs);
  const deadline = deadlineSignal(ms, signal);
  // A unique argv[0] identifies concurrent copies of the same command. The guest
  // deadline is a backstop if the API loses contact before it can stop the group.
  const name = `rakazo-${randomUUID()}`;
  const script = `exec -a ${name} /usr/bin/timeout --signal=KILL ${(ms + STOP_MS) / 1000}s /bin/bash -c ${shellQuote(command)}`;
  let finished = false;
  // Leave time for a targeted stop before envd tears down the stream at its own deadline.
  const result = box.commands
    .run(script, { user: GUEST, cwd, envs, timeoutMs: ms + 2 * STOP_MS })
    .then((out) => {
      finished = true;
      return out;
    });
  try {
    return await withAbort(result, deadline);
  } catch (error) {
    const refusal = error instanceof Error && /^command failed: HTTP (4\d\d)\b/.exec(error.message);
    if (refusal) {
      if (refusal[1] === "429") throw new SandboxRateLimitError({ cause: error });
      throw error;
    }
    try {
      await stopCommand(box, name, () => finished);
    } catch (failure) {
      if (!finished) return pauseAfterUnsafeCommand("CubeSandbox", safetyPause, failure);
    }
    if (signal?.aborted) return ABORTED;
    if (deadline.aborted)
      return { exitCode: 124, stdout: "", stderr: `command timed out after ${ms} ms\n` };
    throw error;
  }
}
