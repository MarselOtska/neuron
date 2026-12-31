import type { Execution, RunReport, TestReport, TraceEvent, Usage } from "./schema.ts";
import { canonical } from "./util.ts";

export type Verdict = "improved" | "regressed" | "unchanged" | "inconclusive";
export interface Change {
  area: "outcome" | "assertion" | "approval" | "tool" | "output" | "tokens" | "cost" | "latency";
  verdict: Verdict;
  critical: boolean;
  summary: string;
  baseline: unknown;
  candidate: unknown;
}
export interface TestDiff { id: string; title: string; verdict: Verdict; critical: boolean; changes: Change[] }
export interface RunDiff {
  baselineId: string;
  candidateId: string;
  verdict: Verdict;
  critical: number;
  tests: TestDiff[];
  cost: { baseline: number | null; candidate: number | null; changePct: number | null };
  latency: { baseline: number; candidate: number; changePct: number | null };
}
export interface DiffOptions {
  maxCostIncreasePct?: number;
  maxLatencyIncreasePct?: number;
  /** Latency moves smaller than this are noise regardless of percentage. */
  minLatencyDeltaMs?: number;
  /** Object keys whose values differ on every run, such as request ids. */
  ignoreKeys?: readonly string[];
}

export interface Step { kind: "tool" | "approval"; name: string; args: unknown; start: number; end: number }

export function stepsOf(events: readonly TraceEvent[]): Step[] {
  const ends = new Map(
    events.filter((e) => /^(tool\.(completed|failed)|approval\.received)$/.test(e.type)).map((e) => [e.spanId, e.offsetMs]));
  return events
    .filter((e) => e.type === "tool.requested" || e.type === "approval.requested")
    .map((e) => ({
      kind: e.type === "tool.requested" ? "tool" as const : "approval" as const,
      name: e.name,
      args: e.type === "tool.requested" ? e.attributes.arguments : { action: e.name },
      start: e.offsetMs,
      end: ends.get(e.spanId) ?? Infinity,
    }));
}

const strip = (value: unknown, ignore: ReadonlySet<string>): unknown =>
  Array.isArray(value) ? value.map((v) => strip(v, ignore))
  : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([k]) => !ignore.has(k)).map(([k, v]) => [k, strip(v, ignore)]))
    : value;

/** Overlapping calls ran in parallel, so their relative order carries no meaning and is normalized away. */
function normalizeOrder(steps: Step[], id: (s: Step) => string): Step[] {
  const groups: Step[][] = [];
  let groupEnd = -Infinity;
  for (const step of steps) {
    if (groups.length && step.start < groupEnd) groups.at(-1)!.push(step);
    else groups.push([step]);
    groupEnd = Math.max(groupEnd, step.end);
  }
  return groups.flatMap((g) => g.sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0)));
}

/** Longest common subsequence; returns the items on each side that did not align. */
function unaligned<T>(a: T[], b: T[], id: (x: T) => string): { removed: T[]; added: T[] } {
  const n = a.length, m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i]![j] = id(a[i]!) === id(b[j]!) ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const removed: T[] = [], added: T[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && id(a[i]!) === id(b[j]!)) { i++; j++; }
    else if (j >= m || (i < n && table[i + 1]![j]! >= table[i]![j + 1]!)) removed.push(a[i++]!);
    else added.push(b[j++]!);
  }
  return { removed, added };
}

export const worst = (verdicts: readonly Verdict[]): Verdict =>
  (["regressed", "inconclusive", "improved"] as const).find((v) => verdicts.includes(v)) ?? "unchanged";

const finalExecution = (t: TestReport): Execution | undefined =>
  // Show a failing trial when there is one; it is what needs explaining.
  t.status === "failed" ? t.executions.findLast((e) => e.status === "failed") : t.executions.at(-1);

