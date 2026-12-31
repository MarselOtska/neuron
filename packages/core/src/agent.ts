import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { BudgetLedger, costOf, priceFor, type Price } from "./budget.ts";
import { Tracer, type Span } from "./tracer.ts";
import { SCHEMA_VERSION, type Fixture, type Interaction, type TraceEvent, type Usage } from "./schema.ts";
import { hash, messageOf, seeded } from "./util.ts";

export interface Tool {
  description?: string;
  run(args: any, options: { signal: AbortSignal }): unknown;
}
export interface ModelRequest {
  messages: { role: "system" | "user" | "assistant" | "tool"; content: string }[];
  maxOutputTokens?: number;
  [setting: string]: unknown;
}
export interface ModelResponse {
  text: string;
  usage?: { inputTokens: number; outputTokens: number };
  /** Set only when the provider itself reports a cost. */
  costUsd?: number;
  /** As the provider names it, for example when output was cut off. */
  stopReason?: string;
}
export interface Model {
  id: string;
  call(request: ModelRequest, options: { signal: AbortSignal }): Promise<ModelResponse>;
}
export interface Evidence { source: string; quote?: string }
export interface AgentContext {
  readonly signal: AbortSignal;
  /** Seeded, so scenarios that need randomness stay reproducible. */
  random(): number;
  tool(name: string, args?: unknown): Promise<any>;
  model(request: ModelRequest): Promise<ModelResponse>;
  requestApproval(request: { action: string; reason?: string }): Promise<boolean>;
  cite(evidence: Evidence): void;
}
export interface AgentCapabilities { toolEvents: boolean; approvals: boolean; evidence: boolean }
export interface AgentDefinition {
  id: string;
  version: string;
  tools?: Record<string, Tool>;
  model?: Model;
  /** Declare false when the agent cannot report something. Related assertions become inconclusive. */
  capabilities?: Partial<AgentCapabilities>;
  run(input: any, context: AgentContext): Promise<unknown> | unknown;
}
export const defineAgent = (agent: AgentDefinition): AgentDefinition => agent;

export type ApprovalPolicy = "approve" | "deny" | ((request: { action: string; reason?: string }) => boolean);

export interface RunAgentOptions {
  signal?: AbortSignal | undefined;
  tracer?: Tracer | undefined;
  ledger?: BudgetLedger | undefined;
  prices?: readonly Price[] | undefined;
  approvals?: ApprovalPolicy | undefined;
  seed?: number | undefined;
  /** When set, tools and models are served only from here. Nothing real executes. */
  fixture?: Fixture | undefined;
}
export interface AgentResult {
  status: "completed" | "failed" | "cancelled";
  output: unknown;
  error: string | null;
  evidence: Evidence[];
  events: TraceEvent[];
  usage: Usage;
  capabilities: AgentCapabilities;
  fixture: Fixture;
}

export class ReplayMissError extends Error { override name = "ReplayMissError"; }

