import { lab } from "./task.mjs";

const { layers } = await import(`${lab}/../06-contracts/types.ts`);

export async function dag({ keys, work, ledger, retryable }) {
  const steps = keys.map((key) => ({ key, requires: [] }));
  steps.push({ key: "join", requires: [...keys] });
  const done = new Set();
  for (;;) {
    const next = layers({ steps })
      .flat()
      .filter((id) => !done.has(id));
    const ready = next.filter((id) =>
      steps.find((s) => s.key === id).requires.every((k) => done.has(k)),
    );
    if (ready[0] === "join") return keys.every(ledger.load);
    ledger.record(`ready:${ready.join(",")}`);
    const results = await Promise.allSettled(ready.map((key) => work(key.split("/").at(-1))));
    for (const [i, outcome] of results.entries()) {
      const id = ready[i];
      done.add(id);
      if (outcome.status === "fulfilled") continue;
      if (outcome.reason !== retryable || id.includes("/")) throw outcome.reason;
      const retry = `retry/${id}`;
      steps.push({ key: retry, requires: [id] });
      steps.find((s) => s.key === "join").requires.push(retry);
      ledger.record(`expand:${retry}`);
    }
  }
}
