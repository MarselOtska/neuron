# License inventory

Checked on 31 December 2026 with `pnpm -r licenses list --prod` and Python package metadata.

## Shipped to users of the npm packages

| Package | Version | License |
|---|---|---|
| `@modelcontextprotocol/server`, `@modelcontextprotocol/core` | 2.6.0 | Apache-2.0 |
| `@opentelemetry/api` (transitive) | 1.9.1 | Apache-2.0 |
| `commander` | 15.1.0 | MIT |
| `zod` | 4.6.7 | MIT |

## Shipped with the website

Geist and Geist Mono, from `@fontsource-variable/geist` and `geist-mono` 6.0.2, under SIL OFL 1.1. The license text is in `site/assets/OFL.txt`.

Anybody, from `@fontsource-variable/anybody` 6.0.2, under SIL OFL 1.1. Copyright 2020 The Anybody Project Authors (https://github.com/Etcetera-Type-Co/Anybody). The license text is in `site/assets/OFL-anybody.txt`.

## Development only

TypeScript (Apache-2.0), Vitest and its dependencies (MIT, ISC, BSD-3-Clause, and `lightningcss` under MPL-2.0). None of it is redistributed.

## Optional Python extras, installed by the user

| Package | Version tested | License in its metadata |
|---|---|---|
| torch | 2.16.0 | Apache-2.0 with BSD, MIT and other parts |
| transformers, trl, datasets, accelerate, peft | 5.27.1, 1.21.0, 5.2.0, 1.16.0, 0.22.0 | Apache-2.0 |
| torchao | 0.18.0 | **Not stated in its metadata. Check before redistributing.** |
| pytest | 9.2.0 | MIT |

The example downloads `HuggingFaceTB/SmolLM2-135M-Instruct` at run time. The model is not included here; check its model card for terms.

All example data and the 100 scenarios are synthetic and were written for this repository.
