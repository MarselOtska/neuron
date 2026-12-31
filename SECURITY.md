# Security

**Reporting.** Do not open a public issue for a vulnerability. Maintainers must turn on GitHub private vulnerability reporting, or add a private contact here, before the project is made public.

Please include the version, the steps, and what an attacker gains. Do not include real secrets or customer data.

**Supported versions.** Only the latest release.

**What counts.** These are treated as vulnerabilities:

- a replay that executes a real tool or model
- a known secret pattern stored without redaction
- script that runs from trace content in the viewer
- a web page that can read `neuron ui`
- a critical regression that passes the gate

NEURON is not a sandbox. Agents and tests run with your permissions. The [threat model](docs/security/threat-model.md) lists the controls and what they do not cover.