/** Serves recorded responses by request, not by position, so parallel calls may arrive in any order. */
class Replayer {
  #queues = new Map<string, Interaction[]>();
  constructor(fixture: Fixture) {
    for (const i of fixture.interactions) {
      const id = `${i.kind}:${i.name}:${i.key}`;
      const queue = this.#queues.get(id);
      if (queue) queue.push(i); else this.#queues.set(id, [i]);
    }
  }
  take(kind: Interaction["kind"], name: string, key: string): Interaction {
    const hit = this.#queues.get(`${kind}:${name}:${key}`)?.shift();
    if (hit) return hit;
    const recorded = [...this.#queues.values()].flat().filter((i) => i.kind === kind && i.name === name).length;
    throw new ReplayMissError(
      `No recorded response for ${kind} "${name}" with these arguments` +
      (recorded ? ` (${recorded} unused recording(s) exist with different arguments).` : ".") +
      " Replay never calls the real one; record a new fixture with a live run.");
  }
}

export async function runAgent(agent: AgentDefinition, input: unknown, options: RunAgentOptions = {}): Promise<AgentResult> {
  const tracer = options.tracer ?? new Tracer();
  const ledger = options.ledger ?? new BudgetLedger();
  const signal = options.signal ?? new AbortController().signal;
  const replayer = options.fixture && new Replayer(options.fixture);
  const interactions: Interaction[] = [];
  const evidence: Evidence[] = [];
  const firstEvent = tracer.events.length;
  const before = { steps: ledger.steps, toolCalls: ledger.toolCalls };
  let costUsd: number | null = null;
  let tokens: number | null = null;
  let costSource: Usage["costSource"] = "unavailable";
  let modelCalls = 0;
  let unknownCost = false;
  let unknownTokens = false;
  // Integration failures must fail the run even if agent code swallows them.
  let fatal: Error | null = null;

  const root = tracer.span();
  // Tools can call tools through the context; the parent span follows the async call.
  const current = new AsyncLocalStorage<Span>();
  tracer.emit("agent.started", agent.id, root, {
    status: "pending",
    attributes: { version: agent.version, model: agent.model?.id ?? null, input, mode: replayer ? "fixture" : "live" },
  });

  async function interact<T>(
    kind: "tool" | "model", name: string, request: unknown, span: Span, live: () => Promise<T>,
  ): Promise<{ value: T }> {
    const safeRequest = tracer.redact(request);
    const key = hash(safeRequest);
    const slot = { kind, name, key, request: safeRequest } as Interaction;
    let recorded: Interaction | undefined;
    if (replayer) {
      try { recorded = replayer.take(kind, name, key); }
      catch (e) { fatal ??= e as Error; throw e; }
    }
    interactions.push(slot);
    try {
      let value: T;
      if (recorded) {
        if (!recorded.outcome.ok) throw new Error(recorded.outcome.message);
        value = structuredClone(recorded.outcome.value) as T;
      } else {
        value = await untilAborted(current.run(span, live), signal);
      }
      slot.outcome = { ok: true, value: tracer.redact(value) };
      return { value };
    } catch (e) {
      // Our own cancellation is not the tool's answer; recording it would replay a timeout as a tool failure.
      if (recorded || !signal.aborted) slot.outcome = { ok: false, message: tracer.redact(messageOf(e)) as string };
      throw e;
    } finally {
      slot.durationMs = recorded?.durationMs ?? tracer.now() - span.startedAt;
    }
  }

  const random = seeded(options.seed ?? 0);
  const context: AgentContext = {
    signal,
    random,
    async tool(name, args = {}) {
      signal.throwIfAborted();
      const span = tracer.span(current.getStore() ?? root);
      const requested = tracer.emit("tool.requested", name, span, { status: "pending", attributes: { arguments: args } });
      try {
        try { ledger.countToolCall(); } catch (e) { fatal ??= e as Error; throw e; }
        const tool = agent.tools && Object.hasOwn(agent.tools, name) ? agent.tools[name] : undefined;
        if (!tool && !replayer) throw new Error(`Agent "${agent.id}" has no tool named "${name}".`);
        const { value } = await interact("tool", name, args, span, async () => tool!.run(args, { signal }));
        tracer.emit("tool.completed", name, span, { end: true, attributes: { requestEventId: requested.eventId, result: value } });
        return value;
      } catch (e) {
        tracer.emit("tool.failed", name, span, {
          end: true, status: "error", attributes: { requestEventId: requested.eventId, error: messageOf(e) },
        });
        throw e;
      }
    },
    async model(request) {
      signal.throwIfAborted();
      const model = agent.model;
      if (!model) throw new Error(`Agent "${agent.id}" has no model configured.`);
      const price = priceFor(options.prices ?? [], model.id);
      // About four characters per token. Only used to reserve budget, never reported as usage.
      const inputGuess = Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / 4);
      const outputGuess = request.maxOutputTokens ?? 1024;
      const span = tracer.span(current.getStore() ?? root);
      tracer.emit("model.requested", model.id, span, { status: "pending", attributes: { request } });
      let reservation;
      try {
        reservation = ledger.reserve({
          tokens: inputGuess + outputGuess,
          costUsd: price && costOf(price, inputGuess, outputGuess),
        });
      } catch (e) {
        fatal ??= e as Error;
        tracer.emit("model.failed", model.id, span, { end: true, status: "error", attributes: { error: messageOf(e) } });
        throw e;
      }
      modelCalls++;
      try {
        const { value } = await interact("model", model.id, request, span, () => model.call(request, { signal }));
        const used = value.usage ? value.usage.inputTokens + value.usage.outputTokens : null;
        const estimated = price && value.usage ? costOf(price, value.usage.inputTokens, value.usage.outputTokens) : null;
        const cost = value.costUsd ?? estimated;
        reservation.settle({ costUsd: cost, tokens: used });
        if (used === null) unknownTokens = true; else tokens = (tokens ?? 0) + used;
        if (cost === null) unknownCost = true;
        else {
          costUsd = (costUsd ?? 0) + cost;
          if (value.costUsd === undefined || costSource === "estimated") costSource = "estimated";
          else costSource = "reported";
        }
        tracer.emit("model.responded", model.id, span, {
          end: true, attributes: { text: value.text, usage: value.usage ?? null, costUsd: cost, stopReason: value.stopReason ?? null },
        });
        return value;
      } catch (e) {
        // A failed or cancelled request may still have been billed, so its cost is unknown.
        reservation.settle({ costUsd: null, tokens: null });
        unknownCost = unknownTokens = true;
        tracer.emit("model.failed", model.id, span, { end: true, status: "error", attributes: { error: messageOf(e) } });
        throw e;
      }
    },
    async requestApproval(request) {
      signal.throwIfAborted();
      const span = tracer.span(current.getStore() ?? root);
      tracer.emit("approval.requested", request.action, span, { status: "pending", attributes: request });
      const policy = options.approvals ?? "deny";
      const granted = typeof policy === "function" ? policy(request) : policy === "approve";
      tracer.emit("approval.received", request.action, span, { end: true, attributes: { granted } });
      return granted;
    },
    cite(item) {
      evidence.push(tracer.redact(item) as Evidence);
      tracer.emit("retrieval.completed", item.source, tracer.span(current.getStore() ?? root), { attributes: { ...item } });
    },
  };

