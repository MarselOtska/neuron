import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  BudgetLedger, SCHEMA_VERSION, Tracer, createRedactor, messageOf, runAgent, wilson,
  type AgentDefinition, type AgentResult, type Execution, type Fixture, type RunReport, type TestReport, type TestStatus, type Usage,
} from "@neuron-ai/core";
import { lineage, type TestCase, type TestFn, type TestOptions } from "./api.ts";
import { assertionScope, callSite, settle, type AssertionScope } from "./expect.ts";
import { judgeAgent, type Verdict } from "./judge.ts";
import type { NeuronConfig } from "./config.ts";

export interface RunOptions {
  agent?: string | undefined;
  grep?: string | undefined;
  tag?: string | undefined;
  concurrency?: number | undefined;
  retries?: number | undefined;
  trials?: number | undefined;
  seed?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Recorded interactions by test id: one entry per trial, each a list with one fixture per agent.run call. */
  replay?: ReadonlyMap<string, readonly Fixture[][]> | undefined;
  onTest?: ((report: TestReport) => void) | undefined;
}

export const titleOf = (t: TestCase): string => [...lineage(t.suite).map((s) => s.title), t.title].filter(Boolean).join(" > ");
export const idOf = (t: TestCase): string => `${t.file}::${titleOf(t)}`;
const optionsOf = (t: TestCase): TestOptions => {
  const chain = [...lineage(t.suite).map((s) => s.options), t.options];
  return Object.assign({}, ...chain, { tags: [...new Set(chain.flatMap((o) => o.tags ?? []))] }) as TestOptions;
};
export const isOnly = (t: TestCase): boolean => t.only || lineage(t.suite).some((s) => s.only);
const isSkipped = (t: TestCase): boolean => t.skip || lineage(t.suite).some((s) => s.skip);

