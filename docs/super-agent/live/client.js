const code = sessionStorage.getItem("board-code");
let reports = {},
  actor = "",
  versions = {},
  revision = -1,
  online = false,
  busy = false;
const headers = { Authorization: `Bearer ${code}` };
const logout = () => {
  sessionStorage.removeItem("board-code");
  location.reload();
};
const get = (url, options = {}) =>
  fetch(url, { ...options, headers, cache: "no-store" }).then((r) => {
    if (r.status === 401) logout();
    return r;
  });
function draw() {
  const sc = $("master").querySelector(".scroll"),
    x = sc?.scrollLeft,
    y = sc?.scrollTop;
  render();
  $("master")
    .querySelector(".scroll")
    ?.scrollTo(x || 0, y || 0);
  $("who").textContent = `${actor || "团队"} · ${online ? "实时同步" : "连接中"}`;
  $("who").style.color = online ? "var(--green)" : "var(--muted)";
}
function apply(data) {
  if (data.revision < revision) return;
  const first = !actor;
  actor = data.actor;
  versions = data.versions;
  reports = data.dispatch || {};
  revision = data.revision;
  marks = validate(data.marks);
  if (first) mine();
  else draw();
}
function mine() {
  reset();
  tab = 0;
  $("owner").value = actor;
  picked =
    rows.find((r) => r.owner === actor && ["active", "blocked", "ready"].includes(status(r)))?.id ||
    "";
  draw();
}
async function refresh() {
  const res = await get("/state");
  if (!res.ok) throw Error();
  apply(await res.json());
}
async function subscribe() {
  while (true) {
    const controller = new AbortController();
    let watchdog;
    try {
      const res = await get("/notifications.subscribe", { signal: controller.signal });
      if (!res.ok) throw Error();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      while (true) {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => controller.abort(), 50000);
        const { done, value } = await reader.read();
        if (done) throw Error();
        text += value;
        const frames = text.split("\n\n");
        text = frames.pop();
        if (frames.some((f) => f.startsWith("data:"))) {
          online = true;
          await refresh();
        }
      }
    } catch {
      controller.abort();
      clearTimeout(watchdog);
      online = false;
      draw();
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 1000));
    }
  }
}
function receiptDetails(r) {
  const record = reports[r.id];
  if (!record) return "";
  const title = record.proof ? "验收记录" : marks[r.id] === "blocked" ? "阻塞原因" : "Agent 已领取";
  const stamp = new Date(record.at).toLocaleString("zh-CN");
  const proof = record.proof
    ? "<details><summary>验证记录" +
      (record.proof.tests ? ` · ${record.proof.tests} 项通过` : "") +
      '</summary><code class="path">' +
      esc(record.proof.check) +
      "<br>SHA-256 " +
      esc(record.proof.sha256) +
      "</code></details>"
    : "";
  return (
    "<h3>" +
    title +
    "</h3><small>" +
    esc(stamp) +
    "</small><p>" +
    esc(record.note || "") +
    "</p>" +
    proof
  );
}
function liveButtons(r, s) {
  if (!online || busy) return `<button disabled>${busy ? "提交中" : "等待连接"}</button>`;
  if (reports[r.id] && s !== "done")
    return `<button disabled>${s === "blocked" ? "等待解除阻塞" : "由 Agent 回写"}</button>`;
  if (r.owner !== actor && s !== "done") return `<button disabled>由 ${r.owner} 领取</button>`;
  if (s === "done" || s === "locked")
    return `<button disabled>${s === "done" ? "已完成" : "等待前置"}</button>`;
  if (s === "ready") return '<button class="primary" data-action="start">领取任务</button>';
  return '<button data-action="undo">释放任务</button><button class="primary" data-action="finish">标记完成</button>';
}
async function submit(action) {
  const id = picked;
  if (!online || busy || !id) return;
  busy = true;
  detail();
  try {
    const res = await get("/change", {
      method: "POST",
      body: JSON.stringify({ action, id, version: versions[id] || 0 }),
    });
    const data = await res.json();
    if (!res.ok) {
      say(data);
      await refresh();
      return;
    }
    apply(data);
    const next = ids(byId.get(id).blocks).filter((k) => status(byId.get(k)) === "ready");
    say(
      id +
        " · " +
        states[status(byId.get(id))] +
        (next.length ? `，已解锁 ${next.join("、")}` : ""),
    );
  } catch {
    say("未确认提交结果，请检查连接后刷新");
    location.reload();
  } finally {
    busy = false;
    detail();
  }
}
function connect() {
  $("save").textContent = "团队共享进度 · 前置全部完成后自动解锁";
  $("restore").remove();
  $("file").remove();
  $("session").innerHTML =
    '<b id="who"></b><button id="mine">我的任务</button><button id="exit">退出</button>';
  $("mine").onclick = mine;
  $("exit").onclick = logout;
  document.addEventListener("click", async (event) => {
    const link = event.target.closest("a[href]");
    const path = link?.getAttribute("href");
    if (!path || !/^(tasks|planning)\//.test(path)) return;
    event.preventDefault();
    try {
      const res = await get(`/${path}`);
      if (!res.ok) return say("下载失败");
      download(path.split("/").pop(), await res.blob(), res.headers.get("Content-Type"));
    } catch {
      say("下载失败，请检查连接");
    }
  });
  addEventListener("focus", () => refresh().catch(() => say("暂时无法刷新")));
  addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });
  subscribe();
}
