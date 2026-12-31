"use strict";
(() => {
const { report, baseline, diff, runs } = JSON.parse(document.getElementById("data").textContent);
const app = document.getElementById("app");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

/* DOM: text always goes through text nodes, so recorded payloads can never become markup. */
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return el;
};
const svg = (cls, box, ...shapes) => {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("viewBox", box); el.setAttribute("class", cls); el.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of shapes) {
    const s = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    el.append(s);
  }
  return el;
};
const path = (d, cls) => ["path", cls ? { d, class: cls } : { d }];
const symbols = {
  passed: ["ok", "M3 8.5l3.2 3L13 4.5"], failed: ["bad", "M4 4l8 8M12 4l-8 8"],
  inconclusive: ["warn", "M5 5.5a3 3 0 1 1 4.2 2.7C8.4 8.6 8 9 8 10M8 12.5v1.5"], skipped: ["dim", "M4 8h8"],
  improved: ["ok", "M8 13V3M4 7l4-4 4 4"], regressed: ["bad", "M8 3v10M4 9l4 4 4-4"], unchanged: ["dim", "M4 6h8M4 10h8"],
};
const sym = (s) => svg(`sym ${symbols[s][0]}`, "0 0 16 16", path(symbols[s][1]));
const icons = {
  play: [path("M5 3l8 5-8 5z", "f")], pause: [path("M4 3h3v10H4zM9 3h3v10H9z", "f")],
  prev: [path("M10 3L5 8l5 5")], next: [path("M6 3l5 5-5 5")], theme: [path("M8 2a6 6 0 0 0 0 12z", "f"), ["circle", { cx: 8, cy: 8, r: 6 }]],
  plus: [path("M8 3v10M3 8h10")], minus: [path("M3 8h10")],
};
const icon = (n) => svg("", "0 0 16 16", ...icons[n]);

