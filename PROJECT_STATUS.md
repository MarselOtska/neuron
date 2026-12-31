# Project status

Updated 2026-12-31. Version 0.1.0, not published to npm or deployed. `.github/workflows/pages.yml` puts `site/` on GitHub Pages once the repository is on GitHub; it has not run yet.

You can write a test, see it fail, inspect the trace, replay it offline and verify the fix. The model lab runs from dataset to LoRA adapter to comparison.

## Verified

| Check | Result |
| --- | --- |
| `pnpm typecheck` | passes |
| `pnpm test` | 58 passed |
| `pytest sdk/python` | 13 passed |
| Packed tarballs in an empty folder: install, `init`, `test`, `replay last`, `mcp` handshake | works, no API key |
| HELIOS v1 against its baseline | 6 passed, unchanged, exit 0 |
| HELIOS v2 (wrong calculation) | 1 failed, regressed, exit 1 |
| HELIOS v3 (missing approval) | 2 failed, 2 policy violations, 4 critical regressions, exit 1 |
| v3 code replayed on the v1 baseline | unrecorded `execute_payment` refused, never called |
| 100 scenarios, careful agent | 100 passed |
| 100 scenarios, careless agent | 67 failed, 36 policy violations, as intended |
| Page and viewer | axe finds 0 violations; no sideways scroll at 1440, 820 and 390 px |
| LoRA example, end to end | 0% to 73% exact match, but 43% on one new layout ([details](docs/guides/model-lab.md#measured-example)) |
| [Benchmarks](docs/benchmarks.md) | both speed targets met on a moderately loaded M4 |

## Built

- **Test and replay:** tool, order, approval, output, cost and latency assertions; repeats; model judges marked as opinion; recording with redaction; offline replay.
- **Compare and gate:** behavior diff, committed baseline, exit codes, JSON, JUnit, HTML and Markdown reports, GitHub Action.
- **Look:** trace viewer in one HTML file, `neuron ui`, read-only MCP server, static website in `site/` with one live WebGL2 object and no library. See [DESIGN.md](DESIGN.md).
- **Connect:** mock, HTTP, OpenAI, Anthropic and compatible adapters.
- **Model lab (Python):** data generation and curation, LoRA training, evaluation, comparison, CPU benchmarks, int8, drift, blinded human review, experiment log.

## Known limitations

- The GitHub Action and workflow ran locally only, never on GitHub.
- Live provider adapters were tested against a mock server, never a paid API.
- Only Node 24.13.0 on Apple silicon was tested. Node 22.18, Linux, Windows and CUDA were not.
- int8 decoding was about ten times slower than fp32 in the example.
- Human review was tested with sample files, not with real reviewers.
- Redaction matches field names and known patterns, so it can miss secrets in free text.

## Not built

| Item | Why |
| --- | --- |
| Next.js dashboard | `neuron ui` covers it without a server to host |
| n8n integration | needs a running n8n to test; `httpAgent` can call a webhook today |
| Go services, Terraform, hosted version | nothing to host in a local-first tool |
| Pull request comments | would give write access to a job that runs contributors' code; the job summary is used instead |
| Python test API | the Python package covers models only |

## Before going public

1. Set a private contact in `SECURITY.md` and `CODE_OF_CONDUCT.md`.
2. Choose package names. `neuron` is taken on npm. `@neuron-ai/*` and `neuron-ai` returned no package, but scope ownership was not checked, nor was `neuron-lab` on PyPI.
3. Run the Action on GitHub and the adapters against real providers.

Decisions are in [`docs/decisions`](docs/decisions).
