import json
import random

import pytest

from neuron_lab import data, evaluate, review, stats
from neuron_lab.cli import main
from neuron_lab.drift import drift
from neuron_lab.io import read_jsonl, write_jsonl
from neuron_lab.track import Tracker


def results(flags, group="g"):
    return [{"id": str(i), "group": group, "input": f"in {i}", "output": "{}", "valid_json": True,
             "field_accuracy": float(f), "correct": bool(f)} for i, f in enumerate(flags)]


def test_statistics_match_known_values():
    low, high = stats.wilson(8, 10)
    assert (round(low, 4), round(high, 4)) == (0.4902, 0.9433)
    assert stats.wilson(0, 0) == (0.0, 1.0)
    # 1 lost and 9 won: 2 * (C(10,0) + C(10,1)) / 1024
    assert stats.mcnemar([1] + [0] * 9, [0] + [1] * 9) == pytest.approx(22 / 1024)
    assert stats.mcnemar([1, 0], [1, 0]) == 1.0
    # Observed 0.7, expected 0.5 (the usual 20/5/10/15 example)
    a = ["y"] * 25 + ["n"] * 25
    b = ["y"] * 20 + ["n"] * 5 + ["y"] * 10 + ["n"] * 15
    assert stats.cohen_kappa(a, b) == pytest.approx(0.4)
    assert stats.cohen_kappa(["y"], ["y"]) is None
    assert stats.js_divergence("aa", "bb") == pytest.approx(1)
    assert stats.js_divergence("ab", "ba") == pytest.approx(0)
    assert stats.ks([1, 2, 3], [1, 2, 3]) == (0, 1.0)
    assert stats.ks(range(50), range(100, 150))[0] == 1
    assert stats.psi(range(100), range(100)) == pytest.approx(0)


def test_generation_is_seeded_and_targets_are_in_the_text():
    rows = data.generate(200, 3)
    assert rows == data.generate(200, 3) != data.generate(200, 4)
    for r in rows:
        assert all(str(v) in r["input"] for v in r["target"].values())


def test_curation_drops_duplicates_and_personal_data():
    base = data.generate(1, 1)[0]
    row = lambda id, text: {**base, "id": id, "input": text}
    text = base["input"] + "\nThank you for your business, we appreciate the prompt payment."
    kept, dropped = data.curate([
        row("a", text), row("b", text.upper()), row("c", text + "!"),
        row("d", "write to jane@example.com"), row("e", "pay GB82 WEST 1234 5698 7654 32"), row("f", "call +30 210 123 4567")])
    assert [r["id"] for r in kept] == ["a"]
    assert [d["reason"] for d in dropped] == ["exact_duplicate", "near_duplicate", "pii:email", "pii:iban", "pii:phone"]
    assert all(not data.pii_flags(r["input"]) for r in data.generate(500, 2))


def test_build_keeps_groups_apart_and_records_hashes(tmp_path):
    write_jsonl(tmp_path / "raw.jsonl", data.generate(300, 1))
    first = data.build(tmp_path / "raw.jsonl", tmp_path / "a")
    assert first == data.build(tmp_path / "raw.jsonl", tmp_path / "b")
    groups = [set(s["groups"]) for s in first["splits"].values()]
    assert not groups[0] & groups[1] and not groups[0] & groups[2] and not groups[1] & groups[2]
    assert sum(s["rows"] for s in first["splits"].values()) + sum(first["dropped"].values()) == 300


def test_contamination_and_bad_input_are_reported(tmp_path):
    rows = data.generate(5, 1)
    assert data.contamination(rows, [rows[2]]) == [rows[2]["id"]]
    write_jsonl(tmp_path / "dup.jsonl", [rows[0], rows[0]])
    with pytest.raises(ValueError, match="unique"):
        data.build(tmp_path / "dup.jsonl", tmp_path / "x")
    (tmp_path / "bad.jsonl").write_text('{"a":1}\n{oops\n')
    with pytest.raises(ValueError, match="bad.jsonl:2"):
        read_jsonl(tmp_path / "bad.jsonl")


def test_scoring():
    row = {"id": "1", "group": "g", "input": "x", "target": {"q": 1, "s": "A"}}
    assert evaluate.score(row, 'Sure: {"q": 1, "s": "A"} done')["correct"]
    assert evaluate.score(row, '{"q": true, "s": "A"}')["field_accuracy"] == 0.5
    extra = evaluate.score(row, '{"q": 1, "s": "A", "z": 0}')
    assert extra["field_accuracy"] == 1 and not extra["correct"]
    assert not evaluate.score(row, "{broken")["valid_json"]
    assert not evaluate.score(row, "[1]")["valid_json"]


def test_compare_verdicts():
    good, bad = [1] * 60, [1] * 30 + [0] * 30
    assert evaluate.compare(results(good), results(bad))["overall"]["verdict"] == "regressed"
    assert evaluate.compare(results(bad), results(good))["overall"]["verdict"] == "improved"
    assert evaluate.compare(results([1, 1, 0]), results([1, 0, 1]))["overall"]["verdict"] == "inconclusive"
    with pytest.raises(ValueError, match="same rows"):
        evaluate.compare(results([1, 1]), results([1]))


def test_a_better_average_does_not_hide_a_worse_slice():
    def both(first, second):
        return results(first, "small") + [{**r, "id": "b" + r["id"]} for r in results(second, "large")]
    out = evaluate.compare(both([1] * 30, [0] * 100), both([0] * 30, [1] * 100))
    assert out["overall"]["verdict"] == "improved"
    assert out["regressed_slices"] == ["small"] and not out["passed"]


