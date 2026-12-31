"""Training and inference. Needs the `train` extra; the imports are local so the rest of the package works without it."""
import json
import os
import resource
import statistics
import sys
import tempfile
import time
from pathlib import Path

from .data import messages


def _device(name=None):
    import torch
    return name or ("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")


def load(model, revision=None, adapter=None, quantize=None, device=None):
    """Loads a base model, optionally merges a LoRA adapter, then optionally converts linear layers to int8 (CPU)."""
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if quantize not in (None, "int8"):
        raise ValueError(f"Unknown quantization {quantize!r}; use int8.")
    device = _device(device)
    if quantize and device != "cpu":
        raise ValueError("int8 is measured on CPU here; pass --device cpu for both sides of the comparison.")
    tokenizer = AutoTokenizer.from_pretrained(model, revision=revision)
    tokenizer.padding_side = "left"  # Batched generation continues from the last position.
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    net = AutoModelForCausalLM.from_pretrained(model, revision=revision, dtype=torch.float32)
    if adapter:
        from peft import PeftModel
        net = PeftModel.from_pretrained(net, adapter).merge_and_unload()
    net = net.to(device).eval()
    if quantize:
        from torchao.quantization import Int8DynamicActivationInt8WeightConfig, quantize_
        # The output head often shares its weight with the embedding. Converting it would store that matrix twice.
        quantize_(net, Int8DynamicActivationInt8WeightConfig(),
                  lambda m, name: isinstance(m, torch.nn.Linear) and not name.endswith("lm_head"))
    return net, tokenizer


def _encode(tokenizer, rows):
    texts = [tokenizer.apply_chat_template(messages(r), tokenize=False, add_generation_prompt=True) for r in rows]
    return tokenizer(texts, return_tensors="pt", padding=True, add_special_tokens=False)


def generate(net, tokenizer, rows, batch_size=16, max_new_tokens=96):
    """Greedy decoding, so a repeat on the same machine and versions should agree. Other hardware may differ."""
    import torch
    outputs = []
    for i in range(0, len(rows), batch_size):
        batch = _encode(tokenizer, rows[i:i + batch_size]).to(net.device)
        with torch.inference_mode():
            out = net.generate(**batch, max_new_tokens=max_new_tokens, do_sample=False, pad_token_id=tokenizer.pad_token_id)
        outputs += tokenizer.batch_decode(out[:, batch["input_ids"].shape[1]:], skip_special_tokens=True)
    return outputs


def train(model, rows, val, out, revision=None, epochs=3, lr=2e-4, rank=16, batch_size=8, seed=1, device=None, log=None):
    """LoRA fine-tuning with TRL. Writes only the adapter."""
    from datasets import Dataset
    from peft import LoraConfig
    from trl import SFTConfig, SFTTrainer

    def dataset(items):
        return Dataset.from_list([{"prompt": messages(r), "completion": [
            {"role": "assistant", "content": json.dumps(r["target"])}]} for r in items])

    net, tokenizer = load(model, revision, device=device)
    tokenizer.padding_side = "right"
    trainer = SFTTrainer(
        model=net.train(), processing_class=tokenizer, train_dataset=dataset(rows), eval_dataset=dataset(val),
        args=SFTConfig(
            output_dir=str(out), num_train_epochs=epochs, learning_rate=lr, per_device_train_batch_size=batch_size,
            seed=seed, max_length=512, logging_steps=10, eval_strategy="epoch", save_strategy="no", report_to="none",
            use_cpu=net.device.type == "cpu", bf16=False, dataloader_pin_memory=False, disable_tqdm=True),
        peft_config=LoraConfig(r=rank, lora_alpha=2 * rank, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                               target_modules=["q_proj", "k_proj", "v_proj", "o_proj"]))
    trainable = sum(p.numel() for p in trainer.model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in trainer.model.parameters())
    started = time.perf_counter()
    trainer.train()
    seconds = time.perf_counter() - started
    trainer.save_model(str(out))
    if log:
        for entry in trainer.state.log_history:
            log({k: v for k, v in entry.items() if k in ("loss", "eval_loss")}, entry["step"])
    return {"train_seconds": seconds, "trainable_parameters": trainable, "total_parameters": total}


class _Clock:
    """A generate() streamer that only records when each token arrives. The first call carries the prompt."""
    def __init__(self):
        self.times = []

    def put(self, _):
        self.times.append(time.perf_counter())

    def end(self):
        pass


def _percentile(values, q):
    return sorted(values)[min(len(values) - 1, int(q * len(values)))]


def benchmark(net, tokenizer, rows, new_tokens=32, warmup=2):
    """One request at a time, with a fixed number of new tokens so that every variant does the same work."""
    import torch
    first, rate, total = [], [], []
    for n, row in enumerate(rows[:warmup] + rows):
        batch, clock = _encode(tokenizer, [row]).to(net.device), _Clock()
        start = time.perf_counter()
        with torch.inference_mode():
            net.generate(**batch, max_new_tokens=new_tokens, min_new_tokens=new_tokens, do_sample=False,
                         pad_token_id=tokenizer.pad_token_id, streamer=clock)
        if n < min(warmup, len(rows)):
            continue
        tokens = clock.times[1:]
        first.append((tokens[0] - start) * 1000)
        total.append((tokens[-1] - start) * 1000)
        rate.append((len(tokens) - 1) / (tokens[-1] - tokens[0]))
    with tempfile.TemporaryDirectory() as d:
        torch.save(net.state_dict(), Path(d) / "w.pt")
        size = os.path.getsize(Path(d) / "w.pt")
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)
    return {
        "requests": len(total), "new_tokens": new_tokens, "threads": torch.get_num_threads(), "device": str(net.device),
        "ttft_ms_p50": statistics.median(first), "ttft_ms_p95": _percentile(first, 0.95),
        "latency_ms_p50": statistics.median(total), "latency_ms_p95": _percentile(total, 0.95),
        "decode_tokens_per_s_p50": statistics.median(rate),
        "weights_bytes": size, "process_peak_rss_bytes": peak,  # Includes loading, so it overstates serving memory.
        "load_average_1m": os.getloadavg()[0],
    }
