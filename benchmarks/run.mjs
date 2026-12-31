// Measures the built packages. Run with: pnpm bench. Writes benchmarks/results.json.
import { spawnSync } from "node:child_process";
import { cpus, loadavg, release, totalmem, platform, arch } from "node:os";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { collect, defineAgent, defineConfig, expect, runTests, test } from "../packages/test/dist/index.js";
import { RunStore, Tracer, diffRuns, parseReport } from "../packages/core/dist/index.js";
import { html } from "../packages/cli/dist/index.js";

const samples = 15;
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b), r = (n) => Math.round(n * 100) / 100;
  return { samples: s.length, minMs: r(s[0]), medianMs: r(s[Math.floor(s.length / 2)]), maxMs: r(s.at(-1)) };
};
const time = async (fn, n = samples) => {
  await fn(); // warm-up, not counted
  const out = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); out.push(performance.now() - t); }
  return stats(out);
};

const agent = defineAgent({
  id: "bench", version: "1",
  tools: { a: { run: ({ i }) => ({ i }) }, b: { run: () => 1 } },
  async run({ i }, ctx) { const r = await ctx.tool("a", { i }); await ctx.tool("b"); return r; },
});
const config = defineConfig({ agents: { agent } });
const suite = (n) => collect("bench.neuron.ts", async () => {
  for (let i = 0; i < n; i++) test(`t${i}`, async ({ agent }) => {
    const r = await agent.run({ input: { i } });
    expect(r).toHaveCalledTool("a"); expect(r).toHaveOutput({ i });
  });
});
const fixtures = (report) => new Map(report.tests.map((t) => [t.id, t.executions.map((e) => e.fixtures)]));

const loadBefore = loadavg();
const results = {};
const bin = new URL("../packages/cli/bin/neuron.js", import.meta.url).pathname;
const spawn = (...args) => async () => {
  const r = spawnSync(process.execPath, args);
  if (r.status !== 0) throw new Error(`${args.join(" ")} exited ${r.status}`);
};
results["bare node process (floor)"] = await time(spawn("-e", "0"));
results["neuron --version (process start to exit)"] = await time(spawn(bin, "--version"));

for (const n of [0, 100, 1000]) {
  const tests = await suite(n);
  const recorded = fixtures(await runTests(tests, config));
  results[`${n} replayed tests, in process`] = await time(async () => {
    const r = await runTests(tests, config, { replay: recorded });
    if (r.totals.passed !== n) throw new Error(`expected ${n} passes, got ${r.totals.passed}`);
  });
}
const slow = defineAgent({ id: "slow", version: "1", tools: { wait: { run: () => new Promise((r) => setTimeout(r, 20)) } }, run: (_, ctx) => ctx.tool("wait") });
const waiting = await collect("c.neuron.ts", async () => { for (let i = 0; i < 64; i++) test(`w${i}`, async ({ agent }) => { await agent.run({ input: null }); }); });
for (const concurrency of [1, 8, 32])
  results[`64 tests with one 20 ms tool, concurrency ${concurrency}`] =
    await time(() => runTests(waiting, defineConfig({ agents: { slow } }), { concurrency }), 5);

results["emit 10,000 trace events"] = await time(() => {
  const t = new Tracer(), root = t.span();
  for (let i = 0; i < 10_000; i++) t.emit("tool.requested", "x", root, { attributes: { arguments: { i } } });
});
const thousand = await runTests(await suite(1000), config);
const json = JSON.stringify(thousand);
results["parse and validate a 1,000-test report"] = await time(() => parseReport(JSON.parse(json)));
results["diff two 1,000-test runs"] = await time(() => diffRuns(thousand, thousand));
const store = new RunStore(":memory:");
results["save a 1,000-test run (in-memory SQLite)"] = await time(() => store.save(thousand));
store.close();

globalThis.gc?.();
const size = (s) => ({ bytes: Buffer.byteLength(s), gzipBytes: gzipSync(s).length });
const report = {
  measuredAt: new Date().toISOString(),
  machine: { cpu: cpus()[0].model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()} ${arch()}`, node: process.version },
  loadAverage: { before: loadBefore, after: loadavg() },
  timings: results,
  sizes: { "1,000-test report JSON": size(json), "1,000-test HTML report": size(html({ report: thousand, baseline: null, diff: null, runs: null })) },
  peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
};
writeFileSync(new URL("results.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 1));
