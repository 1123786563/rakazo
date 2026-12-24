import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fixture } from "./fixture.mjs";
const records=[];
for(const choice of ["允许保存","拒绝"]) {
  const network=[];
  const lab=await fixture(0,e=>network.push(e));
  try {
    const {stdout,stderr} = await promisify(execFile)(process.execPath, ["node_modules/jest/bin/jest.js","--runInBand","--config=jest.config.cjs","host.probe.js"], {
      cwd:resolve("../mobile"),env:{...process.env,EXPO_NO_DOTENV:"1",EXPO_OFFLINE:"1",EXPO_NO_TELEMETRY:"1",LAB_ORIGIN:lab.origin,LAB_CHOICE:choice}
    });
    const line=(stdout+stderr).split("\n").map(l=>l.trim()).find(l=>l.startsWith('{"title":'));
    assert.equal(lab.receipts.length,choice==="允许保存"?1:0);
    records.push({interaction:JSON.parse(line),network,writes:lab.receipts.length});
    console.log(choice,lab.receipts.length);
  } catch (error) {
    console.error(error.stdout,error.stderr??error.message);
    process.exitCode=1;
    break;
  } finally { lab.close() }
}
if(records.length===2) writeFileSync(process.argv[2]??"native.json",JSON.stringify(records,null,2)+"\n");
