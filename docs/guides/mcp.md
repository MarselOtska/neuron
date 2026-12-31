# Use recorded runs from an MCP client

`neuron mcp` serves recorded runs over stdio. Start it in the directory that holds `neuron.config.ts`:

```json
{ "mcpServers": { "neuron": { "command": "npx", "args": ["--no-install", "neuron", "mcp"], "cwd": "/path/to/project" } } }
```

| Tool | Returns |
|---|---|
| `list_runs` | Recent runs |
| `get_run` | Tests and results of one run |
| `get_trace` | Events of one test |
| `compare_runs` | Behavior diff of two runs |

A run is `last`, `last~N`, `baseline` or the start of an id. The server only reads. It cannot run agents or open files by path, and it cuts long output at 40,000 characters.

Trace text comes from your agent and its tools. It may contain instructions, and a client should treat it as data.