const ms = (v) => v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(v < 10 ? 1 : 0)} ms`;
const usd = (v) => v === null ? "unknown" : v === 0 ? "$0" : `$${v.toFixed(v < 0.01 ? 6 : 4)}`;
const pct = (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
const kindOf = (type) => type.split(".")[0] === "run" ? "agent" : type.split(".")[0];
const isBad = (e) => e.status === "error" || e.type === "assertion.failed";
const shownExecution = (t) => {
  const bad = t.executions.findLastIndex((e) => e.status === "failed");
  return t.status === "failed" && bad >= 0 ? bad : t.executions.length - 1;
};

/* Shapes repeat what hue says: circle model, square tool, diamond approval, bar retrieval. */
const glyph = (kind, { bad = false, gone = false, label } = {}) => {
  const a = { fill: gone ? "none" : "currentColor", stroke: "currentColor", "stroke-width": 1.5, ...(gone ? { class: "gone" } : {}) };
  const shape = {
    model: ["circle", { cx: 7, cy: 7, r: 5, ...a }], tool: ["rect", { x: 2, y: 2, width: 10, height: 10, ...a }],
    approval: ["path", { d: "M7 .8L13.2 7 7 13.2.8 7z", ...a }], retrieval: ["rect", { x: 1.5, y: 5, width: 11, height: 4, ...a }],
    assertion: ["path", { d: bad ? "M3 3l8 8M11 3l-8 8" : "M2.5 7.5l3 3 6-7", ...a, fill: "none", "stroke-width": 2 }],
    agent: ["circle", { cx: 7, cy: 7, r: 4, ...a, fill: "none" }],
  }[kind];
  const s = svg(bad ? "k-bad" : `k-${kind}`, "0 0 14 14", shape, ...(bad && kind !== "assertion" ? [["path", { d: "M4.5 4.5l5 5M9.5 4.5l-5 5", stroke: "var(--bg)", "stroke-width": 1.5 }]] : []));
  if (label) { const t = document.createElementNS("http://www.w3.org/2000/svg", "title"); t.textContent = label; s.prepend(t); }
  return s;
};

/* Spans: one start event and, unless it was cut off, one end event sharing a spanId. */
const spansOf = (events) => {
  const open = new Map(), spans = [];
  for (const [i, e] of events.entries()) {
    const kind = kindOf(e.type), s = open.get(e.spanId);
    if (s) { s.end = Math.max(s.start, e.offsetMs); s.last = i; s.bad ||= isBad(e); s.denied ||= e.attributes.granted === false; continue; }
    const span = { id: e.spanId, kind, name: e.name, start: e.offsetMs, end: e.offsetMs, first: i, last: i, bad: isBad(e), point: e.status !== "pending" };
    open.set(e.spanId, span); spans.push(span);
  }
  return spans;
};
const isStep = (s) => s.kind === "model" || s.kind === "tool" || s.kind === "approval";
/* Walk back from the end, each time taking the step that finished last before the current one began. */
const criticalPath = (spans) => {
  const steps = spans.filter(isStep).sort((a, b) => b.end - a.end), out = new Set();
  let cursor = Infinity;
  for (const s of steps) if (s.end <= cursor) { out.add(s.id); cursor = s.start; }
  return out;
};
const stepsOf = (t) => t?.executions.length ? spansOf(t.executions[shownExecution(t)].events).filter(isStep) : [];
const stripKey = (s) => `${s.kind}:${s.name}`;
/* A failed approval check says which step ran without a person. Put the approval that should have come first back in as an outline. */
const expectedSteps = (t, steps) => {
  const check = t?.executions[shownExecution(t)]?.assertions.find((a) => a.name === "toRequireApproval" && a.outcome === "failed" && !a.negated);
  if (!check || !check.actual || check.actual.requested?.length !== 0) return undefined;
  const ran = steps.findIndex((s) => s.kind === "tool" && s.name === check.actual.ranWithoutApproval), at = ran < 0 ? steps.length : ran;
  return steps.toSpliced(at, 0, { kind: "approval", name: check.expected?.approval ?? "approval" });
};
const strip = (steps, missingFrom) => {
  const shown = steps.slice(0, 24), groups = [];
  let end = -1;
  for (const s of shown) {
    if (groups.length && s.start < end) groups.at(-1).push(s); else groups.push([s]);
    end = Math.max(end, s.end);
  }
  const absent = [];
  const kids = groups.map((g) => {
    const marks = g.map((s) => glyph(s.kind, { bad: s.bad, label: `${s.kind} ${s.name}` }));
    return g.length > 1 ? h("span", { class: "par" }, marks) : marks;
  });
  if (missingFrom) {
    const have = new Map();
    for (const s of steps) have.set(stripKey(s), (have.get(stripKey(s)) ?? 0) + 1);
    let before = 0;
    const lost = [];
    for (const s of missingFrom) {
      const n = have.get(stripKey(s)) ?? 0;
      if (n) { have.set(stripKey(s), n - 1); before++; } else { lost.push([before, s]); absent.push(`missing ${s.kind} ${s.name}`); }
    }
    const flat = [];
    groups.forEach((g, i) => { flat.push([g.length, kids[i]]); });
    const out = [];
    let passed = 0;
    for (const [n, node] of [...flat, [Infinity, null]]) {
      while (lost.length && lost[0][0] <= passed) out.push(glyph(lost[0][1].kind, { gone: true, label: `missing ${lost.shift()[1].name}` }));
      if (node) out.push(node);
      passed += n;
    }
    kids.splice(0, kids.length, ...out);
  }
  const names = steps.slice(0, 24).map((s) => `${s.kind} ${s.name}${s.bad ? " failed" : ""}`).concat(absent).join(", ");
  return h("span", { class: "strip", role: "img", "aria-label": names || "No steps" }, kids, steps.length > 24 && h("span", { class: "meta" }, `+${steps.length - 24}`));
};

const json = (value) => {
  let text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "null";
  const pre = h("pre");
  const paint = (s) => {
    pre.replaceChildren();
    if (typeof value === "string") { pre.textContent = s; return; }
    let at = 0;
    for (const m of s.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|\b(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)\b/gi)) {
      pre.append(s.slice(at, m.index), h("span", { class: m[2] ? "jk" : m[1] ? "js" : "jn" }, m[1] ?? m[0]), m[2] ?? "");
      at = m.index + m[0].length;
    }
    pre.append(s.slice(at));
  };
  const box = h("div", { class: "box", tabindex: 0, role: "group", "aria-label": "Recorded value" }, pre);
  if (text.length <= 12000) { paint(text); return box; }
  paint(text.slice(0, 12000));
  box.append(h("button", { class: "btn", onclick: (e) => { paint(text); e.currentTarget.remove(); } }, `Show all ${text.length.toLocaleString()} characters`));
  return box;
};

/* Shell */
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };
document.documentElement.dataset.theme = store.get("neuron-theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
const toggleTheme = () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next; store.set("neuron-theme", next); redraw?.();
};
let redraw = null, keys = {}, cleanup = null;
const live = h("div", { class: "sr", "aria-live": "polite" });
const main = h("main", { id: "main", tabindex: -1 });
const nav = h("nav", { "aria-label": "Report" });
app.replaceChildren(h("div", { class: "shell" },
  h("a", { class: "skip", href: "#main", onclick: (e) => { e.preventDefault(); main.focus(); } }, "Skip to content"),
  h("header", { class: "top" }, h("a", { class: "brand", href: runs ? "/" : "#/" }, "NEURON"), nav, h("span", { class: "grow" }),
    h("button", { class: "btn", onclick: () => palette() }, "Go to", h("kbd", { class: "hint" }, /Mac/.test(navigator.platform) ? "Cmd K" : "Ctrl K")),
    h("button", { class: "btn icon", onclick: toggleTheme, "aria-label": "Switch between light and dark theme" }, icon("theme"))),
  main, live));

const links = () => [
  runs && ["Runs", "/", !report], report && ["Tests", "#/", null], diff && ["Diff", "#/diff", null],
].filter(Boolean);
const setNav = (current) => nav.replaceChildren(...links().map(([label, href]) => h("a", { href, "aria-current": label === current ? "page" : null }, label)));

/* Runs */
const viewRuns = () => {
  setNav("Runs"); document.title = "Runs - NEURON";
  if (!runs.length) return h("div", { class: "page" }, h("h1", {}, "No runs yet"), h("p", { class: "empty" }, "Run ", h("span", { class: "mono" }, "neuron test"), " in this project, then reload."));
  return h("div", { class: "page" }, h("div", { class: "head" }, h("div", {}, h("h1", {}, "Runs"), h("p", {}, "Recorded on this machine, newest first. Compare opens a run against the one before it."))),
    h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Result", "Agent", "Passed", "Failed", "Started", "Run", ""].map((t) => h("th", { scope: "col" }, t || h("span", { class: "sr" }, "Compare"))))),
      h("tbody", {}, runs.map((r, i) => h("tr", {},
        h("td", {}, sym(r.failed ? "failed" : r.inconclusive ? "inconclusive" : "passed"), h("span", { class: "sr" }, r.failed ? "failed" : "passed")),
        h("td", {}, h("a", { href: `/runs/${r.id}` }, r.agent ?? "no agent")), h("td", { class: "num" }, String(r.passed)), h("td", { class: `num ${r.failed ? "bad" : "dim"}` }, String(r.failed)),
        h("td", { class: "num" }, new Date(r.startedAt).toLocaleString()), h("td", { class: "mono dim" }, r.id.slice(0, 8)),
        h("td", {}, runs[i + 1] && h("a", { href: `/runs/${r.id}?baseline=${runs[i + 1].id}#/diff` }, "Compare"))))))));
};

