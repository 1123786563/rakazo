// 每个子上下文只接收一份合成证据。
import { readFileSync } from "node:fs";

const samples = JSON.parse(
  readFileSync(new URL("../assistant/sources.json", import.meta.url), "utf8"),
);
console.log(
  JSON.stringify(
    samples.map((n: { source: string; date: string; update: string }) => ({
      id: n.source,
      system:
        "Copy the date and change from the provided record as JSON with exactly two keys: date and update. Do not add facts.",
      prompt: JSON.stringify({ date: n.date, update: n.update }),
    })),
  ),
);
