import { isolated } from "../../always-on/lab/postgres.mjs";
import { regression } from "../../always-on/lab/regression.mjs";
import { databaseRestart } from "../../always-on/lab/restart.mjs";
import { install } from "../../always-on/lab/role.mjs";

const data = await isolated(async (raw) => {
  const h = await install(raw);
  const regressionData = regression(h);
  const restart = await databaseRestart(h);
  return { regression: regressionData, databaseRestart: restart };
});
console.log(JSON.stringify(data, null, 2));