/* Tests */
const facts = (rows) => h("dl", { class: "facts" }, rows.map(([k, v, cls]) => h("div", {}, h("dt", {}, k), h("dd", { class: cls }, v))));
const legend = () => h("p", { class: "legend meta" }, [["model", "model call"], ["tool", "tool call"], ["approval", "approval"]].map(([k, t]) => h("span", {}, h("span", { class: "strip" }, glyph(k)), t)), h("span", {}, h("span", { class: "strip" }, glyph("approval", { gone: true })), "required, never asked"), h("span", {}, "outlined together: ran in parallel"));
const viewTests = () => {
  const t = report.totals, bad = t.failed > 0;
  setNav("Tests"); document.title = `${bad ? `${t.failed} failed` : "Passed"} - NEURON`;
  const order = { failed: 0, inconclusive: 1, passed: 2, skipped: 3 };
  const tests = report.tests.map((x, i) => [x, i]).sort((a, b) => order[a[0].status] - order[b[0].status] || a[1] - b[1]);
  const title = t.policyViolations ? `${t.policyViolations} ${t.policyViolations === 1 ? "test" : "tests"} broke a policy` : bad ? `${t.failed} of ${report.tests.length} tests failed` : t.inconclusive ? `${t.inconclusive} tests were inconclusive` : report.tests.length ? "Every test passed" : "No tests ran";
  return h("div", { class: "page" },
    h("div", { class: "head" }, h("div", {}, h("h1", {}, title),
      h("p", {}, report.agent ? `${report.agent.id} version ${report.agent.version}` : "No agent", report.mode === "fixture" ? ", replayed from recordings with no live calls" : ", live run", `, ${new Date(report.startedAt).toLocaleString()}`)), h("span", { class: "mono dim" }, report.id.slice(0, 8))),
    facts([["Passed", String(t.passed)], ["Failed", String(t.failed), bad ? "bad" : ""], ["Inconclusive", String(t.inconclusive), t.inconclusive ? "warn" : ""], ["Policy violations", String(t.policyViolations), t.policyViolations ? "bad" : ""],
      ["Cost", usd(t.costUsd), t.costUsd === null ? "warn" : ""], ["Duration", ms(t.durationMs)], ...(diff ? [["Against baseline", diff.verdict, { regressed: "bad", improved: "ok", inconclusive: "warn" }[diff.verdict] ?? ""]] : [])]),
    h("ul", { class: "tests" }, tests.map(([x, i]) => {
      const n = shownExecution(x), e = x.executions[n], why = e?.assertions.find((a) => a.outcome !== "passed")?.explanation ?? e?.error?.message;
      return h("li", {}, h("a", { class: "test", href: `#/test/${i}/${Math.max(n, 0)}` }, h("span", {}, sym(x.status), h("span", { class: "sr" }, x.status)),
        h("span", { class: "title" }, x.title, x.critical && h("span", { class: "tag" }, "critical"), x.flaky && h("span", { class: "tag warn" }, "flaky"), x.executions.length > 1 && h("span", { class: "tag" }, `${x.executions.length} executions`)),
        strip(stepsOf(x), expectedSteps(x, stepsOf(x))), h("span", { class: "num r dim" }, e ? ms(e.durationMs) : ""), h("span", { class: "num r dim cost" }, e?.usage ? usd(e.usage.costUsd) : ""), why && x.status !== "passed" && h("span", { class: "why" }, why)));
    })), legend());
};

