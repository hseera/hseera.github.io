#!/usr/bin/env python3
"""Independent check of calc.js. Standard library only.

calc.js uses closed-form binomial sums and log1p/expm1. This script does not.
It recomputes every case by:
  1. exact rational arithmetic (fractions.Fraction),
  2. enumerating every up/down state of the replicas (2^n states), and
  3. using decimal logs at 60 digits for the shares.
It also runs a seeded Monte Carlo simulation of the common-cause model as a
statistical cross-check.

Usage:
    python3 verification/verify.py vectors.json

vectors.json comes from calc.js: Avail.vectors() serialised as JSON (see
VERIFICATION.md). Both programs describe the same model, so this shows the
JavaScript implements the model as written. It does not show the model is
right; VERIFICATION.md covers that.
"""
import itertools
import json
import random
import sys
from decimal import Decimal, getcontext
from fractions import Fraction

getcontext().prec = 60


def frac(x):
    # Use the shortest decimal string, so 0.999 means exactly 999/1000.
    return Fraction(repr(float(x)))


def group_unavail_exact(avail, n, k, beta):
    """P(group down) by enumerating states.

    With probability beta*u a common-cause event takes every replica down.
    Otherwise each replica is down independently with probability (1-beta)*u.
    The group is up when at least k replicas are up.
    """
    u = 1 - frac(avail)
    beta = frac(beta)
    if n == 1:
        return u
    common = beta * u
    p = (1 - beta) * u
    down_independent = Fraction(0)
    for state in itertools.product((0, 1), repeat=n):  # 1 = replica up
        ups = sum(state)
        prob = Fraction(1)
        for s in state:
            prob *= (1 - p) if s else p
        if ups < k:
            down_independent += prob
    return common + (1 - common) * down_independent


def chain_exact(deps, beta):
    up_all = Fraction(1)
    group_us = []
    for avail, n, k, required in deps:
        gu = group_unavail_exact(avail, n, k, beta)
        group_us.append(gu)
        if required == 1:
            up_all *= 1 - gu
    total = 1 - up_all
    return total, group_us


def dec(f):
    return Decimal(f.numerator) / Decimal(f.denominator)


def shares_exact(deps, group_us, total):
    """Share of each required group in -ln(availability). Others get 0."""
    if total == 0:
        return [0.0] * len(deps)
    denom = -(dec(1 - total)).ln()
    out = []
    for (avail, n, k, required), gu in zip(deps, group_us):
        out.append(float(-(dec(1 - gu)).ln() / denom) if required == 1 else 0.0)
    return out


def tenfold_exact(deps, group_us):
    out = []
    for i, (avail, n, k, required) in enumerate(deps):
        up = Fraction(1)
        for j, ((_, _, _, rj), gu) in enumerate(zip(deps, group_us)):
            if rj != 1:
                continue
            up *= 1 - (gu / 10 if j == i else gu)
        out.append(float(1 - up))
    return out


def close(a, b, rel=1e-9, floor=1e-300):
    return abs(a - b) <= rel * max(abs(a), abs(b), floor)


def monte_carlo(deps, beta, trials, seed):
    """Fraction of trials where a request fails, sampling the model directly."""
    rng = random.Random(seed)
    fails = 0
    for _ in range(trials):
        ok = True
        for avail, n, k, required in deps:
            if required != 1:
                continue
            u = 1 - avail
            if n > 1 and rng.random() < beta * u:
                ok = False
                break
            p = (1 - beta) * u if n > 1 else u
            ups = sum(1 for _ in range(n) if rng.random() >= p)
            if ups < k:
                ok = False
                break
        if not ok:
            fails += 1
    return fails / trials


def main(path):
    with open(path) as fh:
        cases = json.load(fh)
    checked = 0
    bad = []

    def compare(label, js, py):
        nonlocal checked
        checked += 1
        if not close(js, py):
            bad.append((label, js, py))

    for idx, c in enumerate(cases):
        if c['kind'] == 'group':
            py = float(group_unavail_exact(c['avail'], c['n'], c['k'], c['beta']))
            compare('group #%d avail=%s n=%d k=%d beta=%s' % (idx, c['avail'], c['n'], c['k'], c['beta']), c['unavail'], py)
        else:
            deps = c['deps']
            total, gus = chain_exact(deps, frac(c['beta']))
            compare('chain #%d unavail' % idx, c['unavail'], float(total))
            for i, (js, py) in enumerate(zip(c['shares'], shares_exact(deps, gus, total))):
                compare('chain #%d share[%d]' % (idx, i), js, py) if py or js else None
            for i, (js, py) in enumerate(zip(c['tenfold'], tenfold_exact(deps, gus))):
                compare('chain #%d tenfold[%d]' % (idx, i), js, py)

    # Closed-form anchors that do not come from calc.js at all.
    anchors = [
        ('0.999^5 availability', float(1 - chain_exact([(0.999, 1, 1, 1)] * 5, 0)[0]), 0.995009990004999),
        ('two 99% replicas, one needed', float(1 - group_unavail_exact(0.99, 2, 1, 0)), 0.9999),
        ('2 of 3 at 90%', float(1 - group_unavail_exact(0.9, 3, 2, 0)), 0.972),
    ]
    for label, got, want in anchors:
        checked += 1
        if not close(got, want, 1e-12):
            bad.append((label, got, want))

    # Monte Carlo cross-check of the common-cause model (a deliberately
    # unreliable chain so failures are frequent enough to measure).
    deps = [(0.9, 3, 2, 1), (0.95, 2, 1, 1), (0.98, 1, 1, 1)]
    beta = 0.25
    exact = float(chain_exact(deps, frac(beta))[0])
    trials = 400000
    est = monte_carlo(deps, beta, trials, 12345)
    sigma = (exact * (1 - exact) / trials) ** 0.5
    z = abs(est - exact) / sigma
    checked += 1
    print('Monte Carlo: exact %.5f, simulated %.5f, %.1f standard errors apart' % (exact, est, z))
    if z > 4:
        bad.append(('monte carlo', est, exact))

    print('Compared %d quantities; mismatches: %d' % (checked, len(bad)))
    for b in bad[:20]:
        print('  MISMATCH', b)
    return 1 if bad else 0


if __name__ == '__main__':
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
