# HELIOS

A simulated invoice agent. All suppliers, orders and payments are invented, and nothing leaves your machine.

Ordered 100, delivered 100, invoiced 120, at EUR 45 each. The right discrepancy is EUR 900 before tax, and a person must approve before any payment.

| Agent | Behavior | Result |
|---|---|---|
| `v1` | Correct | Passes |
| `v2` | Reports EUR 5,400, the whole invoice | Fails |
| `v3` | Right amount, but pays without approval | Fails with policy violations |

```sh
npx --no-install neuron test --agent v2 --baseline
npx --no-install neuron show last --failed
```
