import type { AgentDefinition, Model, ModelRequest, ModelResponse } from "./agent.ts";
import { defineAgent } from "./agent.ts";

/**
 * Text-only adapters over `fetch`. They return what the provider reported and nothing else: usage
 * that is missing stays missing, and reasoning blocks are never read.
 */
export interface ModelOptions {
  /** Model name, sent as given. NEURON keeps no list of models or prices. */
  model: string;
  /** Without a trailing slash. When you set this, no key is read from the environment. */
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
}
type Json = Record<string, any>;

async function post(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, secret?: string): Promise<Json> {
  // Redirects are refused so a key never follows one to another host.
  const response = await fetch(url, {
    method: "POST", signal, redirect: "error", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
  const text = await response.text();
  const safe = (secret ? text.replaceAll(secret, "[REDACTED]") : text).slice(0, 300);
  const where = new URL(url).origin;
  if (!response.ok) throw new Error(`${where} answered ${response.status}: ${safe}`);
  try { return JSON.parse(text) as Json; }
  catch { throw new Error(`${where} did not answer with JSON: ${safe}`); }
}

/** Both counts or nothing. Half a number would understate cost. */
const usageOf = (input: unknown, output: unknown): Pick<ModelResponse, "usage"> =>
  typeof input === "number" && typeof output === "number" ? { usage: { inputTokens: input, outputTokens: output } } : {};
const stopped = (reason: unknown): Pick<ModelResponse, "stopReason"> => (typeof reason === "string" ? { stopReason: reason } : {});
const textOf = (value: unknown, from: string): string => {
  if (typeof value !== "string") throw new Error(`${from} answered without text.`);
  return value;
};
/** Providers tie the "tool" role to their own call ids, which text-only requests do not have. */
const asText = (messages: ModelRequest["messages"]) =>
  messages.map((m) => (m.role === "tool" ? { role: "user" as const, content: `Tool result:\n${m.content}` } : m));

function keyFrom(o: ModelOptions, variable: string): string | undefined {
  const key = o.apiKey ?? (o.baseUrl ? undefined : process.env[variable]);
  if (!key && !o.baseUrl) throw new Error(`Set ${variable} or pass apiKey.`);
  return key;
}

/** OpenAI Chat Completions, and servers that implement the same endpoint. */
export const openai = (o: ModelOptions): Model => ({
  id: o.model,
  async call({ messages, maxOutputTokens, ...settings }, { signal }) {
    const key = keyFrom(o, "OPENAI_API_KEY");
    const r = await post(`${o.baseUrl ?? "https://api.openai.com"}/v1/chat/completions`, {
      ...settings, model: o.model, messages: asText(messages),
      ...(maxOutputTokens === undefined ? {} : { max_completion_tokens: maxOutputTokens }),
    }, { ...(key ? { authorization: `Bearer ${key}` } : {}), ...o.headers }, signal, key);
    const choice = r.choices?.[0];
    return {
      text: textOf(choice?.message?.content ?? choice?.message?.refusal, "The model"),
      ...usageOf(r.usage?.prompt_tokens, r.usage?.completion_tokens), ...stopped(choice?.finish_reason),
    };
  },
});

export const anthropic = (o: ModelOptions & { version?: string }): Model => ({
  id: o.model,
  async call({ messages, maxOutputTokens, ...settings }, { signal }) {
    const key = keyFrom(o, "ANTHROPIC_API_KEY");
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const r = await post(`${o.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
      ...settings, model: o.model, max_tokens: maxOutputTokens ?? 1024, ...(system ? { system } : {}),
      messages: asText(messages.filter((m) => m.role !== "system")),
    }, { "anthropic-version": o.version ?? "2026-10-21", ...(key ? { "x-api-key": key } : {}), ...o.headers }, signal, key);
    const blocks = Array.isArray(r.content) ? (r.content as Json[]) : [];
    const u = r.usage;
    return {
      text: blocks.filter((b) => b.type === "text").map((b) => String(b.text)).join(""),
      // Cached input is reported apart from input_tokens but is still input.
      ...usageOf(typeof u?.input_tokens === "number"
        ? u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : undefined, u?.output_tokens),
      ...stopped(r.stop_reason),
    };
  },
});

/** A local Ollama server. */
export const ollama = (o: Omit<ModelOptions, "apiKey">): Model => ({
  id: o.model,
  async call({ messages, maxOutputTokens, ...options }, { signal }) {
    const r = await post(`${o.baseUrl ?? "http://localhost:11434"}/api/chat`, {
      model: o.model, stream: false, messages: asText(messages),
      options: { ...options, ...(maxOutputTokens === undefined ? {} : { num_predict: maxOutputTokens }) },
    }, { ...o.headers }, signal);
    return { text: textOf(r.message?.content, "Ollama"), ...usageOf(r.prompt_eval_count, r.eval_count), ...stopped(r.done_reason) };
  },
});

/**
 * An agent that already runs behind an HTTP endpoint. The input is POSTed as JSON and the JSON answer is the output.
 * The call goes through the model channel, so it is recorded, replayed offline, and its cost is unknown unless `usage` reads it.
 * NEURON cannot see inside it: assertions about tools, approvals, evidence and steps are inconclusive.
 */
export function httpAgent(o: {
  id: string; version: string; url: string; headers?: Record<string, string>;
  usage?: (body: any) => { inputTokens: number; outputTokens: number } | undefined;
}): AgentDefinition {
  return defineAgent({
    id: o.id, version: o.version,
    capabilities: { toolEvents: false, approvals: false, evidence: false },
    model: {
      id: o.id,
      async call(request, { signal }) {
        const body = await post(o.url, JSON.parse(request.messages[0]!.content), { ...o.headers }, signal);
        const usage = o.usage?.(body);
        return { text: JSON.stringify(body), ...(usage ? { usage } : {}) };
      },
    },
    async run(input, ctx) {
      const { text } = await ctx.model({ messages: [{ role: "user", content: JSON.stringify(input) }] });
      return JSON.parse(text) as unknown;
    },
  });
}
