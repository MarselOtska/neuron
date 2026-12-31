import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { anthropic, defineAgent, httpAgent, ollama, openai, runAgent, type Model } from "../src/index.ts";

// Stands in for the providers. These tests prove the wire format we send and read, not that a live provider accepts it.
let server: Server, base: string;
let reply: { status?: number; body: unknown; headers?: Record<string, string> };
let seen: { path: string; headers: IncomingHttpHeaders; body: any }[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d)).on("end", () => {
      seen.push({ path: req.url!, headers: req.headers, body: JSON.parse(text) });
      res.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers })
        .end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
afterEach(() => { seen = []; vi.unstubAllEnvs(); });

const signal = new AbortController().signal;
const messages = [{ role: "system" as const, content: "Be brief." }, { role: "user" as const, content: "Hi" }];
const ask = (m: Model, extra = {}) => m.call({ messages, maxOutputTokens: 9, temperature: 0, ...extra }, { signal });

describe("provider adapters", () => {
  it("speaks OpenAI chat completions", async () => {
    reply = { body: { choices: [{ message: { content: "Hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } } };
    expect(await ask(openai({ model: "m", baseUrl: base, apiKey: "k" })))
      .toEqual({ text: "Hello", usage: { inputTokens: 5, outputTokens: 2 }, stopReason: "stop" });
    expect(seen[0]).toMatchObject({ path: "/v1/chat/completions", headers: { authorization: "Bearer k" }, body: { model: "m", messages, max_completion_tokens: 9, temperature: 0 } });
  });
  it("speaks Anthropic messages, counts cached input, and ignores thinking", async () => {
    reply = { body: {
      content: [{ type: "thinking", thinking: "private" }, { type: "text", text: "Hello" }], stop_reason: "end_turn",
      usage: { input_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 10, output_tokens: 2 },
    } };
    expect(await ask(anthropic({ model: "m", baseUrl: base, apiKey: "k" })))
      .toEqual({ text: "Hello", usage: { inputTokens: 18, outputTokens: 2 }, stopReason: "end_turn" });
    expect(seen[0]!.headers["x-api-key"]).toBe("k");
    expect(seen[0]!.body).toEqual({ model: "m", max_tokens: 9, temperature: 0, system: "Be brief.", messages: [messages[1]] });
  });
  it("speaks Ollama chat and ignores thinking", async () => {
    reply = { body: { message: { content: "Hello", thinking: "private" }, done_reason: "stop", prompt_eval_count: 5, eval_count: 2 } };
    expect(await ask(ollama({ model: "m", baseUrl: base })))
      .toEqual({ text: "Hello", usage: { inputTokens: 5, outputTokens: 2 }, stopReason: "stop" });
    expect(seen[0]!.body).toEqual({ model: "m", stream: false, messages, options: { temperature: 0, num_predict: 9 } });
  });
  it("leaves usage out when the provider does not report all of it", async () => {
    reply = { body: { choices: [{ message: { content: "Hello" } }], usage: { prompt_tokens: 5 } } };
    expect(await ask(openai({ model: "m", baseUrl: base }))).toEqual({ text: "Hello" });
  });
  it("never sends an environment key to a custom host", async () => {
    vi.stubEnv("OPENAI_API_KEY", "from-env");
    reply = { body: { choices: [{ message: { content: "x" } }] } };
    await ask(openai({ model: "m", baseUrl: base }));
    expect(seen[0]!.headers.authorization).toBeUndefined();
  });
  it("asks for a key before calling the default host", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(ask(anthropic({ model: "m" }))).rejects.toThrow("Set ANTHROPIC_API_KEY or pass apiKey.");
  });
  it("keeps the key out of errors and refuses redirects", async () => {
    reply = { status: 401, body: "bad key sekret-1" };
    await expect(ask(openai({ model: "m", baseUrl: base, apiKey: "sekret-1" }))).rejects.toThrow(/answered 401: bad key \[REDACTED\]$/);
    reply = { status: 307, body: "", headers: { location: `${base}/elsewhere` } };
    await expect(ask(openai({ model: "m", baseUrl: base, apiKey: "sekret-1" }))).rejects.toThrow();
    expect(seen.some((s) => s.path === "/elsewhere")).toBe(false);
  });
  it("replays a recorded provider call without the network", async () => {
    reply = { body: { message: { content: "Hello" }, prompt_eval_count: 5, eval_count: 2 } };
    const agent = defineAgent({ id: "a", version: "1", model: ollama({ model: "m", baseUrl: base }), run: async (_, ctx) => (await ctx.model({ messages })).text });
    const live = await runAgent(agent, null);
    const again = await runAgent(agent, null, { fixture: live.fixture });
    expect([again.output, again.usage.tokens, seen.length]).toEqual(["Hello", 7, 1]);
  });
});

describe("httpAgent", () => {
  it("returns the JSON answer, replays offline, and admits what it cannot know", async () => {
    reply = { body: { discrepancy: 900 } };
    const agent = httpAgent({ id: "remote", version: "1", url: `${base}/run` });
    const live = await runAgent(agent, { order: 1 });
    expect(live.output).toEqual({ discrepancy: 900 });
    expect(live.usage).toMatchObject({ costUsd: null, tokens: null, costSource: "unavailable" });
    expect(live.capabilities).toEqual({ toolEvents: false, approvals: false, evidence: false });
    expect((await runAgent(agent, { order: 1 }, { fixture: live.fixture })).output).toEqual({ discrepancy: 900 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ path: "/run", body: { order: 1 } });
  });
});
