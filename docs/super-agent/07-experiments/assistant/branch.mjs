import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

export async function collect({ dir, source, allowed }) {
  if (!allowed.includes(source)) throw Error("forbidden");
  const note = JSON.parse(await readFile(join(dir, source + ".json"), "utf8"));
  if (note.source !== source || !note.update) throw Error("wrong-evidence");
  return note;
}

if (!isMainThread) {
  parentPort.once("message", async () => {
    try {
      parentPort.postMessage({ note: await collect(workerData) });
    } catch (error) {
      parentPort.postMessage({ error: error.code || error.message });
    }
  });
  parentPort.postMessage({ ready: workerData.source, scope: workerData.allowed });
}
