import argparse
import json
import sys
from pathlib import Path

from . import data, evaluate, review
from .drift import drift
from .io import read_jsonl, write_jsonl
from .track import Tracker


def show(value):
    print(json.dumps(value, indent=2))


def main(argv=None):
    p = argparse.ArgumentParser(prog="neuron-lab", description=__import__("neuron_lab").__doc__)
    p.add_argument("--db", default=".neuron-lab/runs.db", help="experiment database")
    sub = p.add_subparsers(dest="command", required=True)

    def command(name, help, *args):
        c = sub.add_parser(name, help=help)
        for flags, options in args:
            c.add_argument(*flags.split(), **options)

    seed = ("--seed", dict(type=int, default=1))
    out = ("--out", dict(required=True))
    model = [("--model", dict(required=True)), ("--revision", dict(help="pin a commit so that the run is repeatable")),
             ("--device", dict(choices=["cpu", "mps", "cuda"]))]
    variant = [*model, ("--adapter", {}), ("--quantize", dict(choices=["int8"])), ("--data", dict(required=True)),
               ("--limit", dict(type=int)), out]
    command("generate", "write synthetic invoices", ("-n", dict(type=int, default=2000)), seed, out)
    command("curate", "deduplicate, flag personal data, split by group", ("source", {}), seed,
            ("--threshold", dict(type=float, default=0.9)), out)
    command("train", "fine-tune a LoRA adapter", *model, ("--data", dict(required=True, help="directory from curate")), out, seed,
            ("--epochs", dict(type=float, default=3)), ("--lr", dict(type=float, default=2e-4)),
            ("--rank", dict(type=int, default=16)), ("--batch-size", dict(type=int, default=8)))
    command("eval", "run a model over a test file and score it", *variant, ("--batch-size", dict(type=int, default=16)))
    command("bench", "measure latency, throughput and size", *variant)
    command("compare", "paired regression check; exits 1 on a regression", ("baseline", {}), ("candidate", {}))
    command("drift", "compare two result windows; exits 1 on drift, 2 on too little data", ("reference", {}), ("current", {}),
            ("--min-samples", dict(type=int, default=50)))
    command("review-create", "make blinded review tasks", ("a", {}), ("b", {}), ("-n", dict(type=int, default=50)), seed, out)
    command("review-rate", "rate tasks in the terminal", ("dir", {}), ("--rater", dict(required=True)))
    command("review-summary", "unblind and summarize ratings", ("dir", {}))
    command("runs", "list experiments, or show one", ("id", dict(nargs="?")))
    a = p.parse_args(argv)
    try:
        return run(a)
    except (ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


def run(a):
    params = {k: v for k, v in vars(a).items() if k not in ("command", "db")}
    if a.command == "generate":
        write_jsonl(a.out, data.generate(a.n, a.seed))
    elif a.command == "curate":
        show(data.build(a.source, a.out, a.seed, a.threshold))
    elif a.command == "train":
        from .model import train
        files = [Path(a.data) / "train.jsonl", Path(a.data) / "val.jsonl"]
        with Tracker(a.db).run("train", params, files) as r:
            result = train(a.model, *map(read_jsonl, files), a.out, a.revision, a.epochs, a.lr, a.rank, a.batch_size, a.seed, a.device, r.log)
            r.log(result)
            r.artifact(a.out)
        show({"run": r.id, **result})
    elif a.command in ("eval", "bench"):
        from .model import benchmark, generate, load
        rows = read_jsonl(a.data)[:a.limit]
        with Tracker(a.db).run(a.command, params, [a.data] + ([a.adapter] if a.adapter else [])) as r:
            net, tokenizer = load(a.model, a.revision, a.adapter, a.quantize, a.device)
            if a.command == "eval":
                results = [evaluate.score(row, o) for row, o in zip(rows, generate(net, tokenizer, rows, a.batch_size))]
                write_jsonl(a.out, results)
                result = evaluate.summarize(results)
            else:
                result = benchmark(net, tokenizer, rows)
                Path(a.out).parent.mkdir(parents=True, exist_ok=True)
                Path(a.out).write_text(json.dumps(result, indent=2) + "\n", "utf8")
            r.log(result)
            r.artifact(a.out)
        show({"run": r.id, **result})
    elif a.command == "compare":
        result = evaluate.compare(read_jsonl(a.baseline), read_jsonl(a.candidate))
        show(result)
        return 0 if result["passed"] else 1
    elif a.command == "drift":
        result = drift(read_jsonl(a.reference), read_jsonl(a.current), a.min_samples)
        show(result)
        return {"stable": 0, "drifted": 1, "insufficient_data": 2}[result["verdict"]]
    elif a.command == "review-create":
        tasks, key = review.create(read_jsonl(a.a), read_jsonl(a.b), a.n, a.seed)
        write_jsonl(Path(a.out) / "tasks.jsonl", tasks)
        write_jsonl(Path(a.out) / "key.jsonl", key)
        print(f"{len(tasks)} tasks. Keep key.jsonl away from reviewers.")
    elif a.command == "review-rate":
        path = Path(a.dir) / "ratings.jsonl"
        done = {r["task"] for r in read_jsonl(path) if r["rater"] == a.rater} if path.exists() else set()
        with path.open("a", encoding="utf8") as f:
            for rating in review.rate(read_jsonl(Path(a.dir) / "tasks.jsonl"), a.rater, done):
                f.write(json.dumps(rating) + "\n")
                f.flush()
    elif a.command == "review-summary":
        show(review.summary(read_jsonl(Path(a.dir) / "key.jsonl"), read_jsonl(Path(a.dir) / "ratings.jsonl")))
    elif a.command == "runs":
        show(Tracker(a.db).get(a.id) if a.id else Tracker(a.db).list())
    return 0
