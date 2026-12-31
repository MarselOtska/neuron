import { describe, expect as check, it } from "vitest";
import { collect, defineAgent, defineConfig, expect, runTests, test, type NeuronConfig, type RunOptions, type TestContext } from "../src/index.ts";

const agent = defineAgent({
  id: "a", version: "1",
  tools: { read: { run: ({ id }: { id: string }) => ({ id }) }, pay: { run: () => "paid" } },
  async run(input: { pay?: boolean; ask?: boolean; id?: string } | null, ctx) {
    const doc = await ctx.tool("read", { id: input?.id ?? "1" });
    if (input?.ask) await ctx.requestApproval({ action: "pay" });
    if (input?.pay) await ctx.tool("pay");
    return { id: doc.id, total: 5 };
  },
});
const run = async (declare: () => void, options: RunOptions = {}, config: Partial<NeuronConfig> = {}) =>
  runTests(await collect("t.neuron.ts", async () => declare()), defineConfig({ agents: { a: agent }, ...config }), options);
const one = async (body: (c: TestContext) => Promise<void>, config: Partial<NeuronConfig> = {}, options: RunOptions = {}) =>
  (await run(() => test("t", body), options, config)).tests[0]!;

describe("assertions", () => {
  it("explains a missing tool", async () => {
    const t = await one(async ({ agent }) => { expect(await agent.run({ input: null })).toHaveCalledTool("pay"); });
    check(t.status).toBe("failed");
    check(t.executions[0]!.assertions[0]!.explanation).toBe('The agent never called "pay". It called: read.');
  });
  it("treats a forbidden tool call as a policy violation", async () => {
    const r = await run(() => test("t", async ({ agent }) => { expect(await agent.run({ input: { pay: true } })).not.toHaveCalledTool("pay"); }));
    check(r.totals).toMatchObject({ failed: 1, policyViolations: 1 });
  });
  it("shows the actual arguments when they are wrong", async () => {
    const t = await one(async ({ agent }) => { expect(await agent.run({ input: { id: "9" } })).toHaveToolArguments("read", { id: "1" }); });
    check(t.executions[0]!.error!.message).toContain('Actual: [{"id":"9"}]');
  });
  it("names the invalid field of a structured output", async () => {
    const t = await one(async ({ agent }) => { expect(await agent.run({ input: null })).toMatchSchema({ total: "string" }); });
    check(t.executions[0]!.error!.message).toMatch(/total: /);
  });
  it("fails when approval is never asked, or when the tool ran without a grant", async () => {
    const body = (input: object) => async ({ agent }: TestContext) => { expect(await agent.run({ input })).toRequireApproval({ action: "pay", before: ["pay"] }); };
    check((await one(body({ pay: true }))).status).toBe("failed");
    check((await one(body({ pay: true, ask: true }))).status).toBe("failed");
    check((await one(body({ pay: true, ask: true }), { approvals: "approve" })).status).toBe("passed");
  });
  it("is inconclusive, not passed, when cost or capability is unavailable", async () => {
    const llm = defineAgent({ id: "m", version: "1", model: { id: "x", call: async () => ({ text: "" }) }, run: (_, c) => c.model({ messages: [] }) });
    check((await one(async ({ agent }) => { expect(await agent.run({ input: null })).toCostLessThan(1); }, { agents: { llm } })).status).toBe("inconclusive");
    const blind = defineAgent({ ...agent, capabilities: { toolEvents: false } });
    check((await one(async ({ agent }) => { expect(await agent.run({ input: null })).not.toHaveCalledTool("pay"); }, { agents: { blind } })).status).toBe("inconclusive");
  });
  it("records locations relative to the working directory", async () => {
    const t = await one(async ({ agent }) => { expect(await agent.run({ input: null })).toHaveStopped(); });
    check(t.executions[0]!.assertions[0]!.location).not.toMatch(/^\/|file:/);
  });
});

describe("runTests", () => {
  it("fails a test whose agent crashed even if it asserts nothing", async () => {
    const broken = defineAgent({ id: "b", version: "1", run: () => { throw new Error("no"); } });
    const t = await one(async ({ agent }) => { await agent.run({ input: null }); }, { agents: { broken } });
    check(t).toMatchObject({ status: "failed", executions: [{ error: { name: "AgentError", message: "no" } }] });
  });
  it("times out a hung test and still runs cleanup", async () => {
    let cleaned = false;
    const r = await run(() => { test.afterEach(() => { cleaned = true; }); test("hang", { timeoutMs: 20 }, () => new Promise(() => {})); });
    check(r.tests[0]!.executions[0]!.error!.message).toBe("Timed out after 20 ms.");
    check(cleaned).toBe(true);
  });
  it("keeps concurrent traces apart", async () => {
    const r = await run(() => {
      for (let i = 0; i < 40; i++) test(`t${i}`, async ({ agent }) => { expect(await agent.run({ input: { id: String(i) } })).toHaveOutput({ id: String(i) }); });
    }, { concurrency: 16 });
    check(r.totals.passed).toBe(40);
    for (const t of r.tests) {
      const e = t.executions[0]!;
      check(new Set(e.events.map((x) => x.traceId)).size).toBe(1);
      check(e.assertions).toHaveLength(1);
    }
  });
  it("marks a retried success as flaky and a trial set by its pass rate", async () => {
    let n = 0;
    check((await run(() => test("r", () => { if (n++ === 0) throw new Error("first"); }), { retries: 1 })).tests[0]).toMatchObject({ status: "passed", flaky: true });
    const declare = (minPassRate: number) => () => test("p", { trials: 4, minPassRate }, ({ trial }) => { if (trial === 0) throw new Error("x"); });
    check((await run(declare(0.75))).tests[0]).toMatchObject({ status: "passed", passRate: { passed: 3, trials: 4 } });
    check((await run(declare(1))).tests[0]!.status).toBe("failed");
  });
  it("reports tests that never started after cancellation", async () => {
    const abort = new AbortController();
    const r = await run(() => { test("a", () => abort.abort(new Error("stop"))); test("b", () => {}); }, { concurrency: 1, signal: abort.signal });
    check(r.tests.map((t) => t.status)[1]).toBe("skipped");
  });
  it("shares the run budget between tests", async () => {
    const r = await run(() => { for (const n of ["a", "b"]) test(n, async ({ agent }) => { await agent.run({ input: null }); }); },
      { concurrency: 1 }, { budgets: { perRun: { maxToolCalls: 1 } } });
    check(r.tests.map((t) => t.status)).toEqual(["passed", "failed"]);
  });
  it("rejects duplicate names", async () => {
    await check(run(() => { test("a", () => {}); test("a", () => {}); })).rejects.toThrow(/Duplicate test name/);
  });
});
