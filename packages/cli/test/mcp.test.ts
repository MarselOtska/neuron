import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RunStore, parseReport } from "@neuron-ai/core";
import { readFileSync } from "node:fs";

const root = resolve(import.meta.dirname, "../../..");
let dir: string, client: Client;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
  return { error: r.isError ?? false, text: r.content[0]!.text };
};
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "neuron-mcp-"));
  const base = parseReport(JSON.parse(readFileSync(join(root, "examples/helios/neuron.baseline.json"), "utf8")));
  const store = new RunStore(join(dir, ".neuron/neuron.db"));
  store.save(base);
  const worse = structuredClone(base);
  worse.id = "ffffffff-0000-4000-8000-000000000000";
  worse.startedAt = new Date(Date.parse(base.startedAt) + 1000).toISOString();
  worse.tests[0]!.status = "failed";
  worse.totals.failed = 1;
  store.save(worse);
  store.close();
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, "packages/cli/bin/neuron.js"), "mcp"], cwd: dir }));
});
afterAll(async () => { await client.close(); rmSync(dir, { recursive: true, force: true }); });

it("offers only read-only tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(["compare_runs", "get_run", "get_trace", "list_runs"]);
  expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
});
it("lists, explains, traces and compares runs", async () => {
  expect(JSON.parse((await call("list_runs")).text)).toHaveLength(2);
  expect(JSON.parse((await call("get_run")).text)).toMatchObject({ totals: { failed: 1 }, problems: [{ status: "failed" }] });
  const one = JSON.parse((await call("get_run")).text).problems[0].test as string;
  expect((await call("get_trace", { test: one })).text).toContain("agent.started");
  expect((await call("compare_runs")).text).toContain("regressed");
});
it("answers mistakes as errors and never takes a path", async () => {
  expect(await call("get_run", { run: "abcdef01" })).toMatchObject({ error: true, text: expect.stringContaining("No stored run") });
  const path = await call("get_run", { run: "../../secret.json" }).catch((e: Error) => ({ error: true, text: e.message }));
  expect(path.error).toBe(true);
  expect(path.text).not.toContain("Cannot read");
});