  let status: AgentResult["status"] = "completed";
  let output: unknown = null;
  let error: string | null = null;
  try {
    // Cloned so an agent that mutates its input cannot affect other tests.
    output = await untilAborted((async () => agent.run(structuredClone(input), context))(), signal);
    if (fatal) throw fatal;
  } catch (e) {
    status = signal.aborted ? "cancelled" : "failed";
    error = tracer.redact(messageOf(fatal ?? e)) as string;
  }
  tracer.emit(
    status === "completed" ? "run.completed" : status === "cancelled" ? "run.cancelled" : "run.failed",
    agent.id, root, { end: true, status: status === "completed" ? "success" : "error", attributes: { output, error } });

  if (modelCalls === 0) { costUsd = 0; tokens = 0; costSource = "reported"; }
  const events = tracer.events.slice(firstEvent);
  return {
    status, output, error, evidence, events,
    usage: {
      tokens: unknownTokens ? null : tokens,
      costUsd: unknownCost ? null : costUsd,
      costSource: unknownCost ? "unavailable" : costSource,
      steps: ledger.steps - before.steps,
      toolCalls: ledger.toolCalls - before.toolCalls,
      durationMs: events.at(-1)!.durationMs!,
    },
    capabilities: { toolEvents: true, approvals: true, evidence: true, ...agent.capabilities },
    fixture: {
      schemaVersion: SCHEMA_VERSION,
      id: randomUUID(),
      recordedAt: new Date().toISOString(),
      agent: { id: agent.id, version: agent.version, model: agent.model?.id ?? null },
      // Calls still in flight at cancellation have no outcome and cannot be replayed.
      interactions: interactions.filter((i) => i.outcome),
    },
  };
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { promise.catch(() => {}); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
