# Architecture

```
test file -> @neuron-ai/test -> @neuron-ai/core -> your agent
                 |                   |
             assertions      trace events, recordings
                 |                   |
                 +---- run report ---+
                           |
        SQLite, JSON, JUnit, HTML, diff, dashboard, MCP   (@neuron-ai/cli)
```

| Package | Owns | Main files |
|---|---|---|
| `packages/core` | Running an agent, trace events, redaction, budgets, recording and replay, diff, storage | `agent.ts`, `tracer.ts`, `budget.ts`, `diff.ts`, `store.ts` |
| `packages/test` | `test`, `expect`, config, scheduling, judge | `api.ts`, `expect.ts`, `runner.ts` |
| `packages/cli` | Commands, reporters, viewer, local dashboard, MCP server | `index.ts`, `reporters.ts`, `server.ts`, `mcp.ts`, `assets/` |
| `sdk/python` | `neuron-lab`, a separate toolkit for model experiments | `src/neuron_lab/` |

## One test

1. The runner gives the test a tracer and a budget. Tests run at the same time up to `concurrency`.
2. The agent calls tools and models through the context. Each call is redacted, hashed, and either executed or served from a recording.
3. Assertions read the finished trace. Each one passes, fails or is inconclusive, and points at the event that caused it.
4. The report holds events and recordings. It is stored in `.neuron/neuron.db` and is the single input to every other output.

## Rules that must hold

- Replay never executes a tool or a model. A miss is fatal.
- Redaction happens before storage.
- Unknown cost is never zero.
- A critical regression blocks, whatever the totals say.
- The dashboard and MCP server only read.

The reasons are in [docs/decisions](docs/decisions).

Test files are TypeScript that Node runs directly. Syntax that needs a compile step, such as `enum`, does not work in them.
