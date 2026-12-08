/* Resilience Patterns Simulator: interface. The engine is in sim.js. No network access. */
(() => {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const NS = 'http://www.w3.org/2000/svg';

    function h(tag, props, ...kids) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v === undefined || v === null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k === 'value') el.value = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const kid of kids.flat()) if (kid != null) el.append(kid);
        return el;
    }
    function sv(tag, attrs, text) {
        const el = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
        if (text != null) el.textContent = text;
        return el;
    }

    const D = Sim.DEFAULTS;

    /* ---------- Control definitions ---------- */

    const TRIG_LABEL = { spike: 'Traffic multiplier', slow: 'Dependency slowdown', errors: 'Calls that fail', none: 'Size' };
    const TRIG_UNIT = { spike: '×', slow: '×', errors: '%', none: '' };
    const hasTrigger = (p) => p.trigger !== 'none';
    const retrying = (p) => p.retries > 0;

    const SAFEGUARDS = [
        { title: 'Client timeout', why: 'How long a client waits before it gives up on an attempt.', fields: [
            { k: 'clientTimeoutMs', label: 'Give up after', unit: 'ms', min: 50, step: 50 }] },
        { title: 'Retries', why: 'Try again after a failure. Helps with short blips, but adds load when the dependency is struggling.', fields: [
            { k: 'retries', label: 'Retries per request', min: 0, max: 6, step: 1 },
            { k: 'backoff', label: 'Wait between retries', type: 'select', options: [['none', 'No wait'], ['fixed', 'Fixed wait'], ['exp', 'Doubling wait']], needs: retrying },
            { k: 'backoffBaseMs', label: 'Base wait', unit: 'ms', min: 1, step: 10, needs: (p) => retrying(p) && p.backoff !== 'none' },
            { k: 'jitter', label: 'Add random jitter', type: 'check', needs: (p) => retrying(p) && p.backoff !== 'none' },
            { k: 'retryBudgetPct', label: 'Retry budget', small: '0 means unlimited', unit: '%', min: 0, max: 100, step: 1, needs: retrying }] },
        { title: 'Timeout on the dependency call', why: 'The API stops waiting for the dependency after this long and frees its worker.', fields: [
            { k: 'apiDepTimeoutMs', label: 'API gives up after', small: '0 means wait for ever', unit: 'ms', min: 0, step: 50 }] },
        { title: 'Circuit breaker', why: 'Stops calling the dependency for a while when too many calls fail, then sends a few probe calls.', fields: [
            { k: 'breaker', label: 'Use a circuit breaker', type: 'check' },
            { k: 'brThresholdPct', label: 'Open when failures reach', unit: '%', min: 1, max: 100, step: 1, needs: (p) => p.breaker },
            { k: 'brMinReq', label: 'Needs at least', small: 'calls in the window', min: 1, step: 1, needs: (p) => p.breaker },
            { k: 'brWindowSec', label: 'Measured over', unit: 's', min: 1, max: 60, step: 1, needs: (p) => p.breaker },
            { k: 'brOpenSec', label: 'Stays open for', unit: 's', min: 1, max: 120, step: 1, needs: (p) => p.breaker },
            { k: 'brProbes', label: 'Probe calls', min: 1, max: 50, step: 1, needs: (p) => p.breaker }] },
        { title: 'Queue limits (load shedding)', why: 'Say no quickly instead of making people wait in a long line.', fields: [
            { k: 'queueLimit', label: 'Most requests allowed to wait', small: '0 means unlimited', min: 0, step: 10 },
            { k: 'staleMs', label: 'Drop requests waiting longer than', small: '0 means never', unit: 'ms', min: 0, step: 50 }] },
        { title: 'Cancel abandoned work', why: 'Skip requests whose client has already given up, instead of doing the work for nobody.', fields: [
            { k: 'cancel', label: 'Skip abandoned requests', type: 'check' }] }
    ];
    const SETTINGS = [
        { title: 'What goes wrong', why: 'The trigger and when it happens.', fields: [
            { k: 'trigger', label: 'Trigger', type: 'select', options: [['spike', 'Traffic spike'], ['slow', 'Slow dependency'], ['errors', 'Dependency errors'], ['none', 'Nothing goes wrong']] },
            { k: 'trigStart', label: 'Starts at', unit: 's', min: 0, step: 5, needs: hasTrigger },
            { k: 'trigDur', label: 'Lasts', unit: 's', min: 1, step: 5, needs: hasTrigger },
            { k: 'trigMag', label: (p) => TRIG_LABEL[p.trigger], unit: (p) => TRIG_UNIT[p.trigger], min: 0, step: 0.5, needs: hasTrigger }] },
        { title: 'Load and run', why: 'How much traffic, for how long.', fields: [
            { k: 'rate', label: 'New requests per second', min: 1, step: 10 },
            { k: 'duration', label: 'Run length', unit: 's', min: 30, max: 300, step: 10 },
            { k: 'seed', label: 'Random seed', small: 'Same seed, same traffic', min: 0, step: 1 }] },
        { title: 'System size', why: 'What the system can handle when healthy.', fields: [
            { k: 'apiWorkers', label: 'API workers', min: 1, step: 5 },
            { k: 'depServers', label: 'Dependency servers', min: 1, step: 5 },
            { k: 'depLatencyMs', label: 'Dependency response time', unit: 'ms', min: 1, step: 5 }] }
    ];

    /* ---------- State ---------- */

    let params = Object.assign({}, D, Sim.PRESETS.retrystorm.params);
    let presetKey = 'retrystorm';
    let result = null;
    let baseline = null;     // { params, result }
    let runTimer = 0;
    const inputs = {};       // key -> { el, field }

    /* ---------- Formatting ---------- */

    const pct = (x) => (isFinite(x) ? (x >= 0.9 && x < 1 ? (x * 100).toFixed(1) : Math.round(x * 100)) + '%' : '–');
    const fmtMs = (x) => (!isFinite(x) ? '–' : x >= 10000 ? (x / 1000).toFixed(0) + ' s' : x >= 1000 ? (x / 1000).toFixed(1) + ' s' : Math.round(x) + ' ms');
    const fmtN = (x) => Math.round(x).toLocaleString();
    const fmtX = (x) => (isFinite(x) ? x.toFixed(x < 10 ? 2 : 1) + '×' : '–');
    const fmtSec = (x) => (x < 1 ? 'straight away' : Math.round(x) + ' s');

    /* ---------- Controls ---------- */

    function buildControls() {
        const make = (groups, host) => {
            groups.forEach(g => {
                const fs = h('fieldset', { class: 'knob' }, h('legend', { text: g.title }), h('p', { class: 'why', text: g.why }));
                g.fields.forEach(f => {
                    const id = 'p-' + f.k;
                    let input;
                    if (f.type === 'select') {
                        input = h('select', { id, 'data-param': f.k }, f.options.map(([v, l]) => h('option', { value: v, text: l })));
                    } else if (f.type === 'check') {
                        input = h('input', { id, type: 'checkbox', 'data-param': f.k });
                    } else {
                        input = h('input', { id, type: 'number', 'data-param': f.k, min: f.min, max: f.max, step: f.step, inputmode: 'decimal' });
                    }
                    const label = h('label', { for: id });
                    const text = h('span', { text: '' });
                    label.append(text);
                    if (f.small) label.append(h('small', { text: f.small }));
                    fs.append(h('div', { class: 'field' + (f.type === 'check' ? ' check' : '') }, label, input));
                    inputs[f.k] = { el: input, field: f, labelText: text };
                });
                host.append(fs);
            });
        };
        make(SAFEGUARDS, $('safeguards'));
        make(SETTINGS, $('settings'));
        const root = document;
        const handler = (e) => {
            const k = e.target && e.target.dataset ? e.target.dataset.param : null;
            if (!k) return;
            const el = e.target;
            if (el.type === 'checkbox') params[k] = el.checked;
            else if (el.tagName === 'SELECT') params[k] = el.value;
            else params[k] = el.value === '' ? NaN : Number(el.value);
            if (e.type === 'change') { params = Sim.validate(params); syncInputs(); }
            else syncDisabled();
            presetKey = null;
            markPreset();
            scheduleRun();
        };
        root.addEventListener('input', handler);
        root.addEventListener('change', handler);
    }

    function syncDisabled() {
        const p = params;
        for (const [k, { el, field, labelText }] of Object.entries(inputs)) {
            el.disabled = field.needs ? !field.needs(p) : false;
            const label = typeof field.label === 'function' ? field.label(p) : field.label;
            const unit = typeof field.unit === 'function' ? field.unit(p) : field.unit;
            labelText.textContent = label + (unit ? ` (${unit})` : '');
        }
    }
    function syncInputs() {
        for (const [k, { el }] of Object.entries(inputs)) {
            const v = params[k];
            if (el.type === 'checkbox') el.checked = !!v;
            else el.value = (typeof v === 'number' && !isFinite(v)) ? '' : v;
        }
        syncDisabled();
        const cap = params.depServers / (params.depLatencyMs / 1000);
        const apiCap = params.apiWorkers / (params.depLatencyMs / 1000);
        const load = params.rate;
        $('capacity').textContent = `When healthy, the dependency can serve about ${fmtN(cap)} requests per second and the API about ${fmtN(apiCap)}. Your normal load is ${fmtN(load)} per second, which is ${Math.round(load / Math.min(cap, apiCap) * 100)}% of the lower figure.`;
    }

    function buildPresets() {
        const host = $('presets');
        Object.entries(Sim.PRESETS).forEach(([key, pr]) => {
            host.append(h('button', { type: 'button', 'data-preset': key, 'aria-pressed': 'false', text: pr.label }));
        });
        host.addEventListener('click', (e) => {
            const b = e.target.closest('[data-preset]');
            if (b) applyPreset(b.dataset.preset);
        });
    }
    function markPreset() {
        document.querySelectorAll('[data-preset]').forEach(b => b.setAttribute('aria-pressed', b.dataset.preset === presetKey ? 'true' : 'false'));
        const pr = presetKey ? Sim.PRESETS[presetKey] : null;
        $('blurb').textContent = pr ? pr.blurb : 'Custom setup. Pick a scenario above to start again.';
    }
    function applyPreset(key) {
        params = Object.assign({}, D, Sim.PRESETS[key].params);
        presetKey = key;
        baseline = null;
        syncInputs();
        markPreset();
        runNow();
    }

    /* ---------- Running ---------- */

    function setStatus(msg, warn) {
        const el = $('status');
        el.textContent = msg;
        el.classList.toggle('warn', !!warn);
    }
    function scheduleRun() {
        clearTimeout(runTimer);
        runTimer = setTimeout(runNow, 220);
    }
    function runNow() {
        clearTimeout(runTimer);
        setStatus('Simulating…');
        setTimeout(() => {
            const p = Sim.validate(params);
            const t0 = performance.now();
            result = Sim.run(p);
            const ms = Math.round(performance.now() - t0);
            setStatus(result.capped
                ? 'The simulation hit its size limit and stopped early. Lower the request rate, the number of retries or the run length.'
                : `Simulated ${fmtN(result.summary.arrivals)} requests in ${ms} ms.`, result.capped);
            renderAll();
        }, 15);
    }

    /* ---------- Results ---------- */

    function verdictOf(p, r) {
        const s = r.summary;
        if (p.trigger === 'none') {
            return s.successRate >= 0.95
                ? { tone: 'good', head: 'Healthy.', sub: `${pct(s.successRate)} of requests were served, with a 99th percentile of ${fmtMs(s.p99)}.` }
                : { tone: 'warn', head: 'Overloaded even with no trigger.', sub: `Only ${pct(s.successRate)} of requests were served. The normal load is more than the system can handle.` };
        }
        switch (s.recovery) {
            case 'not affected': return { tone: 'good', head: 'Users barely noticed.', sub: 'At least 90% of users were served in every second.' };
            case 'recovered': return { tone: 'warn', head: `Degraded, then recovered ${fmtSec(s.recoverySec)}${s.recoverySec < 1 ? '' : ' after the trigger ended'}.`, sub: `In the worst second only ${pct(s.minServed)} of users were served.` };
            case 'not recovered': return { tone: 'bad', head: 'Did not recover.', sub: 'The trigger ended, but the service stayed broken. The system is now sustaining its own failure.' };
            default: return { tone: 'warn', head: 'Too little time left to judge recovery.', sub: 'Lengthen the run or start the trigger earlier.' };
        }
    }

    function cardsOf(r) {
        const s = r.summary;
        const card = (k, v, d) => h('div', { class: 'card' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: v }), h('div', { class: 'd', text: d }));
        return [
            card('Users served', pct(s.successRate), `of ${fmtN(s.successes + s.failures)} requests`),
            card('Worst second', isFinite(s.minServed) ? pct(s.minServed) : '–', 'share served after the trigger starts'),
            card('Slowest 1%', fmtMs(s.p99), 'latency of successful requests'),
            card('Traffic amplification', fmtX(s.amplification), 'attempts sent per request'),
            card('Wasted work', pct(s.wastedPct), 'dependency work nobody wanted')
        ];
    }

    function explain(p, r) {
        const s = r.summary, out = [];
        const add = (tone, text) => out.push({ tone, text });
        const cap = Math.round(p.depServers / (p.depLatencyMs / 1000));
        if (p.trigger === 'spike') add('info', `Traffic jumps to ${fmtN(p.rate * p.trigMag)} requests per second for ${p.trigDur} seconds. The dependency can serve about ${fmtN(cap)} per second when healthy.`);
        if (p.trigger === 'slow') add('info', `The dependency becomes ${p.trigMag}× slower for ${p.trigDur} seconds, so it can serve only about ${fmtN(cap / p.trigMag)} requests per second during that time. Normal load is ${fmtN(p.rate)}.`);
        if (p.trigger === 'errors') add('info', `${p.trigMag}% of dependency calls fail for ${p.trigDur} seconds. Failing calls still take as long as good ones, so they use up capacity.`);

        if (s.recovery === 'not recovered') add('bad', 'This is a metastable failure: the system stays broken because of how it reacts to the problem, not because of the problem itself. Removing the trigger did not fix it.');
        if (s.amplification > 1.5) add('bad', `Retries multiplied the traffic by ${fmtX(s.amplification)}. Each retry is more work for a system that is already behind.`);
        if (s.wastedPct > 0.2) add('bad', `${pct(s.wastedPct)} of the dependency's work was for clients that had already given up. The system was busy, but not useful.`);
        if (s.maxApiQueue > 500 && !p.queueLimit && !p.staleMs && !p.cancel) add('warn', `The queue in front of the API grew to ${fmtN(s.maxApiQueue)} requests with no limit. People waited in line long after they stopped caring about the answer.`);
        if (p.trigger === 'slow' && s.maxApiBusy >= p.apiWorkers && !p.apiDepTimeoutMs) add('warn', 'Every API worker got stuck waiting for the slow dependency, so nothing else could be served either. A timeout on the dependency call frees them.');
        if (p.breaker) {
            if (s.breakerOpens > 0) add('good', `The circuit breaker opened ${s.breakerOpens} time${s.breakerOpens > 1 ? 's' : ''} and turned away ${fmtN(s.breakerRejected)} calls quickly. That gave the dependency room to recover.`);
            else add('warn', 'The circuit breaker never opened. It only watches calls to the dependency, and those were mostly succeeding. The delay was in the queues in front of it, so try a queue limit or dropping stale requests instead.');
        }
        if (s.shed > 0) add('info', `Load shedding turned away ${fmtN(s.shed)} requests straight away, so the rest were not stuck in a long line.`);
        if (s.stale > 0) add('info', `${fmtN(s.stale)} requests were dropped because they had waited too long to be worth serving.`);
        if (s.cancelled > 0) add('info', `${fmtN(s.cancelled)} pieces of work were skipped because the client had already left.`);
        if (s.apiTimeouts > 0 && p.apiDepTimeoutMs > 0 && !p.breaker && s.recovery !== 'not affected' && s.recovery !== 'recovered') add('warn', 'The API timeout freed its workers, but the dependency kept working on the abandoned calls. Pair it with a circuit breaker or cancellation.');
        if (p.retries > 0 && p.backoff !== 'none' && s.amplification > 1.5) add('info', 'Backoff and jitter spread retries out, but they do not reduce how many are sent. A retry budget or a queue limit puts a cap on the total.');
        if (s.recovery === 'recovered' && s.wastedPct <= 0.2 && s.amplification <= 1.5 && !p.queueLimit && !p.staleMs) add('info', 'It recovered because the extra load ended and the backlog cleared. A queue limit would have kept users from waiting so long meanwhile.');
        return out;
    }

    function suggestions(p, r) {
        const s = r.summary;
        const bad = p.trigger !== 'none' && s.recovery !== 'not affected';
        if (!bad) return [];
        const out = [];
        if (p.retries > 0 && p.retryBudgetPct === 0) out.push({ label: 'Add a 10% retry budget', patch: { retryBudgetPct: 10 } });
        if (!p.cancel) out.push({ label: 'Cancel abandoned work', patch: { cancel: true } });
        if (!p.queueLimit && !p.staleMs) out.push({ label: 'Drop requests waiting over 800 ms', patch: { staleMs: 800 } });
        if ((p.trigger === 'slow' || p.trigger === 'errors') && !p.breaker) out.push({ label: 'Add a circuit breaker', patch: p.apiDepTimeoutMs ? { breaker: true } : { breaker: true, apiDepTimeoutMs: 400 } });
        if (p.retries > 0 && p.backoff === 'none') out.push({ label: 'Add backoff with jitter', patch: { backoff: 'exp', jitter: true } });
        if (p.retries > 0) out.push({ label: 'Turn retries off', patch: { retries: 0 } });
        return out.slice(0, 5);
    }

    function describeSetup(p) {
        const bits = [`timeout ${p.clientTimeoutMs} ms`];
        bits.push(p.retries ? `${p.retries} ${p.retries === 1 ? 'retry' : 'retries'}${p.backoff !== 'none' ? ', ' + (p.backoff === 'exp' ? 'doubling' : 'fixed') + ' wait' + (p.jitter ? ' with jitter' : '') : ''}${p.retryBudgetPct ? ', ' + p.retryBudgetPct + '% budget' : ''}` : 'no retries');
        if (p.apiDepTimeoutMs) bits.push(`API timeout ${p.apiDepTimeoutMs} ms`);
        if (p.breaker) bits.push('breaker');
        if (p.queueLimit) bits.push(`queue limit ${p.queueLimit}`);
        if (p.staleMs) bits.push(`drop after ${p.staleMs} ms`);
        if (p.cancel) bits.push('cancel abandoned');
        return bits.join(', ');
    }

    function renderCompare() {
        const wrap = $('compare-wrap');
        if (!baseline || !result) { wrap.classList.add('hidden'); return; }
        wrap.classList.remove('hidden');
        const a = baseline.result.summary, b = result.summary;
        const rows = [
            ['Users served', pct(a.successRate), pct(b.successRate), b.successRate - a.successRate, 1, (d) => (d >= 0 ? '+' : '−') + Math.abs(d * 100).toFixed(1) + ' points', 0.005],
            ['Worst second', pct(a.minServed), pct(b.minServed), b.minServed - a.minServed, 1, (d) => (d >= 0 ? '+' : '−') + Math.abs(d * 100).toFixed(0) + ' points', 0.005],
            ['Slowest 1% latency', fmtMs(a.p99), fmtMs(b.p99), b.p99 - a.p99, -1, (d) => (d >= 0 ? '+' : '−') + fmtMs(Math.abs(d)), 5],
            ['Traffic amplification', fmtX(a.amplification), fmtX(b.amplification), b.amplification - a.amplification, -1, (d) => (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(2) + '×', 0.01],
            ['Wasted work', pct(a.wastedPct), pct(b.wastedPct), b.wastedPct - a.wastedPct, -1, (d) => (d >= 0 ? '+' : '−') + Math.abs(d * 100).toFixed(0) + ' points', 0.005]
        ];
        const label = (s) => s.recovery === 'recovered' ? (s.recoverySec < 1 ? 'Recovered at once' : `Recovered ${Math.round(s.recoverySec)} s after the trigger`) : s.recovery === 'not recovered' ? 'Did not recover' : s.recovery === 'not affected' ? 'Not affected' : s.recovery === 'unknown' ? 'Unknown' : 'n/a';
        const t = $('compare');
        t.replaceChildren(
            h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Measure' }), h('th', { scope: 'col', class: 'num', text: 'Baseline' }), h('th', { scope: 'col', class: 'num', text: 'Now' }), h('th', { scope: 'col', class: 'num', text: 'Change' }))),
            h('tbody', {},
                h('tr', {}, h('th', { scope: 'row', text: 'Setup' }), h('td', { class: 'num', text: describeSetup(baseline.params) }), h('td', { class: 'num', text: describeSetup(Sim.validate(params)) }), h('td', { text: '' })),
                rows.map(([name, va, vb, d, goodDir, fmt, eps]) => {
                    const tiny = !isFinite(d) || Math.abs(d) < eps;
                    const better = !tiny && d * goodDir > 0;
                    const cls = tiny ? '' : (better ? 'better' : 'worse');
                    return h('tr', {}, h('th', { scope: 'row', text: name }), h('td', { class: 'num', text: va }), h('td', { class: 'num', text: vb }),
                        h('td', { class: 'num ' + cls, text: tiny ? 'same' : `${fmt(d)} (${better ? 'better' : 'worse'})` }));
                }),
                h('tr', {}, h('th', { scope: 'row', text: 'Recovery' }), h('td', { class: 'num', text: label(a) }), h('td', { class: 'num', text: label(b) }), h('td', { text: '' }))));
    }

    function renderResults() {
        const p = Sim.validate(params);
        const v = verdictOf(p, result);
        const verdict = $('verdict');
        verdict.className = 'verdict ' + v.tone;
        verdict.replaceChildren(v.head, h('small', { text: v.sub }));
        $('cards').replaceChildren(...cardsOf(result));
        $('story').replaceChildren(...explain(p, result).map(x => h('li', { class: x.tone, text: x.text })));
        const sg = suggestions(p, result);
        const host = $('tryit');
        host.replaceChildren();
        if (sg.length) {
            host.append(h('span', { text: 'Try:' }));
            sg.forEach(x => host.append(h('button', { type: 'button', class: 'suggest', text: x.label, 'data-patch': JSON.stringify(x.patch) })));
        }
        renderCompare();
    }
    $('tryit').addEventListener('click', (e) => {
        const b = e.target.closest('[data-patch]');
        if (!b) return;
        let patch = {};
        try { patch = JSON.parse(b.dataset.patch); } catch (err) { return; }
        params = Sim.validate(Object.assign({}, params, patch));
        presetKey = null;
        syncInputs(); markPreset();
        runNow();
    });

    /* ---------- Charts ---------- */

    const CHARTS = [
        { id: 'c-traffic', title: 'Traffic', unit: 'requests per second', baseline: 'goodput', series: [
            { k: 'offered', label: 'New requests', short: 'new', color: '#60a5fa' },
            { k: 'attempts', label: 'All attempts, including retries', short: 'attempts', color: '#fbbf24' },
            { k: 'goodput', label: 'Successful responses', short: 'served', color: '#34d399' }] },
        { id: 'c-served', title: 'Users served', unit: '% of users', ymax: 100, baseline: 'served', band: true, series: [
            { k: 'served', label: 'Share of users who arrived in that second and were served', short: 'served', color: '#34d399', mult: 100 }] },
        { id: 'c-latency', title: 'Latency of successful requests', unit: 'milliseconds, including retries', baseline: 'p99', series: [
            { k: 'p50', label: 'Median', short: 'median', color: '#60a5fa' },
            { k: 'p95', label: '95th percentile', short: 'p95', color: '#fbbf24' },
            { k: 'p99', label: '99th percentile', short: 'p99', color: '#f87171' }] },
        { id: 'c-queues', title: 'Queues and busy workers', unit: 'count, log scale', log: true, baseline: 'apiQueue', series: [
            { k: 'apiQueue', label: 'Waiting for an API worker', short: 'API queue', color: '#f472b6' },
            { k: 'depQueue', label: 'Waiting for the dependency', short: 'dependency queue', color: '#c084fc' },
            { k: 'apiBusy', label: 'API workers busy', short: 'workers busy', color: '#60a5fa' }] },
        { id: 'c-fail', title: 'Where requests fail and work is wasted', unit: 'events per second', series: [
            { k: 'timeouts', label: 'Client timeouts', short: 'timeouts', color: '#fbbf24' },
            { k: 'shed', label: 'Turned away: queue full', short: 'queue full', color: '#fb7185' },
            { k: 'stale', label: 'Dropped: waited too long', short: 'dropped', color: '#f97316' },
            { k: 'breakerRej', label: 'Turned away: breaker open', short: 'breaker', color: '#a78bfa' },
            { k: 'apiTimeouts', label: 'API gave up on the dependency', short: 'API gave up', color: '#22d3ee' },
            { k: 'depErr', label: 'Dependency errors', short: 'errors', color: '#f43f5e' },
            { k: 'wasted', label: 'Wasted dependency work', short: 'wasted', color: '#94a3b8' }] }
    ];
    const CW = 800, CH = 230, ML = 56, MR = 14, MT = 24, MB = 26;

    function niceMax(v) {
        if (!(v > 0)) return 1;
        const e = Math.pow(10, Math.floor(Math.log10(v))), f = v / e;
        return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e;
    }
    const fmtTick = (v) => (v >= 1e6 ? v / 1e6 + 'M' : v >= 1e3 ? v / 1e3 + 'k' : String(v));

    function buildCharts() {
        const host = $('charts');
        CHARTS.forEach(def => {
            const legend = h('div', { class: 'legend' }, def.series.map(s => {
                const sw = h('i');
                sw.style.background = s.color;
                return h('span', {}, sw, s.label);
            }));
            if (def.band) { const sw = h('i'); sw.style.background = '#a78bfa'; legend.append(h('span', { id: 'band-legend', class: 'hidden' }, sw, 'Circuit breaker open')); }
            host.append(h('div', { class: 'chart' }, h('h3', { text: `${def.title} (${def.unit})` }),
                (() => { const s = sv('svg', { id: def.id, viewBox: `0 0 ${CW} ${CH}`, role: 'img', 'aria-label': def.title }); return s; })(),
                legend));
        });
    }

    function drawChart(def, res, base, p) {
        const svg = $(def.id);
        svg.replaceChildren();
        const N = res.seconds;
        const X = (i) => ML + (i / (N - 1)) * (CW - ML - MR);
        const lines = def.series.map(s => ({ ...s, data: Array.from(res.series[s.k], v => v * (s.mult || 1)) }));
        let max = 0;
        lines.forEach(l => l.data.forEach(v => { if (isFinite(v) && v > max) max = v; }));
        let bl = null;
        if (base && base.result.seconds === N && def.baseline) {
            const ref = def.series.find(s => s.k === def.baseline);
            bl = Array.from(base.result.series[def.baseline], v => v * (ref.mult || 1));
            bl.forEach(v => { if (isFinite(v) && v > max) max = v; });
        }
        const ymax = def.ymax || (def.log ? Math.pow(10, Math.max(1, Math.ceil(Math.log10(max + 1)))) : niceMax(max));
        const plotH = CH - MT - MB;
        const Y = def.log
            ? (v) => CH - MB - (Math.log10(1 + Math.max(0, v)) / Math.log10(1 + ymax)) * plotH
            : (v) => CH - MB - (Math.max(0, v) / ymax) * plotH;

        // Trigger band
        if (p.trigger !== 'none') {
            const a = Math.min(p.trigStart, N - 1), b = Math.min(p.trigStart + p.trigDur, N - 1);
            if (b > a) {
                svg.append(sv('rect', { x: X(a), y: MT, width: X(b) - X(a), height: plotH, class: 'shade' }));
                svg.append(sv('text', { x: X(a) + 4, y: MT + 11, class: 'shadelabel' }, 'trigger'));
            }
        }
        // Grid and y labels
        const ticks = [];
        if (def.log) { ticks.push(0); for (let v = 1; v <= ymax; v *= 10) ticks.push(v); }
        else for (let i = 0; i <= 4; i++) ticks.push((ymax / 4) * i);
        ticks.forEach(v => {
            svg.append(sv('line', { x1: ML, x2: CW - MR, y1: Y(v), y2: Y(v), class: 'grid' }));
            svg.append(sv('text', { x: ML - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtTick(Math.round(v * 100) / 100)));
        });
        const step = N <= 60 ? 10 : N <= 120 ? 20 : 30;
        for (let t = 0; t < N; t += step) svg.append(sv('text', { x: X(t), y: CH - 8, 'text-anchor': 'middle' }, t + 's'));
        svg.append(sv('line', { x1: ML, x2: CW - MR, y1: CH - MB, y2: CH - MB, class: 'axis' }));

        const pathOf = (data) => {
            let d = '', pen = false;
            for (let i = 0; i < data.length; i++) {
                const v = data[i];
                if (!isFinite(v)) { pen = false; continue; }
                d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1) + ' ';
                pen = true;
            }
            return d;
        };
        if (bl) svg.append(sv('path', { d: pathOf(bl), stroke: '#94a3b8', 'stroke-width': 1.6, 'stroke-dasharray': '5 4', opacity: 0.9 }));
        lines.forEach(l => svg.append(sv('path', { d: pathOf(l.data), stroke: l.color, 'stroke-width': 2 })));

        // Breaker-open strip
        if (def.band && p.breaker) {
            let start = -1;
            const flush = (end) => { if (start >= 0) { svg.append(sv('rect', { x: X(start), y: CH - MB - 6, width: Math.max(2, X(end) - X(start)), height: 6, class: 'band' })); start = -1; } };
            for (let i = 0; i < N; i++) { if (res.series.breaker[i] !== 0) { if (start < 0) start = i; } else flush(i); }
            flush(N - 1);
        }
        if (def.band) $('band-legend').classList.toggle('hidden', !p.breaker);

        // Hover readout
        const readout = sv('text', { x: ML, y: 13, class: 'readout' }, '');
        const cursor = sv('line', { y1: MT, y2: CH - MB, class: 'cursor', visibility: 'hidden' });
        const overlay = sv('rect', { x: ML, y: MT, width: CW - ML - MR, height: plotH, fill: 'transparent' });
        svg.append(cursor, readout, overlay);
        const val = (v) => (isFinite(v) ? (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10) : 'none');
        const move = (e) => {
            const r = svg.getBoundingClientRect();
            const x = ((e.clientX - r.left) / r.width) * CW;
            const i = Math.max(0, Math.min(N - 1, Math.round(((x - ML) / (CW - ML - MR)) * (N - 1))));
            cursor.setAttribute('x1', X(i)); cursor.setAttribute('x2', X(i)); cursor.setAttribute('visibility', 'visible');
            readout.textContent = `${i}s   ` + lines.map(l => `${l.short} ${val(l.data[i])}`).join('   ') + (bl ? `   baseline ${val(bl[i])}` : '');
        };
        overlay.addEventListener('pointermove', move);
        overlay.addEventListener('pointerdown', move);
        overlay.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); readout.textContent = ''; });
        svg.setAttribute('aria-label', `${def.title}. ${lines.map(l => `${l.label}: peak ${val(Math.max(...l.data.filter(isFinite), 0))}`).join('; ')}. Use the CSV download for the full data.`);
    }

    function renderCharts() {
        const p = Sim.validate(params);
        CHARTS.forEach(def => drawChart(def, result, baseline, p));
    }

    function renderAll() {
        renderResults();
        renderCharts();
        $('btn-unpin').disabled = !baseline;
    }

    /* ---------- Buttons, link and CSV ---------- */

    function download(name, mime, text) {
        const url = URL.createObjectURL(new Blob([text], { type: mime }));
        const a = h('a', { href: url, download: name });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    function encodeParams(p) {
        const diff = {};
        Object.keys(D).forEach(k => { if (p[k] !== D[k]) diff[k] = p[k]; });
        return btoa(JSON.stringify(diff)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    function decodeHash() {
        const m = /[#&]c=([A-Za-z0-9_-]+)/.exec(location.hash);
        if (!m) return null;
        try {
            const raw = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
            const clean = {};
            Object.keys(D).forEach(k => { if (Object.prototype.hasOwnProperty.call(raw, k)) clean[k] = raw[k]; });
            return Sim.validate(Object.assign({}, D, clean));
        } catch (e) { return null; }
    }

    function wireButtons() {
        $('btn-reset').addEventListener('click', () => {
            params = Sim.validate(Object.assign({}, params, { clientTimeoutMs: 1000, retries: 0, backoff: 'none', jitter: false, retryBudgetPct: 0, apiDepTimeoutMs: 0, breaker: false, queueLimit: 0, staleMs: 0, cancel: false }));
            presetKey = null; syncInputs(); markPreset(); runNow();
            setStatus('Safeguards are off, and retries are set to zero.');
        });
        $('btn-pin').addEventListener('click', () => {
            if (!result) return;
            baseline = { params: Sim.validate(params), result };
            renderAll();
            setStatus('Pinned. Change a safeguard to compare against this run.');
        });
        $('btn-unpin').addEventListener('click', () => { baseline = null; renderAll(); setStatus('Baseline cleared.'); });
        $('btn-link').addEventListener('click', async () => {
            const url = location.href.split('#')[0] + '#c=' + encodeParams(Sim.validate(params));
            try { await navigator.clipboard.writeText(url); setStatus('Link copied. It holds this setup and nothing else.'); }
            catch (e) { location.hash = 'c=' + encodeParams(Sim.validate(params)); setStatus('Could not copy automatically. The link is now in the address bar.'); }
        });
        $('btn-csv').addEventListener('click', () => {
            if (!result) return;
            const keys = Object.keys(result.series);
            const rows = ['second,' + keys.join(',')];
            for (let i = 0; i < result.seconds; i++) rows.push(i + ',' + keys.map(k => { const v = result.series[k][i]; return isFinite(v) ? Math.round(v * 1000) / 1000 : ''; }).join(','));
            download('resilience-simulation.csv', 'text/csv', rows.join('\n') + '\n');
            setStatus('Downloaded.');
        });
    }

    /* ---------- Start ---------- */

    function init() {
        buildPresets();
        buildControls();
        buildCharts();
        wireButtons();
        const fromLink = decodeHash();
        if (fromLink) { params = fromLink; presetKey = null; }
        syncInputs();
        markPreset();
        runNow();
    }

    window.ResilienceSim = { state: () => ({ params, result, baseline }), explain, verdictOf, suggestions };
    init();
})();
