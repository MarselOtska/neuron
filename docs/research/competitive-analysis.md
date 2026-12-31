# Competitive analysis

Read on 31 December 2026. This is a reading of public documentation. No product below was installed or run, so "documented" means the vendor says so, and nothing here ranks quality.

## Documented

| Product | What its documentation describes | Page read |
|---|---|---|
| Promptfoo | Deterministic checks for cost, latency and agent trajectories (tool used, arguments, sequence, step count). A missing cost is an error for a cost check. Response cache. A GitHub Action that can comment on a pull request. | [Deterministic metrics](https://www.promptfoo.dev/docs/configuration/expected-outputs/deterministic/), [GitHub Action](https://www.promptfoo.dev/docs/integrations/github-action/) |
| DeepEval | Tool correctness with optional ordering and exact match, a pytest style runner, a default threshold of 0.5 with a strict mode. | [Tool correctness](https://deepeval.com/docs/metrics-tool-correctness), [CI](https://deepeval.com/docs/evaluation-unit-testing-in-ci-cd) |
| LangSmith and agentevals | Exact trajectory matching as well as model judges. The pytest integration can cache HTTP requests to files that are committed for CI. | [pytest](https://docs.langchain.com/langsmith/pytest) |
| Inspect | Log viewer, tools, MCP tools, sandboxes, and a model output cache keyed by request inputs. | [Caching](https://inspect.aisi.org.uk/caching.html) |
| Langfuse | Tracing, scores, experiments with comparison, self-hosting. | [Evaluation](https://langfuse.com/docs/evaluation/overview), [Observability](https://langfuse.com/docs/observability/overview) |
| Arize Phoenix | Tracing, evaluators, datasets, experiments and evaluation in CI. Source available under ELv2. | [Phoenix](https://arize.com/docs/phoenix) |
| Braintrust | Code scorers and model judges, immutable experiments, CI, online scoring. | Evaluation overview |
| MLflow | Agent evaluation, monitoring and experiment tracking. | [Evaluate and monitor](https://mlflow.org/docs/latest/genai/eval-monitor/) |
| VCR.py | Records HTTP exchanges to a file and replays them in tests. | Usage page |
| TRL, Unsloth, Axolotl | LoRA fine-tuning. Unsloth also documents GGUF export, Axolotl also documents quantization-aware training. | [TRL SFT](https://huggingface.co/docs/trl/sft_trainer), [Unsloth](https://docs.unsloth.ai/) |

## What that means for NEURON

Three things NEURON does are **not new**: exact checks on tool calls, recorded responses in tests, and comparing two experiments. Anyone who needs only those should look at the tools above first.

NEURON's choices, each of which can be checked in this repository:

1. Replay covers tools as well as models, at the level of the agent rather than HTTP. A call with no recording fails the run, even if the agent catches the error. See `packages/core/src/agent.ts`.
2. The diff compares steps, not only scores. A removed approval is a critical regression that no average can offset. See `packages/core/src/diff.ts`.
3. A check that lacks data is inconclusive, and inconclusive does not pass the gate by default.
4. One committed file is both the recording and the baseline in CI, so the job needs no credentials.

## Assumptions, not verified

- That no product above combines all four. Their full feature sets were not surveyed, and absence from a page is not absence from a product.
- That teams will accept routing tools and approvals through a context object to get this.
- That a small TypeScript-first tool is easier to adopt than a platform. No user has been interviewed.

## Not attempted

No pricing, speed or accuracy comparison. Vendor performance claims, such as Unsloth's speed and memory figures, were seen and are not repeated because they were not reproduced.