def test_drift():
    rng = random.Random(1)
    window = lambda size: [{"input": "x" * int(rng.gauss(size, 10)), "output": "y" * 20, "valid_json": True, "group": "g"} for _ in range(300)]
    base = window(100)
    assert drift(base, window(100))["verdict"] == "stable"
    moved = drift(base, window(160))
    assert moved["verdict"] == "drifted" and moved["features"]["input_chars"]["drifted"]
    assert not moved["features"]["output_chars"]["drifted"]
    assert drift(base, base[:10])["verdict"] == "insufficient_data"


def test_review_is_blind_and_unblinds_correctly():
    a = [{**r, "output": "A"} for r in results([1] * 40)]
    b = [{**r, "output": "B"} for r in results([1] * 40)]
    b[0]["output"] = "A"
    tasks, key = review.create(a, b, 100, 1)
    assert len(tasks) == 39 and {k["left"] for k in key} == {"a", "b"}
    assert all(set(t) == {"task", "input", "left", "right"} for t in tasks)
    pick = lambda t: "l" if t["left"] == "B" else "r"
    queue = iter(["?"] + [pick(t) for t in tasks])
    ratings = list(review.rate(tasks, "ann", ask=lambda _: next(queue), show=lambda _: None))
    again = [{**r, "rater": "bo"} for r in ratings]
    out = review.summary(key, ratings + again)
    assert out["tasks"] == {"a": 0, "b": 39, "tie": 0} and out["b_win_rate"] == 1
    with pytest.raises(ValueError, match="more than once"):
        review.summary(key, ratings + ratings[:1])


def test_tracker_records_success_and_failure(tmp_path):
    (tmp_path / "d.txt").write_text("x")
    t = Tracker(tmp_path / "runs.db")
    with t.run("train", {"lr": 1}, [tmp_path / "d.txt"]) as r:
        r.log({"loss": 2.0, "note": "skipped"}, 1)
        r.log({"loss": 1.0}, 2)
        r.artifact(tmp_path / "d.txt")
    run = t.get(r.id[:6])
    assert run["status"] == "completed" and run["metrics"] == {"loss": [[1, 2.0], [2, 1.0]]}
    assert run["inputs"]["d.txt"] == run["artifacts"]["d.txt"]
    with pytest.raises(RuntimeError):
        with t.run("train", {}) as r:
            raise RuntimeError("boom")
    assert t.get(r.id)["status"] == "failed" and "boom" in t.get(r.id)["error"]
    with pytest.raises(ValueError):
        t.get("nope")


def test_cli_exit_codes(tmp_path, capsys):
    f = lambda n: str(tmp_path / n)
    write_jsonl(f("good"), results([1] * 60))
    write_jsonl(f("bad"), results([0] * 60))
    assert main(["compare", f("good"), f("good")]) == 0
    assert main(["compare", f("good"), f("bad")]) == 1
    assert main(["compare", f("good"), f("missing")]) == 2
    assert main(["drift", f("good"), f("good"), "--min-samples", "100"]) == 2
    assert main(["generate", "-n", "200", "--out", f("raw")]) == 0
    capsys.readouterr()
    assert main(["curate", f("raw"), "--out", f("ds")]) == 0
    assert json.loads(capsys.readouterr().out)["raw_rows"] == 200


def test_adapter_training_round_trip(tmp_path):
    """Tiny random model, so this checks the plumbing and says nothing about quality."""
    pytest.importorskip("trl")
    tok = pytest.importorskip("tokenizers")
    from transformers import LlamaConfig, LlamaForCausalLM, PreTrainedTokenizerFast
    from neuron_lab.model import benchmark, generate, load, train
    rows = data.generate(12, 1)
    t = tok.Tokenizer(tok.models.BPE(unk_token="<unk>"))
    t.pre_tokenizer, t.decoder = tok.pre_tokenizers.ByteLevel(), tok.decoders.ByteLevel()
    t.train_from_iterator([r["input"] for r in rows], tok.trainers.BpeTrainer(
        vocab_size=400, special_tokens=["<unk>", "<pad>", "<eos>"], initial_alphabet=tok.pre_tokenizers.ByteLevel.alphabet()))
    fast = PreTrainedTokenizerFast(tokenizer_object=t, unk_token="<unk>", pad_token="<pad>", eos_token="<eos>")
    fast.chat_template = ("{% for m in messages %}{{ m['role'] }}: {{ m['content'] }}{{ eos_token }}{% endfor %}"
                          "{% if add_generation_prompt %}assistant: {% endif %}")
    fast.save_pretrained(tmp_path / "base")
    LlamaForCausalLM(LlamaConfig(vocab_size=len(fast), hidden_size=32, intermediate_size=64, num_hidden_layers=1,
                                 num_attention_heads=2, max_position_embeddings=512, tie_word_embeddings=True,
                                 pad_token_id=1, eos_token_id=2, bos_token_id=2)).save_pretrained(tmp_path / "base")
    base, adapter = str(tmp_path / "base"), tmp_path / "adapter"
    info = train(base, rows[:8], rows[8:], adapter, epochs=1, batch_size=4, device="cpu")
    assert 0 < info["trainable_parameters"] < info["total_parameters"]
    assert (adapter / "adapter_model.safetensors").exists()
    assert not (adapter / "model.safetensors").exists()
    sizes = {}
    for q in (None, "int8"):
        net, tokenizer = load(base, adapter=str(adapter), quantize=q, device="cpu")
        assert len(generate(net, tokenizer, rows[:3], batch_size=2, max_new_tokens=4)) == 3
        sizes[q] = benchmark(net, tokenizer, rows[:2], new_tokens=4)["weights_bytes"]
    assert sizes["int8"] < sizes[None]
