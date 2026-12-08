#!/usr/bin/env python3
"""Independent check of the numbers computed by "Why your dashboard lies".

Usage:
    1. Open the page, go to "5. Check the maths" and press "Download values for the independent check".
    2. Run:  python3 verification/verify.py dashboard-lies-values.json

This script uses only the Python standard library. It does not import or reuse any code from the page.
It recomputes the same quantities from the raw data in the file, and also checks results against
published or closed-form values. It exits with status 1 if anything differs.
"""
import bisect
import json
import math
import statistics
import sys
from fractions import Fraction

path = sys.argv[1] if len(sys.argv) > 1 else 'dashboard-lies-values.json'
J = json.load(open(path))
bad = []
count = 0


def check(name, got, expected, tol=1e-9, rel=True):
    """Record a mismatch if got and expected differ by more than tol (relative by default)."""
    global count
    count += 1
    scale = abs(expected) if rel and expected else 1.0
    if abs(got - expected) > tol * scale:
        bad.append((name, got, expected))


def nearest_rank(values, q):
    """Smallest value v such that at least a share q of the values are <= v (exact fraction arithmetic)."""
    arr = sorted(values)
    rank = math.ceil(Fraction(str(q)) * len(arr))
    return arr[max(1, min(len(arr), rank)) - 1]


def prom_quantile(q, bounds, cumulative):
    """Quantile from cumulative bucket counts (bounds then the +Inf total), interpolating linearly in the bucket."""
    total = cumulative[-1]
    rank = q * total
    b = len(bounds)
    for i in range(len(bounds)):
        if cumulative[i] >= rank:
            b = i
            break
    if b == len(bounds):
        return bounds[-1]
    start, end, count_b = 0.0, bounds[b], cumulative[b]
    if b > 0:
        start = bounds[b - 1]
        count_b -= cumulative[b - 1]
        rank -= cumulative[b - 1]
    return start + (end - start) * (rank / count_b)


# 1. Nearest-rank percentiles
raw = sorted(J['raw'])
for q, js in zip(J['qs'], J['jsQuantiles']):
    check('nearest rank q=%s' % q, js, nearest_rank(raw, q), 0)

# 2. Histogram counts and bucket quantiles
for li, bounds in enumerate(J['layouts']):
    cumulative = [bisect.bisect_right(raw, bd) for bd in bounds] + [len(raw)]
    count += 1
    if cumulative != J['jsCounts'][li]:
        bad.append(('histogram counts, layout %d' % li, None, None))
    for q, js in zip([0.5, 0.9, 0.95, 0.99, 0.999], J['jsBucket'][li]):
        check('bucket quantile layout %d q=%s' % (li, q), js, prom_quantile(q, bounds, cumulative), 1e-12)

# 3. Inverse normal against the standard library
nd = statistics.NormalDist()
for p, js in zip(J['pgrid'], J['jsInv']):
    check('inverse normal %s' % p, js, nd.inv_cdf(p), 2e-9)

# 4. Coordinated omission, rebuilt from the written description of the model
co = J['co']
T = 1.0 / co['rate']
n = int(co['duration'] * co['rate'])
s = co['serviceMs'] / 1000.0
t0, P = co['stallStart'], co['stallLen']
t1 = t0 + P


def serve(start, svc):
    if t0 <= start < t1:
        start = t1
    if start < t0 and start + svc > t0:
        return start + svc + P
    return start + svc


open_lat, prev = [], 0.0
for i in range(n):
    a = i * T
    done = serve(max(a, prev), s)
    open_lat.append((done - a) * 1000)
    prev = done
closed, send = [], 0.0
while send < co['duration']:
    done = serve(send, s)
    closed.append((done - send) * 1000)
    send = max(done, send + T)
corrected = list(closed)
for v in closed:
    m = v - T * 1000
    while m >= T * 1000 - 1e-9:
        corrected.append(m)
        m -= T * 1000
