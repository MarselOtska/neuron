import { describe, expect as check, it } from "vitest";
import { collect, defineAgent, defineConfig, expect, httpAgent, runTests, test, type Model, type NeuronConfig, type RunOptions } from "../src/index.ts";
import { parseVerdict } from "../src/judge.ts";

const agent = defineAgent({ id: "a", version: "1", run: () => "Your refund is on its way." });
let calls = 0;
const says = (text: string, costUsd = 0.01): Model => ({
  id: "judge-model", call: async () => { calls++; return { text, usage: { inputTokens: 10, outputTokens: 5 }, costUsd }; },
});
const run = async (judge: Model | undefined, options: RunOptions = {}, extra: Partial<NeuronConfig> = {}) =>
  runTests(await collect("t.neuron.ts", async () => {
    test("t", async ({ agent, judge }) => { await judge(await agent.run({ input: null }), "Promises a refund"); });
  }), defineConfig({ agents: { a: agent }, ...(judge ? { judge } : {}), ...extra }), options);

describe("judge", () => {
  it("records a pass as probabilistic, keeps the agent's output, and counts the cost", async () => {
    const t = (await run(says('{"pass": true, "reason": "It does."}'))).tests[0]!;
    check(t.status).toBe("passed");
    check(t.executions[0]).toMatchObject({ output: "Your refund is on its way.", usage: { costUsd: 0.01, tokens: 15 } });
    check(t.executions[0]!.assertions[0]).toMatchObject({ name: "judge", kind: "probabilistic", outcome: "passed" });
    check(t.executions[0]!.assertions[0]!.location).toMatch(/judge\.test\.ts:\d+:\d+$/);
  });
  it("fails with the judge's reason", async () => {
    const t = (await run(says('```json\n{"pass": false, "reason": "No amount."}\n```'))).tests[0]!;
    check(t.status).toBe("failed");
    check(t.executions[0]!.assertions[0]!.explanation).toBe("The judge says no: No amount.");
  });
  it("is inconclusive, never passed, when the verdict is unreadable or the judge fails", async () => {
    check((await run(says("Yes, it passes!"))).tests[0]!.status).toBe("inconclusive");
    check((await run({ id: "j", call: async () => { throw new Error("offline"); } })).tests[0]!.status).toBe("inconclusive");
  });
  it("replays the recorded verdict without calling the judge", async () => {
    const live = await run(says('{"pass": true, "reason": "ok"}'));
    const before = calls;
    const replay = new Map(live.tests.map((t) => [t.id, t.executions.map((e) => e.fixtures)]));
    const again = await run(says("never used"), { replay });
    check([again.tests[0]!.status, calls]).toEqual(["passed", before]);
  });
  it("needs a configured model, and only accepts an exact verdict", async () => {
    check((await run(undefined)).tests[0]!.executions[0]!.error!.message).toContain("neuron.config.ts");
    for (const bad of ["", "null", '{"pass":"true","reason":"x"}', '{"pass":true}', 'Sure: {"pass":true,"reason":"x"}'])
      check(parseVerdict(bad)).toBeNull();
  });
});

it("does not decide step or tool limits for an agent it cannot see into", async () => {
  const remote = { ...httpAgent({ id: "r", version: "1", url: "http://unused.invalid" }), model: { id: "r", call: async () => ({ text: "{}" }) } };
  const r = await runTests(await collect("t.neuron.ts", async () => {
    test("steps", async ({ agent }) => { expect(await agent.run({ input: 1 })).toUseAtMostSteps(5); });
    test("tool", async ({ agent }) => { expect(await agent.run({ input: 1 })).not.toHaveCalledTool("pay"); });
  }), defineConfig({ agents: { remote } }));
  check(r.tests.map((t) => t.status)).toEqual(["inconclusive", "inconclusive"]);
});
