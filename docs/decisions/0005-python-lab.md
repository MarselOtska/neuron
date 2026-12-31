# 5. Model experiments live in a separate Python package

Status: accepted, 31 December 2026

**Context.** Fine-tuning, quantization and drift checks were added to the brief. The libraries for them are in Python.

**Decision.** `neuron-lab` is a separate package in `sdk/python`. Data, statistics, review, drift and tracking use only the standard library. Training and inference need the `train` extra.

**Why.** Testing an agent should not install PyTorch. TRL and PEFT already do the training well, so the lab only wraps them.

**Cost.** Two toolchains. The lab and the agent tests do not share a database.