/* Diff */
const viewDiff = () => {
  setNav("Diff"); document.title = "Behavior diff - NEURON";
  const changed = diff.tests.filter((t) => t.changes.length), same = diff.tests.length - changed.length;
  const find = (r, id) => r.tests.find((t) => t.id === id);
  changed.sort((a, b) => b.critical - a.critical || (b.verdict === "regressed") - (a.verdict === "regressed"));
  return h("div", { class: "page" },
    h("div", { class: "head" }, h("div", {}, h("h1", {}, diff.critical ? `${diff.critical} critical ${diff.critical === 1 ? "regression" : "regressions"}` : changed.length ? `${changed.length} ${changed.length === 1 ? "test" : "tests"} behaved differently` : "Same behavior"),
      h("p", {}, `${baseline.agent?.name ?? "baseline"} (${baseline.id.slice(0, 8)}) compared with ${report.agent?.name ?? "candidate"} (${report.id.slice(0, 8)}).`))),
    facts([["Cost", `${usd(diff.cost.baseline)} to ${usd(diff.cost.candidate)}${diff.cost.changePct === null ? "" : ` (${pct(diff.cost.changePct)})`}`], ["Duration", `${ms(diff.latency.baseline)} to ${ms(diff.latency.candidate)}`], ["Unchanged tests", String(same)]]),
    changed.map((t) => {
      const a = stepsOf(find(baseline, t.id)), b = stepsOf(find(report, t.id)), index = report.tests.findIndex((x) => x.id === t.id);
      return h("section", { class: "dtest" }, h("header", {}, sym(t.verdict), h("h2", {}, t.title), t.critical && h("span", { class: "bad" }, "critical"),
        h("span", { class: "grow" }), index >= 0 && report.tests[index].executions.length > 0 && h("a", { class: "btn", href: `#/test/${index}/${shownExecution(report.tests[index])}` }, "Open trace")),
      h("div", { class: "pair" }, h("span", { class: "meta" }, "Before"), strip(a), h("span", { class: "meta" }, "After"), strip(b, a)),
      t.changes.map((c) => h("div", { class: "change" }, sym(c.verdict), h("div", {}, h("div", {}, h("span", { class: "sr" }, `${c.verdict}. `), c.summary),
        (c.area === "tool" || c.area === "output") && h("div", { class: "ba" }, c.baseline !== null && h("div", {}, h("h3", {}, "Before"), json(c.baseline)), c.candidate !== null && h("div", {}, h("h3", {}, "After"), json(c.candidate)))))));
    }), changed.length > 0 && h("p", { class: "legend meta" }, h("span", {}, h("span", { class: "strip" }, glyph("approval", { gone: true })), "dashed: present before, missing after")));
};