export async function runTests(all: readonly TestCase[], config: NeuronConfig, options: RunOptions = {}): Promise<RunReport> {
  const seen = new Set<string>();
  for (const t of all) {
    const id = idOf(t);
    if (seen.has(id)) throw new Error(`Duplicate test name: ${id}. Names identify tests across runs and must be unique.`);
    seen.add(id);
  }
  const pattern = options.grep ? new RegExp(options.grep, "i") : null;
  const focused = all.some(isOnly);
  const cases = all.filter((t) =>
    (!focused || isOnly(t)) && (!pattern || pattern.test(titleOf(t))) &&
    (!options.tag || optionsOf(t).tags!.includes(options.tag)));

  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const seed = options.seed ?? config.seed ?? 1;
  const runLedger = new BudgetLedger(config.budgets?.perRun);
  const redact = createRedactor(config.redactKeys);
  const agentName = options.agent ?? config.defaultAgent ?? Object.keys(config.agents)[0];
  const resolve = (name: string | undefined): AgentDefinition => {
    if (name === undefined || !Object.hasOwn(config.agents, name))
      throw new Error(`Unknown agent "${name}". Configured agents: ${Object.keys(config.agents).join(", ") || "none"}.`);
    return config.agents[name]!;
  };
  const mainAgent = resolve(agentName);

  async function execute(t: TestCase, o: TestOptions, trial: number, attempt: number): Promise<Execution> {
    const tracer = new Tracer(runId, redact);
    const scope: AssertionScope = { tracer, assertions: [] };
    const ledger = new BudgetLedger({ ...config.budgets?.perTest, ...o.budget }, runLedger);
    const agent = resolve(options.agent ?? o.agent ?? agentName);
    const timeout = new AbortController();
    const timeoutMs = o.timeoutMs ?? config.timeoutMs ?? 30_000;
    const timer = setTimeout(() => timeout.abort(new Error(`Timed out after ${timeoutMs} ms.`)), timeoutMs);
    const signal = AbortSignal.any([timeout.signal, ...(options.signal ? [options.signal] : [])]);
    const recorded = options.replay?.get(idOf(t));
    const fixtures: Fixture[] = [];
    const usages: Usage[] = [];
    let runs = 0;
    let output: unknown = null;
    let agentError: string | null = null;
    const trialSeed = seed + trial;
    const perform = async (who: AgentDefinition, input: unknown, approvals = config.approvals) => {
      const index = runs++;
      const fixture = options.replay ? recorded?.[Math.min(trial, recorded.length - 1)]?.[index] : undefined;
      if (options.replay && !fixture)
        throw new Error("No fixture was recorded for this test. Replay does not fall back to live execution.");
      const result = await runAgent(who, input, { tracer, ledger, signal, seed: trialSeed, prices: config.prices, fixture, approvals });
      fixtures.push(result.fixture);
      usages.push(result.usage);
      return result;
    };
    const context = {
      signal, trial, seed: trialSeed,
      agent: {
        run: async (request: { input: unknown; approvals?: typeof config.approvals }) => {
          const result = await perform(agent, request.input, request.approvals);
          output = result.output;
          agentError = result.error;
          return result;
        },
      },
      judge: async (result: AgentResult, criterion: string) => {
        const location = callSite();
        if (!config.judge) throw new Error("judge() needs a `judge` model in neuron.config.ts.");
        const graded = await perform(judgeAgent(config.judge), { criterion, output: result.output });
        const verdict = graded.status === "completed" ? graded.output as Verdict | null : null;
        settle("judge", {
          pass: verdict?.pass ?? null, expected: criterion, actual: verdict?.reason ?? "no verdict", event: graded.events.at(-1),
          explain: verdict ? `The judge says no: ${verdict.reason}`
            : graded.error ? `the judge failed: ${graded.error}` : "the judge did not answer in the required format.",
        }, false, "probabilistic", location);
      },
    };
    const start = performance.now();
    let error: Execution["error"] = null;
    const hooks = lineage(t.suite);
    const guarded = async (fns: TestFn[]) => { for (const fn of fns) await fn(context); };
    const attemptBody = async (body: () => Promise<void>) => {
      try { await assertionScope.run(scope, () => raceAbort(body(), signal)); }
      catch (e) {
        error ??= {
          name: e instanceof Error ? e.name : "Error",
          message: redact(messageOf(e) + (agentError && !messageOf(e).includes(agentError) ? ` (agent error: ${agentError})` : "")) as string,
        };
      }
    };
    await attemptBody(async () => { await guarded(hooks.flatMap((s) => s.beforeEach)); await t.fn(context); });
    // Cleanup hooks run even after a failure.
    await attemptBody(() => guarded([...hooks].reverse().flatMap((s) => s.afterEach)));
    clearTimeout(timer);

    // A test that ignores an agent crash and asserts nothing about it must not pass.
    if (!error && agentError && !scope.assertions.some((a) => a.name === "toHaveStopped"))
      error = { name: "AgentError", message: agentError };
    const status: TestStatus = error ? "failed"
      : scope.assertions.some((a) => a.outcome === "inconclusive") ? "inconclusive" : "passed";
    return {
      attempt, trial, status, error, durationMs: performance.now() - start,
      assertions: scope.assertions, usage: usages.length ? sumUsage(usages) : null,
      output: redact(output) ?? null, events: tracer.events, fixtures,
    };
  }

  async function runCase(t: TestCase): Promise<TestReport> {
    const o = optionsOf(t);
    const base = { id: idOf(t), file: t.file, title: titleOf(t), tags: o.tags ?? [], critical: o.critical ?? false };
    if (isSkipped(t)) return { ...base, status: "skipped", flaky: false, passRate: null, executions: [] };
    const executions: Execution[] = [];
    const trials = Math.max(1, options.trials ?? o.trials ?? 1);
    const retries = options.retries ?? o.retries ?? config.retries ?? 0;
    const finals: TestStatus[] = [];
    for (let trial = 0; trial < trials; trial++) {
      let last: Execution;
      let attempt = 0;
      do { last = await execute(t, o, trial, attempt); executions.push(last); }
      while (last.status === "failed" && attempt++ < retries && !options.signal?.aborted);
      finals.push(last.status);
    }
    const passed = finals.filter((s) => s === "passed").length;
    const status: TestStatus = finals.includes("inconclusive") && !finals.includes("failed") ? "inconclusive"
      : passed / trials >= (o.minPassRate ?? 1) ? "passed" : "failed";
    return {
      ...base, status, executions,
      flaky: executions.some((e) => e.status === "failed") && passed > 0,
      passRate: trials > 1 ? { passed, trials, ...wilson(passed, trials) } : null,
    };
  }

  const reports = new Array<TestReport>(cases.length);
  let next = 0;
  const limit = Math.max(1, options.concurrency ?? config.concurrency ?? 4);
  await Promise.all(Array.from({ length: Math.min(limit, cases.length) }, async () => {
    while (next < cases.length && !options.signal?.aborted) {
      const i = next++;
      reports[i] = await runCase(cases[i]!);
      options.onTest?.(reports[i]!);
    }
  }));
  // Tests that never started because of cancellation are reported, not dropped.
  cases.forEach((t, i) => {
    reports[i] ??= { id: idOf(t), file: t.file, title: titleOf(t), tags: [], critical: false, status: "skipped", flaky: false, passRate: null, executions: [] };
  });

  const executions = reports.flatMap((t) => t.executions);
  const count = (s: TestStatus) => reports.filter((t) => t.status === s).length;
  const costs = executions.flatMap((e) => (e.usage ? [e.usage.costUsd] : []));
  return {
    schemaVersion: SCHEMA_VERSION, id: runId, startedAt, durationMs: performance.now() - started,
    mode: options.replay ? "fixture" : "live", seed,
    agent: { name: agentName!, id: mainAgent.id, version: mainAgent.version, model: mainAgent.model?.id ?? null },
    tests: reports,
    totals: {
      passed: count("passed"), failed: count("failed"), inconclusive: count("inconclusive"), skipped: count("skipped"),
      policyViolations: reports.filter((t) => t.executions.some((e) => e.assertions.some((a) => a.policy && a.outcome === "failed"))).length,
      costUsd: costs.includes(null) ? null : (costs as number[]).reduce((a, b) => a + b, 0),
      durationMs: executions.reduce((n, e) => n + (e.usage?.durationMs ?? 0), 0),
    },
  };
}

function sumUsage(all: Usage[]): Usage {
  const sum = (pick: (u: Usage) => number | null): number | null => {
    const values = all.map(pick);
    return values.includes(null) ? null : (values as number[]).reduce((a, b) => a + b, 0);
  };
  const costUsd = sum((u) => u.costUsd);
  return {
    tokens: sum((u) => u.tokens), costUsd,
    costSource: costUsd === null ? "unavailable" : all.some((u) => u.costSource === "estimated") ? "estimated" : "reported",
    steps: sum((u) => u.steps)!, toolCalls: sum((u) => u.toolCalls)!, durationMs: sum((u) => u.durationMs)!,
  };
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
