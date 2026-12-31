#!/usr/bin/env bash
# Generate data, train a LoRA adapter, and compare base, adapter and int8. Downloads the base model (about 270 MB) once.
set -euo pipefail
cd "$(dirname "$0")"
MODEL=(--model HuggingFaceTB/SmolLM2-135M-Instruct --revision 12fd25f77366fa6b3b4b768ec3050bf629380bac)
neuron-lab generate -n 2000 --seed 1 --out data/raw.jsonl
neuron-lab curate data/raw.jsonl --seed 1 --out data/set
TEST=(--data data/set/test.jsonl)
# Within each comparison both sides run on the same device, so the only difference is the model.
neuron-lab eval "${MODEL[@]}" "${TEST[@]}" --out results/base.jsonl
neuron-lab train "${MODEL[@]}" --data data/set --out adapter --epochs 2
neuron-lab eval "${MODEL[@]}" --adapter adapter "${TEST[@]}" --out results/lora.jsonl
# compare exits 1 on a regression, which is a result here and not an error.
neuron-lab compare results/base.jsonl results/lora.jsonl > results/base-vs-lora.json || true
# int8 runs on CPU only, which is slow, so this pair uses the first 96 test rows.
CPU=(--device cpu --adapter adapter)
neuron-lab eval "${MODEL[@]}" "${CPU[@]}" "${TEST[@]}" --limit 96 --out results/lora-cpu.jsonl
neuron-lab eval "${MODEL[@]}" "${CPU[@]}" --quantize int8 "${TEST[@]}" --limit 96 --out results/lora-cpu-int8.jsonl
neuron-lab compare results/lora-cpu.jsonl results/lora-cpu-int8.jsonl > results/fp32-vs-int8.json || true
neuron-lab bench "${MODEL[@]}" "${CPU[@]}" "${TEST[@]}" --limit 30 --out results/bench-fp32.json
neuron-lab bench "${MODEL[@]}" "${CPU[@]}" --quantize int8 "${TEST[@]}" --limit 30 --out results/bench-int8.json
