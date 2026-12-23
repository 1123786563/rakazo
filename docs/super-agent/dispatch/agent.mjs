import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { deliveryHash, preflight, verify } from "./checks.mjs";
import { compilePlan } from "./plan.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
process.chdir(root);
const planFile = (name) => readFileSync(`docs/super-agent/planning/${name}`, "utf8");
const rows = JSON.parse(planFile("backlog.json"));
const details = JSON.parse(planFile("walkthroughs.json"));
const scenarios = Object.fromEntries(
  planFile("acceptance.txt")
    .trimEnd()
    .split(/\r?\n/)
    .map((line, i) => [`E${String(i + 1).padStart(2, "0")}`, line.split("|")]),
);
const plan = compilePlan({ rows, details, scenarios });
const help = `node docs/super-agent/dispatch/agent.mjs D01 next|take [--wait 120]
node docs/super-agent/dispatch/agent.mjs D01 status D01-001
node docs/super-agent/dispatch/agent.mjs D01 finish ID VERSION --accepted --note "交付、验证和反例证据" [--existing]
node docs/super-agent/dispatch/agent.mjs D01 block ID VERSION --note "阻塞、已尝试操作和需要的支持"
node docs/super-agent/dispatch/agent.mjs D01 resume ID VERSION --resolved|--stopped --note "交接确认记录"`;

function connection(owner) {
  const base = new URL(process.env.BOARD_URL || "http://127.0.0.1:41872");
  const local = base.hostname === "127.0.0.1" || base.hostname === "[::1]";
  if (
    base.href !== `${base.origin}/` ||
    !(base.protocol === "https:" || (local && base.protocol === "http:"))
  )
    throw Error("看板地址应为 HTTPS 站点根地址或本机回环地址");
  if (!local && !process.env.BOARD_CODE_FILE) throw Error("远程访问请指定个人 BOARD_CODE_FILE");
  const file =
    process.env.BOARD_CODE_FILE ||
    join(process.env.BOARD_HOME || join(homedir(), ".rakazo-board"), `${owner}.txt`);
  const code = readFileSync(file, "utf8").trim();
  if (!code.startsWith(`${owner}-`)) throw Error("个人领取码与分配的角色不符");
  async function request(path, body, signal = AbortSignal.timeout(15000)) {
    const response = await fetch(new URL(path, base), {
      method: body ? "POST" : "GET",
      signal,
      redirect: "error",
      headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      const message = await response.json().catch(() => null);
      throw Error(typeof message === "string" ? message : `看板拒绝请求 ${response.status}`);
    }
    return response;
  }
  async function snapshot() {
    const data = await (await request("/state")).json();
    if (data.actor !== owner || data.planId !== plan.key)
      throw Error("团队身份或排班版本不一致，请核对服务与当前工作树");
    return data;
  }
  // Subscribe before the catch-up read. The initial event also covers commits during connection.
  async function wait(seconds) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), seconds * 1000);
    let latest;
    try {
      const response = await request("/notifications.subscribe", undefined, controller.signal);
      let buf = "";
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const frames = (buf + chunk).split("\n\n");
        buf = frames.pop();
        if (!frames.some((frame) => frame.startsWith("data:"))) continue;
        latest = await snapshot();
        const next = plan.next(owner, latest.marks);
        if (next.state !== "wait" || next.blocked.length) return latest;
      }
      throw Error("看板订阅已断开，请重新执行 next 核对");
    } catch (err) {
      if (controller.signal.aborted && latest) return latest;
      throw err;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  return { snapshot, wait, request };
}

function card(id) {
  const task = plan.tasks.get(id);
  return { ...task, ...details[id], scenarioCheck: scenarios[task.scenario] };
}
function status(data, id) {
  const { marks, versions, dispatch } = data;
  const task = plan.tasks.get(id);
  const needs = plan.pending(task, marks);
  return {
    id,
    owner: task.owner,
    state: marks[id] || (needs.length ? "locked" : "ready"),
    version: versions[id] || 0,
    needs,
    agent: !!dispatch[id],
    note: dispatch[id]?.note,
    proof: dispatch[id]?.proof,
    at: dispatch[id]?.at,
  };
}
function validateHandoff(task, data) {
  preflight(task, details[task.id]);
  const previous = details[task.id].previous;
  const prior = data.dispatch[previous]?.proof;
  const baseline = deliveryHash(task, details[task.id], true);
  if (prior && deliveryHash(plan.tasks.get(previous), details[previous], true) !== prior.sha256)
    throw Error(`同文件上次交付与当前工作树不一致，请先核对 ${previous}`);
  return baseline;
}

