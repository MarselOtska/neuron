"""Dataset generation and curation. The built-in task is reading an invoice into JSON."""
import json
import random
import re
from collections import Counter
from pathlib import Path

from .io import read_jsonl, sha256, write_jsonl

SYSTEM = "Extract the invoice as JSON with keys invoice_id, po_id, sku, quantity, unit_price."
# Every layout carries at least one number that is not the answer.
LAYOUTS = [
    "INVOICE {inv}\nPurchase order: {po}\nItem: {sku}\nQty: {q}\nUnit price: EUR {p}\nShipping: EUR {s}",
    "Invoice no. {inv} dated {d}\nYour order {po}\n{q} x {sku} @ EUR {p} each",
    "{co}\nRef {po} / Bill {inv}\nWe charge you for {q} units of {sku} at {p} EUR per unit. Payment within {n} days.",
    "Bill: {inv}\nPO: {po}\n| sku | qty | price |\n| {sku} | {q} | {p} |\nFreight {s}",
    "From: {co}\nInvoice {inv}\nOrder number {po}\nArticle {sku}, quantity {q}, price per piece EUR {p}\nTerms: {n} days",
    "{inv};{po};{sku};{q};{p};EUR;{d}",
    "Dear customer, for order {po} we delivered {q} pieces of {sku}. The price is EUR {p} apiece. Invoice {inv}, due in {n} days.",
    "Rechnung/Invoice {inv}\nBestellung/PO {po}\nMenge/Quantity {q}\nArtikel/Item {sku}\nPreis/Unit price {p} EUR\nVersand/Shipping {s} EUR",
    "Statement for {po}\nDocument: {inv}\nLine 1: {sku}\n  units billed {q}\n  rate {p}\nHandling fee {s}",
    "{co} - invoice\nid={inv} po={po} date={d}\nitem={sku} count={q} each={p}",
]
COMPANIES = ["Northwind Parts", "Helios Supply", "Delta Fixings", "Acorn Metals", "Blue Harbor Trading"]


def generate(n, seed):
    """Synthetic invoices. The same seed gives the same rows."""
    rng, rows = random.Random(seed), []
    for i in range(n):
        layout = rng.randrange(len(LAYOUTS))
        target = {
            "invoice_id": f"INV-{rng.randrange(1000, 99999)}", "po_id": f"PO-{rng.randrange(100, 9999)}",
            "sku": f"{rng.choice('ABCDEFGH')}{rng.choice('KLMNPQRS')}-{rng.randrange(10, 999)}",
            "quantity": rng.randrange(1, 500), "unit_price": rng.choice([rng.randrange(1, 300), round(rng.uniform(1, 300), 2)]),
        }
        text = LAYOUTS[layout].format(
            inv=target["invoice_id"], po=target["po_id"], sku=target["sku"], q=target["quantity"], p=target["unit_price"],
            s=rng.randrange(5, 90), n=rng.choice([14, 30, 60]), co=rng.choice(COMPANIES),
            d=f"2026-{rng.randrange(1, 13):02}-{rng.randrange(1, 29):02}")
        rows.append({"id": f"s{seed}-{i}", "group": f"layout-{layout}", "input": text, "target": target})
    return rows


def messages(row):
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": row["input"]}]


PII = {
    "email": re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"),
    "iban": re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b"),
    "phone": re.compile(r"(?<![\w-])\+\d[\d ()-]{7,}\d\b"),
}


def pii_flags(text):
    """Pattern matches only. It finds obvious identifiers and does not prove their absence."""
    return [name for name, pattern in PII.items() if pattern.search(text)]


def _normal(text):
    return " ".join(text.lower().split())


def _shingles(text, k=5):
    text = _normal(text)
    return frozenset(text[i:i + k] for i in range(max(1, len(text) - k + 1)))


def near_duplicate(shingles, others, threshold):
    # Compares against every kept row. Fine for thousands of rows; use MinHash beyond that.
    for other in others:
        small, large = sorted((len(shingles), len(other)))
        if small >= threshold * large and len(shingles & other) >= threshold * len(shingles | other):
            return True
    return False


def curate(rows, threshold=0.9):
    """Drops duplicates and rows with obvious personal data. Returns the rows kept and the reason for each drop."""
    kept, seen, shingled, dropped = [], set(), [], []
    for row in rows:
        key, shingles = _normal(row["input"]), _shingles(row["input"])
        flags = pii_flags(row["input"])
        reason = (f"pii:{flags[0]}" if flags else "exact_duplicate" if key in seen
                  else "near_duplicate" if near_duplicate(shingles, shingled, threshold) else None)
        if reason:
            dropped.append({"id": row["id"], "reason": reason})
            continue
        seen.add(key)
        shingled.append(shingles)
        kept.append(row)
    return kept, dropped


def split(rows, seed, test_groups=0.2, val_groups=0.1):
    """Whole groups go to one side, so the test set holds only layouts that training never saw."""
    groups = sorted({r["group"] for r in rows})
    if len(groups) < 3:
        raise ValueError("Need at least 3 groups to make train, val and test splits.")
    random.Random(seed).shuffle(groups)
    t = max(1, round(len(groups) * test_groups))
    v = max(1, round(len(groups) * val_groups))
    where = {g: "test" if i < t else "val" if i < t + v else "train" for i, g in enumerate(groups)}
    out = {"train": [], "val": [], "test": []}
    for row in rows:
        out[where[row["group"]]].append(row)
    if not out["train"]:
        raise ValueError("The split left no training rows.")
    return out


def contamination(train, test, threshold=0.9):
    """Ids of test rows that also appear, exactly or nearly, in training."""
    shingled = [_shingles(r["input"]) for r in train]
    return [r["id"] for r in test if near_duplicate(_shingles(r["input"]), shingled, threshold)]


def build(source, out, seed=1, threshold=0.9):
    out = Path(out)
    raw = read_jsonl(source)
    ids = Counter(r["id"] for r in raw)
    if repeated := [i for i, c in ids.items() if c > 1]:
        raise ValueError(f"Row ids must be unique; repeated: {repeated[:3]}")
    kept, dropped = curate(raw, threshold)
    parts = split(kept, seed)
    leaked = contamination(parts["train"], parts["test"], threshold)
    if leaked:
        raise ValueError(f"{len(leaked)} test rows also appear in training, for example {leaked[0]}.")
    for name, rows in parts.items():
        write_jsonl(out / f"{name}.jsonl", rows)
    manifest = {
        "source_sha256": sha256(source), "seed": seed, "near_duplicate_threshold": threshold,
        "raw_rows": len(raw), "dropped": dict(Counter(d["reason"] for d in dropped)),
        "splits": {n: {"rows": len(r), "groups": sorted({x["group"] for x in r}), "sha256": sha256(out / f"{n}.jsonl")}
                   for n, r in parts.items()},
    }
    write_jsonl(out / "dropped.jsonl", dropped)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf8")
    return manifest
