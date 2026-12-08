/* Why your dashboard lies: calculation engine.
 * Pure functions, no DOM, no network. Every function that reproduces a published result
 * is listed in selfCheck() together with its source.
 *
 * Percentile definition used everywhere: nearest rank. The p-th percentile of n values is the
 * smallest value v such that at least p of the values are <= v. This is also what HdrHistogram's
 * getValueAtPercentile reports. Other definitions (such as linear interpolation) differ slightly
 * on small samples and agree on large ones.
 */
(function (root) {
    'use strict';
    const Lab = {};

    /* ---------- Random numbers ---------- */

    // mulberry32: small, fast, seedable. Not cryptographic.
    Lab.rng = function (seed) {
        let a = seed | 0;
        return function () {
            a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    };
    Lab.normal = function (rand) {            // Box-Muller
        let u = 0;
        while (u === 0) u = rand();
        const v = rand();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    Lab.expo = (rand, mean) => -Math.log(1 - rand()) * mean;

    // Inverse of the standard normal CDF. Peter Acklam's rational approximation (relative error below 1.2e-9).
    Lab.invNormal = function (p) {
        if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
        const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
        const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
        const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
        const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
        const plow = 0.02425, phigh = 1 - plow;
        let q, r;
        if (p < plow) {
            q = Math.sqrt(-2 * Math.log(p));
            return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
        }
        if (p > phigh) {
            q = Math.sqrt(-2 * Math.log(1 - p));
            return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
        }
        q = p - 0.5; r = q * q;
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    };

    /* ---------- Basic statistics ---------- */

    Lab.sorted = (arr) => { const a = Float64Array.from(arr); a.sort(); return a; };
    Lab.mean = (arr) => { let s = 0; for (let i = 0; i < arr.length; i++) s += arr[i]; return arr.length ? s / arr.length : NaN; };

    // Nearest-rank quantile of an already sorted array. q is in [0, 1].
    Lab.quantile = function (sorted, q) {
        const n = sorted.length;
        if (!n || !(q >= 0 && q <= 1)) return NaN;
        const rank = Math.max(1, Math.min(n, Math.ceil(q * n - 1e-7)));
        return sorted[rank - 1];
    };

    Lab.lognormalQuantile = (median, sigma, p) => median * Math.exp(sigma * Lab.invNormal(p));
    Lab.lognormalSigma = (median, atP, p) => Math.log(atP / median) / Lab.invNormal(p);

    /* ---------- Histograms (Prometheus classic histogram semantics) ---------- */

    // Buckets are cumulative and use an inclusive upper bound ("le"): the count at bound b is how many values are <= b.
    // The result ends with an +Inf bucket holding the total.
    Lab.histogram = function (sortedValues, bounds) {
        const out = [];
        let lo = 0;
        for (let k = 0; k < bounds.length; k++) {
            let l = lo, h = sortedValues.length;           // first index with value > bound
            while (l < h) { const m = (l + h) >> 1; if (sortedValues[m] <= bounds[k]) l = m + 1; else h = m; }
            lo = l;
            out.push({ ub: bounds[k], count: l });
        }
        out.push({ ub: Infinity, count: sortedValues.length });
        return out;
    };
    Lab.mergeHistograms = (a, b) => a.map((x, i) => ({ ub: x.ub, count: x.count + b[i].count }));

    // Port of BucketQuantile in prometheus/promql/quantile.go, for histograms that are already cumulative and sorted.
    Lab.bucketQuantile = function (q, buckets) {
        if (Number.isNaN(q)) return NaN;
        if (q < 0) return -Infinity;
        if (q > 1) return Infinity;
        if (buckets.length < 2 || buckets[buckets.length - 1].ub !== Infinity) return NaN;
        const observations = buckets[buckets.length - 1].count;
        if (observations === 0) return NaN;
        let rank = q * observations;
        let b = buckets.length - 1;                              // sort.Search over all but the +Inf bucket
        for (let i = 0; i < buckets.length - 1; i++) if (buckets[i].count >= rank) { b = i; break; }
        if (b === buckets.length - 1) return buckets[buckets.length - 2].ub;
        if (b === 0 && buckets[0].ub <= 0) return buckets[0].ub;
        let start = 0, end = buckets[b].ub, count = buckets[b].count;
        if (b > 0) { start = buckets[b - 1].ub; count -= buckets[b - 1].count; rank -= buckets[b - 1].count; }
        return start + (end - start) * (rank / count);
    };

    // The bucket a quantile falls into, as { lo, hi }. hi is Infinity for the +Inf bucket.
    Lab.bucketOf = function (q, buckets) {
        const obs = buckets[buckets.length - 1].count;
        const rank = q * obs;
        let b = buckets.length - 1;
        for (let i = 0; i < buckets.length - 1; i++) if (buckets[i].count >= rank) { b = i; break; }
        return { lo: b === 0 ? 0 : buckets[b - 1].ub, hi: buckets[b].ub };
    };

    // Share of values <= x, estimated from buckets the way Prometheus does (linear inside a bucket; the +Inf bucket is ignored).
    Lab.bucketFractionBelow = function (x, buckets) {
        const total = buckets[buckets.length - 1].count;
        if (!total) return NaN;
        let lower = 0, before = 0;
        for (let i = 0; i < buckets.length - 1; i++) {
            const ub = buckets[i].ub;
            if (x >= ub) { lower = ub; before = buckets[i].count; continue; }
            return (before + (buckets[i].count - before) * (x - lower) / (ub - lower)) / total;
        }
        return before / total;
    };

    Lab.expBounds = function (start, factor, max) {
        const out = [];
        for (let v = start; v <= max * factor; v *= factor) out.push(v);
        return out;
    };
    // Default buckets of the Prometheus Go client (seconds), converted to milliseconds.
    Lab.PROM_DEFAULT_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

    /* ---------- Percentile distribution curve (HDR-style) ---------- */

    // Returns points along x = log10(1 / (1 - p)), so 0 is 0%, 1 is 90%, 2 is 99%, 3 is 99.9% and so on.
    Lab.percentileCurve = function (sorted, steps) {
        const n = sorted.length, xs = [], ys = [], ps = [];
        if (!n) return { x: xs, y: ys, p: ps };
        const xmax = Math.log10(n);
        for (let k = 0; k <= steps; k++) {
            const x = (k / steps) * xmax;
            const p = k === steps ? 1 : 1 - Math.pow(10, -x);
            xs.push(x); ps.push(p); ys.push(Lab.quantile(sorted, p));
        }
        return { x: xs, y: ys, p: ps };
    };

    /* ---------- 1. Averaging percentiles ---------- */

    // g = { n, median, sigma, slowPct }. A slow request takes 8 times longer than a normal one.
    Lab.SLOW_FACTOR = 8;
    Lab.genGroup = function (g, seed) {
        const r = Lab.rng(seed), out = new Float64Array(g.n), slow = g.slowPct / 100;
        for (let i = 0; i < g.n; i++) {
            const med = slow > 0 && r() < slow ? g.median * Lab.SLOW_FACTOR : g.median;
            out[i] = med * Math.exp(g.sigma * Lab.normal(r));
        }
        return out;
    };

    Lab.analyseGroups = function (groups, q, seed) {
        const sets = groups.map((g, i) => Lab.sorted(Lab.genGroup(g, seed + 1000 * (i + 1))));
        const total = sets.reduce((s, a) => s + a.length, 0);
        const pooled = new Float64Array(total);
        let off = 0;
        sets.forEach(a => { pooled.set(a, off); off += a.length; });
        pooled.sort();
        const vals = sets.map(a => Lab.quantile(a, q));
        const w = sets.map(a => a.length);
        const wsum = w.reduce((a, b) => a + b, 0);
        const maxV = pooled[pooled.length - 1];
        const fine = Lab.expBounds(1, 1.05, maxV);
        const mergedProm = sets.map(a => Lab.histogram(a, Lab.PROM_DEFAULT_MS)).reduce(Lab.mergeHistograms);
        const mergedFine = sets.map(a => Lab.histogram(a, fine)).reduce(Lab.mergeHistograms);
        const truth = Lab.quantile(pooled, q);
        const est = [
            { key: 'truth', label: 'True value, from all requests together', value: truth, good: true },
            { key: 'avg', label: 'Average of each group\'s value', value: Lab.mean(vals), good: false },
            { key: 'wavg', label: 'Average weighted by traffic', value: vals.reduce((s, v, i) => s + v * w[i], 0) / wsum, good: false },
            { key: 'max', label: 'Highest group\'s value', value: Math.max(...vals), good: false },
            { key: 'histProm', label: 'Merge histograms with the Prometheus default buckets', value: Lab.bucketQuantile(q, mergedProm), good: true },
            { key: 'histFine', label: 'Merge histograms with fine buckets (5% steps)', value: Lab.bucketQuantile(q, mergedFine), good: true }
        ];
        est.forEach(e => { e.err = e.value - truth; e.errPct = (e.value - truth) / truth; });
        const means = sets.map(a => Lab.mean(a));
        return {
            sets, pooled, truth, groupValues: vals, estimates: est,
            meanTruth: Lab.mean(pooled),
            meanWeighted: means.reduce((s, m, i) => s + m * w[i], 0) / wsum,
            meanUnweighted: Lab.mean(means),
            groupMeans: means,
            histMergeExact: mergedFine.every((b, i) => b.count === Lab.histogram(pooled, fine)[i].count)
        };
    };

    // A small, fixed example: two scenarios with identical per-group p99 values and different combined p99 values.
    // Each group is described as [[value, count], ...].
    Lab.COUNTEREXAMPLE = {
        q: 0.99,
        scenarios: [
            { name: 'Scenario 1', groups: [[[1, 989], [100, 1], [1000, 10]], [[10, 198], [1000, 2]]] },
            { name: 'Scenario 2', groups: [[[1, 989], [100, 11]], [[10, 200]]] }
        ]
    };
    Lab.expand = (pairs) => { const a = []; pairs.forEach(([v, c]) => { for (let i = 0; i < c; i++) a.push(v); }); return Lab.sorted(a); };
    Lab.runCounterexample = function () {
        const ce = Lab.COUNTEREXAMPLE;
        return ce.scenarios.map(s => {
            const sets = s.groups.map(Lab.expand);
            const pooled = Lab.sorted(sets.flatMap(a => Array.from(a)));
            return { name: s.name, perGroup: sets.map(a => ({ n: a.length, p: Lab.quantile(a, ce.q) })), pooled: Lab.quantile(pooled, ce.q), pooledN: pooled.length };
        });
    };

    /* ---------- 2. Coordinated omission ---------- */

    // Adds the extra values HdrHistogram's recordValueWithExpectedInterval would record (see AbstractHistogram.java):
    // for each value above the interval, add value - k*interval for k = 1, 2, ... while that stays >= interval.
    Lab.hdrCorrect = function (values, interval) {
        const out = Array.from(values);
        if (!(interval > 0)) return Lab.sorted(out);
        for (let i = 0; i < values.length; i++) {
            const v = values[i];
            for (let m = v - interval; m >= interval - 1e-9; m -= interval) out.push(m);
        }
        return Lab.sorted(out);
    };

    // A single server that handles one request at a time in arrival order and freezes completely between stallStart and stallStart + stallLen.
    // p: { duration (s), rate (per s), serviceMs, stallStart (s), stallLen (s), jitter (bool), seed }
    Lab.runCO = function (p) {
        const T = 1 / p.rate, n = Math.floor(p.duration * p.rate);
        const t0 = p.stallStart, t1 = p.stallStart + p.stallLen, s0 = p.serviceMs / 1000;
        const service = (rand) => (p.jitter ? Lab.expo(rand, s0) : s0);
        const serve = (start, svc) => {
            if (start >= t0 && start < t1) start = t1;                  // cannot begin during the freeze
            if (start < t0 && start + svc > t0) return start + svc + p.stallLen;   // paused part-way through
            return start + svc;
        };
        // Open loop: requests arrive on a fixed plan and queue behind each other. Latency is measured from the planned time.
        const rOpen = Lab.rng(p.seed), openLat = new Float64Array(n), openT = new Float64Array(n);
        let prevDone = 0;
        for (let i = 0; i < n; i++) {
            const a = i * T, start = Math.max(a, prevDone), done = serve(start, service(rOpen));
            openLat[i] = (done - a) * 1000; openT[i] = a; prevDone = done;
        }
        // Closed loop: one request at a time. The next is sent when the response arrives or at its planned spacing, whichever is later.
        const rClosed = Lab.rng(p.seed), closedLat = [], closedT = [];
        let send = 0;
        while (send < p.duration) {
            const done = serve(send, service(rClosed));
            closedLat.push((done - send) * 1000); closedT.push(send);
            send = Math.max(done, send + T);
        }
        const naiveSorted = Lab.sorted(closedLat);
        const trueSorted = Lab.sorted(openLat);
        const correctedSorted = Lab.hdrCorrect(closedLat, T * 1000);
        return { intended: n, sent: closedLat.length, openLat, openT, closedLat: Float64Array.from(closedLat), closedT: Float64Array.from(closedT), naiveSorted, trueSorted, correctedSorted, T };
    };

    // Exact prediction for the deterministic case when the stall begins on a planned send time and the server is idle then.
    // Latency of the j-th request planned at or after the stall is P + s - j (T - s), until that falls to s.
    Lab.predictTrueQuantile = function (p, q) {
        const T = 1 / p.rate, s = p.serviceMs / 1000, P = p.stallLen, n = Math.floor(p.duration * p.rate);
        const ramp = Math.ceil(P / (T - s));                         // requests with latency above s
        const lat = [];
        for (let j = 0; j < Math.min(ramp, n); j++) lat.push((P + s - j * (T - s)) * 1000);
        const rest = n - lat.length;
        const sorted = Lab.sorted(lat.concat(new Array(Math.max(rest, 0)).fill(s * 1000)));
        return Lab.quantile(sorted, q);
    };

    /* ---------- 3. Fan-out ---------- */

    Lab.fanoutProb = (pSlow, n) => -Math.expm1(n * Math.log1p(-pSlow));      // 1 - (1 - pSlow)^n without cancellation
    Lab.fanoutMC = function (pSlow, n, trials, rand) {
        let hit = 0;
        for (let t = 0; t < trials; t++) for (let k = 0; k < n; k++) if (rand() < pSlow) { hit++; break; }
        const p = hit / trials;
        return { p, se: Math.sqrt(p * (1 - p) / trials), trials };
    };
    // The p-quantile of the slowest of n independent identical calls equals the p^(1/n) quantile of one call.
    Lab.maxQuantileSingleP = (p, n) => Math.pow(p, 1 / n);
    Lab.fanoutLatencyMC = function (median, sigma, n, trials, rand) {
        const maxes = new Float64Array(trials);
        for (let t = 0; t < trials; t++) {
            let m = 0;
            for (let k = 0; k < n; k++) { const v = median * Math.exp(sigma * Lab.normal(rand)); if (v > m) m = v; }
            maxes[t] = m;
        }
        maxes.sort();
        return maxes;
    };

    /* ---------- Self-check: known results and exact identities ---------- */

    Lab.selfCheck = function () {
        const out = [];
        const add = (name, source, got, expected, tol, fmt) => {
            const pass = Math.abs(got - expected) <= tol;
            out.push({ name, source, got, expected, tol, pass, fmt: fmt || ((x) => String(Math.round(x * 1e6) / 1e6)) });
        };
        const seq100 = Lab.sorted(Array.from({ length: 100 }, (_, i) => i + 1));
        add('Nearest-rank 99th percentile of 1 to 100', 'Definition (nearest rank)', Lab.quantile(seq100, 0.99), 99, 0);
        add('Nearest-rank median of 1 to 100', 'Definition (nearest rank)', Lab.quantile(seq100, 0.5), 50, 0);
        add('100th percentile is the maximum', 'Definition (nearest rank)', Lab.quantile(seq100, 1), 100, 0);

        add('Fan-out: 100 servers, 1% slow each, share of requests slow', 'Dean and Barroso, The Tail at Scale, CACM 2013: "63%"', Lab.fanoutProb(0.01, 100), 0.63, 0.005, (x) => (x * 100).toFixed(2) + '%');
        add('Fan-out: 2,000 servers, 1 in 10,000 slow each', 'Dean and Barroso, The Tail at Scale: "almost one in five"', Lab.fanoutProb(1e-4, 2000), 0.2, 0.02, (x) => (x * 100).toFixed(2) + '%');
        const mc = Lab.fanoutMC(0.01, 100, 40000, Lab.rng(7));
        add('Fan-out: simulation agrees with the formula (within 4 standard errors)', 'Exact identity 1 - (1 - p)^n', mc.p, Lab.fanoutProb(0.01, 100), 4 * mc.se, (x) => (x * 100).toFixed(2) + '%');

        const docBuckets = (v) => Lab.histogram(Lab.sorted(new Array(1000).fill(v)), [100, 200, 300, 450]);
        add('Prometheus docs: all requests at 220 ms, p95 estimate with buckets 100/200/300/450 ms', 'prometheus.io/docs/practices/histograms: "295ms"', Lab.bucketQuantile(0.95, docBuckets(220)), 295, 0.001, (x) => x.toFixed(1) + ' ms');
        add('Prometheus docs: all requests at 320 ms, same buckets', 'prometheus.io/docs/practices/histograms: "443ms"', Lab.bucketQuantile(0.95, docBuckets(320)), 443, 0.6, (x) => x.toFixed(1) + ' ms');
        const hand = [{ ub: 1, count: 10 }, { ub: 2, count: 30 }, { ub: Infinity, count: 30 }];
        add('Bucket quantile worked by hand: median of 10 / 20 / 0 in buckets (0,1] (1,2] +Inf', 'BucketQuantile in promql/quantile.go', Lab.bucketQuantile(0.5, hand), 1.25, 1e-12);
        const inf = [{ ub: 1, count: 10 }, { ub: 2, count: 20 }, { ub: Infinity, count: 40 }];
        add('A quantile in the +Inf bucket returns the highest finite bound', 'BucketQuantile in promql/quantile.go', Lab.bucketQuantile(0.99, inf), 2, 0);

        add('Inverse normal at 0.975', 'Standard normal table: 1.959964', Lab.invNormal(0.975), 1.959964, 1e-6);
        add('Inverse normal at 0.99', 'Standard normal table: 2.326348', Lab.invNormal(0.99), 2.326348, 1e-6);
        add('Inverse normal at 0.999', 'Standard normal table: 3.090232', Lab.invNormal(0.999), 3.090232, 1e-6);

        // The slowest of n calls: its p-quantile is the p^(1/n) quantile of one call.
        const med = 100, sg = 0.5, nn = 10;
        const maxes = Lab.fanoutLatencyMC(med, sg, nn, 60000, Lab.rng(11));
        const simMedian = Lab.quantile(maxes, 0.5);
        const exactMedian = Lab.lognormalQuantile(med, sg, Lab.maxQuantileSingleP(0.5, nn));
        add('Slowest of 10 calls: simulated median vs exact (within 1.5%)', 'Exact identity: P(max <= x) = F(x)^n', simMedian, exactMedian, exactMedian * 0.015, (x) => x.toFixed(1) + ' ms');

        const hdr = Lab.hdrCorrect([5002], 10);
        add('HdrHistogram correction adds 499 values for 5002 ms at a 10 ms interval', 'AbstractHistogram.recordSingleValueWithExpectedInterval', hdr.length - 1, 499, 0);
        add('Smallest value the correction adds is 12 ms', 'AbstractHistogram.recordSingleValueWithExpectedInterval', hdr[0], 12, 1e-6);

        const co = { duration: 60, rate: 100, serviceMs: 2, stallStart: 30, stallLen: 5, jitter: false, seed: 1 };
        const r = Lab.runCO(co);
        add('Coordinated omission: naive p99 is the service time', 'Model: one slow sample among thousands', Lab.quantile(r.naiveSorted, 0.99), 2, 1e-6, (x) => x.toFixed(2) + ' ms');
        add('Coordinated omission: true p99 matches the closed-form prediction', 'Derived: latency of the j-th planned request is P + s - j(T - s)', Lab.quantile(r.trueSorted, 0.99), Lab.predictTrueQuantile(co, 0.99), 0.01, (x) => x.toFixed(1) + ' ms');
        add('Coordinated omission: true p99 is about 4522 ms', 'Hand calculation: 5002 - 60 x 8 = 4522', Lab.quantile(r.trueSorted, 0.99), 4522, 0.5, (x) => x.toFixed(1) + ' ms');
        add('Coordinated omission: planned requests missing from the naive run', 'Counted by hand: 3,000 before the stall + 1 stalled + 2,500 after = 5,501 sent of 6,000', r.intended - r.sent, 499, 0, (x) => String(Math.round(x)));
        add('HdrHistogram correction brings the naive p99 close to the truth (within 4%)', 'Correction ignores queue drain after the stall, so it is approximate', Lab.quantile(r.correctedSorted, 0.99), 4522, 4522 * 0.04, (x) => x.toFixed(1) + ' ms');

        const ce = Lab.runCounterexample();
        add('Same p99 in every group, different combined p99: group 1 matches', 'Counterexample in this tool', ce[0].perGroup[0].p, ce[1].perGroup[0].p, 0);
        add('Same p99 in every group, different combined p99: group 2 matches', 'Counterexample in this tool', ce[0].perGroup[1].p, ce[1].perGroup[1].p, 0);
        out.push({ name: 'Same group p99s, yet the combined p99 differs (' + ce[0].pooled + ' vs ' + ce[1].pooled + ')', source: 'Counterexample in this tool', got: ce[0].pooled, expected: ce[1].pooled, tol: 0, pass: ce[0].pooled !== ce[1].pooled, fmt: (x) => String(x) });

        const a = Lab.sorted(Lab.genGroup({ n: 3000, median: 50, sigma: 0.5, slowPct: 1 }, 5)), b = Lab.sorted(Lab.genGroup({ n: 800, median: 90, sigma: 0.6, slowPct: 3 }, 6));
        const both = Lab.sorted(Array.from(a).concat(Array.from(b)));
        const bounds = Lab.expBounds(1, 1.05, both[both.length - 1]);
        const merged = Lab.mergeHistograms(Lab.histogram(a, bounds), Lab.histogram(b, bounds));
        const direct = Lab.histogram(both, bounds);
        add('Merging two histograms equals the histogram of all values (every bucket)', 'Mergeable by adding counts (Prometheus docs; DDSketch, PVLDB 2019)', merged.filter((x, i) => x.count !== direct[i].count).length, 0, 0, (x) => x + ' buckets differ');
        const wm = (Lab.mean(a) * a.length + Lab.mean(b) * b.length) / (a.length + b.length);
        add('Means do add up: traffic-weighted mean of group means equals the overall mean', 'Arithmetic', wm, Lab.mean(both), 1e-9);
        return out;
    };

    // Values that an independent implementation (verification/verify.py) recomputes and compares.
    Lab.exportValues = function () {
        const O = { generator: 'Why your dashboard lies', version: 1 };
        const r = Lab.rng(99), raw = [];
        for (let i = 0; i < 5000; i++) raw.push(Math.exp(3 + 0.9 * Lab.normal(r)));
        const sorted = Lab.sorted(raw);
        O.raw = raw; O.qs = [0.01, 0.5, 0.9, 0.95, 0.99, 0.999, 1];
        O.jsQuantiles = O.qs.map(q => Lab.quantile(sorted, q));
        O.layouts = [Lab.PROM_DEFAULT_MS.slice(), [10, 20, 40, 80, 160, 320, 640], Lab.expBounds(1, 1.05, sorted[sorted.length - 1])];
        O.jsBucket = O.layouts.map(b => { const h = Lab.histogram(sorted, b); return [0.5, 0.9, 0.95, 0.99, 0.999].map(q => Lab.bucketQuantile(q, h)); });
        O.jsCounts = O.layouts.map(b => Lab.histogram(sorted, b).map(x => x.count));
        O.pgrid = [1e-9, 1e-6, 1e-4, 0.001, 0.01, 0.02425, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.97575, 0.99, 0.999, 0.9999, 0.999999, 1 - 1e-9];
        O.jsInv = O.pgrid.map(Lab.invNormal);
        const co = { duration: 60, rate: 100, serviceMs: 2, stallStart: 30, stallLen: 5, jitter: false, seed: 1 };
        const c = Lab.runCO(co), qs2 = [0.5, 0.9, 0.99, 0.999, 1];
        O.co = co; O.coQs = qs2;
        O.coNaive = qs2.map(q => Lab.quantile(c.naiveSorted, q)); O.coTrue = qs2.map(q => Lab.quantile(c.trueSorted, q)); O.coCorr = qs2.map(q => Lab.quantile(c.correctedSorted, q));
        O.coCounts = [c.intended, c.sent, c.naiveSorted.length, c.trueSorted.length, c.correctedSorted.length];
        O.coMeans = [Lab.mean(c.naiveSorted), Lab.mean(c.trueSorted), Lab.mean(c.correctedSorted)];
        const groups = [{ n: 6000, median: 40, sigma: 0.4, slowPct: 0 }, { n: 800, median: 120, sigma: 0.7, slowPct: 4 }, { n: 2500, median: 60, sigma: 0.5, slowPct: 1 }];
        const an = Lab.analyseGroups(groups, 0.99, 321);
        O.groups = an.sets.map(a => Array.from(a));
        O.jsEst = an.estimates.map(e => [e.key, e.value]);
        O.jsMean = [an.meanTruth, an.meanWeighted, an.meanUnweighted];
        O.fan = [[0.01, 100], [1e-4, 2000], [0.001, 50], [0.0001, 1], [0.1, 7]].map(([p, n]) => [p, n, Lab.fanoutProb(p, n)]);
        return O;
    };

    root.Lab = Lab;
    if (typeof module !== 'undefined' && module.exports) module.exports = Lab;
})(typeof globalThis !== 'undefined' ? globalThis : this);
