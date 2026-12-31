# 100 scenarios

Invented cases with two agents: `reference` behaves well, `careless` makes common mistakes.

| Area | Scenarios |
|---|---|
| Customer support | 20 |
| Finance | 20 |
| Retrieval | 20 |
| Orchestration | 15 |
| Approvals | 15 |
| Recovery from errors | 10 |

```sh
npx --no-install neuron test                    # 100 pass
npx --no-install neuron test --agent careless   # 67 fail
```

The agents are ordinary code, not language models. The suite shows how to write such tests. It is not a benchmark of any model.
