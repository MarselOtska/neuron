import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serve } from "../dist/server.js";
import { html, junit, markdown } from "../dist/index.js";

const root = resolve(import.meta.dirname, "../../..");
const bin = join(root, "packages/cli/bin/neuron.js");
let dir: string;
const neuron = (args: string[], cwd = dir) => {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const project = (name: string) => {
  const cwd = join(dir, name);
  mkdirSync(join(cwd, "node_modules/@neuron-ai"), { recursive: true });
  symlinkSync(join(root, "packages/test"), join(cwd, "node_modules/@neuron-ai/test"));
  return cwd;
};
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "neuron-cli-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("neuron", () => {
  it("goes from init to a passing test, and init never overwrites", () => {
    const cwd = project("fresh");
    expect(neuron(["init"], cwd).code).toBe(0);
    const run = neuron(["test"], cwd);
    expect(run.out).toContain("1 passed");
    expect(run.code).toBe(0);
    writeFileSync(join(cwd, "neuron.config.ts"), "// mine");
    neuron(["init"], cwd);
    expect(readFileSync(join(cwd, "neuron.config.ts"), "utf8")).toBe("// mine");
  });

  it("runs the whole loop: fail, inspect, replay the fix, gate a regression", () => {
    const cwd = project("helios");
    for (const f of ["agent.ts", "world.ts", "neuron.config.ts", "tests"]) cpSync(join(root, "examples/helios", f), join(cwd, f), { recursive: true });
    expect(neuron(["test"], cwd).code).toBe(0);
    expect(neuron(["baseline"], cwd).code).toBe(0);
    const failed = neuron(["test", "--agent", "v2", "--junit", "o/j.xml", "--html", "o/r.html", "--summary", "s.md"], cwd);
    expect(failed.code).toBe(1);
    expect(neuron(["show", "last", "--failed"], cwd).out).toContain("assertion.failed");
    expect(readFileSync(join(cwd, "o/j.xml"), "utf8")).toMatch(/failures="1"/);
    expect(readFileSync(join(cwd, "s.md"), "utf8")).toContain("NEURON: failed");
    expect(existsSync(join(cwd, "o/r.html"))).toBe(true);
    expect(neuron(["replay", "last", "--agent", "v1"], cwd).code).toBe(0);
    const v3 = neuron(["test", "--ci", "--replay", "neuron.baseline.json", "--baseline", "--agent", "v3"], cwd);
    expect(v3.code).toBe(1);
    expect(v3.out).toMatch(/critical regression/);
    expect(neuron(["baseline"], cwd).code).toBe(2);
  });

  it("does not let CI pass with test.only or an unrecorded test", () => {
    const cwd = project("strict");
    neuron(["init"], cwd);
    neuron(["test"], cwd);
    neuron(["baseline"], cwd);
    const file = join(cwd, "tests/extra.neuron.ts");
    const body = (mod: string) => `import { test } from "@neuron-ai/test"; test${mod}("extra", () => {});`;
    writeFileSync(file, body(""));
    const replay = neuron(["test", "--ci", "--replay", "neuron.baseline.json"], cwd);
    expect(replay.out).toContain("1 test(s) have no recording");
    expect(replay.code).toBe(1);
    writeFileSync(file, body(".only"));
    expect(neuron(["test"], cwd).code).toBe(0);
    expect(neuron(["test", "--ci"], cwd).code).toBe(1);
  });

  it("exits 2 for usage errors", () => {
    const cwd = join(dir, "empty");
    mkdirSync(cwd);
    expect(neuron(["test"], cwd)).toMatchObject({ code: 2, out: expect.stringContaining("neuron init") });
    expect(neuron(["nope"], cwd).code).toBe(2);
    expect(neuron(["show", "last"], cwd).code).toBe(2);
    expect(neuron(["--version"], cwd).code).toBe(0);
  });
});

describe("untrusted text in reports", () => {
  const evil = "</script><script>alert(1)</script> & \u001b[31m @team #1";
  const report = {
    schemaVersion: 1, id: "x", startedAt: "", durationMs: 1, mode: "live", seed: 1, agent: null,
    tests: [{ id: "t", file: "f", title: evil, tags: [], critical: false, status: "failed", flaky: false, passRate: null, executions: [] }],
    totals: { passed: 0, failed: 1, inconclusive: 0, skipped: 0, policyViolations: 0, costUsd: 0, durationMs: 0 },
  } as never;
  it("cannot break out of HTML, JUnit or Markdown", () => {
    expect(html({ report, baseline: null, diff: null, runs: null })).not.toContain("<script>alert");
    expect(junit(report)).not.toMatch(/<script|\u001b/);
    const summary = markdown(report, ["x"], null);
    expect(summary).not.toMatch(/<script|\u001b|(?<!\\)@team/);
    expect(summary).toContain("&#38;");
  });
});

describe("neuron ui", () => {
  it("answers only local GET requests", async () => {
    const server = await serve(dir, 0, {});
    const port = (server.address() as AddressInfo).port;
    const get = (path: string, host: string, method = "GET") => new Promise<number>((done, fail) =>
      request({ host: "127.0.0.1", port, path, method, headers: { host } }, (r) => { r.resume(); done(r.statusCode!); }).on("error", fail).end());
    try {
      expect(await get("/", `127.0.0.1:${port}`)).toBe(200);
      expect(await get("/", "evil.example")).toBe(403);
      expect(await get("/", "localhost", "POST")).toBe(405);
      expect(await get("/runs/../../etc/passwd", "localhost")).toBe(404);
    } finally { server.close(); }
  });
});
