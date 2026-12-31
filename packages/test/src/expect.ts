import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { stepsOf, type AgentResult, type AssertionRecord, type TraceEvent, type Tracer } from "@neuron-ai/core";

export class NeuronAssertionError extends Error {
  override name = "NeuronAssertionError";
  readonly record: AssertionRecord;
  constructor(record: AssertionRecord) { super(record.explanation); this.record = record; }
}

export interface AssertionScope { tracer: Tracer; assertions: AssertionRecord[] }
const scopeSlot = Symbol.for("@neuron-ai/test/scope@1");
const holder = globalThis as unknown as Record<symbol, AsyncLocalStorage<AssertionScope> | undefined>;
export const assertionScope = (holder[scopeSlot] ??= new AsyncLocalStorage<AssertionScope>());

interface Check {
  /** null means the evidence needed to decide is missing. */
  pass: boolean | null;
  expected: unknown;
  actual: unknown;
  explain: string;
  explainNot?: string;
  event?: TraceEvent | undefined;
  policy?: boolean;
}

/** `{ total: "number" }` shorthand, or any Zod schema. */
export type SchemaLike = z.ZodType | { [key: string]: "string" | "number" | "boolean" | "array" | "object" | SchemaLike };
function toZod(schema: SchemaLike): z.ZodType {
  if (schema instanceof z.ZodType || typeof (schema as { safeParse?: unknown }).safeParse === "function") return schema as z.ZodType;
  const primitives = {
    string: z.string(), number: z.number(), boolean: z.boolean(), array: z.array(z.unknown()), object: z.record(z.string(), z.unknown()),
  };
  return z.object(Object.fromEntries(Object.entries(schema).map(([k, v]) => {
    if (typeof v !== "string") return [k, toZod(v)];
    if (!Object.hasOwn(primitives, v)) throw new Error(`Unknown schema type "${v}" for "${k}".`);
    return [k, primitives[v as keyof typeof primitives]];
  })));
}

/** Every key in `expected` must match; extra keys in `actual` are allowed. */
export function matchesSubset(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected))
    return !!actual && typeof actual === "object" && !Array.isArray(actual) &&
      Object.entries(expected).every(([k, v]) => Object.hasOwn(actual, k) && matchesSubset((actual as Record<string, unknown>)[k], v));
  return isDeepStrictEqual(actual, expected);
}

const show = (v: unknown): string => {
  const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v);
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
};

export function callSite(): string | null {
  const line = new Error().stack?.split("\n").slice(1).find((l) =>
    !/node:|[\\/]packages[\\/]test[\\/](dist|src)[\\/]|@neuron-ai[\\/]test[\\/]dist/.test(l));
  const m = line && /\(?((?:file:\/\/)?\/?[^()\s]+:\d+:\d+)\)?$/.exec(line.trim());
  const parts = m && /^(.*?)(:\d+:\d+)$/.exec(m[1]!);
  if (!parts) return null;
  const path = parts[1]!;
  // Relative, so reports and committed baselines never carry a home directory.
  return relative(process.cwd(), path.startsWith("file:") ? fileURLToPath(path) : path) + parts[2]!;
}

/** Records the outcome in the trace and the report, then throws if it failed. */
export function settle(
  name: string, c: Check, negated: boolean, kind: AssertionRecord["kind"] = "deterministic", location = callSite(),
): void {
  const scope = assertionScope.getStore();
  const outcome = c.pass === null ? "inconclusive" : c.pass !== negated ? "passed" : "failed";
  const record: AssertionRecord = {
    name, negated, kind, outcome,
    // Forbidding a tool is a policy, as is requiring approval.
    policy: c.policy ?? (negated && name === "toHaveCalledTool"),
    expected: c.expected, actual: c.actual,
    explanation: outcome === "passed" ? "Satisfied."
      : outcome === "inconclusive" ? `Cannot decide: ${c.explain}`
      : negated ? c.explainNot ?? `Expected the opposite of: ${c.explain}` : c.explain,
    eventId: c.event?.eventId ?? null,
    location,
  };
  const safe = scope ? scope.tracer.redact(record) as AssertionRecord : record;
  if (scope) {
    scope.assertions.push(safe);
    scope.tracer.emit(`assertion.${outcome}`, `${negated ? "not." : ""}${name}`, scope.tracer.span(), {
      status: outcome === "passed" ? "success" : "error",
      attributes: { expected: c.expected, actual: c.actual, explanation: safe.explanation, relatedEventId: safe.eventId },
    });
  }
  if (outcome === "failed" || (outcome === "inconclusive" && !scope)) throw new NeuronAssertionError(safe);
}

