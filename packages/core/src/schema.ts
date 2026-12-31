import { z } from "zod";

export const SCHEMA_VERSION = 1;

export const eventTypes = [
  "run.started", "agent.started", "model.requested", "model.responded", "model.failed",
  "tool.requested", "tool.completed", "tool.failed", "approval.requested", "approval.received",
  "retrieval.completed", "assertion.passed", "assertion.failed", "assertion.inconclusive",
  "run.completed", "run.failed", "run.cancelled",
] as const;

export const traceEventSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  eventId: z.string(),
  runId: z.string(),
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  sequence: z.number().int().nonnegative(),
  type: z.enum(eventTypes),
  timestamp: z.string(),
  /** Monotonic milliseconds since the trace began. Use this, never `timestamp`, for durations. */
  offsetMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative().optional(),
  name: z.string(),
  attributes: z.record(z.string(), z.unknown()),
  status: z.enum(["success", "error", "pending"]),
});
export type TraceEvent = z.infer<typeof traceEventSchema>;
export type EventType = TraceEvent["type"];

export const interactionSchema = z.object({
  kind: z.enum(["tool", "model"]),
  name: z.string(),
  key: z.string(),
  request: z.unknown(),
  outcome: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), message: z.string() }),
  ]),
  durationMs: z.number(),
});
export type Interaction = z.infer<typeof interactionSchema>;

export const fixtureSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string(),
  recordedAt: z.string(),
  agent: z.object({ id: z.string(), version: z.string(), model: z.string().nullable() }),
  interactions: z.array(interactionSchema),
});
export type Fixture = z.infer<typeof fixtureSchema>;

const usageSchema = z.object({
  /** null means the provider did not report it. It never means zero. */
  tokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  costSource: z.enum(["reported", "estimated", "unavailable"]),
  steps: z.number(),
  toolCalls: z.number(),
  durationMs: z.number(),
});
export type Usage = z.infer<typeof usageSchema>;

const assertionSchema = z.object({
  name: z.string(),
  negated: z.boolean(),
  kind: z.enum(["deterministic", "probabilistic"]),
  outcome: z.enum(["passed", "failed", "inconclusive"]),
  policy: z.boolean(),
  expected: z.unknown(),
  actual: z.unknown(),
  explanation: z.string(),
  eventId: z.string().nullable(),
  location: z.string().nullable(),
});
export type AssertionRecord = z.infer<typeof assertionSchema>;

export const testStatuses = ["passed", "failed", "inconclusive", "skipped"] as const;
export type TestStatus = (typeof testStatuses)[number];

const executionSchema = z.object({
  attempt: z.number(),
  trial: z.number(),
  status: z.enum(testStatuses),
  durationMs: z.number(),
  error: z.object({ name: z.string(), message: z.string() }).nullable(),
  assertions: z.array(assertionSchema),
  usage: usageSchema.nullable(),
  output: z.unknown(),
  events: z.array(traceEventSchema),
  fixtures: z.array(fixtureSchema),
});
export type Execution = z.infer<typeof executionSchema>;

const testReportSchema = z.object({
  id: z.string(),
  file: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  critical: z.boolean(),
  status: z.enum(testStatuses),
  flaky: z.boolean(),
  passRate: z.object({ passed: z.number(), trials: z.number(), low: z.number(), high: z.number() }).nullable(),
  executions: z.array(executionSchema),
});
export type TestReport = z.infer<typeof testReportSchema>;

export const runReportSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string(),
  startedAt: z.string(),
  durationMs: z.number(),
  mode: z.enum(["live", "fixture"]),
  agent: z.object({ name: z.string(), id: z.string(), version: z.string(), model: z.string().nullable() }).nullable(),
  seed: z.number(),
  tests: z.array(testReportSchema),
  totals: z.object({
    passed: z.number(), failed: z.number(), inconclusive: z.number(), skipped: z.number(),
    policyViolations: z.number(),
    costUsd: z.number().nullable(),
    durationMs: z.number(),
  }),
});
export type RunReport = z.infer<typeof runReportSchema>;

/** Refuses unknown versions so an old CLI never misreads a newer file. */
export function parseReport(value: unknown): RunReport {
  const version = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== SCHEMA_VERSION)
    throw new Error(`Unsupported report schema version ${String(version)}; this build reads version ${SCHEMA_VERSION}.`);
  return runReportSchema.parse(value);
}
