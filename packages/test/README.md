# @neuron-ai/test

Write behavior tests for AI agents.

```ts
import { expect, test } from "@neuron-ai/test";

test("asks before refunding", { critical: true }, async ({ agent }) => {
  const result = await agent.run({ input: { orderId: "A-100" } });
  expect(result).toRequireApproval({ action: "issue_refund", before: ["issue_refund"] });
});
```

Run it with `neuron test` from `@neuron-ai/cli`.