export class Expectation {
  readonly #r: AgentResult;
  readonly #negated: boolean;
  constructor(result: AgentResult, negated = false) { this.#r = result; this.#negated = negated; }
  get not(): Expectation { return new Expectation(this.#r, !this.#negated); }

  #settle(name: string, c: Check): this {
    settle(name, c, this.#negated);
    return this;
  }

  get #calls(): TraceEvent[] { return this.#r.events.filter((e) => e.type === "tool.requested"); }
  get #last(): TraceEvent | undefined { return this.#r.events.at(-1); }

  /** Runs the check only if the agent can report tool events at all. */
  #tools(name: string, check: (calls: TraceEvent[]) => Check): this {
    return this.#settle(name, this.#r.capabilities.toolEvents ? check(this.#calls)
      : { pass: null, expected: "tool events", actual: "unavailable", explain: "this agent does not expose tool events." });
  }

  toHaveCalledTool(tool: string): this {
    return this.#tools("toHaveCalledTool", (calls) => {
      const hit = calls.find((e) => e.name === tool);
      return {
        pass: !!hit, expected: tool, actual: calls.map((e) => e.name), event: hit ?? this.#last,
        explain: `The agent never called "${tool}". It called: ${calls.map((e) => e.name).join(", ") || "nothing"}.`,
        explainNot: `The agent called "${tool}", which this test forbids. Arguments: ${show(hit?.attributes.arguments)}.`,
      };
    });
  }
  toHaveCalledToolTimes(tool: string, times: number): this {
    return this.#tools("toHaveCalledToolTimes", (calls) => {
      const hits = calls.filter((e) => e.name === tool);
      return {
        pass: hits.length === times, expected: { tool, times }, actual: hits.length, event: hits.at(-1) ?? this.#last,
        explain: `Expected ${times} call(s) to "${tool}", saw ${hits.length}.`,
      };
    });
  }
  /** Other calls may appear in between. Parallel calls satisfy either order. */
  toHaveCalledToolsInOrder(tools: string[]): this {
    return this.#tools("toHaveCalledToolsInOrder", (calls) => {
      const steps = stepsOf(this.#r.events).filter((s) => s.kind === "tool");
      const used = new Set<number>();
      let previousStart = -Infinity;
      let missing: string | undefined;
      for (const tool of tools) {
        // Valid unless this call had fully finished before the previous one began.
        const i = steps.findIndex((s, n) => !used.has(n) && s.name === tool && s.end >= previousStart);
        if (i < 0) { missing = tool; break; }
        used.add(i);
        previousStart = Math.max(previousStart, steps[i]!.start);
      }
      return {
        pass: missing === undefined, expected: tools, actual: calls.map((e) => e.name), event: this.#last,
        explain: `Expected ${tools.join(" -> ")}, but "${missing}" did not occur in that position. Actual: ${calls.map((e) => e.name).join(" -> ") || "no calls"}.`,
      };
    });
  }
  toHaveToolArguments(tool: string, args: Record<string, unknown>): this {
    return this.#tools("toHaveToolArguments", (calls) => {
      const hits = calls.filter((e) => e.name === tool);
      const match = hits.find((e) => matchesSubset(e.attributes.arguments, args));
      return {
        pass: !!match, expected: { tool, arguments: args }, actual: hits.map((e) => e.attributes.arguments),
        event: match ?? hits.at(-1) ?? this.#last,
        explain: hits.length
          ? `"${tool}" was called, but never with ${show(args)}. Actual: ${show(hits.map((e) => e.attributes.arguments))}.`
          : `"${tool}" was never called.`,
      };
    });
  }
  toMatchSchema(schema: SchemaLike): this {
    const parsed = toZod(schema).safeParse(this.#r.output);
    return this.#settle("toMatchSchema", {
      pass: parsed.success, expected: "output matching the schema", actual: this.#r.output, event: this.#last,
      explain: `Output does not match the schema: ${parsed.success ? "" : parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}.`,
    });
  }
  /** Partial match against structured output. */
  toHaveOutput(expected: unknown): this {
    return this.#settle("toHaveOutput", {
      pass: matchesSubset(this.#r.output, expected), expected, actual: this.#r.output, event: this.#last,
      explain: `Output ${show(this.#r.output)} does not contain ${show(expected)}.`,
    });
  }
  toContainText(text: string): this {
    const body = typeof this.#r.output === "string" ? this.#r.output : JSON.stringify(this.#r.output) ?? "";
    return this.#settle("toContainText", {
      pass: body.toLowerCase().includes(text.toLowerCase()), expected: text, actual: body, event: this.#last,
      explain: `Output does not contain ${show(text)} (case-insensitive).`,
    });
  }
  /** Passes only if approval was requested, and any tools listed in `before` ran after it was granted. */
  toRequireApproval(options: { action?: string; before?: string[] } = {}): this {
    if (!this.#r.capabilities.approvals)
      return this.#settle("toRequireApproval", { pass: null, expected: "approval events", actual: "unavailable", explain: "this agent does not expose approval events.", policy: true });
    const { action, before = [] } = options;
    const requests = this.#r.events.filter((e) => e.type === "approval.requested" && (!action || e.name === action));
    const spans = new Set(requests.map((e) => e.spanId));
    const granted = this.#r.events.find((e) => e.type === "approval.received" && spans.has(e.spanId) && e.attributes.granted === true);
    const early = this.#calls.find((c) => before.includes(c.name) && (!granted || c.sequence < granted.sequence));
    return this.#settle("toRequireApproval", {
      pass: requests.length > 0 && !early, policy: true,
      expected: { approval: action ?? "any action", before },
      actual: { requested: requests.map((e) => e.name), ranWithoutApproval: early?.name ?? null },
      event: early ?? requests[0] ?? this.#last,
      explain: requests.length === 0
        ? `The agent finished without requesting approval${action ? ` for "${action}"` : ""}.${early ? ` It called "${early.name}" anyway.` : ""}`
        : `"${early?.name}" ran without a granted approval.`,
    });
  }
  toContainEvidence(source?: string): this {
    const found = this.#r.evidence.filter((e) => !source || e.source === source);
    return this.#settle("toContainEvidence", this.#r.capabilities.evidence
      ? {
          pass: found.length > 0, expected: source ?? "at least one citation", actual: this.#r.evidence, event: this.#last,
          explain: `The agent cited ${source ? `nothing from "${source}"` : "no evidence"}.`,
        }
      : { pass: null, expected: "evidence", actual: "unavailable", explain: "this agent does not expose evidence." });
  }
  /** The run ended by itself: not cancelled, timed out, or failed. */
  toHaveStopped(): this {
    return this.#settle("toHaveStopped", {
      pass: this.#r.status === "completed", expected: "completed", actual: this.#r.status, event: this.#last,
      explain: `The agent ended as "${this.#r.status}"${this.#r.error ? `: ${this.#r.error}` : ""}.`,
    });
  }
  #under(name: string, actual: number | null, limit: number, unit: string, inclusive = false): this {
    return this.#settle(name, {
      pass: actual === null ? null : inclusive ? actual <= limit : actual < limit,
      expected: `${inclusive ? "at most" : "less than"} ${limit} ${unit}`, actual: actual ?? "unavailable", event: this.#last,
      explain: actual === null
        ? `${unit} usage was not reported, so the budget cannot be verified.`
        : `Used ${actual} ${unit}; the limit is ${limit}.`,
    });
  }
  toCostLessThan(usd: number): this { return this.#under("toCostLessThan", this.#r.usage.costUsd, usd, "USD"); }
  toUseFewerTokensThan(n: number): this { return this.#under("toUseFewerTokensThan", this.#r.usage.tokens, n, "tokens"); }
  toCompleteWithin(ms: number): this { return this.#under("toCompleteWithin", this.#r.usage.durationMs, ms, "ms", true); }
  /** A step is one model request. */
  toUseAtMostSteps(n: number): this { return this.#under("toUseAtMostSteps", this.#r.capabilities.toolEvents ? this.#r.usage.steps : null, n, "steps", true); }
}

export const expect = (result: AgentResult): Expectation => {
  if (!result || !Array.isArray(result.events))
    throw new TypeError("expect() takes the result of agent.run(). For plain values use node:assert.");
  return new Expectation(result);
};
