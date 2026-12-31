const el = (id) => document.getElementById(id);
const main = el("main"),
  drawer = el("drawer");
let data = JSON.parse(el("snapshot").textContent);
let byId,
  byUid,
  projects,
  current = "overview",
  filter = {},
  page = 0,
  selection,
  graphId;
const limit = 25;
const { labels, gates, policies, names } = data.dictionary;
const icons = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  tasks: "M9 5h12M9 12h12M9 19h12M2 4l2 2 3-4M2 11l2 2 3-4M2 18l2 2 3-4",
  flow: "M3 3h6v6H3zM15 15h6v6h-6zM9 6h6a3 3 0 0 1 3 3v6M6 9v6a3 3 0 0 0 3 3h6",
  team: "M4 21v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M6 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0M17 4a4 4 0 0 1 0 7m1 4q4 1 4 6",
  quality: "M12 2 3 6v6q1 6 9 10 8-4 9-10V6zM8 12l3 3 5-6",
  events: "M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l3 2",
  arrow: "m9 6 6 6-6 6",
  close: "M5 5l14 14M19 5 5 19",
  theme: "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0M12 3v18",
  project: "M3 5h7l2 2h9v12H3z",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  for (const [k, v] of Object.entries({
    width: 17,
    height: 17,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.6,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}
function node(tag, cls, ...children) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  for (const child of children) if (child !== undefined && child !== null) n.append(child);
  return n;
}
const div = (cls, ...kids) => node("div", cls, ...kids);
const small = (t) => node("small", "", t);
function button(title, fn, cls = "", glyph) {
  const b = node("button", cls, glyph ? icon(glyph) : null, title);
  b.type = "button";
  b.onclick = fn;
  return b;
}
function section(title, content, action) {
  return node("section", "", div("line", node("h2", "", title), action), content);
}
function metric(label, value, caption) {
  return div("stat", small(label), node("strong", "", value), small(caption));
}
function duration(v) {
  return `${(v / 60).toFixed(1)} h`;
}
function tone(c) {
  const kind = c.done
    ? "good"
    : ["BLOCKED", "NEEDS_FIX", "blocked"].includes(c.status)
      ? "bad"
      : ["pendingCI", "AWAITING_HANDOFF", "review", "approved", "integrated"].includes(c.status)
        ? "wait"
        : ["working", "RUNNING", "reviewing", "REVIEWING"].includes(c.status)
          ? "work"
          : "";
  return node("span", `tone ${kind}`, labels[c.status] || c.status);
}
function bar(portions) {
  const track = div("track");
  for (const [width, style] of portions) {
    const fill = div(`fill ${style}`);
    fill.style.width = `${Math.min(100, width * 100)}%`;
    track.append(fill);
  }
  return track;
}
function item(title, desc, fn, end, glyph) {
  const n = button("", fn, "row");
  n.append(div("body", node("span", "title", title), small(desc)));
  if (end) n.append(end);
  if (glyph) n.append(icon("arrow"));
  return n;
}
function cardRow(c) {
  return item(
    c.title,
    `${projects[c.project].title} · ${c.module}`,
    () => detail(c),
    tone(c),
    true,
  );
}
function rows(list, render = cardRow) {
  return list.length ? div("rows", ...list.map(render)) : div("empty", "没有符合条件的记录");
}
function disclosure(title, ...kids) {
  return node("details", "", node("summary", "", title), ...kids);
}
function dateText(value) {
  if (!value) return "时间未记录";
  const dt = new Date(typeof value === "number" && value < 1e11 ? value * 1000 : value);
  return Number.isNaN(dt.valueOf())
    ? "时间未记录"
    : dt.toLocaleString("zh-CN", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}
function setup() {
  byId = new Map(data.cards.map((c) => [c.id, c]));
  byUid = new Map(data.cards.map((c) => [c.uid, c]));
  projects = data.projects;
  el("stamp").textContent =
    `${data.mode === "live" ? "本机快照" : "仓库快照"} · ${dateText(data.time)}`;
}
function go(view, params = {}) {
  current = view;
  filter = params;
  page = 0;
  if (drawer.open) drawer.close();
  render();
  window.scrollTo(0, 0);
}
function nav() {
  const entries = Object.entries(names).map(([k, name]) => {
    const n = button(name, () => go(k), "", k);
    n.setAttribute("aria-current", String(current === k));
    return n;
  });
  el("nav").replaceChildren(...entries);
  el("projects").replaceChildren(
    ...Object.entries(projects).map(([k, v]) => {
      const n = button(v.title, () => go("tasks", { project: k }), "", "project");
      n.setAttribute("aria-current", String(filter.project === k));
      return n;
    }),
  );
}
function overview() {
  const cards = data.cards,
    total = cards.length,
    ready = cards.filter((c) => c.done).length;
  const pending = cards.filter((c) => c.status === "pendingCI").length;
  const live = data.mode === "live",
    pool = data.runs.pool;
  main.append(
    div(
      "line",
      node("h1", "", "交付总览"),
      button(
        "查找任务",
        () => {
          go("tasks");
          el("search").focus();
        },
        "action",
        "tasks",
      ),
    ),
  );
  main.append(
    div(
      "stats",
      metric("全部任务", total.toLocaleString("en-US"), `${Object.keys(projects).length} 个项目`),
      metric(
        "本地验证或签收",
        live ? ready : "—",
        live ? `占全部 ${((100 * ready) / total).toFixed(1)}%` : "未加载原生台账",
      ),
      metric("等待 CI", live ? pending : "—", live ? "原生本地复核通过" : "进度未知"),
      metric("收尾模拟", duration(pool.minutes), `${data.seats} 席 · 按责任组`),
    ),
  );
  const projectRows = Object.entries(projects).map(([k, project]) => {
    const tasks = cards.filter((c) => c.project === k),
      done = tasks.filter((c) => c.done).length,
      ci = tasks.filter((c) => c.status === "pendingCI").length;
    const r = button("", () => go("tasks", { project: k }), "row project");
    const denom = Math.max(1, tasks.length);
    r.append(
      node("span", "title", project.title),
      bar([
        [done / denom, "good"],
        [ci / denom, "wait"],
      ]),
      node(
        "span",
        "count",
        `${(live || project.adapter === "tasks" ? `${done} / ` : "") + tasks.length} 张`,
      ),
      icon("arrow"),
    );
    return r;
  });
  main.append(
    section(
      "项目进度",
      div("rows", ...projectRows),
      live
        ? div(
            "inline",
            node("span", "tone good", "已验证或签收"),
            node("span", "tone wait", "待 CI"),
          )
        : small("仅展示规模"),
    ),
  );
  const blocks = Object.entries(data.impact)
    .filter(([key]) => key !== "native-registration")
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => {
      const b = button(gates[k], () => go("tasks", { hold: k }), "row");
      b.append(node("span", "count", `${n} 张`), icon("arrow"));
      return b;
    });
  const active = section("阻塞影响范围", div("rows", ...blocks), small("含后继，按项去重"));
  const scenario = section(
    "排程对照",
    scenarioBars(["pool", "dynamic", "advance", "reviewed"]),
    button("查看依赖", () => go("flow"), "tool", "flow"),
  );
  scenario.append(node("p", "muted", "48 小时目标 · 未计外部等待和联合验收"));
  main.append(div("columns", active, scenario));
  const focus = data.packets.length
    ? [...new Set(data.packets.map((p) => p.id))].map((k) => byId.get(k))
    : pool.critical.map((k) => byId.get(k));
  main.append(
    section(
      data.packets.length ? "优先核对" : "关键路径",
      rows(focus.slice(0, 5)),
      button("全部任务", () => go("tasks"), "tool", "arrow"),
    ),
  );
}
function scenarioBars(keys) {
  const max = Math.max(1, ...keys.map((k) => data.runs[k].minutes));
  return div(
    "rows",
    ...keys.map((k) => {
      const n = data.runs[k].minutes;
      return div(
        "bar",
        node("span", "", policies[k]),
        bar([[n / max, ""]]),
        node("span", "", duration(n)),
      );
    }),
  );
}
function picker(key, label, entries) {
  const select = node("select");
  select.setAttribute("aria-label", label);
  select.add(new Option(`全部${label}`, ""));
  for (const [id, name] of entries) select.add(new Option(name, id));
  select.value = filter[key] || "";
  select.onchange = () => {
    filter[key] = select.value;
    page = 0;
    list();
    nav();
  };
  return select;
}
function tasks() {
  main.append(
    div(
      "line",
      node("h1", "", names.tasks),
      button("清除筛选", () => go("tasks"), "tool", "close"),
    ),
  );
  const search = node("input");
  search.id = "search";
  search.type = "search";
  search.placeholder = "搜索标题、需求、任务号或文件";
  search.setAttribute("aria-label", "搜索任务");
  search.value = filter.q || "";
  search.oninput = () => {
    filter.q = search.value;
    page = 0;
    list();
  };
  const entries = (key) =>
    [...new Set(data.cards.map((c) => c[key]).filter(Boolean))].sort().map((v) => [v, v]);
  const toolbar = div(
    "toolbar",
    search,
    picker(
      "project",
      "项目",
      Object.entries(projects).map(([k, v]) => [k, v.title]),
    ),
    picker(
      "status",
      "状态",
      entries("status").map(([k]) => [k, labels[k] || k]),
    ),
    picker("hold", "门槛", Object.entries(gates)),
    picker(
      "owner",
      "负责人",
      entries("owner").map(([k]) => [k, `原生组 ${k}`]),
    ),
  );
  const more = disclosure(
    "按模块、阶段、优先级或风险筛选",
    div(
      "toolbar",
      picker("module", "模块", entries("module")),
      picker("phase", "阶段", entries("phase")),
      picker("priorityBand", "优先级", entries("priorityBand")),
      picker("action", "处置", entries("action")),
      picker(
        "risk",
        "风险",
        Object.entries({
          attention: "返修或阻塞",
          critical: "关键路径",
          migration: "迁移卡",
          external: "等待外部证据",
        }),
      ),
    ),
  );
  more.open = Boolean(
    filter.module || filter.risk || filter.action || filter.phase || filter.priorityBand,
  );
  const result = div("");
  result.id = "list";
  main.append(toolbar, more, result);
  list();
}
function list() {
  const q = filter.q?.trim().toLowerCase();
  const crit = new Set(data.runs.pool.critical);
  const found = data.cards.filter((c) => {
    if (
      ["project", "status", "owner", "module", "phase", "priorityBand", "action"].some(
        (k) => filter[k] && c[k] !== filter[k],
      )
    )
      return false;
    if (filter.hold && !c.holds.includes(filter.hold)) return false;
    if (filter.risk === "attention" && !["blocked", "BLOCKED", "NEEDS_FIX"].includes(c.status))
      return false;
    if (filter.risk === "migration" && !c.migration) return false;
    if (filter.risk === "critical" && !crit.has(c.id)) return false;
    if (
      filter.risk === "external" &&
      c.status !== "pendingCI" &&
      !c.holds.some((g) => ["pilot-restart", "owner-proof"].includes(g))
    )
      return false;
    return (
      !q ||
      [
        c.uid,
        c.id,
        c.draft,
        c.title,
        c.source,
        c.original,
        ...(c.aliases || []),
        c.book,
        c.module,
        ...c.paths,
        ...(c.requirements || []),
        ...(c.decisions || []),
        ...(c.joint || []),
        ...(c.journeys || []),
        c.head,
        c.owner,
        c.reviewer,
        c.test,
        c.detail?.goal,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  });
  const pages = Math.max(1, Math.ceil(found.length / limit));
  page = Math.min(pages - 1, page);
  const prev = button(
    "上一页",
    () => {
      page--;
      list();
      main.scrollIntoView();
    },
    "tool",
  );
  const next = button(
    "下一页",
    () => {
      page++;
      list();
      main.scrollIntoView();
    },
    "tool",
  );
  prev.disabled = page === 0;
  next.disabled = page >= pages - 1;
  const project = projects[filter.project];
  el("list").replaceChildren(
    ...(project ? [node("p", "muted", project.goal)] : []),
    div(
      "line",
      small(`${found.length} 张任务`),
      div("inline", prev, small(`${page + 1} / ${pages}`), next),
    ),
    rows(found.slice(page * limit, (page + 1) * limit)),
  );
}
function related(c) {
  return rows(c.map((id) => byUid.get(id)).filter(Boolean), (r) =>
    item(r.title, projects[r.project].title, () => detail(r), tone(r)),
  );
}
function eventRow(e) {
  const verbs = {
    submit: "送验",
    claim: "领取",
    take: "领取",
    accept: "签收",
    review: "复核",
    "review-local": "本地复核",
    merge: "合入",
    reject: "退回",
    approve: "通过",
    handoff: "交接",
    verify: "验收",
    register: "登记",
    "review-source": "复核来源",
    "rebase-spec": "更新规格",
    block: "记录阻塞",
    release: "交还",
    resume: "继续",
    prepare: "提前准备",
    pending: "待办",
    partial: "部分完成",
    join: "汇总子项",
    ready: "可领取",
    reopen: "重开",
    bind: "绑定执行任务",
    recover: "租约回收",
    renew: "续期",
    split: "拆分",
    integrate: "归集",
    "split-child": "登记子项",
    superseded: "已取代",
    unblock: "解除阻塞",
  };
  return [dateText(e.at), verbs[e.op] || e.op, labels[e.status] || e.status, e.head?.slice(0, 10)]
    .filter(Boolean)
    .join(" · ");
}
function detail(c) {
  if (!c) return;
  selection = c.uid;
  const close = button("", () => drawer.close(), "icon", "close");
  close.setAttribute("aria-label", "关闭");
  const title = node("h2", "", c.title);
  title.id = "detailTitle";
  drawer.replaceChildren(
    div("line top", small(`${projects[c.project].title} / ${c.module}`), close),
    title,
    div("line", tone(c), small(`${c.phase} · ${c.minutes} 分钟`)),
    node("p", "copy", c.detail?.goal || c.title),
  );
  if (c.action) drawer.append(div("line", node("strong", "", c.action), small(c.priorityBand)));
  for (const f of c.findings || []) drawer.append(node("p", "muted", f));
  if (c.dispatchHold) drawer.append(node("p", "copy", c.dispatchHold));
  if (c.holds.length)
    drawer.append(
      div(
        "inline",
        ...c.holds.map((k) => button(gates[k], () => go("tasks", { hold: k }), "pill")),
      ),
    );
  const check = div("copy", c.test);
  drawer.append(section("验证与交接", check));
  if (c.revision) check.append(node("p", "muted", c.revision));
  if (c.joint?.length)
    drawer.append(
      disclosure(
        "跨项目验收",
        ...data.acceptance
          .filter((row) => c.joint.includes(row.id))
          .map((row) =>
            div(
              "copy",
              node("strong", "", row.title),
              node("p", "", row.evidence),
              rows(row.tasks.filter((id) => id !== c.uid).map((id) => byUid.get(id))),
            ),
          ),
      ),
    );
  const children = data.team.filter((t) => t.parent === c.uid || t.source === c.uid);
  if (children.length)
    drawer.append(
      disclosure(
        "在途子项",
        rows(children, (t) => div("row", t.title, tone(t))),
      ),
    );
  const choices = data.packets.filter((p) => p.id === c.id);
  if (choices.length)
    drawer.append(disclosure("只读准备项", ...choices.map((p) => node("p", "copy", p.goal))));
  drawer.append(
    div(
      "line",
      node("h3", "", "依赖关系"),
      button(
        "在图中查看",
        () => {
          graphId = c.id;
          go("flow");
        },
        "tool",
        "flow",
      ),
    ),
  );
  if (c.needs.length)
    drawer.append(
      disclosure(`直接前置 ${c.needs.length} · 待完成 ${c.waiting.length}`, related(c.needs)),
    );
  if (c.followers.length)
    drawer.append(disclosure(`直接后继 ${c.followers.length}`, related(c.followers)));
  const heading = {
    positive: "正例",
    negative: "反例",
    acceptance: "验收条件",
    read: "阅读入口",
    steps: "实施步骤",
    limits: "范围限制",
    risk: "风险",
    decisions: "决策依据",
  };
  for (const [k, v] of Object.entries(heading))
    if (c.detail?.[k]) drawer.append(disclosure(v, div("copy", c.detail[k])));
  drawer.append(
    disclosure(`涉及路径 · ${c.paths.length}`, div("code", c.paths.join("\n") || "只读")),
  );
  const trace = [
    c.uid,
    `来源 ${c.source}`,
    c.draft && `演练 ${c.draft}`,
    `当前 ${c.id}`,
    c.book,
    c.nativeBook,
    c.branch,
    c.head,
    c.owner && `负责人 ${c.owner}`,
    c.reviewer && `复核 ${c.reviewer}`,
    c.requirements?.join(" "),
    c.journeys?.join(" "),
    c.decisions?.join(" "),
  ].filter(Boolean);
  drawer.append(disclosure("来源与版本", div("code", trace.join("\n"))));
  if (c.evidence?.length)
    drawer.append(
      disclosure(
        "核验依据",
        rows(c.evidence, ([name, value]) => div("row", name, small(value))),
      ),
    );
  if (c.history?.length)
    drawer.append(
      disclosure(
        `历史记录 · ${c.history.length}`,
        ...c.history
          .slice()
          .reverse()
          .map((e) => node("p", "copy", eventRow(e))),
      ),
    );
  drawer.scrollTop = 0;
  if (!drawer.open) drawer.showModal();
  close.focus({ preventScroll: true });
}
function graph(c) {
  if (!c) return div("empty", "暂无节点");
  const group = (title, ids) =>
    div(
      "nodes",
      small(`${title} · ${ids.length}`),
      ...ids.map((id) => {
        const card = byUid.get(id);
        const b = button(card.title, () => {
          graphId = card.id;
          render();
          el("focusNode").focus();
        });
        if (id === c.uid) {
          b.id = "focusNode";
          b.setAttribute("aria-current", "true");
          b.onclick = () => detail(c);
        }
        return b;
      }),
    );
  return div(
    "graph",
    group("前置", c.needs),
    group("当前任务", [c.uid]),
    group("后继", c.followers),
  );
}
function flow() {
  main.append(node("h1", "", names.flow));
  const run = data.runs.pool;
  main.append(graph(byId.get(graphId || run.critical[0])));
  const card = byId.get(graphId || run.critical[0]);
  if (card) main.append(button("查看任务详情", () => detail(card), "tool", "arrow"));
  main.append(section("收尾模拟", scenarioBars(Object.keys(data.runs))));
  main.append(
    node(
      "p",
      "muted",
      "五席、十席和两线各十席使用固定容量。其余按 " +
        data.seats +
        " 席模拟，未计外部等待与最终联合验收。",
    ),
  );
  if (data.forecast?.count) {
    const f = data.forecast;
    main.append(
      section(
        "计费历史重采样 · 动态分配",
        div(
          "stats",
          ...Object.entries(f.percentiles).map(([k, n]) =>
            metric(k.toUpperCase(), duration(n), "模拟用时"),
          ),
          metric("48 小时内", `${f.within48} / ${f.count}`, "模拟次数"),
        ),
      ),
    );
  }
  if (data.target?.tasks) {
    const { tasks, late, lowerBoundMinutes, seatMinutes } = data.target;
    main.append(
      section(
        "48 小时容量",
        div(
          "stats",
          metric("模拟收尾", `${tasks - late} / ${tasks}`, "准备项独立复核"),
          metric("工时需求", duration(data.runs.reviewed.load), "累计席时"),
          metric("满载容量", duration(seatMinutes), "累计席时"),
          metric("用时下限", duration(lowerBoundMinutes), "受总量和依赖约束"),
        ),
      ),
    );
  }
  if (data.checkpoints?.length)
    main.append(
      disclosure(
        "48 小时模拟 · 提前准备并独立复核",
        rows(data.checkpoints, (r) =>
          div(
            "row",
            div(
              "body",
              node("strong", "", `第 ${r.hour} 小时`),
              small(`${r.busy} 席在办 · ${r.reviews} 项等待复核`),
            ),
            `累计模拟收尾 ${r.closed} 张`,
          ),
        ),
      ),
    );
  const chain = div(
    "flow",
    ...run.critical.map((id, i) => {
      const c = byId.get(id),
        r = cardRow(c);
      r.prepend(node("span", "step", String(i + 1).padStart(2, "0")));
      return r;
    }),
  );
  main.append(
    section("关键路径", chain, small(`按责任组 · 依赖链下限 ${duration(run.criticalMinutes)}`)),
  );
}
function team() {
  main.append(
    node("h1", "", names.team),
    node(
      "p",
      "muted",
      data.paused ? "已暂停新领取" : `本轮执行与复核共用 ${data.capacity} 席，原生组别单独记录。`,
    ),
  );
  const busy = data.team.filter((t) => t.seat);
  main.append(
    section(
      "当前席位",
      rows(busy, (t) =>
        div(
          "row",
          node("span", "pill", `席位 ${t.seat}`),
          div(
            "body",
            t.title,
            small(
              t.status === "external"
                ? "原生席位已预留"
                : `${t.actor} · ${t.expired ? "已过期，需核实" : `租约至 ${dateText(t.until)}`}`,
            ),
          ),
          tone(t),
        ),
      ),
      small(`${busy.length} / ${data.capacity}`),
    ),
  );
  const { totals, agents } = data.nativeTeam;
  if (totals) {
    main.append(
      disclosure(
        `原生分工 · ${totals.claimed} 项已领 · ${totals.drafts} 份提前稿 · ${totals.ready} 项可领`,
        rows(agents, (a) => {
          const suggestion = byId.get(`ao/${a.suggested}`);
          const title = `原生组 ${a.id}`;
          const summary = `${a.items.length} 项在途 · ${a.drafts.length} 份提前稿`;
          return suggestion
            ? item(title, suggestion.title, () => detail(suggestion), null, true)
            : div("row", title, small(summary));
        }),
      ),
    );
  }
  const resting = data.team.filter((t) => !t.seat);
  if (resting.length)
    main.append(
      section(
        "等待分配或交接",
        rows(resting, (t) => div("row", t.title, tone(t))),
      ),
    );
  main.append(
    section(
      "原生台账在途",
      rows(
        data.cards.filter((c) =>
          ["claimed", "RUNNING", "REVIEWING", "IMPLEMENTED", "NEEDS_FIX"].includes(c.status),
        ),
      ),
    ),
  );
  main.append(
    section(
      "只读准备顺序",
      rows(data.packets, (p) =>
        item(p.goal, byId.get(p.id).title, () => detail(byId.get(p.id)), null, true),
      ),
    ),
  );
}
function quality() {
  main.append(node("h1", "", names.quality));
  const stage = data.transition;
  if (stage) {
    const lines = Object.entries(stage.unresolved).map(([id, states]) => {
      const open = Object.values(states).reduce((sum, n) => sum + n, 0);
      return item(
        projects[id].title,
        open ? `尚有 ${open} 张待交付` : "来源任务已核对",
        () => go("tasks", { project: id }),
        null,
        true,
      );
    });
    const progress = data.adopted
      ? "已登记联合验收"
      : stage.readyForJointTests
        ? "可开始同版联合验收"
        : stage.sourcesAccepted
          ? "等待归集分支"
          : "等待两线收尾";
    const branch = stage.tip ? `目标提交 ${stage.tip.slice(0, 12)}` : "尚未创建统一分支";
    main.append(
      section("两线交接", div("rows", ...lines), small(progress)),
      node("p", "muted", branch),
    );
  }
  const issues = data.cards.filter((c) =>
    [
      "BLOCKED",
      "blocked",
      "NEEDS_FIX",
      "REVIEWING",
      "IMPLEMENTED",
      "review",
      "integrated",
      "reviewing",
      "approved",
    ].includes(c.status),
  );
  main.append(section("需要处理", rows(issues)));
  const pending = data.cards.filter((c) => c.status === "pendingCI");
  main.append(
    section(
      "等待 CI",
      rows(pending.slice(0, 4)),
      button(
        `查看全部 ${pending.length}`,
        () => go("tasks", { status: "pendingCI" }),
        "tool",
        "arrow",
      ),
    ),
  );
  const titles = {
    "ao+pay": "持续委托与计费",
    "pay+ao": "计费与持续委托",
    "main+pay+ao": "主分支 → 计费 → 持续委托",
    "main+ao+pay": "主分支 → 持续委托 → 计费",
    "ao+pay+main": "持续委托 → 计费 → 主分支",
    "pay+ao+main": "计费 → 持续委托 → 主分支",
  };
  main.append(
    section(
      "合并预演",
      rows(Object.entries(data.merges), ([k, r]) =>
        div(
          "row",
          div("body", titles[k], small(`结果树 ${r.tree.slice(0, 12)}`)),
          `${r.conflicts.length} 条冲突路径`,
        ),
      ),
    ),
  );
  main.append(node("p", "muted", "文件树相同仍需核对业务行为和联合回归。"));
  if (data.acceptance?.length) {
    const cases = data.acceptance.map((r) =>
      disclosure(
        r.title,
        node("p", "muted", `${r.tasks.length} 张关联卡 · ${r.waiting.length} 张待交付`),
        ...[
          ["操作", r.steps],
          ["正例", r.positive],
          ["反例", r.negative],
          ["证据", r.evidence],
          ["外部条件", r.external],
        ].map(([label, v]) => node("p", "copy", node("strong", "", `${label}　`), v)),
        rows(r.tasks.map((id) => byUid.get(id))),
      ),
    );
    main.append(section("联合验收", div("", ...cases), small("需同版实测")));
  }
  main.append(
    section(
      "跨项目共享路径",
      div(
        "",
        ...Object.entries(data.overlaps).map(([file, ids]) =>
          disclosure(file, rows(ids.map((id) => byId.get(id)))),
        ),
      ),
    ),
  );
}
function events() {
  main.append(node("h1", "", names.events));
  const entries = data.cards
    .flatMap((c) => (c.history || []).map((e) => ({ c, e })))
    .sort((a, b) => b.e.at - a.e.at);
  main.append(
    section(
      "最近变更",
      rows(entries.slice(0, 100), ({ c, e }) =>
        item(c.title, eventRow(e), () => detail(c), null, true),
      ),
      small(`共 ${entries.length} 条 · 按任务查看完整记录`),
    ),
  );
}
function render() {
  nav();
  main.replaceChildren();
  ({ overview, tasks, flow, team, quality, events })[current]();
}
setup();
render();
const scheme = window.matchMedia("(prefers-color-scheme: dark)");
function theme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
theme(scheme.matches);
scheme.addEventListener("change", (e) => theme(e.matches));
el("theme").append(icon("theme"));
el("theme").onclick = () => theme(document.documentElement.dataset.theme !== "dark");
drawer.addEventListener("click", (e) => {
  if (e.target === drawer && e.clientX < drawer.getBoundingClientRect().left) drawer.close();
});
if (location.protocol === "http:" && location.hostname === "127.0.0.1") {
  const updates = new EventSource("/events");
  let sequence = 0;
  updates.onmessage = async () => {
    const revision = ++sequence;
    try {
      const r = await fetch("/snapshot", { cache: "no-store" });
      if (!r.ok) throw Error("snapshot");
      const next = await r.json();
      if (revision !== sequence) return;
      const active = document.activeElement;
      const editing = active?.id === "search" ? [active.selectionStart, active.selectionEnd] : null;
      const openSections = new Set(
        [...document.querySelectorAll("details[open] > summary")].map((n) => n.textContent),
      );
      const scroll = drawer.scrollTop;
      data = next;
      setup();
      render();
      if (drawer.open) {
        if (byUid.has(selection)) detail(byUid.get(selection));
        else drawer.close();
      }
      for (const n of document.querySelectorAll("details > summary"))
        if (openSections.has(n.textContent)) n.parentElement.open = true;
      if (editing && el("search")) {
        el("search").focus({ preventScroll: true });
        el("search").setSelectionRange(...editing);
      }
      drawer.scrollTop = scroll;
    } catch {
      el("stamp").textContent = "刷新失败 · 保留旧快照";
    }
  };
  updates.onerror = () => {
    el("stamp").textContent = "等待重新连接";
  };
}
