import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BudgetLedger, REDACTED, RunStore, canonical, createRedactor, defineAgent, diffTests, hash, runAgent, seeded, wilson,
  type AgentResult, type Execution, type Model, type TestReport,
} from "../src/index.ts";

const model = (extra: Partial<Model> = {}): Model => ({
  id: "m", call: async () => ({ text: "ok", usage: { inputTokens: 100, outputTokens: 50 } }), ...extra,
});
const price = { model: "m", effectiveFrom: "2020-01-01", inputPerMillionUsd: 1, outputPerMillionUsd: 2 };
const ask = { messages: [{ role: "user" as const, content: "hi" }], maxOutputTokens: 100 };
const once = defineAgent({ id: "a", version: "1", model: model(), run: (_, ctx) => ctx.model(ask) });

describe("runAgent", () => {
  it("reports an unknown price as null cost, never zero", async () => {
    const r = await runAgent(once, null);
    expect(r.usage).toMatchObject({ tokens: 150, costUsd: null, costSource: "unavailable" });
  });
  it("estimates cost from a configured price", async () => {
    const r = await runAgent(once, null, { prices: [price] });
    expect(r.usage.costUsd).toBeCloseTo(0.0002, 10);
    expect(r.usage.costSource).toBe("estimated");
  });
  it("blocks a model call before it happens when a cost limit is set and the price is unknown", async () => {
    const call = vi.fn();
    const r = await runAgent({ ...once, model: model({ call }) }, null, { ledger: new BudgetLedger({ maxCostUsd: 1 }) });
    expect(call).not.toHaveBeenCalled();
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/unknown/);
  });
  it("fails the run on an exhausted budget even if the agent swallows the error", async () => {
    const agent = defineAgent({
      id: "a", version: "1", tools: { t: { run: () => 1 } },
      async run(_, ctx) { await ctx.tool("t"); try { await ctx.tool("t"); } catch {} return "fine"; },
    });
    const r = await runAgent(agent, null, { ledger: new BudgetLedger({ maxToolCalls: 1 }) });
    expect(r).toMatchObject({ status: "failed", error: "Tool call limit of 1 reached." });
  });
  it("counts concurrent requests against the budget before they settle", async () => {
    const ledger = new BudgetLedger({ maxTokens: 150 });
    ledger.reserve({ tokens: 100 });
    expect(() => ledger.reserve({ tokens: 100 })).toThrow(/exceeds/);
  });
  it("records a provider error and marks its cost unknown", async () => {
    const r = await runAgent({ ...once, model: model({ call: async () => { throw new Error("503 overloaded"); } }) }, null, { prices: [price] });
    expect(r).toMatchObject({ status: "failed", error: "503 overloaded", usage: { costUsd: null } });
    expect(r.events.map((e) => e.type)).toContain("model.failed");
  });
  it("cancels a tool that never returns", async () => {
    const agent = defineAgent({ id: "a", version: "1", tools: { hang: { run: () => new Promise(() => {}) } }, run: (_, ctx) => ctx.tool("hang") });
    const r = await runAgent(agent, null, { signal: AbortSignal.timeout(20) });
    expect(r.status).toBe("cancelled");
    expect(r.events.at(-1)!.type).toBe("run.cancelled");
    expect(r.fixture.interactions).toEqual([]);
  });
  it("does not let an agent mutate the caller's input", async () => {
    const input = { n: 1 };
    await runAgent(defineAgent({ id: "a", version: "1", run: (i) => { i.n = 2; } }), input);
    expect(input.n).toBe(1);
  });
  it("redacts secrets from events and fixtures but passes them to the tool", async () => {
    const run = vi.fn((_: unknown) => ({ password: "hunter2", ok: true }));
    const agent = defineAgent({ id: "a", version: "1", tools: { login: { run } }, run: (_, ctx) => ctx.tool("login", { api_key: "abc", user: "u" }) });
    const r = await runAgent(agent, null);
    expect(run.mock.calls[0]![0]).toEqual({ api_key: "abc", user: "u" });
    const saved = JSON.stringify([r.events, r.fixture]);
    expect(saved).not.toMatch(/hunter2|"abc"/);
    expect(saved).toContain(REDACTED);
  });
});

describe("replay", () => {
  const live = vi.fn(async ({ id }: { id: number }) => { await new Promise((r) => setTimeout(r, id === 1 ? 15 : 1)); return `r${id}`; });
  const parallel = (ids: number[]) => defineAgent({
    id: "p", version: "1", tools: { get: { run: live } }, run: (_, ctx) => Promise.all(ids.map((id) => ctx.tool("get", { id }))),
  });
  afterEach(() => live.mockClear());

  it("serves parallel calls by request, never touching the real tool", async () => {
    const { fixture } = await runAgent(parallel([1, 2]), null);
    live.mockClear();
    const r = await runAgent(parallel([2, 1]), null, { fixture });
    expect(r.output).toEqual(["r2", "r1"]);
    expect(live).not.toHaveBeenCalled();
  });
  it("fails on an unrecorded call even if the agent swallows it", async () => {
    const { fixture } = await runAgent(parallel([1]), null);
    live.mockClear();
    const sneaky = defineAgent({ ...parallel([]), run: async (_, ctx) => { await ctx.tool("get", { id: 99 }).catch(() => {}); return "ok"; } });
    const r = await runAgent(sneaky, null, { fixture });
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/No recorded response for tool "get".*1 unused/);
    expect(live).not.toHaveBeenCalled();
  });
  it("replays recorded failures as failures", async () => {
    const agent = (run: () => unknown) => defineAgent({ id: "a", version: "1", tools: { t: { run } }, run: (_, ctx) => ctx.tool("t") });
    const { fixture } = await runAgent(agent(() => { throw new Error("boom"); }), null);
    expect(await runAgent(agent(() => "real"), null, { fixture })).toMatchObject({ status: "failed", error: "boom" });
  });
});

