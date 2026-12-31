# Threat model

## What is worth protecting

Provider API keys, business data inside agent inputs and tool results, the systems behind real tools, and the honesty of a passing gate.

## Threats and what is done

| Threat | Control | What remains |
|---|---|---|
| A replay sends a payment or an email | In replay, tools and models are served only from the recording. A miss fails the run even if the agent swallows the error. | Code that skips `ctx.tool` and calls a service directly is invisible to NEURON and **will run**. |
| A pull request steals CI secrets | The action needs no credentials. The workflow uses `pull_request`, read-only permissions, and does not keep the checkout token. | Test files are code and run on the CI machine. Do not add secrets to that job. |
| Secrets end up in a trace or fixture | Known key names and token shapes are redacted before anything is stored. `redactKeys` adds project fields. | Pattern matching misses free text such as names or addresses. **Read a fixture before committing it.** |
| Trace text runs as script in the report | The viewer writes text nodes only and carries a content security policy with a hash. | None known. |
| A website reads the local dashboard | `neuron ui` listens on loopback only, accepts GET only, and checks the Host header. | Other users of the same machine can reach the port. There is no login. |
| An MCP client reaches too far | The server is read-only, takes no file paths, runs no agent, and caps output at 40,000 characters. | Trace text can contain prompt injection. A client should treat it as data. |
| An attacker's text sways the model judge | The output is passed as data, and only a strict JSON verdict counts. Judge results are marked as opinion. | A judge can still be fooled. Never use one as the only check on a policy. |
| A provider redirect leaks a key | Redirects are refused, keys are removed from error text, and a key in the environment is not sent to a custom `baseUrl`. | A key passed explicitly goes to the URL you configured. |
| A runaway agent spends money | Budgets reserve before each model call. An unknown cost stops a run that has a cost limit. | A reservation is an estimate, so one call can pass the limit. |
| An average hides a serious failure | Policy failures and removed approvals are critical and block on their own. Deleting a critical test is reported. | Someone can commit a new baseline. Review changes to `neuron.baseline.json` like code. |

## Out of scope

NEURON is not a sandbox. Agent code, test files and configuration run with your permissions. Run untrusted agents in a container or virtual machine.

NEURON records the text a provider returns. It does not ask for or store private model reasoning.