async function main() {
  const { positionals, values: opt } = parseArgs({
    allowPositionals: true,
    options: {
      wait: { type: "string" },
      note: { type: "string" },
      accepted: { type: "boolean" },
      existing: { type: "boolean" },
      stopped: { type: "boolean" },
      resolved: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (opt.help || !positionals.length) return { help };
  const [owner, command, id, value] = positionals;
  const version = Number(value);
  const seconds = Number(opt.wait ?? 0);
  if (!plan.lanes.has(owner) || !Number.isInteger(seconds) || seconds < 0 || seconds > 1800)
    throw Error(help);
  const taking = command === "next" || command === "take";
  if (taking ? positionals.length !== 2 : !plan.tasks.has(id) || opt.wait !== undefined)
    throw Error(help);
  if (
    !taking &&
    command !== "status" &&
    (!["block", "resume", "finish"].includes(command) ||
      plan.tasks.get(id).owner !== owner ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      positionals.length !== 4)
  )
    throw Error(help);
  const { snapshot, wait, request } = connection(owner);
  const data = taking && seconds ? await wait(seconds) : await snapshot();
  if (command === "status") return status(data, id);
  const change = async (payload) => {
    const committed = await (await request("/change", { ...payload, planId: plan.key })).json();
    const fresh = await snapshot();
    if (committed.versions[payload.id] !== fresh.versions[payload.id])
      throw Error("回读期间任务再次变化，请先用 status 核对，勿重复开工");
    return fresh;
  };
  if (taking) {
    const next = plan.next(owner, data.marks);
    if (next.state === "end" || next.state === "wait") return { owner, ...next };
    const task = plan.tasks.get(next.id);
    if (next.state !== "ready" || command === "next")
      return { ...status(data, next.id), card: card(next.id) };
    const baseline = validateHandoff(task, data);
    const updated = await change({
      id: next.id,
      version: data.versions[next.id] || 0,
      action: "take",
      baseline,
    });
    const receipt = status(updated, next.id);
    if (receipt.state !== "active" || !receipt.agent) throw Error("请用 status 核对领取结果");
    return { ...receipt, claimed: true, card: card(next.id) };
  }
  const current = status(data, id);
  if (command === "finish" && current.proof?.attempt === version && current.state === "done")
    return current;
  if (!current.agent || current.version !== version)
    throw Error("不是本次领取版本，请先用 status 核对");
  if (!opt.note || opt.note.trim().length < 8 || opt.note.length > 400)
    throw Error("请用 --note 提供 8 至 400 字符的脱敏说明");
  const payload = { id, version, action: command, note: opt.note };
  if (command === "finish") {
    if (!opt.accepted || current.state !== "active")
      throw Error("只允许在已完成验收的进行中任务使用 --accepted");
    payload.accepted = true;
    payload.existing = opt.existing;
    payload.proof = verify(
      plan.tasks.get(id),
      details[id],
      data.dispatch[id].baseline,
      opt.existing,
    );
  }
  if (command === "resume") {
    if (!!opt.resolved === !!opt.stopped) throw Error("请指定 --resolved 或 --stopped 之一");
    payload.resolved = opt.resolved;
    payload.stopped = opt.stopped;
  }
  const updated = await change(payload);
  const receipt = status(updated, id);
  const expected = { block: "blocked", resume: "active", finish: "done" }[command];
  if (receipt.state !== expected || (command === "finish" && receipt.proof?.attempt !== version))
    throw Error("回读状态与预期不符，先查 status，勿重复执行");
  return {
    ...receipt,
    next: plan.next(owner, updated.marks),
    card: command === "resume" ? card(id) : undefined,
  };
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (err) {
  const error =
    err.code === "ENOENT" ? "未找到个人领取码或开发包文件，请核对本机配置" : err.message;
  console.error(
    JSON.stringify({ error, hint: "网络异常先查 status 或 next，禁止盲重试写入或代领。" }),
  );
  process.exitCode = 1;
}
