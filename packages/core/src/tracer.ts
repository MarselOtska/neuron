import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { SCHEMA_VERSION, type EventType, type TraceEvent } from "./schema.ts";
import { createRedactor, type Redactor } from "./redact.ts";

export interface Span { spanId: string; parentSpanId: string | null; startedAt: number }

/** Collects ordered events. Everything is redacted here, before anything downstream can persist it. */
export class Tracer {
  readonly events: TraceEvent[] = [];
  readonly traceId = randomUUID();
  readonly runId: string;
  readonly redact: Redactor;
  #origin = performance.now();

  constructor(runId: string = randomUUID(), redact: Redactor = createRedactor()) {
    this.runId = runId;
    this.redact = redact;
  }

  now(): number { return performance.now() - this.#origin; }

  span(parent: Span | null = null): Span {
    return { spanId: randomUUID(), parentSpanId: parent?.spanId ?? null, startedAt: this.now() };
  }

  emit(
    type: EventType, name: string, span: Span,
    options: { status?: TraceEvent["status"]; end?: boolean; attributes?: Record<string, unknown> } = {},
  ): TraceEvent {
    const offsetMs = this.now();
    const event: TraceEvent = {
      schemaVersion: SCHEMA_VERSION,
      eventId: randomUUID(),
      runId: this.runId,
      traceId: this.traceId,
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      sequence: this.events.length,
      type,
      timestamp: new Date().toISOString(),
      offsetMs,
      ...(options.end ? { durationMs: offsetMs - span.startedAt } : {}),
      name,
      attributes: this.redact(options.attributes ?? {}) as Record<string, unknown>,
      status: options.status ?? "success",
    };
    this.events.push(event);
    return event;
  }
}
