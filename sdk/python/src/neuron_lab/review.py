"""Blinded side-by-side human review."""
import random
from itertools import combinations

from .stats import cohen_kappa, wilson


def create(a, b, n, seed):
    """Tasks for reviewers, and a separate key that says which side is which."""
    left, right = {r["id"]: r for r in a}, {r["id"]: r for r in b}
    # Identical outputs carry no preference and only tire reviewers.
    ids = sorted(i for i in left.keys() & right.keys() if left[i]["output"] != right[i]["output"])
    rng = random.Random(seed)
    tasks, key = [], []
    for number, i in enumerate(rng.sample(ids, min(n, len(ids)))):
        flip = rng.random() < 0.5
        x, y = (right[i], left[i]) if flip else (left[i], right[i])
        tasks.append({"task": number, "input": left[i]["input"], "left": x["output"], "right": y["output"]})
        key.append({"task": number, "id": i, "left": "b" if flip else "a"})
    return tasks, key


def rate(tasks, rater, done=(), ask=input, show=print):
    """Asks in the terminal and yields each rating, so progress survives an interruption."""
    for t in tasks:
        if t["task"] in done:
            continue
        show(f"\n--- task {t['task']}\n{t['input']}\n\n[l] {t['left']}\n\n[r] {t['right']}")
        while (answer := ask("better: l, r, or t for tie (q to stop) ").strip().lower()) not in ("l", "r", "t", "q"):
            pass
        if answer == "q":
            return
        yield {"task": t["task"], "rater": rater, "choice": {"l": "left", "r": "right", "t": "tie"}[answer]}


def summary(key, ratings):
    side = {k["task"]: k["left"] for k in key}
    votes = {}
    for r in ratings:
        if r["task"] not in side or r["choice"] not in ("left", "right", "tie"):
            raise ValueError(f"Rating does not match a task in this batch: {r}")
        if (r["rater"], r["task"]) in votes:
            raise ValueError(f"{r['rater']} rated task {r['task']} more than once.")
        a_left = side[r["task"]] == "a"
        votes[r["rater"], r["task"]] = "tie" if r["choice"] == "tie" else "a" if (r["choice"] == "left") == a_left else "b"
    raters = sorted({r for r, _ in votes})
    # One vote per task by majority, so that several raters do not inflate the sample size.
    tally = {"a": 0, "b": 0, "tie": 0}
    for task in sorted({t for _, t in votes}):
        got = [v for (_, t), v in votes.items() if t == task]
        tally["a" if got.count("a") > got.count("b") else "b" if got.count("b") > got.count("a") else "tie"] += 1
    decided = tally["a"] + tally["b"]
    agreement = {}
    for x, y in combinations(raters, 2):
        both = sorted({t for r, t in votes if r == x} & {t for r, t in votes if r == y})
        agreement[f"{x} / {y}"] = {"n": len(both), "kappa": cohen_kappa([votes[x, t] for t in both], [votes[y, t] for t in both]) if both else None}
    return {"tasks": tally, "b_win_rate": tally["b"] / decided if decided else None,
            "b_win_rate_ci95": wilson(tally["b"], decided), "agreement": agreement}
