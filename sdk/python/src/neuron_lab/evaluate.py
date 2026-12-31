"""Scoring, and paired comparison of two result files over the same rows."""
import json

from .stats import bootstrap_delta, mcnemar, wilson


def parse_json(text):
    """The first JSON object in the text, or None."""
    start = text.find("{")
    if start < 0:
        return None
    try:
        value, _ = json.JSONDecoder().raw_decode(text[start:])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def _same(a, b):
    # True == 1 in Python, and a model answering `true` for a quantity of 1 is wrong.
    return a == b and isinstance(a, bool) == isinstance(b, bool)


def score(row, output):
    got, want = parse_json(output), row["target"]
    fields = sum(k in got and _same(got[k], v) for k, v in want.items()) if got is not None else 0
    return {
        "id": row["id"], "group": row["group"], "input": row["input"], "output": output,
        "valid_json": got is not None, "field_accuracy": fields / len(want),
        "correct": got is not None and got.keys() == want.keys() and fields == len(want),
    }


def summarize(results):
    n = len(results)
    if n == 0:
        raise ValueError("No results to summarize.")
    correct = sum(r["correct"] for r in results)
    return {
        "n": n, "exact_match": correct / n, "exact_match_ci95": wilson(correct, n),
        "field_accuracy": sum(r["field_accuracy"] for r in results) / n,
        "valid_json": sum(r["valid_json"] for r in results) / n,
    }


def compare(baseline, candidate, alpha=0.05, min_slice=20):
    """Regressed or improved only when both tests agree. Otherwise the answer is inconclusive, not equal."""
    a, b = {r["id"]: r for r in baseline}, {r["id"]: r for r in candidate}
    if a.keys() != b.keys():
        raise ValueError(f"The files cover different rows ({len(a.keys() ^ b.keys())} unmatched); a paired comparison needs the same rows.")
    if any(a[i]["input"] != b[i]["input"] for i in a):
        raise ValueError("Some rows share an id but have different inputs.")

    def test(ids):
        x, y = [int(a[i]["correct"]) for i in ids], [int(b[i]["correct"]) for i in ids]
        low, high = bootstrap_delta(x, y)
        p = mcnemar(x, y)
        verdict = "regressed" if p < alpha and high < 0 else "improved" if p < alpha and low > 0 else "inconclusive"
        return {"n": len(ids), "baseline": sum(x) / len(x), "candidate": sum(y) / len(y),
                "delta_ci95": [low, high], "p_value": p, "verdict": verdict}

    ids, slices = sorted(a), {}
    for i in ids:
        slices.setdefault(a[i]["group"], []).append(i)
    overall = test(ids)
    by_slice = {g: test(m) if len(m) >= min_slice else {"n": len(m), "verdict": "too_few"} for g, m in sorted(slices.items())}
    regressed = [g for g, s in by_slice.items() if s["verdict"] == "regressed"]
    # A better average must not hide a slice that got worse.
    return {"overall": overall, "slices": by_slice, "regressed_slices": regressed,
            "passed": overall["verdict"] != "regressed" and not regressed}
