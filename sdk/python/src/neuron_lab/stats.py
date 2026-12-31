import math
import random
from bisect import bisect_right
from collections import Counter


def wilson(successes, n, z=1.959964):
    if n == 0:
        return 0.0, 1.0
    p, d = successes / n, 1 + z * z / n
    mid, half = (p + z * z / (2 * n)) / d, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, mid - half), min(1.0, mid + half)


def mcnemar(a, b):
    """Exact two-sided p-value for paired pass/fail results."""
    lost, won = sum(x and not y for x, y in zip(a, b)), sum(y and not x for x, y in zip(a, b))
    n = lost + won
    if n == 0:
        return 1.0
    return min(1.0, 2 * sum(math.comb(n, k) for k in range(min(lost, won) + 1)) / 2**n)


def bootstrap_delta(a, b, samples=2000, seed=0):
    """95% percentile interval for mean(b) - mean(a), resampling pairs."""
    deltas, rng = [y - x for x, y in zip(a, b)], random.Random(seed)
    n = len(deltas)
    means = sorted(sum(rng.choices(deltas, k=n)) / n for _ in range(samples))
    return means[int(0.025 * samples)], means[int(0.975 * samples) - 1]


def psi(reference, current, bins=10):
    """Population stability index over quantile bins of the reference."""
    ordered = sorted(reference)
    cuts = sorted({ordered[len(ordered) * i // bins] for i in range(1, bins)})
    return _psi(Counter(bisect_right(cuts, x) for x in reference), Counter(bisect_right(cuts, x) for x in current),
                range(len(cuts) + 1))


def psi_categorical(reference, current):
    a, b = Counter(reference), Counter(current)
    return _psi(a, b, a.keys() | b.keys())


def _psi(a, b, keys):
    na, nb, k, total = sum(a.values()), sum(b.values()), len(keys), 0.0
    for key in keys:
        # Half a count of smoothing keeps empty bins finite.
        p, q = (a[key] + 0.5) / (na + 0.5 * k), (b[key] + 0.5) / (nb + 0.5 * k)
        total += (q - p) * math.log(q / p)
    return total


def ks(a, b):
    """Two-sample Kolmogorov-Smirnov statistic and asymptotic p-value (approximate below about 25 per side)."""
    a, b = sorted(a), sorted(b)
    d = max(abs(bisect_right(a, x) / len(a) - bisect_right(b, x) / len(b)) for x in set(a) | set(b))
    root = math.sqrt(len(a) * len(b) / (len(a) + len(b)))
    t = (root + 0.12 + 0.11 / root) * d
    if t < 0.2:
        return d, 1.0
    return d, max(0.0, min(1.0, 2 * sum((-1) ** (k - 1) * math.exp(-2 * k * k * t * t) for k in range(1, 101))))


def js_divergence(a, b):
    """Jensen-Shannon divergence in bits: 0 is identical, 1 is disjoint."""
    p, q = Counter(a), Counter(b)
    total = 0.0
    for key in p.keys() | q.keys():
        x, y = p[key] / len(a), q[key] / len(b)
        m = (x + y) / 2
        total += sum(v / 2 * math.log2(v / m) for v in (x, y) if v)
    return total


def cohen_kappa(a, b):
    """None when chance agreement is total, because kappa is then undefined."""
    n = len(a)
    ca, cb = Counter(a), Counter(b)
    expected = sum(ca[k] * cb[k] for k in ca) / n**2
    observed = sum(x == y for x, y in zip(a, b)) / n
    return None if expected == 1 else (observed - expected) / (1 - expected)
