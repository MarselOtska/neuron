import type { AgentResult, ApprovalPolicy, Budget } from "@neuron-ai/core";

export interface TestContext {
  agent: { run(request: { input: unknown; approvals?: ApprovalPolicy }): Promise<AgentResult> };
  /**
   * Asks the configured judge model whether the output meets a criterion. The verdict is a model's opinion, recorded as
   * probabilistic. An unreadable verdict is inconclusive. Prefer `expect()` for anything code can check.
   */
  judge(result: AgentResult, criterion: string): Promise<void>;
  signal: AbortSignal;
  seed: number;
  trial: number;
}
export type TestFn = (context: TestContext) => Promise<void> | void;
export interface TestOptions {
  tags?: string[];
  /** A failure here is a critical regression and always fails the quality gate. */
  critical?: boolean;
  agent?: string;
  timeoutMs?: number;
  retries?: number;
  /** Run the test this many times and report a pass rate with a confidence interval. */
  trials?: number;
  /** Fraction of trials that must pass. Default 1. */
  minPassRate?: number;
  budget?: Budget;
}
export interface Suite {
  title: string;
  parent: Suite | null;
  options: TestOptions;
  skip: boolean;
  only: boolean;
  beforeEach: TestFn[];
  afterEach: TestFn[];
}
export interface TestCase { title: string; suite: Suite; options: TestOptions; fn: TestFn; skip: boolean; only: boolean; file: string }

interface Registry { file: string; suite: Suite; tests: TestCase[] }
const root = (): Suite => ({ title: "", parent: null, options: {}, skip: false, only: false, beforeEach: [], afterEach: [] });

// On globalThis so the CLI and the test file share it even when they resolve different copies of this package.
const slot = Symbol.for("@neuron-ai/test/registry@1");
const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
const registry = (): Registry => {
  const r = holder[slot];
  if (!r) throw new Error("test() was called outside the NEURON runner. Run this file with `neuron test`.");
  return r;
};

export async function collect(file: string, load: () => Promise<unknown>): Promise<TestCase[]> {
  const r: Registry = { file, suite: root(), tests: [] };
  holder[slot] = r;
  try { await load(); } finally { holder[slot] = undefined; }
  return r.tests;
}

type Modifiers = { skip?: boolean; only?: boolean };
interface Declare { (title: string, fn: TestFn): void; (title: string, options: TestOptions, fn: TestFn): void }

const declare = (m: Modifiers): Declare => (title: string, a: TestOptions | TestFn, b?: TestFn) => {
  const r = registry();
  const fn = typeof a === "function" ? a : b;
  if (!fn) throw new Error(`Test "${title}" has no body.`);
  r.tests.push({
    title, fn, suite: r.suite, file: r.file, options: typeof a === "function" ? {} : a,
    skip: m.skip ?? false, only: m.only ?? false,
  });
};
const describeWith = (m: Modifiers) => (title: string, a: TestOptions | (() => void), b?: () => void): void => {
  const r = registry();
  const body = typeof a === "function" ? a : b!;
  const parent = r.suite;
  r.suite = { ...root(), title, parent, options: typeof a === "function" ? {} : a, skip: m.skip ?? false, only: m.only ?? false };
  try {
    const returned: unknown = body();
    if (returned instanceof Promise) throw new Error(`describe("${title}") must be synchronous.`);
  } finally { r.suite = parent; }
};

/** `$key` in the title is replaced from each row. */
const each = <T extends Record<string, unknown>>(rows: readonly T[]) =>
  (title: string, options: TestOptions, fn: (row: T, context: TestContext) => Promise<void> | void): void => {
    for (const row of rows)
      declare({})(title.replace(/\$(\w+)/g, (_, k: string) => String(row[k])), options, (c) => fn(structuredClone(row), c));
  };

export const test = Object.assign(declare({}), {
  skip: declare({ skip: true }),
  only: declare({ only: true }),
  each,
  describe: Object.assign(describeWith({}), { skip: describeWith({ skip: true }), only: describeWith({ only: true }) }),
  beforeEach: (fn: TestFn): void => { registry().suite.beforeEach.push(fn); },
  afterEach: (fn: TestFn): void => { registry().suite.afterEach.push(fn); },
});

export function lineage(suite: Suite): Suite[] {
  const chain: Suite[] = [];
  for (let s: Suite | null = suite; s; s = s.parent) chain.unshift(s);
  return chain;
}