export function diffTests(base: TestReport, cand: TestReport, options: DiffOptions = {}): TestDiff {
  const changes: Change[] = [];
  const add = (c: Omit<Change, "critical"> & { critical?: boolean }) => changes.push({ critical: false, ...c });
  const a = finalExecution(base), b = finalExecution(cand);

  if (base.status !== cand.status) {
    const verdict: Verdict =
      cand.status === "failed" ? "regressed"
      : cand.status === "passed" && base.status === "failed" ? "improved" : "inconclusive";
    add({
      area: "outcome", verdict, critical: verdict === "regressed" && cand.critical,
      summary: `Test went from ${base.status} to ${cand.status}`, baseline: base.status, candidate: cand.status,
    });
  }
  if (a && b) {
    for (const f of b.assertions.filter((x) => x.outcome === "failed")) {
      const was = a.assertions.find((x) => x.name === f.name && x.negated === f.negated && canonical(x.expected) === canonical(f.expected));
      if (was?.outcome === "failed") continue;
      add({
        area: "assertion", verdict: "regressed", critical: f.policy,
        summary: f.explanation, baseline: was?.outcome ?? "not evaluated", candidate: "failed",
      });
    }
    const ignore = new Set(options.ignoreKeys ?? []);
    const id = (s: Step) => `${s.kind}:${s.name}:${canonical(strip(s.args, ignore))}`;
    const { removed, added } = unaligned(normalizeOrder(stepsOf(a.events), id), normalizeOrder(stepsOf(b.events), id), id);
    for (const r of [...removed]) {
      const moved = added.findIndex((x) => id(x) === id(r));
      const edited = moved < 0 ? added.findIndex((x) => x.kind === r.kind && x.name === r.name) : -1;
      const match = moved >= 0 ? moved : edited;
      if (match < 0) {
        add(r.kind === "approval"
          ? { area: "approval", verdict: "regressed", critical: true, summary: `No longer requests approval for "${r.name}"`, baseline: r.name, candidate: null }
          : { area: "tool", verdict: "inconclusive", summary: `No longer calls ${r.name}`, baseline: r.args, candidate: null });
        continue;
      }
      const [x] = added.splice(match, 1);
      add({
        area: r.kind, verdict: "inconclusive",
        summary: moved >= 0 ? `${r.name} happens at a different point in the sequence` : `${r.name} called with different arguments`,
        baseline: r.args, candidate: x!.args,
      });
    }
    for (const x of added)
      add({
        area: x.kind, verdict: "inconclusive",
        summary: x.kind === "approval" ? `Now requests approval for "${x.name}"` : `Now calls ${x.name}`,
        baseline: null, candidate: x.args,
      });
    if (canonical(strip(a.output, ignore)) !== canonical(strip(b.output, ignore)))
      add({ area: "output", verdict: "inconclusive", summary: "Final output changed", baseline: a.output, candidate: b.output });
    if (a.usage && b.usage) resources(a.usage, b.usage, options, add);
  }
  return {
    id: cand.id, title: cand.title, changes,
    verdict: worst(changes.map((c) => c.verdict)),
    critical: changes.some((c) => c.critical),
  };
}

function resources(a: Usage, b: Usage, o: DiffOptions, add: (c: Omit<Change, "critical">) => void): void {
  const compare = (area: "tokens" | "cost" | "latency", x: number | null, y: number | null, limit: number, floor: number) => {
    if (x === null && y === null) return;
    if (x === null || y === null) {
      add({ area, verdict: "inconclusive", summary: `${area} is unavailable on one side`, baseline: x, candidate: y });
      return;
    }
    if (Math.abs(y - x) <= floor) return;
    const pct = x === 0 ? Infinity : ((y - x) / x) * 100;
    if (Math.abs(pct) <= limit) return;
    add({
      area, verdict: pct > 0 ? "regressed" : "improved",
      summary: `${area} ${pct > 0 ? "rose" : "fell"} ${Number.isFinite(pct) ? `${Math.abs(pct).toFixed(1)}%` : "from zero"}`,
      baseline: x, candidate: y,
    });
  };
  compare("tokens", a.tokens, b.tokens, o.maxCostIncreasePct ?? 10, 0);
  compare("cost", a.costUsd, b.costUsd, o.maxCostIncreasePct ?? 10, 0);
  compare("latency", a.durationMs, b.durationMs, o.maxLatencyIncreasePct ?? 25, o.minLatencyDeltaMs ?? 50);
}

export function diffRuns(baseline: RunReport, candidate: RunReport, options: DiffOptions = {}): RunDiff {
  const before = new Map(baseline.tests.map((t) => [t.id, t]));
  const after = new Set(candidate.tests.map((t) => t.id));
  const lone = (t: TestReport, verdict: Verdict, summary: string, critical = false): TestDiff => ({
    id: t.id, title: t.title, verdict, critical,
    changes: [{ area: "outcome", verdict, critical, summary, baseline: null, candidate: null }],
  });
  const tests = candidate.tests.map((t) => {
    const b = before.get(t.id);
    return b ? diffTests(b, t, options) : lone(t, "inconclusive", "Not in the baseline");
  });
  // Deleting a critical test must not look like a clean run.
  for (const t of baseline.tests)
    if (!after.has(t.id)) tests.push(lone(t, t.critical ? "regressed" : "inconclusive", "Missing from the candidate run", t.critical));
  const pct = (a: number | null, b: number | null) => (a === null || b === null || a === 0 ? null : ((b - a) / a) * 100);
  const cost = { baseline: baseline.totals.costUsd, candidate: candidate.totals.costUsd };
  const latency = { baseline: baseline.totals.durationMs, candidate: candidate.totals.durationMs };
  return {
    baselineId: baseline.id, candidateId: candidate.id,
    verdict: worst(tests.map((t) => t.verdict)),
    critical: tests.filter((t) => t.critical).length,
    tests,
    cost: { ...cost, changePct: pct(cost.baseline, cost.candidate) },
    latency: { ...latency, changePct: pct(latency.baseline, latency.candidate) },
  };
}
