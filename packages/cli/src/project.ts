import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { RunStore, messageOf, parseReport, type RunReport } from "@neuron-ai/core";
import { collect, type NeuronConfig, type TestCase } from "@neuron-ai/test";

/** A mistake in the invocation or project setup, as opposed to a failing test. */
export class UsageError extends Error { override name = "UsageError"; }

export const DATABASE = join(".neuron", "neuron.db");
export const BASELINE = "neuron.baseline.json";
const configNames = ["neuron.config.ts", "neuron.config.js", "neuron.config.mjs"];

const load = async (path: string): Promise<Record<string, unknown>> => {
  try { return await import(pathToFileURL(path).href) as Record<string, unknown>; }
  catch (e) { throw new UsageError(`Could not load ${path}: ${messageOf(e)}`); }
};

export async function loadConfig(cwd: string): Promise<NeuronConfig> {
  const name = configNames.find((n) => existsSync(join(cwd, n)));
  if (!name) throw new UsageError(`No neuron.config.ts in ${cwd}. Run \`neuron init\` to create one.`);
  const config = (await load(join(cwd, name))).default as NeuronConfig | undefined;
  if (!config?.agents || Object.keys(config.agents).length === 0)
    throw new UsageError(`${name} must default-export defineConfig({ agents: { ... } }) with at least one agent.`);
  return config;
}

export async function loadTests(cwd: string, config: NeuronConfig, filters: readonly string[]): Promise<TestCase[]> {
  const suffixes = config.testSuffixes ?? [".neuron.ts", ".neuron.js"];
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (suffixes.some((s) => entry.name.endsWith(s))) files.push(relative(cwd, path).split(sep).join("/"));
    }
  };
  walk(cwd);
  const wanted = filters.map((f) => f.replace(/^\.\//, ""));
  const tests: TestCase[] = [];
  // One at a time: collection uses a shared registry.
  for (const file of files.sort())
    if (wanted.length === 0 || wanted.some((f) => file.includes(f)))
      tests.push(...await collect(file, () => load(join(cwd, file))));
  return tests;
}

/** Opens run history, creating it on first use. */
export function withStore<T>(cwd: string, use: (store: RunStore) => T): T {
  const store = new RunStore(join(cwd, DATABASE));
  try { return use(store); } finally { store.close(); }
}

/** `last`, `last~N`, a run id or prefix, or a path to an exported report. */
export function readRun(cwd: string, ref: string): RunReport {
  if (ref.endsWith(".json")) {
    let text: string;
    try { text = readFileSync(resolve(cwd, ref), "utf8"); }
    catch { throw new UsageError(`Cannot read ${ref}.`); }
    try { return parseReport(JSON.parse(text)); }
    catch (e) { throw new UsageError(`${ref} is not a valid NEURON report: ${messageOf(e)}`); }
  }
  if (!existsSync(join(cwd, DATABASE))) throw new UsageError("No runs recorded yet. Run `neuron test` first.");
  try { return withStore(cwd, (s) => s.get(ref)); }
  catch (e) { throw new UsageError(messageOf(e)); }
}