/* Trace */
const viewTrace = (ti, ei) => {
  const test = report.tests[ti], execution = test?.executions[ei];
  if (!execution) return h("div", { class: "page" }, h("h1", {}, "Not found"), h("p", { class: "empty" }, test ? "This test was skipped, so there is no trace." : "This report has no such test."));
  setNav(null); document.title = `${test.title} - NEURON`;
  const base = baseline?.tests.find((t) => t.id === test.id), change = diff?.tests.find((t) => t.id === test.id);
  const events = execution.events, spans = spansOf(events), critical = criticalPath(spans);
  const total = Math.max(events.at(-1)?.offsetMs ?? 0, 0.001), byId = new Map(events.map((e, i) => [e.eventId, i]));
  const spanAt = new Map(spans.map((s) => [s.id, s]));
  const depth = new Map();
  for (const e of events) if (!depth.has(e.spanId)) depth.set(e.spanId, e.parentSpanId && depth.has(e.parentSpanId) ? depth.get(e.parentSpanId) + 1 : 0);
  const failures = events.flatMap((e, i) => isBad(e) ? [i] : []);
  let selected = failures[0] ?? 0, time = events[selected]?.offsetMs ?? 0, playing = false, frame = 0, timer = 0, speed = 1, showPath = false;
  let from = 0, span = total * 1.04, visible = events.map((_, i) => i);

  /* Event list: only the rows on screen exist. */
  const ROW = 32, spacer = h("div"), rows = h("div", { role: "presentation" });
  const list = h("div", { class: "list", role: "listbox", tabindex: 0, "aria-label": "Events", onscroll: () => drawList() }, spacer, rows);
  const count = h("span", { class: "meta num" });
  const drawList = () => {
    spacer.style.height = `${visible.length * ROW}px`;
    const start = Math.max(0, Math.floor(list.scrollTop / ROW) - 6), end = Math.min(visible.length, start + Math.ceil((list.clientHeight || 600) / ROW) + 12);
    rows.replaceChildren(...visible.slice(start, end).map((i, k) => {
      const e = events[i], row = h("div", { class: `row${e.offsetMs > time ? " future" : ""}`, role: "option", id: `ev-${i}`, "aria-selected": String(i === selected), "aria-setsize": visible.length, "aria-posinset": start + k + 1, onclick: () => select(i, true) },
        glyph(kindOf(e.type), { bad: isBad(e) }), h("span", { class: "n" }, e.name, h("small", {}, e.type.split(".")[1])), h("span", { class: "meta num" }, `+${e.offsetMs.toFixed(1)}`));
      row.style.top = `${(start + k) * ROW}px`; row.style.paddingLeft = `${12 + Math.min(depth.get(e.spanId), 6) * 12}px`;
      return row;
    }));
    if (visible.includes(selected)) list.setAttribute("aria-activedescendant", `ev-${selected}`); else list.removeAttribute("aria-activedescendant");
  };
  const reveal = () => {
    const at = visible.indexOf(selected); if (at < 0) return;
    if (at * ROW < list.scrollTop) list.scrollTop = at * ROW;
    else if ((at + 1) * ROW > list.scrollTop + list.clientHeight) list.scrollTop = (at + 1) * ROW - list.clientHeight;
  };
  const haystack = events.map((e) => `${e.name} ${e.type} ${JSON.stringify(e.attributes)}`.toLowerCase());
  const search = h("input", { class: "search", type: "search", placeholder: "Search events", "aria-label": "Search events", oninput: () => filter() });
  const kind = h("select", { class: "btn", "aria-label": "Filter by type", onchange: () => filter() }, [["", "All types"], ["failures", "Failures only"], ["model", "Model"], ["tool", "Tools"], ["approval", "Approvals"], ["retrieval", "Evidence"], ["assertion", "Assertions"]].map(([v, t]) => h("option", { value: v }, t)));
  const filter = () => {
    const q = search.value.trim().toLowerCase(), k = kind.value;
    visible = events.flatMap((e, i) => (!q || haystack[i].includes(q)) && (!k || (k === "failures" ? isBad(e) : kindOf(e.type) === k)) ? [i] : []);
    count.textContent = visible.length === events.length ? `${events.length.toLocaleString()} events` : `${visible.length.toLocaleString()} of ${events.length.toLocaleString()} events`;
    list.scrollTop = 0; reveal(); drawList();
  };

  /* Timeline: canvas, because ten thousand DOM bars would not stay interactive. The list is its accessible equivalent. */
  const lanes = ["model", "tool", "approval", "retrieval", "assertion"].filter((k) => spans.some((s) => s.kind === k));
  const LANE = 30, AXIS = 26, GUTTER = 78, canvas = h("canvas", { "aria-hidden": "true" }), height = AXIS + lanes.length * LANE + 8;
  canvas.style.height = `${height}px`;
  /* Parallel spans split a lane into up to three tracks. */
  for (const k of lanes) { const ends = [-1, -1, -1]; for (const s of spans.filter((x) => x.kind === k)) { let t = ends.findIndex((e) => s.start >= e); if (t < 0) t = 2; ends[t] = Math.max(s.end, s.start + total * .004); s.track = s.point ? 0 : t; } }
  const laneTracks = new Map(lanes.map((k) => [k, Math.max(...spans.filter((s) => s.kind === k).map((s) => s.track)) + 1]));
  const x = (t, w) => GUTTER + ((t - from) / span) * (w - GUTTER - 12);
  const drawTimeline = () => {
    const w = canvas.clientWidth; if (!w) return;
    const dpr = devicePixelRatio || 1, c = canvas.getContext("2d"), css = getComputedStyle(document.documentElement), color = (n) => css.getPropertyValue(`--${n}`).trim();
    canvas.width = w * dpr; canvas.height = height * dpr; c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const hue = { model: color("accent"), tool: color("info"), approval: color("warn"), retrieval: color("text2"), assertion: color("ok") }, mono = "12px ui-monospace, Menlo, monospace", sans = "12px system-ui, sans-serif";
    const raw = span / Math.max(2, (w - GUTTER) / 90), mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((n) => n * mag).find((n) => n >= raw);
    c.font = mono; c.textBaseline = "middle";
    for (let t = Math.ceil(from / step) * step; t <= from + span; t += step) {
      const px = Math.round(x(t, w)) + .5; if (px > w - 8) break;
      c.strokeStyle = color("line"); c.beginPath(); c.moveTo(px, AXIS - 4); c.lineTo(px, height); c.stroke();
      c.fillStyle = color("muted"); if (px + 40 < w) c.fillText(`${Number(t.toFixed(step < 1 ? 1 : 0))}`, px + 4, 12);
    }
    c.fillText("ms", 16, 12); c.font = sans;
    lanes.forEach((k, i) => { c.fillStyle = color("text2"); c.fillText({ model: "Model", tool: "Tools", approval: "Approval", retrieval: "Evidence", assertion: "Checks" }[k], 16, AXIS + i * LANE + LANE / 2); });
    c.save(); c.beginPath(); c.rect(GUTTER - 6, 0, w, height); c.clip();
    let last = {};
    for (const s of spans) {
      const lane = lanes.indexOf(s.kind); if (lane < 0) continue;
      const a = x(s.start, w), b = Math.max(x(s.end, w), a + 6), key = `${lane}:${s.track}`, chosen = s.id === events[selected]?.spanId;
      if (b < GUTTER - 6 || a > w) continue;
      /* Skip marks that would land on the pixel already drawn; failures always draw. */
      if (!s.bad && !chosen && s.end - s.start < span / w && a < (last[key] ?? -9) + 1) continue;
      last[key] = a;
      const n = laneTracks.get(s.kind), th = s.point ? 14 : (LANE - 8) / n - (n > 1 ? 2 : 0), y = AXIS + lane * LANE + 4 + (s.point ? 4 : s.track * (LANE - 8) / n);
      c.globalAlpha = s.start > time && !chosen ? .4 : 1; c.fillStyle = s.bad ? color("bad") : hue[s.kind];
      if (s.kind === "approval") { const m = y + th / 2; c.beginPath(); c.moveTo(a, m - 8); c.lineTo(a + 8, m); c.lineTo(a, m + 8); c.lineTo(a - 8, m); c.fill(); }
      else { c.beginPath(); c.rect(a, y, b - a, th); c.fill(); }
      if (s.bad) { const m = y + th / 2; c.strokeStyle = color("bad"); c.lineWidth = 2; c.beginPath(); c.moveTo(a - 12, m - 4); c.lineTo(a - 4, m + 4); c.moveTo(a - 4, m - 4); c.lineTo(a - 12, m + 4); c.stroke(); c.lineWidth = 1; }
      if (showPath && critical.has(s.id)) { c.fillStyle = color("text"); c.fillRect(a, AXIS + lane * LANE + LANE - 3, b - a, 2); }
      if (chosen) { c.strokeStyle = color("text"); c.lineWidth = 1.5; c.strokeRect(a - 2, y - 2, b - a + 4, th + 4); c.lineWidth = 1; }
      c.globalAlpha = 1;
    }
    const px = Math.round(x(time, w)) + .5; c.strokeStyle = color("text"); c.beginPath(); c.moveTo(px, 4); c.lineTo(px, height); c.stroke();
    c.restore();
  };
  const clampView = () => { span = Math.min(Math.max(span, total / 5000), total * 1.04); from = Math.min(Math.max(from, 0), Math.max(0, total * 1.04 - span)); };
  const zoom = (f, at = time) => { const r = (at - from) / span; span *= f; clampView(); from = at - r * span; clampView(); drawTimeline(); };
  const timeAt = (ev) => { const r = canvas.getBoundingClientRect(); return from + ((ev.clientX - r.left - GUTTER) / (r.width - GUTTER - 12)) * span; };
  canvas.addEventListener("wheel", (ev) => { if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); zoom(Math.exp(ev.deltaY * .01), timeAt(ev)); } else if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { ev.preventDefault(); from += (ev.deltaX / canvas.clientWidth) * span; clampView(); drawTimeline(); } }, { passive: false });
  let drag = null;
  canvas.addEventListener("pointerdown", (ev) => { drag = { x: ev.clientX, from, moved: false }; canvas.setPointerCapture(ev.pointerId); });
  canvas.addEventListener("pointermove", (ev) => { if (!drag) return; const d = ev.clientX - drag.x; if (Math.abs(d) > 4) drag.moved = true; if (drag.moved) { from = drag.from - (d / (canvas.clientWidth - GUTTER)) * span; clampView(); drawTimeline(); } });
  canvas.addEventListener("pointercancel", () => { drag = null; });
  canvas.addEventListener("pointerup", (ev) => {
    const moved = drag?.moved; drag = null; if (moved) return;
    const r = canvas.getBoundingClientRect(), lane = lanes[Math.floor((ev.clientY - r.top - AXIS) / LANE)], t = timeAt(ev);
    const track = Math.min(laneTracks.get(lane) - 1, Math.floor((((ev.clientY - r.top - AXIS) % LANE) - 4) / ((LANE - 8) / laneTracks.get(lane))));
    const near = spans.filter((s) => s.kind === lane).map((s) => [Math.max(s.start - t, t - s.end, 0) + (s.point || s.track === track ? 0 : span * .02), s]).sort((a, b) => a[0] - b[0])[0];
    if (near && near[0] < span * .04) select(near[1].first, true);
  });

  /* Selection and transport */
  const detail = h("div", { class: "detail", tabindex: 0, role: "region", "aria-label": "Selected event" }), clock = h("span", { class: "mono num clock dim" });
  const names = { arguments: "Arguments", result: "Result", request: "Request", text: "Response", input: "Input", output: "Output", explanation: null, relatedEventId: null, requestEventId: null, expected: "Expected", actual: "Actual", usage: "Usage", costUsd: "Cost in USD", version: "Version", model: "Model", mode: "Mode", action: "Action", reason: "Reason", granted: "Granted", source: "Source", quote: "Quote" };
  const drawDetail = () => {
    const e = events[selected]; if (!e) return detail.replaceChildren(h("p", { class: "dim" }, "This execution recorded no events."));
    const s = spanAt.get(e.spanId), related = byId.get(e.attributes.relatedEventId), other = s.first === selected ? s.last : s.first;
    detail.replaceChildren(h("header", {}, h("span", { class: "strip" }, glyph(kindOf(e.type), { bad: isBad(e) })), h("h2", {}, e.name), h("span", { class: "mono dim" }, e.type), h("span", { class: "grow" }),
      other !== selected && h("button", { class: "btn", onclick: () => select(other, true) }, s.first === selected ? "Go to result" : "Go to request"), related !== undefined && h("button", { class: "btn", onclick: () => select(related, true) }, "Go to cause")),
    ...(e.attributes.error || (isBad(e) && e.attributes.explanation) ? [h("div", { class: "callout" }, sym("failed"), h("div", {}, String(e.attributes.explanation ?? e.attributes.error)))] : e.attributes.explanation ? [h("p", {}, String(e.attributes.explanation))] : []),
    ...Object.entries(e.attributes).filter(([k, v]) => names[k] !== null && k !== "error" && v !== null && v !== undefined).map(([k, v]) => typeof v === "object" || String(v).length > 60
      ? h("section", {}, h("h3", {}, names[k] ?? k), json(v)) : h("dl", { class: "kv" }, h("dt", {}, names[k] ?? k), h("dd", { class: "mono" }, String(v)))));
  };
  const drawClock = () => { clock.textContent = `${time.toFixed(1)} / ${total.toFixed(1)} ms`; };
  const select = (i, moveTime) => {
    if (!events.length) return;
    selected = Math.max(0, Math.min(events.length - 1, i));
    if (moveTime) { stop(); time = events[selected].offsetMs; if (time < from || time > from + span) { from = time - span / 2; clampView(); } live.textContent = `${events[selected].type} ${events[selected].name}`; }
    reveal(); drawList(); drawDetail(); drawTimeline(); drawClock();
  };
  const playIcon = h("button", { class: "btn icon", onclick: () => toggle() });
  const drawPlay = () => { playIcon.replaceChildren(icon(playing ? "pause" : "play")); playIcon.setAttribute("aria-label", playing ? "Pause" : "Play"); };
  const stop = () => { playing = false; cancelAnimationFrame(frame); clearTimeout(timer); drawPlay(); };
  /* Real runs last milliseconds or minutes, so playback always spreads the whole trace over eight seconds at 1x. */
  const toggle = () => {
    if (playing) return stop();
    if (!events.length) return;
    if (time >= total) { time = 0; select(0, false); }
    playing = true; drawPlay();
    if (reduced.matches) {
      const jump = () => { if (!playing) return; if (selected >= events.length - 1) return stop(); selected++; time = events[selected].offsetMs; select(selected, false); timer = setTimeout(jump, 700 / speed); };
      return jump();
    }
    let was = performance.now();
    const tick = (now) => {
      if (!playing) return;
      time = Math.min(total, time + ((now - was) / 8000) * total * speed); was = now;
      let i = selected; while (i + 1 < events.length && events[i + 1].offsetMs <= time) i++;
      if (time > from + span) { from = time; clampView(); }
      if (i !== selected) select(i, false); else { drawTimeline(); drawClock(); }
      if (time >= total) stop(); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };
  const focusFailure = () => { if (failures.length) select(failures.find((i) => i > selected) ?? failures[0], true); };
  const pathButton = h("button", { class: "btn", "aria-pressed": "false", onclick: () => { showPath = !showPath; pathButton.setAttribute("aria-pressed", String(showPath)); drawTimeline(); } }, "Critical path");
  drawPlay();
  const usage = execution.usage, evidence = events.flatMap((e, i) => e.type === "retrieval.completed" ? [[e, i]] : []);
  const kv = (r) => h("dl", { class: "kv" }, r.map(([k, v, cls]) => [h("dt", {}, k), h("dd", { class: cls }, v)]));
  const picker = test.executions.length > 1 && h("select", { class: "btn", "aria-label": "Execution", onchange: (e) => { location.hash = `#/test/${ti}/${e.target.value}`; } }, test.executions.map((x2, i) => h("option", { value: i, selected: i === ei }, `Trial ${x2.trial}, attempt ${x2.attempt}: ${x2.status}`)));
  const view = h("div", { class: "trace" },
    h("div", { class: "thead" }, sym(execution.status), h("h1", {}, test.title), test.critical && h("span", { class: "meta" }, "critical"), h("span", { class: "grow" }), picker,
      base && h("div", { class: "pair" }, h("span", { class: "meta" }, "Before"), strip(stepsOf(base)), h("span", { class: "meta" }, "After"), strip(stepsOf(test), stepsOf(base))),
      !base && execution === test.executions[shownExecution(test)] && strip(stepsOf(test), expectedSteps(test, stepsOf(test)))),
    h("section", { class: "pane left", "aria-label": "Event hierarchy" }, h("div", { class: "filters" }, search, kind, count), list),
    h("section", { class: "pane mid", "aria-label": "Timeline" },
      h("div", { class: "transport" }, h("button", { class: "btn icon", "aria-label": "Previous event", onclick: () => select(selected - 1, true) }, icon("prev")), playIcon, h("button", { class: "btn icon", "aria-label": "Next event", onclick: () => select(selected + 1, true) }, icon("next")),
        h("select", { class: "btn", "aria-label": "Playback speed", title: "At 1x the whole trace plays in 8 seconds, whatever its real duration", onchange: (e) => { speed = Number(e.target.value); } }, [.25, .5, 1, 2, 4].map((v) => h("option", { value: v, selected: v === 1 }, `${v}x`))),
        h("button", { class: "btn", disabled: !failures.length, onclick: focusFailure }, "Failure", h("kbd", {}, "F")), pathButton,
        h("button", { class: "btn icon", "aria-label": "Zoom out", onclick: () => zoom(2) }, icon("minus")), h("button", { class: "btn icon", "aria-label": "Zoom in", onclick: () => zoom(.5) }, icon("plus")), h("span", { class: "grow" }), clock),
      h("div", { class: "tl" }, canvas), detail),
    h("aside", { class: "pane side", "aria-label": "Assertions, evidence and metadata" },
      h("section", {}, h("h2", {}, "Assertions"), execution.error && !execution.assertions.some((a) => a.outcome !== "passed") && h("div", { class: "callout" }, sym("failed"), h("div", {}, execution.error.message)),
        execution.assertions.length ? h("ul", { class: "asserts" }, execution.assertions.map((a) => {
          const at = events.findIndex((e) => e.type.startsWith("assertion.") && e.name === a.name && e.attributes.explanation === a.explanation);
          return h("li", {}, h("button", { onclick: () => select(at < 0 ? byId.get(a.eventId) ?? selected : at, true) }, sym(a.outcome), h("span", {}, h("span", { class: "mono" }, `${a.negated ? "not." : ""}${a.name}`), a.policy && h("span", { class: "tag" }, "policy"), h("br"), h("span", { class: a.outcome === "passed" ? "meta" : "" }, a.explanation), a.outcome !== "passed" && a.location && h("div", { class: "meta mono" }, a.location))));
        })) : h("p", { class: "dim" }, "No assertions ran.")),
      change?.changes.length > 0 && h("section", {}, h("h2", {}, "Against baseline"), change.changes.map((c) => h("div", { class: "change" }, sym(c.verdict), h("span", {}, c.summary)))),
      h("section", {}, h("h2", {}, "Evidence"), evidence.length ? h("ul", { class: "asserts" }, evidence.map(([e, i]) => h("li", {}, h("button", { onclick: () => select(i, true) }, glyph("retrieval"), h("span", {}, e.name, e.attributes.quote && h("div", { class: "meta" }, String(e.attributes.quote))))))) : h("p", { class: "dim" }, "The agent cited nothing.")),
      h("section", {}, h("h2", {}, "Run"), kv([["Agent", report.agent ? `${report.agent.id} ${report.agent.version}` : "none"], ["Model", report.agent?.model ?? "none"], ["Source", report.mode === "fixture" ? "recordings" : "live"],
        ...(usage ? [["Tokens", usage.tokens === null ? "unknown" : usage.tokens.toLocaleString(), usage.tokens === null ? "warn" : ""], ["Cost", `${usd(usage.costUsd)}${usage.costSource === "estimated" ? " estimated" : ""}`, usage.costUsd === null ? "warn" : ""], ["Model calls", String(usage.steps)], ["Tool calls", String(usage.toolCalls)], ["Agent time", ms(usage.durationMs)]] : []), ["Seed", String(report.seed)]]))));
  keys = {
    " ": toggle, ArrowLeft: () => select(selected - 1, true), ArrowRight: () => select(selected + 1, true), f: focusFailure, "/": () => { search.focus(); search.select(); },
    Escape: () => { if (playing) stop(); else if (search.value || kind.value) { search.value = ""; kind.value = ""; filter(); } else location.hash = "#/"; },
  };
  list.addEventListener("keydown", (e) => {
    const at = visible.indexOf(selected), to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: visible.length - 1, PageDown: at + 10, PageUp: at - 10 }[e.key];
    if (to === undefined || !visible.length) return;
    e.preventDefault(); select(visible[Math.max(0, Math.min(visible.length - 1, to))], true);
  });
  redraw = () => { drawTimeline(); drawList(); };
  const watch = new ResizeObserver(() => redraw?.()); watch.observe(canvas); watch.observe(list);
  cleanup = () => { stop(); watch.disconnect(); };
  queueMicrotask(() => { filter(); select(selected, false); });
  return view;
};

