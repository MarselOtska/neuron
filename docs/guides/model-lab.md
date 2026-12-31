# Model lab

`neuron-lab` answers one question: is this version of a model better than the last one? It is a separate Python tool.

```sh
uv venv sdk/python/.venv && source sdk/python/.venv/bin/activate
uv pip install -e "sdk/python[train]"
examples/invoice-lora/run.sh
```

The example downloads a model of about 270 MB once. Training took about 7 minutes on an Apple M4; evaluation and the CPU runs add to that.

## Steps

| Step | Command | What it guards against |
|---|---|---|
| Make data | `generate` | Real customer data in the repository. |
| Curate | `curate` | Duplicates, personal data, and test layouts that also appear in training. |
| Train a LoRA adapter | `train` | Runs that cannot be repeated. Pin `--revision`. |
| Evaluate | `eval` | Judging by a few examples. |
| Compare | `compare` | Calling noise an improvement. |
| Measure speed and size | `bench` | Comparing different output lengths. It always writes 32 tokens. |
| Try int8 | `eval --quantize int8` | Losing accuracy without noticing. |
| Watch drift | `drift` | Traffic that no longer looks like the test data. |
| Ask people | `review-create`, `review-rate`, `review-summary` | Bias. Raters do not see which model wrote an answer. |
| Look back | `runs` | Forgetting what was tried. |

## How to read a result

**`compare`** uses the same rows for both models. It reports a change only when McNemar's test and a paired bootstrap agree. If one group of rows gets worse, the comparison fails even when the average improves. It exits 1 on a regression.

**`drift`** compares input length, output length, valid JSON and group. The limit of 0.25 PSI is a rule of thumb, so tune it on your own traffic. Fewer than 50 rows gives no verdict. It exits 1 on drift and 2 on too little data.

**`review-summary`** takes a majority vote for each task and reports Cohen's kappa for agreement between raters.

## Measured example

SmolLM2-135M-Instruct, asked to turn an invoice into JSON. 1,418 training rows from seven layouts, 2 epochs, LoRA rank 16. The 393 test rows come from two layouts the model never saw in training. Raw output is in `examples/invoice-lora/results/`.

| Test rows | Base, exact match | LoRA, exact match |
| --- | --- | --- |
| All (393) | 0.0% | 73.0% (95% CI 68.4 to 77.2) |
| layout-6 (208) | 0.0% | 99.5% |
| layout-8 (185) | 0.0% | 43.2% |

**Do not quote the 73%.** One new layout is nearly solved and the other fails more often than not. In layout-8 the wrong fields are always `sku` or `unit_price`: in the failures we read, the model copied the invoice number into `sku`, or took the handling fee as the price. The next experiment is more training layouts with extra numbers and unlabelled codes, not more epochs: validation loss was 0.0095 after epoch 1 and 0.0097 after epoch 2.

The base model is a weak baseline. Its prompt does not describe the JSON fields, so 0% says little about what better prompting could do.

**int8 on CPU**

| | fp32 | int8 |
| --- | --- | --- |
| Exact match, 96 rows | 69.8% | 69.8% |
| Weights | 538 MB | 221 MB |
| Decode, median | 54.4 tokens/s | 5.4 tokens/s |
| Request latency, median | 0.62 s | 5.9 s |

int8 made the weights 59% smaller and decoding about ten times slower on this machine, so it is the wrong choice here for speed. Accuracy is `inconclusive`: the difference could be anywhere from 4.2 points worse to 4.2 points better. Speed comes from 30 requests on 4 threads while other work was running (load average 20 for fp32, 11 for int8). Trust the direction, not the exact values.

## Limits

- The generator writes invoices from ten layouts. Good results on them say nothing about your documents.
- int8 runs on CPU through torchao. Other methods are not included.
- Personal data is found by patterns, so some will be missed.
- Tested on Apple silicon only. CUDA has not been tried.
