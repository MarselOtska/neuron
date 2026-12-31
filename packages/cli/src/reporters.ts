import { stripVTControlCharacters, styleText } from "node:util";
import type { Execution, RunDiff, RunReport, TestReport, TraceEvent } from "@neuron-ai/core";

type Style = Parameters<typeof styleText>[0];
const paint = (style: Style, text: string): string => styleText(style, text, { stream: process.stdout });
const mark = {
  passed: () => paint("green", "pass"), failed: () => paint("red", "FAIL"),
  inconclusive: () => paint("yellow", "unsure"), skipped: () => paint("gray", "skip"),
};

/** Recorded text is untrusted: strip escape codes so it cannot drive the terminal. */
export const clean = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  stripVTControlCharacters(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
export const ms = (n: number): string => (n < 1000 ? `${n < 10 ? n.toFixed(1) : Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`);
export const usd = (n: number | null): string => (n === null ? "unavailable" : n === 0 ? "$0" : `$${n.toFixed(n < 0.01 ? 6 : 4)}`);
export const compact = (v: unknown, max = 160): string => {
  const s = clean(typeof v === "string" ? v : JSON.stringify(v) ?? "");
  return s.length > max ? `${s.slice(0, max)}...` : s;
};
/** The execution that explains the result: the last failure if it failed, otherwise the last one. */
export const keyExecution = (t: TestReport): Execution | undefined =>
  (t.status === "failed" ? t.executions.findLast((e) => e.status === "failed") : undefined) ?? t.executions.at(-1);
export const problems = (t: TestReport): string[] => {
  const e = keyExecution(t);
  if (!e) return [];
  const asserted = e.assertions.filter((a) => a.outcome !== "passed").map((a) => a.explanation);
  return e.error && !asserted.includes(e.error.message) ? [...asserted, e.error.message] : asserted;
};

export function testLine(t: TestReport): string {
  const e = keyExecution(t);
  const rate = t.passRate
    ? ` ${t.passRate.passed}/${t.passRate.trials} trials, 95% CI ${(t.passRate.low * 100).toFixed(0)}-${(t.passRate.high * 100).toFixed(0)}%` : "";
  const lines = [`  ${mark[t.status]()}  ${clean(t.title)}${paint("gray", `${rate}${t.flaky ? " flaky" : ""}${e ? `  ${ms(e.durationMs)}` : ""}`)}`];
  if (t.status === "failed" || t.status === "inconclusive") {
    for (const p of problems(t)) lines.push(`        ${clean(p)}`);
    const at = e?.assertions.find((a) => a.outcome !== "passed")?.location;
    if (at) lines.push(paint("gray", `        at ${clean(at)}`));
  }
  return lines.join("\n");
}

export function summary(r: RunReport): string {
  const t = r.totals;
  const parts = [`${t.passed} passed`, t.failed && `${t.failed} failed`, t.inconclusive && `${t.inconclusive} inconclusive`, t.skipped && `${t.skipped} skipped`];
  return [
    "",
    `  ${parts.filter(Boolean).join(", ")}  ${paint("gray", `in ${ms(r.durationMs)}`)}`,
    ...(t.policyViolations ? [`  ${paint("red", `${t.policyViolations} policy violation(s)`)}`] : []),
    paint("gray", `  cost ${usd(t.costUsd)}   mode ${r.mode === "fixture" ? "replay (no live calls)" : "live"}   run ${r.id.slice(0, 8)}`),
  ].join("\n");
}

const eventDetail = (e: TraceEvent): string => {
  const a = e.attributes;
  switch (e.type) {
    case "tool.requested": return compact(a.arguments);
    case "tool.completed": return compact(a.result);
    case "tool.failed": case "model.failed": return compact(a.error);
    case "model.responded": return compact(a.text);
    case "approval.received": return a.granted ? "granted" : "denied";
    case "assertion.failed": case "assertion.inconclusive": return compact(a.explanation);
    case "run.completed": return compact(a.output);
    case "run.failed": case "run.cancelled": return compact(a.error);
    default: return "";
  }
};

export function traceText(t: TestReport): string {
  const out = [`${mark[t.status]()}  ${clean(t.title)}`];
  for (const e of t.executions) {
    out.push(paint("gray", `  trial ${e.trial + 1}, attempt ${e.attempt + 1}: ${e.status}`));
    for (const ev of e.events) {
      const line = `  ${`+${ev.offsetMs.toFixed(1)}`.padStart(9)}  ${ev.type.padEnd(22)} ${clean(ev.name)}  `;
      out.push((ev.status === "error" ? paint("red", line) : line) + paint("gray", eventDetail(ev)));
    }
  }
  return out.join("\n");
}

const sign = { improved: "+", regressed: "!", unchanged: "=", inconclusive: "?" } as const;
export function diffText(d: RunDiff): string {
  const color = { improved: "green", regressed: "red", unchanged: "gray", inconclusive: "yellow" } as const;
  const out = [`${d.baselineId.slice(0, 8)} -> ${d.candidateId.slice(0, 8)}: ${paint(color[d.verdict], d.verdict)}${d.critical ? paint("red", `, ${d.critical} critical`) : ""}`];
  for (const t of d.tests) {
    if (t.changes.length === 0) continue;
    out.push(`\n${clean(t.title)}`);
    for (const c of t.changes) {
      out.push(`  ${paint(color[c.verdict], `${sign[c.verdict]} ${c.verdict}`)}${c.critical ? paint("red", " CRITICAL") : ""}  ${clean(c.summary)}`);
      if (c.area === "tool" || c.area === "output" || c.area === "outcome") {
        if (c.area !== "outcome") out.push(paint("gray", `      before ${compact(c.baseline)}\n      after  ${compact(c.candidate)}`));
      }
    }
  }
  const same = d.tests.filter((t) => t.changes.length === 0).length;
  const pct = (n: number | null) => (n === null ? "" : ` (${n >= 0 ? "+" : ""}${n.toFixed(1)}%)`);
  out.push("", paint("gray", `${same} test(s) unchanged   cost ${usd(d.cost.baseline)} -> ${usd(d.cost.candidate)}${pct(d.cost.changePct)}   latency ${ms(d.latency.baseline)} -> ${ms(d.latency.candidate)}${pct(d.latency.changePct)}`));
  return out.join("\n");
}

const xml = (s: string): string =>
  clean(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");

export function junit(r: RunReport): string {
  const files = Map.groupBy(r.tests, (t) => t.file);
  const suites = [...files].map(([file, tests]) => {
    const n = (s: string) => tests.filter((t) => t.status === s).length;
    const cases = tests.map((t) => {
      const seconds = (t.executions.reduce((sum, e) => sum + e.durationMs, 0) / 1000).toFixed(3);
      const text = xml(problems(t).join("\n"));
      // JUnit has no inconclusive state; an error keeps it from being read as a pass.
      const body = t.status === "failed" ? `<failure message="${text}"/>`
        : t.status === "inconclusive" ? `<error message="${text}"/>`
        : t.status === "skipped" ? "<skipped/>" : "";
      return `    <testcase classname="${xml(file)}" name="${xml(t.title)}" time="${seconds}">${body}</testcase>`;
    });
    return `  <testsuite name="${xml(file)}" tests="${tests.length}" failures="${n("failed")}" errors="${n("inconclusive")}" skipped="${n("skipped")}">\n${cases.join("\n")}\n  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="neuron">\n${suites.join("\n")}\n</testsuites>\n`;
}

const md = (s: string): string =>
  clean(s).replace(/\s+/g, " ").replace(/[&<>]|[\\`*_[\]|~@#!]/g, (c) => /[&<>]/.test(c) ? `&#${c.charCodeAt(0)};` : `\\${c}`);

/** GitHub job summary. Contains assertion messages but no recorded payloads. */
export function markdown(r: RunReport, gate: readonly string[], diff: RunDiff | null): string {
  const t = r.totals;
  const lines = [
    `## NEURON: ${gate.length ? "failed" : "passed"}`, "",
    `| Passed | Failed | Inconclusive | Skipped | Policy violations | Cost | Mode |`, `|---|---|---|---|---|---|---|`,
    `| ${t.passed} | ${t.failed} | ${t.inconclusive} | ${t.skipped} | ${t.policyViolations} | ${usd(t.costUsd)} | ${r.mode} |`, "",
  ];
  if (gate.length) lines.push("### Why the gate failed", "", ...gate.map((g) => `- ${md(g)}`), "");
  const bad = r.tests.filter((x) => x.status === "failed" || x.status === "inconclusive");
  if (bad.length) lines.push("### Tests", "", ...bad.flatMap((x) => [`- **${md(x.title)}** (${x.status})`, ...problems(x).map((p) => `  - ${md(p.slice(0, 500))}`)]), "");
  const changed = diff?.tests.filter((x) => x.changes.length) ?? [];
  if (diff) lines.push(`### Compared with baseline: ${diff.verdict}`, "",
    ...(changed.length ? changed.flatMap((x) => [`- **${md(x.title)}**`, ...x.changes.map((c) => `  - ${c.critical ? "**critical** " : ""}${c.verdict}: ${md(c.summary)}`)]) : ["No behavior changes."]), "");
  return lines.join("\n");
}