for q, a, b, c in zip(J['coQs'], J['coNaive'], J['coTrue'], J['coCorr']):
    check('coordinated omission naive q=%s' % q, a, nearest_rank(closed, q))
    check('coordinated omission true q=%s' % q, b, nearest_rank(open_lat, q))
    check('coordinated omission corrected q=%s' % q, c, nearest_rank(corrected, q))
count += 1
if J['coCounts'] != [n, len(closed), len(closed), n, len(corrected)]:
    bad.append(('coordinated omission counts', J['coCounts'], [n, len(closed), len(closed), n, len(corrected)]))
for a, b in zip(J['coMeans'], [statistics.fmean(closed), statistics.fmean(open_lat), statistics.fmean(corrected)]):
    check('coordinated omission mean', a, b)

# 5. Aggregating groups, from the raw samples in the file
sets = [sorted(g) for g in J['groups']]
pooled = sorted(x for g in sets for x in g)
q = 0.99
values = [nearest_rank(g, q) for g in sets]
weights = [len(g) for g in sets]
est = dict(J['jsEst'])
check('groups: true value', est['truth'], nearest_rank(pooled, q), 1e-12)
check('groups: plain average', est['avg'], sum(values) / len(values), 1e-12)
check('groups: weighted average', est['wavg'], sum(v * w for v, w in zip(values, weights)) / sum(weights), 1e-12)
check('groups: highest', est['max'], max(values), 1e-12)


def merged(bounds):
    cum = [0] * (len(bounds) + 1)
    for g in sets:
        for i, bd in enumerate(bounds):
            cum[i] += bisect.bisect_right(g, bd)
        cum[-1] += len(g)
    return cum


prom_bounds = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]
check('groups: merged default buckets', est['histProm'], prom_quantile(q, prom_bounds, merged(prom_bounds)), 1e-12)
fine, v = [], 1.0
while v <= pooled[-1] * 1.05:
    fine.append(v)
    v *= 1.05
check('groups: merged fine buckets', est['histFine'], prom_quantile(q, fine, merged(fine)), 1e-9)
means = [statistics.fmean(g) for g in sets]
for a, b in zip(J['jsMean'], [statistics.fmean(pooled), sum(m * w for m, w in zip(means, weights)) / sum(weights), statistics.fmean(means)]):
    check('groups: means', a, b)

# 6. Probability that at least one of n independent calls is slow, with exact fractions
for p, nn, js in J['fan']:
    check('fan-out p=%s n=%s' % (p, nn), js, float(1 - (1 - Fraction(str(p))) ** nn))

# 7. Results published elsewhere, with no input from the page
DOC_BOUNDS = [100, 200, 300, 450]


def docs(value):
    """95th percentile estimate when 1,000 requests all take `value` ms and the buckets are 100, 200, 300 and 450 ms."""
    return prom_quantile(0.95, DOC_BOUNDS, [1000 if value <= b else 0 for b in DOC_BOUNDS] + [1000])


check('Prometheus docs example, 220 ms: 295 ms', docs(220), 295.0, 1e-12)
check('Prometheus docs example, 320 ms: 443 ms (442.5)', docs(320), 442.5, 1e-12)
check('Tail at Scale: 100 servers, 1% slow: 63%', 1 - 0.99 ** 100, 0.634, 1e-3)
check('Tail at Scale: 2,000 servers, 1 in 10,000 slow: almost 1 in 5', 1 - (1 - 1e-4) ** 2000, 0.1813, 1e-3)
# True 99th percentile when the stall starts on a planned send time: ramp P + s - j (T - s), j = 60 -> 4522 ms
check('closed form for the true 99th percentile', (P + s - 60 * (T - s)) * 1000, 4522.0, 1e-9)

print('comparisons run: %d' % count)
print('mismatches: %d' % len(bad))
for item in bad[:25]:
    print('  ', item)
sys.exit(1 if bad else 0)
