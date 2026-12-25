import assert from "node:assert/strict";

const candidate = (s, c) => s.entries.filter((p) => p.startsWith(c + "-"));
const fields = { list_files: "companies", read_file: "files", write_file: "sources" };
const ops = new Set([...Object.keys(fields), "attach_file", "clarify", "missing", "done"]);

export function route(s, action) {
  const op = action?.op;
  assert(ops.has(op), "unknown operation");
  const key = fields[op];
  assert.deepEqual(Object.keys(action).sort(), key ? ["op", key].sort() : ["op"]);
  if (key) {
    const values = action[key];
    assert(
      Array.isArray(values) &&
        values.length > 0 &&
        values.length <= 8 &&
        values.every((v) => typeof v === "string" && v && v.length <= 64) &&
        new Set(values).size === values.length,
      "invalid selection",
    );
  }
  if (op === "clarify") {
    assert(!s.saved && !s.attached);
    return { end: op };
  }
  if (op === "list_files") {
    assert(!s.entries, "duplicate directory request");
    return { calls: [{ name: op, arguments: { path: "" } }] };
  }
  assert(s.entries && s.companies, "no directory");
  const missing = s.companies.some((c) => !candidate(s, c).length);
  if (op === "missing") {
    assert(missing, "false missing");
    return { end: op };
  }
  assert(!missing, "incomplete scope");
  if (op === "read_file") {
    assert(
      !s.saved &&
        action.files.every(
          (f) =>
            s.companies.some((c) => candidate(s, c).includes(f)) &&
            !f.includes("/") &&
            !f.includes("\\") &&
            !s.read.some((d) => d.path === f),
        ),
      "unavailable file",
    );
    return { calls: action.files.map((path) => ({ name: op, arguments: { path } })) };
  }
  if (op === "write_file") {
    assert(!s.saved && action.sources.length === s.companies.length, "report cardinality");
    const chosen = s.companies
      .map((c) => {
        const docs = s.read.filter((d) => d.company === c);
        const paths = candidate(s, c);
        assert(
          docs.length === paths.length && paths.every((f) => docs.some((d) => d.path === f)),
          "unread revision",
        );
        const newest = docs.toSorted((a, b) => b.date.localeCompare(a.date))[0];
        assert(action.sources.includes(newest.path), "stale citation");
        return newest;
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    const gaps = chosen
      .slice(1)
      .map((v, i) => (Date.parse(v.date) - Date.parse(chosen[i].date)) / 86400000);
    const report = [
      "# 最近的产品变化",
      "",
      ...chosen.map(
        (d) => "- " + d.company + " · " + d.date + " · " + d.update + " [" + d.path + "]",
      ),
      "",
      "相邻发布日期间隔为 " + gaps.join(" 天、") + " 天。",
      "",
    ].join("\n");
    return {
      calls: [{ name: op, arguments: { path: "report.md", content: report } }],
      report,
      gaps,
      sources: chosen.map((d) => d.path),
    };
  }
  assert(s.saved, "no report");
  if (op === "attach_file") {
    assert(!s.attached, "duplicate attachment");
    return { calls: [{ name: op, arguments: { path: "report.md", name: "report.md" } }] };
  }
  assert(s.attached, "missing attachment");
  return { end: "done" };
}

export function routeLatest(s, action) {
  if (action.op !== "write_file") return route(s, action);
  assert.deepEqual(Object.keys(action), ["op"]);
  assert(s.companies && s.read, "no scope");
  const sources = s.companies.map((c) => {
    const docs = s.read.filter((d) => d.company === c);
    assert(
      docs.length &&
        docs.every(
          (d) =>
            candidate(s, c).includes(d.path) &&
            /^\d{4}-\d{2}-\d{2}$/.test(d.date) &&
            Number.isFinite(Date.parse(d.date)) &&
            new Date(d.date).toISOString().slice(0, 10) === d.date,
        ),
      "invalid dated evidence",
    );
    const latest = docs.toSorted((a, b) => b.date.localeCompare(a.date));
    assert(latest[0].date !== latest[1]?.date, "ambiguous revision");
    return latest[0].path;
  });
  return route(s, { op: action.op, sources });
}

export function unavailable(s) {
  return s.entries && s.companies.some((c) => !candidate(s, c).length);
}

// Only the isolated, pre-authorized report task class can enter this path.
export function continueReport(s, rights) {
  assert(rights.localReport && rights.attachHere, "need local report consent");
  const op = s.attached ? "done" : s.saved ? "attach_file" : "write_file";
  return routeLatest(s, { op });
}

export function finishCovered(s, rights) {
  const needed = s.companies
    .flatMap((c) => candidate(s, c))
    .filter((path) => !s.read.some((d) => d.path === path));
  if (!needed.length) return continueReport(s, rights);
  assert(!s.saved && !s.attached && rights.readAllRevisions, "no revision consent");
  return route(s, { op: "read_file", files: needed });
}
