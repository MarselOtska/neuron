# Use NEURON in CI

1. Run the tests live on a version you trust: `neuron test`.
2. Save it: `neuron baseline`. This writes `neuron.baseline.json`.
3. Read that file. It holds recorded inputs and answers, and redaction is not a guarantee.
4. Commit it, and add the action from `integrations/github-actions`.

The action runs your current code against the recording and compares the two. It fails when a test fails, a check is inconclusive, `test.only` was left in, a policy is violated, or behavior regressed.

| Input | Default |
|---|---|
| `working-directory` | `.` |
| `baseline` | `neuron.baseline.json` |
| `agent` | the default agent |
| `output` | `neuron-report` |

Without the action:

```sh
neuron test --ci --replay=neuron.baseline.json --baseline=neuron.baseline.json \
  --junit=report/junit.xml --html=report/report.html
```

| Exit code | Meaning |
|---|---|
| 0 | Passed |
| 1 | A test or a gate failed |
| 2 | Wrong usage or configuration |
| 130 | Interrupted |

Tune the gates in the config:

```ts
gates: { maxCostIncreasePct: 10, maxLatencyIncreasePct: 25, minLatencyDeltaMs: 50, ignoreKeys: ["requestId"] }
```

Those are the defaults, apart from `ignoreKeys`. Live latency is noisy on a busy machine, so raise its limit if you compare live runs.

**When a replay says a recording is missing**, your code sent a new request. If the change is intended, record a new baseline from a live run and review its diff.

**Pull requests from forks.** Use `pull_request`, not `pull_request_target`, and give this job no secrets. Test files are code. The action does not comment on pull requests, because that needs write access.