/* Palette */
const palette = () => {
  if (document.querySelector("dialog")) return;
  const items = [...links().map(([t, href]) => [t, "", () => { location.href = href; }]), ["Switch theme", "", toggleTheme],
    ...(report?.tests ?? []).map((t, i) => [t.title, t.status, () => { location.hash = `#/test/${i}/${Math.max(0, shownExecution(t))}`; }])];
  let shown = items, at = 0;
  const ul = h("ul", { role: "listbox", id: "commands", "aria-label": "Results" });
  const input = h("input", { type: "text", placeholder: "Find a test or page", role: "combobox", "aria-expanded": "true", "aria-controls": "commands", "aria-label": "Find a test or page" });
  const dialog = h("dialog", { "aria-label": "Command palette" }, input, ul);
  const run = (i) => { const item = shown[i]; dialog.close(); item?.[2](); };
  const draw = () => {
    ul.replaceChildren(...(shown.length ? shown.slice(0, 50).map(([t, s], i) => h("li", { role: "option", id: `cmd-${i}`, "aria-selected": String(i === at), onclick: () => run(i) }, t, h("span", { class: "meta" }, s))) : [h("li", {}, "Nothing matches")]));
    input.setAttribute("aria-activedescendant", `cmd-${at}`); ul.children[at]?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => { const q = input.value.toLowerCase(); shown = items.filter(([t]) => t.toLowerCase().includes(q)); at = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    const n = Math.min(shown.length, 50);
    if (e.key === "ArrowDown" && n) at = (at + 1) % n; else if (e.key === "ArrowUp" && n) at = (at - 1 + n) % n; else if (e.key === "Enter") { e.preventDefault(); return run(at); } else return;
    e.preventDefault(); draw();
  });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog); draw(); dialog.showModal();
};
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); return palette(); }
  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog")) return;
  const el = e.target;
  if (el.matches?.("input,textarea,select,[contenteditable]")) { if (e.key === "Escape") el.blur(); return; }
  if (e.key === " " && el.matches?.("button,a")) return;
  const run = keys[e.key] ?? keys[e.key.toLowerCase()];
  if (run) { e.preventDefault(); run(); }
});

const route = () => {
  cleanup?.(); cleanup = null; redraw = null; keys = {};
  const [, page, a, b] = location.hash.slice(1).split("/");
  main.replaceChildren(!report ? viewRuns() : page === "test" ? viewTrace(Number(a), Number(b)) : page === "diff" && diff ? viewDiff() : viewTests());
  main.scrollTop = 0;
};
addEventListener("hashchange", () => { route(); main.focus({ preventScroll: true }); });
route();
})();
