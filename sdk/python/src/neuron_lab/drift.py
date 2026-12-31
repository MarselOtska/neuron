"""Input and output drift between a reference window and a current window of results."""
from .stats import js_divergence, ks, psi, psi_categorical

NUMERIC = {"input_chars": lambda r: len(r["input"]), "output_chars": lambda r: len(r["output"])}
CATEGORICAL = {"valid_json": lambda r: r["valid_json"], "group": lambda r: r["group"]}


def drift(reference, current, min_samples=50, limit=0.25):
    """0.25 is a common PSI rule of thumb, not a statistical test. Tune it on your own traffic."""
    n = {"reference": len(reference), "current": len(current)}
    if min(n.values()) < min_samples:
        return {**n, "verdict": "insufficient_data", "min_samples": min_samples, "features": {}}
    features = {}
    for name, get in NUMERIC.items():
        a, b = [get(r) for r in reference], [get(r) for r in current]
        d, p = ks(a, b)
        features[name] = {"psi": psi(a, b), "ks": d, "ks_p": p}
    for name, get in CATEGORICAL.items():
        a, b = [get(r) for r in reference], [get(r) for r in current]
        features[name] = {"psi": psi_categorical(a, b), "js": js_divergence(a, b)}
    for f in features.values():
        f["drifted"] = f["psi"] > limit
    return {**n, "verdict": "drifted" if any(f["drifted"] for f in features.values()) else "stable", "features": features}
