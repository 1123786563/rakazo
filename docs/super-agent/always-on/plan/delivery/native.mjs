import { read } from "../../../../../tools/orchestration/native.mjs";

console.log(JSON.stringify(read(...process.argv.slice(2))));
