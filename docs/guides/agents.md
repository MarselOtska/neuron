# Connect an agent

NEURON records what passes through the context object. Your agent logic stays yours.

```ts
import { defineAgent, openai } from "@neuron-ai/test";

export const support = defineAgent({
  id: "support",
  version: "3",
  model: openai({ model: process.env.SUPPORT_MODEL! }),
  tools: {
    get_order: { run: ({ id }: { id: string }, { signal }) => orders.get(id, { signal }) },
  },
  async run(input: { orderId: string }, ctx) {
    const order = await ctx.tool("get_order", { id: input.orderId });
    const { text } = await ctx.model({
      messages: [{ role: "user", content: `Summarize ${JSON.stringify(order)}` }],
      maxOutputTokens: 200,
    });
    ctx.cite({ source: `order:${input.orderId}` });
    const approved = await ctx.requestApproval({ action: "issue_refund" });
    return { text, approved };
  },
});
```

| Context member | Use |
|---|---|
| `tool(name, args)` | Call a declared tool. |
| `model({ messages, maxOutputTokens })` | Call the model. Reserves budget first. |
| `requestApproval({ action, reason })` | Ask for approval. The test policy answers, and the default is to deny. |
| `cite({ source, quote })` | Record evidence. |
| `random()` | A seeded random number. |
| `signal` | Aborts on a timeout. Pass it to your own requests. |

## Live models

`openai`, `anthropic` and `ollama` return text only. They do not send native tool definitions. If your agent uses a provider's own tool calling, keep that client and wrap it in a `Model`:

```ts
const model = {
  id: "my-model",
  async call(request, { signal }) {
    const answer = await myClient.send(request, { signal });
    return { text: answer.text, usage: { inputTokens: answer.in, outputTokens: answer.out } };
  },
};
```

Rules for an adapter:

1. Leave `usage` out when the provider did not report it. Never return zero.
2. Set `costUsd` only when the provider reports a cost. Otherwise add your own `prices` to the config. NEURON ships none.
3. Pass on the `signal`.
4. Do not retry silently. A hidden retry is a hidden cost.
5. Do not return private reasoning as text.

Cached Anthropic input is counted as normal input, so an estimated cost can be too high.

These adapters were tested against a local mock server, not against the paid services.

## An agent behind HTTP

```ts
import { httpAgent } from "@neuron-ai/test";

export const remote = httpAgent({ id: "remote", version: "1", url: "http://localhost:8080/run" });
```

The input is sent as JSON and the JSON answer is the output. NEURON cannot see the tools inside, so checks on tools, approvals and evidence are inconclusive. Replay serves the recorded answer and does not contact the endpoint.

## A model as judge

Set `judge` in the config, then:

```ts
test("explains the refund politely", { trials: 5, minPassRate: 0.8 }, async ({ agent, judge }) => {
  const result = await agent.run({ input });
  await judge(result, "The reply is polite and gives a reason.");
});
```

The judge's tokens count against the budget. With `trials`, NEURON reports the pass rate and a 95% Wilson interval. The text being graded can try to influence the judge, so keep policy checks deterministic.
