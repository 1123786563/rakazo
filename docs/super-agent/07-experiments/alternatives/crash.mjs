import { readFileSync } from "node:fs";
import { trial } from "./trial.mjs";

const [dir, route, fault] = process.argv.slice(2);
const records = JSON.parse(readFileSync(`${import.meta.dirname}/recording.json`));
await trial({ dir, route, fault, records });
throw Error("missed SIGKILL injection point");
