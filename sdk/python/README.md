# neuron-lab

Model experiments for NEURON: datasets, LoRA training, evaluation, paired comparison, inference benchmarks, int8, drift, blinded review and run tracking.

```sh
pip install -e ".[train]"   # leave out [train] if you do not need to run models
neuron-lab --help
```

It needs Python 3.11 or newer. Everything except training and running models uses only the standard library. It is a set of commands, not a Python version of the NEURON test API.

The full guide is `docs/guides/model-lab.md` in the repository.
