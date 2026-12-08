/* Resilience simulator engine. A discrete-event model of clients, an API and one dependency.
 * Pure JavaScript with no DOM access, so it can be tested on its own.
 *
 * The model:
 *   clients --(timeout, retries)--> API (limited workers, optional queue limit)
 *   API worker --(optional timeout, circuit breaker)--> dependency (limited servers)
 * Each API worker stays busy while it waits for the dependency. Service times are exponential.
 */
(function (root) {
    'use strict';

    const DEFAULTS = {
        seed: 42,
        duration: 180,
        rate: 300,             // new requests per second
        trigger: 'spike',      // none | spike | slow | errors
        trigStart: 40,
        trigDur: 10,
        trigMag: 1.5,          // spike: rate multiplier, slow: latency multiplier, errors: percent of calls that fail
        apiWorkers: 60,
        depServers: 20,
        depLatencyMs: 50,
        clientTimeoutMs: 1000,
        retries: 3,
        backoff: 'none',       // none | fixed | exp
        backoffBaseMs: 100,
        jitter: false,
        retryBudgetPct: 0,     // 0 = unlimited retries
        apiDepTimeoutMs: 0,    // 0 = the API waits as long as it takes
        breaker: false,
        brThresholdPct: 50,
        brMinReq: 20,
        brWindowSec: 10,
        brOpenSec: 5,
        brProbes: 3,
        queueLimit: 0,         // 0 = unlimited queue
        staleMs: 0,            // 0 = never drop old queued requests
        cancel: false          // skip work for clients that have already given up
    };

    const RANGES = {
        seed: [0, 1e9, true], duration: [30, 300, true], rate: [1, 1500, false],
        trigStart: [0, 280, false], trigDur: [1, 200, false], trigMag: [0, 100, false],
        apiWorkers: [1, 2000, true], depServers: [1, 1000, true], depLatencyMs: [1, 5000, false],
        clientTimeoutMs: [50, 60000, false], retries: [0, 6, true], backoffBaseMs: [1, 10000, false],
        retryBudgetPct: [0, 100, false], apiDepTimeoutMs: [0, 60000, false],
        brThresholdPct: [1, 100, false], brMinReq: [1, 1000, true], brWindowSec: [1, 60, true],
        brOpenSec: [1, 120, true], brProbes: [1, 50, true], queueLimit: [0, 100000, true], staleMs: [0, 60000, false]
    };

    function validate(input) {
        const p = Object.assign({}, DEFAULTS, input || {});
        for (const [k, [lo, hi, int]] of Object.entries(RANGES)) {
            let v = Number(p[k]);
            if (!isFinite(v)) v = DEFAULTS[k];
            v = Math.min(hi, Math.max(lo, v));
            p[k] = int ? Math.round(v) : v;
        }
        if (!['none', 'spike', 'slow', 'errors'].includes(p.trigger)) p.trigger = 'none';
        if (!['none', 'fixed', 'exp'].includes(p.backoff)) p.backoff = 'none';
        p.jitter = !!p.jitter; p.breaker = !!p.breaker; p.cancel = !!p.cancel;
        if (p.trigger === 'spike') p.trigMag = Math.max(p.trigMag, 0.1);
        if (p.trigger === 'slow') p.trigMag = Math.max(p.trigMag, 1);
        if (p.trigger === 'errors') p.trigMag = Math.min(p.trigMag, 100);
        return p;
    }

    function mulberry32(a) {
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // Binary min-heap of events ordered by time, then insertion order.
    class Heap {
        constructor() { this.a = []; }
        get size() { return this.a.length; }
        push(e) {
            const a = this.a; let i = a.length; a.push(e);
            while (i > 0) {
                const par = (i - 1) >> 1;
                if (Heap.less(a[par], e)) break;
                a[i] = a[par]; i = par;
            }
            a[i] = e;
        }
        pop() {
            const a = this.a, top = a[0], last = a.pop();
            if (a.length) {
                let i = 0; const n = a.length;
                for (;;) {
                    let c = 2 * i + 1;
                    if (c >= n) break;
                    if (c + 1 < n && Heap.less(a[c + 1], a[c])) c++;
                    if (Heap.less(last, a[c])) break;
                    a[i] = a[c]; i = c;
                }
                a[i] = last;
            }
            return top;
        }
        static less(x, y) { return x.t < y.t || (x.t === y.t && x.s < y.s); }
    }

    class Queue {
        constructor() { this.a = []; this.h = 0; }
        get length() { return this.a.length - this.h; }
        push(x) { this.a.push(x); }
        shift() {
            const x = this.a[this.h++];
            if (this.h > 2048 && this.h * 2 > this.a.length) { this.a = this.a.slice(this.h); this.h = 0; }
            return x;
        }
    }

    function percentile(sorted, q) {
        if (!sorted.length) return NaN;
        const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
        return sorted[i];
    }

    const EVENT_CAP = 6000000;

    function run(input) {
        const p = validate(input);
        const N = p.duration;
        const arrRng = mulberry32(p.seed);
        const svcRng = mulberry32(p.seed + 7919);
        const miscRng = mulberry32(p.seed + 104729);
        const expo = (rng, mean) => -Math.log(1 - rng()) * mean;

        const mk = () => new Float64Array(N);
        const S = {
            offered: mk(), attempts: mk(), goodput: mk(), failed: mk(), timeouts: mk(), shed: mk(), stale: mk(),
            breakerRej: mk(), depErr: mk(), apiTimeouts: mk(), wasted: mk(), cancelled: mk(), depServed: mk(),
            apiQueue: mk(), depQueue: mk(), apiBusy: mk(), depBusy: mk(), breaker: mk()
        };
        const lats = Array.from({ length: N }, () => []);
        const coN = mk(), coOk = mk(), coFail = mk();
        const sec = (t) => Math.min(N - 1, Math.floor(t));
        const breakerEvents = [];

        const trigEnd = p.trigStart + p.trigDur;
        const trigActive = (t) => p.trigger !== 'none' && t >= p.trigStart && t < trigEnd;
        const rateAt = (t) => p.rate * (p.trigger === 'spike' && trigActive(t) ? p.trigMag : 1);
        const slowAt = (t) => (p.trigger === 'slow' && trigActive(t) ? p.trigMag : 1);
        const errAt = (t) => (p.trigger === 'errors' && trigActive(t) ? p.trigMag / 100 : 0);
        const rateMax = p.rate * (p.trigger === 'spike' ? Math.max(1, p.trigMag) : 1);

        const heap = new Heap();
        let seq = 0, t = 0, events = 0, capped = false;
        const schedule = (time, ty, a, x) => heap.push({ t: time, s: seq++, ty, a, x });

        // State
        const apiQ = new Queue(), depQ = new Queue();
        let apiBusy = 0, depBusy = 0, tokens = 5, reqId = 0;
        const W = p.apiWorkers, D = p.depServers;
        const timeoutSec = p.clientTimeoutMs / 1000;

        // Circuit breaker
        const winN = p.brWindowSec;
        const wOk = new Float64Array(winN), wFail = new Float64Array(winN);
        const br = { state: 0, openUntil: 0, halfStart: 0, halfIn: 0, halfOk: 0, lastSec: 0, opens: 0 };
        function brRoll() {
            const s = Math.floor(t);
            if (s - br.lastSec >= winN) { wOk.fill(0); wFail.fill(0); br.lastSec = s; return; }
            while (br.lastSec < s) { br.lastSec++; const i = br.lastSec % winN; wOk[i] = 0; wFail[i] = 0; }
        }
        function brOpen() {
            br.state = 1; br.openUntil = t + p.brOpenSec; br.opens++;
            breakerEvents.push({ t, state: 'open' });
        }
        function brClose() {
            br.state = 0; wOk.fill(0); wFail.fill(0); br.lastSec = Math.floor(t);
            breakerEvents.push({ t, state: 'closed' });
        }
        function breakerAllow(a) {
            if (!p.breaker || br.state === 0) return true;
            if (br.state === 1) {
                if (t < br.openUntil) return false;
                br.state = 2; br.halfStart = t; br.halfIn = 0; br.halfOk = 0;
                breakerEvents.push({ t, state: 'half-open' });
            }
            if (t - br.halfStart > p.brOpenSec * 2) { brOpen(); return false; }   // probes never reported back
            if (br.halfIn < p.brProbes) { br.halfIn++; a.probe = true; return true; }
            return false;
        }
        function breakerRecord(ok, a) {
            if (!p.breaker) return;
            if (br.state === 0) {
                brRoll();
                const i = Math.floor(t) % winN;
                if (ok) wOk[i]++; else wFail[i]++;
                let o = 0, f = 0;
                for (let k = 0; k < winN; k++) { o += wOk[k]; f += wFail[k]; }
                if (o + f >= p.brMinReq && f / (o + f) * 100 >= p.brThresholdPct) brOpen();
            } else if (a && a.probe) {
                a.probe = false;
                if (!ok) brOpen();
                else if (++br.halfOk >= p.brProbes) brClose();
            }
        }

        function budgetAllows() {
            if (p.retryBudgetPct <= 0) return true;
            if (tokens >= 1) { tokens -= 1; return true; }
            return false;
        }
        function backoffSec(n) {
            if (p.backoff === 'none') return 0.0001;
            let ms = p.backoff === 'fixed' ? p.backoffBaseMs : p.backoffBaseMs * Math.pow(2, n - 1);
            if (p.jitter) ms *= miscRng();
            return Math.max(ms, 0.1) / 1000;
        }

        // Client side
        function newAttempt(req) {
            return { req, tSend: 0, clientDone: false, stage: 0, apiReleased: false, depAbandoned: false, apiTimedOut: false, probe: false, apiTimerOff: false };
        }
        function sendAttempt(a) {
            a.tSend = t;
            S.attempts[sec(t)]++;
            schedule(t + timeoutSec, 'cto', a);
            if (apiBusy < W) { apiBusy++; startApi(a); }
            else if (p.queueLimit > 0 && apiQ.length >= p.queueLimit) { S.shed[sec(t)]++; a.stage = 5; schedule(t + 0.001, 'resp', a); }
            else { a.stage = 1; apiQ.push(a); }
        }
        function succeed(req) {
            if (req.done) return;
            req.done = true;
            const s = sec(t);
            S.goodput[s]++;
            lats[s].push((t - req.t0) * 1000);
            coOk[sec(req.t0)]++;
        }
        function failAttempt(a) {
            const req = a.req;
            req.n++;
            if (req.n <= p.retries && budgetAllows()) schedule(t + backoffSec(req.n), 'retry', req);
            else { req.done = true; S.failed[sec(t)]++; coFail[sec(req.t0)]++; }
        }
        function respond(a, ok) {
            if (a.clientDone) return;
            a.clientDone = true;
            if (ok) succeed(a.req); else failAttempt(a);
        }

        // API side
        function releaseApi(a) {
            if (a.apiReleased) return;
            a.apiReleased = true;
            apiBusy--;
            pumpApi();
        }
        function pumpApi() {
            while (apiBusy < W && apiQ.length) { const a = apiQ.shift(); apiBusy++; startApi(a); }
        }
        function startApi(a) {
            a.stage = 2;
            if (a.clientDone && p.cancel) { S.cancelled[sec(t)]++; a.apiReleased = true; apiBusy--; a.stage = 5; return; }
            if (p.staleMs > 0 && (t - a.tSend) * 1000 > p.staleMs) {
                S.stale[sec(t)]++; a.apiReleased = true; apiBusy--; a.stage = 5; schedule(t + 0.001, 'resp', a); return;
            }
            if (!breakerAllow(a)) {
                S.breakerRej[sec(t)]++; a.apiReleased = true; apiBusy--; a.stage = 5; schedule(t + 0.001, 'resp', a); return;
            }
            if (p.apiDepTimeoutMs > 0) schedule(t + p.apiDepTimeoutMs / 1000, 'apiTO', a);
            if (depBusy < D) startDep(a); else { a.stage = 3; depQ.push(a); }
        }

        // Dependency side
        function startDep(a) {
            depBusy++;
            a.stage = 4;
            let svc = expo(svcRng, (p.depLatencyMs / 1000) * slowAt(t));
            let err = false;
            const ef = errAt(t);
            if (ef > 0 && miscRng() < ef) err = true;   // a failing call still takes as long as a normal one
            schedule(t + svc, 'depDone', a, err);
        }
        function pumpDep() {
            while (depBusy < D && depQ.length) {
                const a = depQ.shift();
                if (a.depAbandoned && p.cancel) {
                    S.cancelled[sec(t)]++;
                    if (a.probe) { a.probe = false; br.halfIn = Math.max(0, br.halfIn - 1); }
                    continue;
                }
                startDep(a);
            }
        }

        // Kick off arrivals and the per-second sampler
        schedule(expo(arrRng, 1 / rateMax), 'arrive');
        schedule(0.9999, 'tick', null, 0);

        while (heap.size) {
            if (heap.a[0].t >= N) break;
            if (++events > EVENT_CAP) { capped = true; break; }
            const ev = heap.pop();
            t = ev.t;
            switch (ev.ty) {
                case 'arrive': {
                    schedule(t + expo(arrRng, 1 / rateMax), 'arrive');
                    if (arrRng() < rateAt(t) / rateMax) {
                        const req = { id: reqId++, t0: t, n: 0, done: false };
                        const s = sec(t);
                        S.offered[s]++; coN[s]++;
                        if (p.retryBudgetPct > 0) tokens = Math.min(20, tokens + p.retryBudgetPct / 100);
                        sendAttempt(newAttempt(req));
                    }
                    break;
                }
                case 'retry': sendAttempt(newAttempt(ev.a)); break;
                case 'resp': respond(ev.a, false); break;
                case 'cto': {
                    const a = ev.a;
                    if (a.clientDone) break;
                    a.clientDone = true;
                    S.timeouts[sec(t)]++;
                    if (p.cancel && (a.stage === 3 || a.stage === 4)) { a.depAbandoned = true; releaseApi(a); }
                    failAttempt(a);
                    break;
                }
                case 'apiTO': {
                    const a = ev.a;
                    if (a.apiReleased || a.stage === 5 || a.apiTimerOff) break;
                    a.apiTimedOut = true;
                    S.apiTimeouts[sec(t)]++;
                    breakerRecord(false, a);
                    a.depAbandoned = true;
                    releaseApi(a);
                    respond(a, false);
                    break;
                }
                case 'depDone': {
                    const a = ev.a;
                    depBusy--;
                    S.depServed[sec(t)]++;
                    if (!a.apiReleased) {
                        a.stage = 5;
                        a.apiTimerOff = true;
                        breakerRecord(!ev.x, a);
                        if (ev.x) S.depErr[sec(t)]++;
                        if (a.clientDone) S.wasted[sec(t)]++;
                        releaseApi(a);
                        respond(a, !ev.x);
                    } else {
                        S.wasted[sec(t)]++;
                    }
                    pumpDep();
                    break;
                }
                case 'tick': {
                    const s = ev.x;
                    if (s < N) {
                        S.apiQueue[s] = apiQ.length; S.depQueue[s] = depQ.length;
                        S.apiBusy[s] = apiBusy; S.depBusy[s] = depBusy; S.breaker[s] = br.state;
                        schedule(s + 1.9999, 'tick', null, s + 1);
                    }
                    break;
                }
            }
        }

        // ---- Post-processing ----
        const p50 = mk(), p95 = mk(), p99 = mk();
        const all = [];
        for (let s = 0; s < N; s++) {
            const arr = lats[s].sort((x, y) => x - y);
            p50[s] = percentile(arr, 0.5); p95[s] = percentile(arr, 0.95); p99[s] = percentile(arr, 0.99);
            for (let k = 0; k < arr.length; k++) all.push(arr[k]);
        }
        all.sort((x, y) => x - y);

        const maxBackoff = p.backoff === 'none' ? 0 : (p.backoff === 'fixed' ? p.backoffBaseMs : p.backoffBaseMs * Math.pow(2, Math.max(0, p.retries - 1))) / 1000;
        const horizon = Math.min(N - 1, Math.ceil((p.retries + 1) * timeoutSec + p.retries * maxBackoff + 1));
        const served = new Float64Array(N);       // share of users arriving in each second who were eventually served
        for (let s = 0; s < N; s++) served[s] = (s < N - horizon && coN[s] > 0) ? coOk[s] / coN[s] : NaN;

        const sum = (a) => { let x = 0; for (let i = 0; i < a.length; i++) x += a[i]; return x; };
        const arrivals = sum(S.offered), attempts = sum(S.attempts), ok = sum(coOk), failed = sum(coFail);
        const depServed = sum(S.depServed), wasted = sum(S.wasted);

        // Recovery: first second after the trigger ends from which 5 seconds in a row are at least 95% served.
        const summary = {
            arrivals, attempts, successes: ok, failures: failed, unresolved: Math.max(0, arrivals - ok - failed),
            successRate: ok + failed > 0 ? ok / (ok + failed) : NaN,
            amplification: arrivals > 0 ? attempts / arrivals : NaN,
            wastedPct: depServed > 0 ? wasted / depServed : 0,
            p50: percentile(all, 0.5), p95: percentile(all, 0.95), p99: percentile(all, 0.99),
            breakerOpens: br.opens, shed: sum(S.shed), stale: sum(S.stale), breakerRejected: sum(S.breakerRej),
            timeouts: sum(S.timeouts), apiTimeouts: sum(S.apiTimeouts), depErrors: sum(S.depErr), cancelled: sum(S.cancelled),
            maxApiBusy: Math.max(...S.apiBusy), maxDepBusy: Math.max(...S.depBusy),
            maxApiQueue: Math.max(...S.apiQueue), maxDepQueue: Math.max(...S.depQueue),
            minServed: NaN, degraded: false, recovery: 'n/a', recoverySec: null, degradedSeconds: 0
        };
        let degradedSeconds = 0;
        for (let s = 0; s < N; s++) if (served[s] < 0.9) degradedSeconds++;
        summary.degradedSeconds = degradedSeconds;
        if (p.trigger !== 'none') {
            // Seconds before validEnd have complete outcomes. A second counts as "bad" if fewer than 90% of users were served.
            const validEnd = Math.max(0, N - horizon);
            let firstBad = -1, lastBad = -1, mn = 1;
            for (let s = Math.floor(p.trigStart); s < validEnd; s++) {
                if (!isNaN(served[s])) mn = Math.min(mn, served[s]);
                if (served[s] < 0.9) { if (firstBad < 0) firstBad = s; lastBad = s; }
            }
            summary.minServed = mn;
            summary.degraded = firstBad >= 0;
            if (!summary.degraded) summary.recovery = 'not affected';
            else if (trigEnd > validEnd - 10) summary.recovery = 'unknown';
            else if (validEnd - 1 - lastBad >= 5) { summary.recovery = 'recovered'; summary.recoverySec = Math.max(0, lastBad + 1 - trigEnd); }
            else summary.recovery = 'not recovered';
        }

        return {
            params: p, seconds: N, series: Object.assign({}, S, { p50, p95, p99, served }),
            summary, breakerEvents, capped, events, trigEnd
        };
    }

    const PRESETS = {
        retrystorm: {
            label: 'Retry storm',
            blurb: 'A short traffic bump pushes the dependency just past its limit. Clients time out and retry straight away, so the extra load keeps the system overloaded even after the bump has ended.',
            params: { rate: 300, trigger: 'spike', trigStart: 40, trigDur: 10, trigMag: 1.5, retries: 3, backoff: 'none', jitter: false, retryBudgetPct: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false, apiDepTimeoutMs: 0 }
        },
        slowdep: {
            label: 'Slow dependency',
            blurb: 'The dependency becomes eight times slower for 30 seconds. API workers pile up waiting for it, and every other request suffers as well.',
            params: { rate: 150, trigger: 'slow', trigStart: 40, trigDur: 30, trigMag: 8, retries: 2, backoff: 'none', jitter: false, retryBudgetPct: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false, apiDepTimeoutMs: 0 }
        },
        spike: {
            label: 'Traffic spike',
            blurb: 'Traffic triples for 20 seconds, far beyond what the dependency can serve. No retries, so you can see the raw effect of overload.',
            params: { rate: 150, trigger: 'spike', trigStart: 40, trigDur: 20, trigMag: 3, retries: 0, backoff: 'none', jitter: false, retryBudgetPct: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false, apiDepTimeoutMs: 0 }
        },
        errors: {
            label: 'Dependency errors',
            blurb: 'Seven in ten calls to the dependency fail for 30 seconds. Retries make a bad situation worse.',
            params: { rate: 200, trigger: 'errors', trigStart: 40, trigDur: 30, trigMag: 70, retries: 3, backoff: 'none', jitter: false, retryBudgetPct: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false, apiDepTimeoutMs: 0 }
        },
        healthy: {
            label: 'Healthy system',
            blurb: 'Nothing goes wrong. Use this to see what normal looks like before you break things.',
            params: { rate: 200, trigger: 'none', retries: 1, backoff: 'none', jitter: false, retryBudgetPct: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false, apiDepTimeoutMs: 0 }
        }
    };

    const api = { DEFAULTS, RANGES, PRESETS, validate, run };
    root.Sim = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
