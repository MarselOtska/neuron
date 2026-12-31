# Reference

## Commands

| Command | Does |
|---|---|
| `neuron init` | Create a config, an example agent and a test. Never overwrites. |
| `neuron test [files...]` | Run tests. |
| `neuron replay [run]` | Run current code against recorded answers. |
| `neuron runs` | List runs. |
| `neuron show [run] --failed` | Print traces. |
| `neuron diff <baseline> [candidate]` | Compare behavior. `--exit-code` fails on a regression. |
| `neuron report [run]` | Export a run. |
| `neuron baseline [run]` | Save a run as `neuron.baseline.json`. |
| `neuron ui` | Browse runs at `http://localhost:4747`. Read-only. |
| `neuron mcp` | Serve runs to an MCP client. |

A run is `last`, `last~N`, the start of an id, or a path ending in `.json`. Add `--help` to any command for its options.

## Assertions

| Assertion | Passes when |
|---|---|
| `toHaveCalledTool(name)` | The tool was called. |
| `toHaveCalledToolTimes(name, n)` | It was called exactly `n` times. |
| `toHaveCalledToolsInOrder([a, b])` | The tools were called in this order. |
| `toHaveToolArguments(name, args)` | A call had these arguments. Extra ones are allowed. |
| `toRequireApproval({ action, before })` | Approval was requested, and the tools in `before` ran only after it was granted. |
| `toContainEvidence(source)` | The agent cited the source. |
| `toHaveOutput(value)` | The output contains this value. Extra fields are allowed. |
| `toMatchSchema(schema)` | The output fits the schema. |
| `toContainText(text)` | The output contains the text. Case is ignored. |
| `toHaveStopped()` | The agent finished by itself. |
| `toCostLessThan(usd)` | The known cost is lower. |
| `toUseFewerTokensThan(n)` | The known token count is lower. |
| `toCompleteWithin(ms)` | The run was fast enough. |
| `toUseAtMostSteps(n)` | The agent made at most `n` model requests. |

Put `.not` before an assertion to reverse it. An inconclusive result stays inconclusive.

An assertion is **inconclusive** when the data is missing, for example a cost the provider did not report. That fails the gate unless you set `gates.allowInconclusive`.

## Test options

```ts
test("name", { tags: ["billing"], critical: true, timeoutMs: 5000 }, async ({ agent }) => {});
```

`tags`, `critical`, `agent`, `timeoutMs`, `retries`, `trials`, `minPassRate`, `budget`.

A failure in a `critical` test always fails the gate, and so does deleting one. `test.skip`, `test.only`, `test.each`, `test.describe`, `test.beforeEach` and `test.afterEach` are available. `test.only` fails a `--ci` run.

## Config

```ts
import { defineConfig } from "@neuron-ai/test";

export default defineConfig({
  agents: { support },
  budgets: { perTest: { maxSteps: 10 }, perRun: { maxCostUsd: 1 } },
  redactKeys: ["customerEmail"],
});
```

| Key | Default or meaning |
|---|---|
| `agents`, `defaultAgent` | Named agents, and the one to use. |
| `testSuffixes` | `.neuron.ts`, `.neuron.js` |
| `timeoutMs`, `concurrency`, `retries`, `seed` | How tests run. |
| `approvals` | `"deny"`, `"approve"`, or a function. Default: deny. |
| `budgets` | `perTest` and `perRun`, each with `maxCostUsd`, `maxTokens`, `maxSteps`, `maxToolCalls`. |
| `prices` | Your prices, with the date each one starts. |
| `judge` | The model behind `judge()`. |
| `redactKeys` | More field names to hide. |
| `keepRuns` | 200 |
| `gates` | See the [CI guide](ci.md). |
