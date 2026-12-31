import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, watch, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { diffRuns, messageOf, type Fixture, type RunDiff, type RunReport } from "@neuron-ai/core";
import { idOf, isOnly, runTests, type NeuronConfig } from "@neuron-ai/test";
import { html } from "./html.ts";
import { init } from "./init.ts";
import { BASELINE, UsageError, loadConfig, loadTests, readRun, withStore } from "./project.ts";
import { clean, diffText, junit, markdown, summary, testLine, traceText } from "./reporters.ts";
import { serve } from "./server.ts";

export { html, junit, markdown, diffText };

/** 0 passed, 1 tests or gate failed, 2 could not run, 130 interrupted. */
export const EXIT = { ok: 0, failed: 1, usage: 2, interrupted: 130 } as const;

const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const atLeast = (min: number) => (v: string): number => {
  if (!/^\d+$/.test(v) || Number(v) < min) throw new InvalidArgumentError(`Expected a whole number of at least ${min}.`);
  return Number(v);
};
const write = (cwd: string, path: string, content: string): void => {
  const target = resolve(cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
};

interface Outputs { json?: string; junit?: string; html?: string; summary?: string }
interface TestFlags extends Outputs {
  agent?: string; grep?: string; tag?: string; concurrency?: number; trials?: number; retries?: number; seed?: number;
  ci?: boolean; replay?: string; baseline?: string | true; watch?: boolean;
}

const withOutputs = (c: Command): Command => c
  .option("--json <file>", "write the full report, including fixtures")
  .option("--junit <file>", "write JUnit XML")
  .option("--html <file>", "write a self-contained trace explorer")
  .option("--summary <file>", "append a Markdown summary (use $GITHUB_STEP_SUMMARY)");

function emit(cwd: string, o: Outputs, report: RunReport, baseline: RunReport | null, diff: RunDiff | null, gate: string[]): void {
  if (o.json) write(cwd, o.json, `${JSON.stringify(report, null, 1)}\n`);
  if (o.junit) write(cwd, o.junit, junit(report));
  if (o.html) write(cwd, o.html, html({ report, baseline, diff, runs: null }));
  if (o.summary) appendFileSync(resolve(cwd, o.summary), markdown(report, gate, diff));
}

/** Every reason the run is not acceptable. No score is averaged, so one critical failure cannot be outvoted. */
export function gateReasons(report: RunReport, diff: RunDiff | null, config: NeuronConfig, focused: boolean, ci: boolean): string[] {
  const g = config.gates ?? {}, t = report.totals, reasons: string[] = [];
  if (t.failed) reasons.push(`${t.failed} test(s) failed`);
  if (t.policyViolations) reasons.push(`${t.policyViolations} test(s) violated a policy`);
  if (t.inconclusive && !g.allowInconclusive) reasons.push(`${t.inconclusive} test(s) could not be decided`);
  if (ci && focused) reasons.push("test.only is present, so other tests did not run");
  if (diff?.critical) reasons.push(`${diff.critical} critical regression(s) against the baseline`);
  else if (diff?.verdict === "regressed" && g.failOnRegression !== false) reasons.push("Behavior regressed against the baseline");
  return reasons;
}

function replayMap(report: RunReport): Map<string, Fixture[][]> {
  return new Map(report.tests.filter((t) => t.executions.length).map((t) => {
    // Only the last attempt of each trial: earlier attempts were superseded by the retry.
    const trials: Fixture[][] = [];
    for (const e of t.executions) trials[e.trial] = e.fixtures;
    return [t.id, trials];
  }));
}

async function runCommand(cwd: string, files: string[], o: TestFlags): Promise<number> {
  const config = await loadConfig(cwd);
  const recorded = o.replay ? readRun(cwd, o.replay) : null;
  // Read before running so a bad reference fails fast and `last` never means the run about to happen.
  const baseline = o.baseline ? readRun(cwd, o.baseline === true ? BASELINE : o.baseline) : null;
  if (o.agent && !Object.hasOwn(config.agents, o.agent))
    throw new UsageError(`Unknown agent "${o.agent}". Configured agents: ${Object.keys(config.agents).join(", ")}.`);
  if (o.grep) try { new RegExp(o.grep); } catch (e) { throw new UsageError(`Invalid --grep: ${messageOf(e)}`); }
  let tests = await loadTests(cwd, config, files);
  const focused = tests.some(isOnly);
  let unrecorded = 0;
  if (recorded) {
    const ids = replayMap(recorded);
    unrecorded = tests.filter((t) => !ids.has(idOf(t))).length;
    tests = tests.filter((t) => ids.has(idOf(t)));
    if (!tests.length) throw new UsageError("The recording has no tests in common with this project.");
  }
  const abort = new AbortController();
  const stop = () => abort.abort(new Error("Interrupted."));
  process.once("SIGINT", stop);
  say("");
  let report: RunReport;
  try {
    report = await runTests(tests, config, {
      ...o, seed: o.seed ?? recorded?.seed, signal: abort.signal,
      replay: recorded ? replayMap(recorded) : undefined, onTest: (t) => say(testLine(t)),
    });
  } finally { process.removeListener("SIGINT", stop); }
  if (report.tests.length === 0) throw new UsageError("No tests matched.");

  withStore(cwd, (s) => { s.save(report); s.prune(config.keepRuns ?? 200); });
  // Compare only what ran, so filtering a run does not report the rest as deleted.
  const partial = files.length > 0 || o.grep || o.tag || focused || recorded;
  const ran = new Set(report.tests.map((t) => t.id));
  const against = baseline && partial ? { ...baseline, tests: baseline.tests.filter((t) => ran.has(t.id)) } : baseline;
  const diff = against && diffRuns(against, report, config.gates);
  say(summary(report));
  if (diff) say(`\n${diffText(diff)}`);
  const reasons = gateReasons(report, diff, config, focused, o.ci ?? false);
  if (unrecorded) {
    // A new test with no recording must not vanish from a green CI run.
    if (o.ci) reasons.push(`${unrecorded} test(s) have no recording; record a new baseline`);
    else say(`  ${unrecorded} test(s) have no recording and did not run.`);
  }
  if (focused && !o.ci) say("  test.only is present, so other tests did not run.");
  emit(cwd, o, report, baseline, diff, reasons);
  if (reasons.length) {
    say(`\n  Gate failed: ${reasons.join("; ")}.`);
    if (!o.ci) say("  Inspect with `neuron show last --failed` or `neuron ui`.");
  }
  return abort.signal.aborted ? EXIT.interrupted : reasons.length ? EXIT.failed : EXIT.ok;
}

/** Each rerun is a new process because loaded modules cannot be unloaded. */
function watchCommand(cwd: string, argv: string[]): Promise<number> {
  let running = false, again = false;
  const run = (): void => {
    if (running) { again = true; return; }
    running = true;
    spawn(process.execPath, [process.argv[1]!, ...argv.filter((a) => a !== "--watch")], { cwd, stdio: "inherit" }).on("exit", () => {
      running = false;
      if (again) { again = false; run(); } else say("\n  Watching for changes. Press Ctrl+C to stop.");
    });
  };
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(cwd, { recursive: true }, (_, file) => {
    if (!file || /(^|[\\/])(\.|node_modules|dist)/.test(file) || !/\.([cm]?[jt]s|json)$/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(run, 100);
  });
  run();
  return new Promise((done) => process.once("SIGINT", () => { watcher.close(); done(EXIT.ok); }));
}

export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
  let code: number = EXIT.ok;
  const program = new Command("neuron")
    .description("Test AI agent behavior, replay failures, and prevent regressions.")
    .version("0.1.0").exitOverride().showHelpAfterError();

  program.command("init").description("create a config, an example agent, and a test").action(() => {
    const { created, kept } = init(cwd);
    for (const f of created) say(`  created  ${f}`);
    for (const f of kept) say(`  kept     ${f}`);
    say("\n  Next: npx --no-install neuron test");
  });

  const testOptions = (c: Command): Command => withOutputs(c
    .option("-a, --agent <name>", "run every test against this configured agent")
    .option("-g, --grep <pattern>", "only tests whose name matches")
    .option("-t, --tag <tag>", "only tests with this tag")
    .option("-c, --concurrency <n>", "tests to run at once", atLeast(1))
    .option("--ci", "strict mode: test.only fails the run")
    .option("--baseline [ref]", `compare with a run and fail on regressions (default ${BASELINE})`));

  testOptions(program.command("test").description("run tests").argument("[files...]", "path substrings"))
    .option("--trials <n>", "repeat each test and report a pass rate", atLeast(1))
    .option("--retries <n>", "retry failed tests", atLeast(0))
    .option("--seed <n>", "seed for ctx.random()", atLeast(0))
    .option("--replay <ref>", "serve tools and models from a recorded run")
    .option("-w, --watch", "rerun when files change")
    .action(async (files: string[], o: TestFlags) => {
      code = o.watch ? await watchCommand(cwd, argv) : await runCommand(cwd, files, o);
    });

  testOptions(program.command("replay").description("rerun a recorded run offline against current agent code")
    .argument("[run]", "last, last~N, a run id, or a report file", "last"))
    .action(async (ref: string, o: TestFlags) => { code = await runCommand(cwd, [], { ...o, replay: ref }); });

  program.command("runs").description("list recorded runs").option("-n, --limit <n>", "how many", atLeast(1), 20)
    .action((o: { limit: number }) => {
      for (const r of withStore(cwd, (s) => s.list(o.limit)))
        say(`${r.id.slice(0, 8)}  ${r.startedAt}  ${clean(r.agent ?? "-").padEnd(24)} ${r.passed} passed, ${r.failed} failed, ${r.inconclusive} inconclusive`);
    });

  program.command("show").description("print traces").argument("[run]", "run reference", "last")
    .option("-g, --grep <text>", "only tests whose name contains this").option("--failed", "only failed or inconclusive tests")
    .action((ref: string, o: { grep?: string; failed?: boolean }) => {
      const tests = readRun(cwd, ref).tests.filter((t) =>
        (!o.grep || t.title.toLowerCase().includes(o.grep.toLowerCase())) &&
        (!o.failed || t.status === "failed" || t.status === "inconclusive"));
      say(tests.length ? tests.map(traceText).join("\n\n") : "No matching tests.");
    });

  program.command("diff").description("compare behavior between two runs")
    .argument("<baseline>", "run reference").argument("[candidate]", "run reference", "last")
    .option("--exit-code", "exit 1 if anything regressed").option("--html <file>", "write the comparison as HTML")
    .action(async (a: string, b: string, o: { exitCode?: boolean; html?: string }) => {
      const [base, cand] = [readRun(cwd, a), readRun(cwd, b)];
      // Thresholds come from the project config when there is one; diff also works on bare report files.
      const gates = await loadConfig(cwd).then((c) => c.gates, () => undefined);
      const diff = diffRuns(base, cand, gates);
      say(diffText(diff));
      if (o.html) write(cwd, o.html, html({ report: cand, baseline: base, diff, runs: null }));
      if (o.exitCode && (diff.critical || diff.verdict === "regressed")) code = EXIT.failed;
    });

  withOutputs(program.command("report").description("export a recorded run").argument("[run]", "run reference", "last"))
    .action(async (ref: string, o: Outputs) => {
      if (!o.json && !o.junit && !o.html && !o.summary) throw new UsageError("Choose an output: --json, --junit, --html, or --summary.");
      const report = readRun(cwd, ref);
      emit(cwd, o, report, null, null, gateReasons(report, null, {agents: {}}, false, false));
    });

  program.command("baseline").description(`save a run as ${BASELINE}, for replay and comparison in CI`)
    .argument("[run]", "run reference", "last").option("--force", "accept a run that did not fully pass")
    .action((ref: string, o: { force?: boolean }) => {
      const report = readRun(cwd, ref);
      if (!o.force && (report.totals.failed || report.totals.inconclusive))
        throw new UsageError("That run did not fully pass. Use --force to accept it as the baseline anyway.");
      write(cwd, BASELINE, `${JSON.stringify(report, null, 1)}\n`);
      say(`  wrote ${BASELINE}. It contains recorded tool and model payloads; review it before committing.`);
    });

  program.command("ui").description("browse runs in a local, read-only dashboard").option("-p, --port <n>", "port", atLeast(0), 4747)
    .action(async (o: { port: number }) => {
      const gates = await loadConfig(cwd).then((c) => c.gates ?? {}, () => ({}));
      const server = await serve(cwd, o.port, gates).catch((e) => { throw new UsageError(messageOf(e)); });
      const address = server.address();
      say(`  NEURON is running at http://127.0.0.1:${typeof address === "object" && address ? address.port : o.port}\n  Press Ctrl+C to stop.`);
      await new Promise<void>((done) => process.once("SIGINT", () => { server.close(); server.closeAllConnections(); done(); }));
    });

  program.command("mcp").description("serve recorded runs to an MCP client over stdio, read-only")
    // Loaded on demand: nothing else needs the protocol library.
    .action(async () => { await (await import("./mcp.ts")).serveMcp(cwd); });

  try { await program.parseAsync(argv, { from: "user" }); }
  catch (e) {
    if (e instanceof CommanderError) return e.exitCode === 0 ? EXIT.ok : EXIT.usage;
    process.stderr.write(`\n  ${clean(messageOf(e))}\n`);
    return EXIT.usage;
  }
  return code;
}