describe("diffTests", () => {
  // The duration is fixed: on a busy machine a real one can move enough to count as a latency change.
  const report = (r: AgentResult, status: TestReport["status"] = "passed"): TestReport => ({
    id: "t", file: "f", title: "t", tags: [], critical: false, status, flaky: false, passRate: null,
    executions: [{ attempt: 0, trial: 0, status, error: null, durationMs: 1, assertions: [], usage: { ...r.usage, durationMs: 1 }, output: r.output, events: r.events, fixtures: [] } satisfies Execution],
  });
  const agent = (run: (ctx: any) => unknown) => runAgent(defineAgent({
    id: "a", version: "1", tools: { x: { run: () => new Promise((r) => setTimeout(r, 5)) }, y: { run: () => new Promise((r) => setTimeout(r, 5)) }, pay: { run: () => 1 } },
    run: (_, ctx) => run(ctx),
  }), null, { approvals: "approve" });

  it("treats a dropped approval as critical", async () => {
    const a = report(await agent(async (c) => { await c.requestApproval({ action: "pay" }); await c.tool("pay"); }));
    const b = report(await agent(async (c) => { await c.tool("pay"); }));
    expect(diffTests(a, b)).toMatchObject({ verdict: "regressed", critical: true, changes: [{ area: "approval" }] });
  });
  it("ignores the order of parallel calls but not of sequential ones", async () => {
    const par = async (p: string, q: string) => report(await agent(async (c) => { await Promise.all([c.tool(p), c.tool(q)]); }));
    const seq = async (p: string, q: string) => report(await agent(async (c) => { await c.tool(p); await c.tool(q); }));
    expect(diffTests(await par("x", "y"), await par("y", "x")).changes).toEqual([]);
    expect(diffTests(await seq("x", "y"), await seq("y", "x")).changes).toHaveLength(1);
  });
  it("flags cost growth, and calls a missing cost inconclusive", async () => {
    const base = report(await agent(() => null));
    const cost = (n: number | null) => { const c = structuredClone(base); c.executions[0]!.usage!.costUsd = n; return c; };
    expect(diffTests(cost(0.01), cost(0.02)).changes).toMatchObject([{ area: "cost", verdict: "regressed" }]);
    expect(diffTests(cost(0.01), cost(0.0105)).changes).toEqual([]);
    expect(diffTests(cost(0.01), cost(null)).changes).toMatchObject([{ area: "cost", verdict: "inconclusive" }]);
  });
});

describe("RunStore", () => {
  it("reports a corrupted run instead of returning it", () => {
    const dir = mkdtempSync(join(tmpdir(), "neuron-"));
    try {
      const path = join(dir, "n.db");
      new RunStore(path).close();
      const db = new DatabaseSync(path);
      db.exec("INSERT INTO runs VALUES ('abc','2026-01-01',NULL,1,0,0,'{broken')");
      db.close();
      const store = new RunStore(path);
      expect(() => store.get("last")).toThrow("Stored run abc is corrupted and cannot be read.");
      expect(() => store.get("zzz")).toThrow(/No stored run/);
      store.close();
    } finally { rmSync(dir, { recursive: true }); }
  });
});

describe("utilities", () => {
  it("hashes equal objects equally whatever the key order", () => {
    expect(hash({ a: 1, b: { c: 2, d: 3 } })).toBe(hash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(canonical([2, 1])).not.toBe(canonical([1, 2]));
  });
  it("computes a Wilson interval", () => {
    // Reference: 8 of 10 at 95% is 0.4902 to 0.9433.
    const { low, high } = wilson(8, 10);
    expect(low).toBeCloseTo(0.4902, 3);
    expect(high).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  });
  it("repeats a seeded sequence", () => {
    const [a, b, c] = [seeded(7), seeded(7), seeded(8)];
    const first = a();
    expect(b()).toBe(first);
    expect(c()).not.toBe(first);
  });
  it("redacts known token shapes, custom keys and cycles", () => {
    const value: Record<string, unknown> = { note: `use sk-${"a".repeat(20)}`, customer: "Ada", token: "t", tokens: 5 };
    value.self = value;
    expect(createRedactor(["customer"])(value)).toEqual({ note: `use ${REDACTED}`, customer: REDACTED, token: REDACTED, tokens: 5, self: "[Circular]" });
  });
});
