import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { digest } from "./task.mjs";

const round = (v) => Math.round(v * 1000) / 1000;
export const now = () => performance.now();
export const elapsed = (t) => round(now() - t);

export async function local(weights) {
  const child = spawn("python3", ["-B", `${import.meta.dirname}/infer.py`, weights], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const done = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const info = await next();
  let idle = Promise.resolve();
  return {
    info,
    infer(messages, onFirst) {
      const job = idle.then(async () => {
        child.stdin.write(`${JSON.stringify(messages)}\n`);
        const { first } = await next();
        assert(first);
        onFirst();
        const result = await next();
        assert(result.text.startsWith(first));
        return result;
      });
      idle = job;
      return job;
    },
    async close() {
      child.stdin.end();
      assert.deepEqual(await done, [0, null]);
    },
  };
}

export function engine(mlx, records, calls, t0) {
  return async ({ id, system, prompt }) => {
    const messages = [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ];
    const key = digest(JSON.stringify(messages));
    const start = elapsed(t0);
    let first;
    const item = mlx
      ? await mlx.infer(messages, () => {
          first = elapsed(t0);
        })
      : records[id];
    assert(item, `missing recording for ${id}`);
    const end = elapsed(t0);
    const { text, input, output, finish } = item;
    assert.equal(finish, "stop");
    assert(input > 0 && output > 0 && text);
    const captured = { key, text, input, output, finish };
    if (records[id]) assert.deepEqual(captured, records[id], id);
    else records[id] = captured;
    calls.push({ id, start, first, end, service: item.service, input, output });
    return captured;
  };
}
