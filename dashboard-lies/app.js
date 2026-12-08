/* Why your dashboard lies: interface. All calculations are in lab.js. No network access. */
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
    const num = (x, dflt) => (typeof x === 'number' && isFinite(x) ? x : dflt);
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    function debounce(fn, ms) { let t = 0; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

    /* ---------- Formatting ---------- */

    const fmtInt = (x) => Math.round(x).toLocaleString('en-US');
    function fmtMs(v) {
        if (!isFinite(v)) return '–';
        if (v >= 10000) return (v / 1000).toFixed(1) + ' s';
        if (v >= 1000) return (v / 1000).toFixed(2) + ' s';
        if (v >= 100) return Math.round(v) + ' ms';
        if (v >= 10) return v.toFixed(1) + ' ms';
        return v.toFixed(2) + ' ms';
    }
    const fmtPct = (x, d = 1) => (isFinite(x) ? (x * 100).toFixed(d) + '%' : '–');
    const fmtSigned = (x) => (isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + '%' : '–');
    function fmtPercentileX(x) {                 // x = log10(1 / (1 - p))
        const p = 1 - Math.pow(10, -x);
        const d = x < 1 ? 1 : Math.max(1, Math.ceil(x) - 1);
        return (p * 100).toFixed(d) + '%';
    }
    const qLabel = (q) => parseFloat((q * 100).toFixed(4)) + 'th';

    /* ---------- Charts ---------- */

    function niceTicks(min, max, count) {
        const span = max - min, raw = span / count, mag = Math.pow(10, Math.floor(Math.log10(raw)));
        const f = raw / mag, step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
        const out = [];
        for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(v);
        return out;
    }
    function logTicks(min, max) {
        const out = [];
        for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
            for (const m of [1, 2, 5]) { const v = m * Math.pow(10, e); if (v >= min * 0.9999 && v <= max * 1.0001) out.push(v); }
        }
        return out;
    }
    const tickMs = (v) => (v >= 1000 ? parseFloat((v / 1000).toFixed(2)) + ' s' : v >= 1 ? String(parseFloat(v.toFixed(1))) : v.toFixed(2));
    const compact = (v) => (v >= 1e6 ? v / 1e6 + 'M' : v >= 1000 ? v / 1000 + 'k' : v < 1 ? v.toFixed(2) : String(v));
    const maxOf = (arr) => { let m = -Infinity; for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i]; return m; };
    function pctTicks(xmax) {
        const all = [[0, '0%'], [Math.log10(2), '50%'], [1, '90%'], [2, '99%'], [3, '99.9%'], [4, '99.99%'], [5, '99.999%'], [6, '99.9999%']];
        return all.filter(([v]) => v <= xmax * 1.001).map(([v, label]) => ({ v, label }));
    }

    // o: { title, x: {min,max,type,ticks,label,fmt}, y: {min,max,type,ticks,label,fmt}, series: [{x,y,color,width,dash,label}],
    //      vlines, hlines, points: [{x,y,color,label,r}], hoverText(xv) }
    function plot(host, o) {
        host.replaceChildren();
        const W = 800, H = o.h || 300, ml = 64, mr = 16, mt = 22, mb = 38;
        const xlog = o.x.type === 'log', ylog = o.y.type === 'log';
        const tx = (v) => (xlog ? Math.log10(v) : v), ty = (v) => (ylog ? Math.log10(v) : v);
        const x0 = tx(o.x.min), x1 = tx(o.x.max), y0 = ty(o.y.min), y1 = ty(o.y.max);
        const X = (v) => ml + ((tx(v) - x0) / (x1 - x0)) * (W - ml - mr);
        const Y = (v) => H - mb - ((ty(Math.max(v, o.y.min)) - y0) / (y1 - y0)) * (H - mt - mb);
        const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.title });

        const yt = o.y.ticks || (ylog ? logTicks(o.y.min, o.y.max).map(v => ({ v, label: (o.y.fmt || compact)(v) })) : niceTicks(o.y.min, o.y.max, 5).map(v => ({ v, label: (o.y.fmt || compact)(v) })));
        const xt = o.x.ticks || (xlog ? logTicks(o.x.min, o.x.max) : niceTicks(o.x.min, o.x.max, 6)).map(v => ({ v, label: (o.x.fmt || compact)(v) }));
        yt.forEach(t => {
            svg.append(sv('line', { x1: ml, x2: W - mr, y1: Y(t.v), y2: Y(t.v), class: 'grid' }));
            svg.append(sv('text', { x: ml - 6, y: Y(t.v) + 4, 'text-anchor': 'end' }, t.label));
        });
        xt.forEach(t => { const right = X(t.v) > W - mr - 30; svg.append(sv('text', { x: right ? W - mr : X(t.v), y: H - mb + 16, 'text-anchor': right ? 'end' : 'middle' }, t.label)); });
        svg.append(sv('line', { x1: ml, x2: W - mr, y1: H - mb, y2: H - mb, class: 'axis' }));
        if (o.x.label) svg.append(sv('text', { x: (ml + W - mr) / 2, y: H - 6, 'text-anchor': 'middle' }, o.x.label));
        if (o.y.label) svg.append(sv('text', { x: ml, y: 12, 'text-anchor': 'start' }, o.y.label));

        (o.hlines || []).forEach(l => { if (l.y >= o.y.min && l.y <= o.y.max) svg.append(sv('line', { x1: ml, x2: W - mr, y1: Y(l.y), y2: Y(l.y), stroke: l.color || '#94a3b8', 'stroke-width': 1, 'stroke-dasharray': '2 4', opacity: 0.55 })); });
        (o.vlines || []).forEach(l => svg.append(sv('line', { x1: X(l.x), x2: X(l.x), y1: mt, y2: H - mb, stroke: l.color || '#94a3b8', 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.8 })));

        const path = (s) => {
            let d = '', seg = [];
            const flush = () => {
                if (seg.length === 1) d += `M${seg[0][0]} ${seg[0][1]} L${seg[0][0]} ${seg[0][1]} `;     // a lone sample shows as a dot
                else if (seg.length > 1) d += 'M' + seg.map(q => q[0] + ' ' + q[1]).join(' L') + ' ';
                seg = [];
            };
            for (let i = 0; i < s.x.length; i++) {
                const xv = s.x[i], yv = s.y[i];
                if (!isFinite(xv) || !isFinite(yv) || (ylog && yv <= 0)) { flush(); continue; }
                seg.push([X(xv).toFixed(1), Y(yv).toFixed(1)]);
            }
            flush();
            return d;
        };
        o.series.forEach(s => svg.append(sv('path', { d: path(s), stroke: s.color, 'stroke-width': s.width || 2, 'stroke-dasharray': s.dash || 'none' })));
        (o.points || []).forEach(p => {
            const c = sv('circle', { cx: X(p.x), cy: Y(p.y), r: p.r || 5, fill: p.color, stroke: '#0b1120', 'stroke-width': 1.5 });
            c.append(sv('title', {}, p.label + ': ' + (o.y.fmtFull || o.y.fmt || compact)(p.y)));
            svg.append(c);
        });

        if (o.hoverText) {
            const cursor = sv('line', { y1: mt, y2: H - mb, class: 'cursor', visibility: 'hidden' });
            const readout = sv('text', { x: ml + 4, y: mt + 12, class: 'readout' }, '');
            const overlay = sv('rect', { x: ml, y: mt, width: W - ml - mr, height: H - mt - mb, fill: 'transparent' });
            svg.append(cursor, readout, overlay);
            const move = (e) => {
                const r = svg.getBoundingClientRect();
                const px = ((e.clientX - r.left) / r.width) * W;
                const f = clamp((px - ml) / (W - ml - mr), 0, 1);
                const xv = x0 + f * (x1 - x0);
                const real = xlog ? Math.pow(10, xv) : xv;
                cursor.setAttribute('x1', X(real)); cursor.setAttribute('x2', X(real)); cursor.setAttribute('visibility', 'visible');
                readout.textContent = o.hoverText(real);
            };
            overlay.addEventListener('pointermove', move);
            overlay.addEventListener('pointerdown', move);
            overlay.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); readout.textContent = ''; });
        }
        host.append(svg);

        const legend = h('div', { class: 'legend' });
        const seen = new Set();
        const add = (label, color) => {
            if (!label || seen.has(label)) return;
            seen.add(label);
            const sw = h('i'); sw.style.background = color;
            legend.append(h('span', {}, sw, label));
        };
        o.series.forEach(s => add(s.label, s.color));
        (o.points || []).forEach(p => add(p.label, p.color));
        if (o.hlinesLabel) add(o.hlinesLabel, '#94a3b8');
        host.append(legend);
    }

    function nearestIndex(xs, v) {
        let lo = 0, hi = xs.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < v) lo = m + 1; else hi = m; }
        return lo > 0 && Math.abs(xs[lo - 1] - v) < Math.abs(xs[lo] - v) ? lo - 1 : lo;
    }
    // Inserts a gap (NaN) wherever consecutive samples are much further apart than usual, so a line is not drawn across missing data.
    function withGaps(xs, ys) {
        const n = xs.length;
        if (n < 3) return { x: xs, y: ys };
        const diffs = []; for (let i = 1; i < Math.min(n, 400); i++) diffs.push(xs[i] - xs[i - 1]);
        diffs.sort((a, b) => a - b);
        const thr = Math.max(diffs[diffs.length >> 1] * 6, 1e-9), ox = [xs[0]], oy = [ys[0]];
        for (let i = 1; i < n; i++) { if (xs[i] - xs[i - 1] > thr) { ox.push(xs[i - 1]); oy.push(NaN); } ox.push(xs[i]); oy.push(ys[i]); }
        return { x: ox, y: oy };
    }
    function downsampleMax(xs, ys, buckets) {
        const n = xs.length;
        if (n <= buckets) return { x: Array.from(xs), y: Array.from(ys) };
        const size = Math.ceil(n / buckets), ox = [], oy = [];
        for (let i = 0; i < n; i += size) {
            let best = i;
            for (let j = i; j < Math.min(n, i + size); j++) if (ys[j] > ys[best]) best = j;
            ox.push(xs[best]); oy.push(ys[best]);
        }
        return { x: ox, y: oy };
    }

    /* ---------- Controls ---------- */

    // schema: [{ k, label, small, type: number|select|check, min, max, step, options, needs }]
    function buildControls(host, schema, state, onChange, prefix) {
        const inputs = {};
        host.replaceChildren();
        schema.forEach(f => {
            const id = prefix + f.k;
            let el;
            if (f.type === 'select') el = h('select', { id }, f.options.map(([v, l]) => h('option', { value: v, text: l })));
            else if (f.type === 'check') el = h('input', { id, type: 'checkbox' });
            else if (f.type === 'text') el = h('input', { id, type: 'text', maxlength: 200, spellcheck: 'false' });
            else el = h('input', { id, type: 'number', min: f.min, max: f.max, step: f.step, inputmode: 'decimal' });
            const label = h('label', { for: id, text: f.label }, f.small ? h('small', { text: f.small }) : null);
            host.append(h('div', { class: 'field' + (f.type === 'check' ? ' check' : '') }, f.type === 'check' ? [el, label] : [label, el]));
            inputs[f.k] = { el, f };
            const read = (final) => {
                if (f.type === 'check') state[f.k] = el.checked;
                else if (f.type === 'select') state[f.k] = el.value;
                else if (f.type === 'text') state[f.k] = el.value;
                else {
                    const v = parseFloat(el.value);
                    if (isFinite(v)) state[f.k] = clamp(v, f.min !== undefined ? f.min : -Infinity, f.max !== undefined ? f.max : Infinity);
                    if (final) el.value = state[f.k];
                }
                sync();
                onChange();
            };
            el.addEventListener('input', () => read(false));
            el.addEventListener('change', () => read(true));
        });
        function sync() {
            Object.values(inputs).forEach(({ el, f }) => { if (f.needs) el.disabled = !f.needs(state); });
        }
        function fill() {
            Object.values(inputs).forEach(({ el, f }) => {
                const v = state[f.k];
                if (f.type === 'check') el.checked = !!v; else el.value = v;
            });
            sync();
        }
        fill();
        return { fill, inputs };
    }

    function table(el, head, rows, opts) {
        el.replaceChildren(
            head ? h('thead', {}, h('tr', {}, head.map((c, i) => h('th', { scope: 'col', class: i > 0 && (opts && opts.num && opts.num.includes(i)) ? 'num' : '', text: c })))) : null,
            h('tbody', {}, rows.map(r => {
                const cls = r.cls || '';
                const cells = r.cells || r;
                return h('tr', { class: cls }, cells.map((c, i) => {
                    const isObj = c && typeof c === 'object' && !(c instanceof Node);
                    const text = isObj ? c.text : c;
                    const cc = (isObj && c.cls ? c.cls : '') + (opts && opts.num && opts.num.includes(i) ? ' num' : '');
                    const tag = (opts && opts.rowHead && i === 0) ? 'th' : 'td';
                    const node = h(tag, { class: cc.trim(), scope: tag === 'th' ? 'row' : null });
                    if (text instanceof Node) node.append(text); else node.textContent = text == null ? '' : String(text);
                    return node;
                }));
            })));
    }

    function presetButtons(host, presets, onPick) {
        host.replaceChildren(...presets.map(p => h('button', { type: 'button', 'data-key': p.key, 'aria-pressed': 'false', text: p.label })));
        host.addEventListener('click', (e) => {
            const b = e.target.closest('[data-key]');
            if (!b) return;
            host.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
            onPick(presets.find(p => p.key === b.dataset.key));
        });
    }
    function markPreset(host, key) {
        host.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.key === key ? 'true' : 'false'));
    }

    /* ======================================================================
       1. Averaging percentiles
       ====================================================================== */

    const G = {
        presets: [
            { key: 'patch', label: 'A server with a slow patch', q: 0.99, blurb: 'Server B handles a tenth of the traffic and is slow for one request in five. Even weighting each server\'s 99th percentile by its traffic, the careful-looking fix, understates what users experience.',
              groups: [{ name: 'Server A', n: 30000, median: 40, sigma: 0.4, slowPct: 0 }, { name: 'Server B', n: 3000, median: 40, sigma: 0.4, slowPct: 20 }] },
            { key: 'healthy', label: 'Similar healthy servers', q: 0.99, blurb: 'Two servers that behave alike. The average lands close here. The catch is that nothing in the numbers tells you when it will and when it will not.',
              groups: [{ name: 'Server A', n: 30000, median: 40, sigma: 0.5, slowPct: 0 }, { name: 'Server B', n: 6000, median: 45, sigma: 0.5, slowPct: 0 }] },
            { key: 'minutes', label: 'A slow minute in an hour', q: 0.99, blurb: 'The groups are time windows. One minute has a burst of slow requests. Averaging the per-minute 99th percentiles, a common rollup, misstates the hour.',
              groups: [{ name: 'Minutes 1 to 29', n: 29000, median: 40, sigma: 0.4, slowPct: 0 }, { name: 'Minute 30', n: 1000, median: 40, sigma: 0.4, slowPct: 60 }, { name: 'Minutes 31 to 60', n: 30000, median: 40, sigma: 0.4, slowPct: 0 }] }
        ],
        groups: [], q: 0.99, seed: 11
    };

    function gTable() {
        const rows = G.groups.map((g, i) => {
            const mk = (k, min, max, step) => {
                const el = h('input', { type: 'number', min, max, step, 'aria-label': `${g.name} ${k}`, value: g[k] });
                const read = (final) => {
                    const v = parseFloat(el.value);
                    if (isFinite(v)) g[k] = clamp(v, min, max);
                    if (final) el.value = g[k];
                    gRenderLater();
                };
                el.addEventListener('input', () => read(false));
                el.addEventListener('change', () => read(true));
                return el;
            };
            const name = h('input', { type: 'text', maxlength: 30, 'aria-label': `Group ${i + 1} name`, value: g.name });
            name.addEventListener('input', () => { g.name = name.value || 'Group ' + (i + 1); gRenderLater(); });
            return [name, mk('n', 10, 50000, 100), mk('median', 1, 5000, 1), mk('sigma', 0.05, 1.5, 0.05), mk('slowPct', 0, 50, 0.5)];
        });
        const t = $('g-table');
        t.replaceChildren(
            h('thead', {}, h('tr', {}, ['Group', 'Requests', 'Typical time (ms)', 'Spread', 'Slow share (%)'].map(c => h('th', { scope: 'col', text: c })))),
            h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c))))));
    }

    const gRenderLater = debounce(() => gRender(), 150);
    function gRender() {
        const a = Lab.analyseGroups(G.groups, G.q, G.seed);
        const est = Object.fromEntries(a.estimates.map(e => [e.key, e]));
        const wrongs = ['avg', 'wavg', 'max'];
        const verdictCell = (e) => (wrongs.includes(e.key) ? { text: 'No. Can be right only by luck', cls: 'bad' }
            : e.key === 'truth' ? { text: 'Reference', cls: 'good' }
            : e.key === 'histProm' ? { text: 'Yes, but accuracy is limited by the wide buckets (see tab 4)', cls: 'warn' }
            : { text: 'Yes, accurate to the bucket size', cls: 'good' });
        table($('g-results'), ['Method', 'Result', 'Off by', 'Valid in general?'], a.estimates.map(e => ({
            cls: e.key === 'truth' ? 'truth' : '',
            cells: [e.label, fmtMs(e.value), e.key === 'truth' ? '–' : fmtSigned(e.errPct), verdictCell(e)]
        })), { num: [1, 2], rowHead: false });
        const avg = est.avg;
        const dir = avg.value > a.truth ? 'too high' : 'too low';
        const verdict = $('g-summary');
        verdict.className = 'verdict ' + (Math.abs(avg.errPct) > 0.1 ? 'bad' : 'warn');
        verdict.textContent = `Averaging the groups' ${qLabel(G.q)} percentiles gives ${fmtMs(avg.value)}. The true ${qLabel(G.q)} percentile of all requests together is ${fmtMs(a.truth)}, so the dashboard is ${Math.abs(avg.errPct * 100).toFixed(0)}% ${dir}. ` +
            (Math.abs(avg.errPct) < 0.1 ? 'Here it happens to be close, but nothing in the numbers tells you that. ' : '') +
            `Weighting by traffic gives ${fmtMs(est.wavg.value)} (${fmtSigned(est.wavg.errPct)})` + (Math.abs(est.wavg.errPct) < 0.05 ? ', which is close here by luck. It is still not a valid method, as the proof below shows. ' : '. ') +
            `Merging fine histograms gives ${fmtMs(est.histFine.value)} (${fmtSigned(est.histFine.errPct)}).`;

        // Chart: percentile distribution of each group and of all requests
        const colors = ['#60a5fa', '#c084fc', '#fbbf24', '#f472b6'];
        const series = a.sets.map((s, i) => { const c = Lab.percentileCurve(s, 200); return { x: c.x, y: c.y, color: colors[i % 4], width: 1.6, label: G.groups[i].name + ' on its own' }; });
        const pc = Lab.percentileCurve(a.pooled, 240);
        series.push({ x: pc.x, y: pc.y, color: '#34d399', width: 3, label: 'All requests together' });
        const xq = Math.log10(1 / (1 - G.q));
        const pcol = { truth: '#34d399', avg: '#f87171', wavg: '#fb923c', max: '#e879f9', histProm: '#22d3ee', histFine: '#a3e635' };
        const pts = a.estimates.map(e => ({ x: xq, y: e.value, color: pcol[e.key], label: e.label, r: e.key === 'truth' ? 7 : 5 }));
        const maxY = a.pooled[a.pooled.length - 1];
        const xmax = Math.log10(a.pooled.length);
        plot($('g-chart'), {
            title: 'Percentile distribution of each group and of all requests, with each method\'s answer marked',
            x: { min: 0, max: xmax, ticks: pctTicks(xmax), label: 'Percentile' }, y: { type: 'log', min: Math.max(1, a.pooled[0] * 0.8), max: maxY * 1.3, label: 'Latency (ms)', fmt: tickMs },
            series, points: pts, vlines: [{ x: xq, color: '#94a3b8' }],
            hoverText: (xv) => `${fmtPercentileX(xv)}  ` + series.map(s => `${s.label.replace(' on its own', '')} ${fmtMs(s.y[nearestIndex(s.x, xv)])}`).join('   ')
        });

        table($('g-means'), ['Measure', 'Value', 'Comment'], [
            { cls: 'truth', cells: ['Overall mean, from all requests', fmtMs(a.meanTruth), 'Reference'] },
            ['Average of group means, weighted by traffic', fmtMs(a.meanWeighted), { text: 'Exactly equal. Means add up.', cls: 'good' }],
            ['Plain average of group means', fmtMs(a.meanUnweighted), { text: Math.abs(a.meanUnweighted - a.meanTruth) < 1e-6 * a.meanTruth ? 'Equal here because traffic is equal' : 'Different, because it ignores traffic', cls: Math.abs(a.meanUnweighted - a.meanTruth) < 1e-6 * a.meanTruth ? 'good' : 'bad' }]
        ], { num: [1] });
    }

    function gCounter() {
        const res = Lab.runCounterexample(), ce = Lab.COUNTEREXAMPLE;
        const describe = (pairs) => pairs.map(([v, c]) => `${fmtInt(c)} at ${fmtInt(v)} ms`).join(', ');
        const rows = [];
        ce.scenarios.forEach((s, si) => {
            s.groups.forEach((g, gi) => rows.push([gi === 0 ? s.name : '', `Group ${gi + 1}`, describe(g), fmtInt(res[si].perGroup[gi].n), fmtMs(res[si].perGroup[gi].p)]));
            rows.push({ cls: 'truth', cells: ['', 'All requests together', '', fmtInt(res[si].pooledN), { text: fmtMs(res[si].pooled), cls: 'bad' }] });
        });
        table($('g-counter'), ['', 'Group', 'Request times', 'Requests', '99th percentile'], rows, { num: [3, 4] });
    }

    function gInit() {
        presetButtons($('g-presets'), G.presets, (p) => { G.groups = p.groups.map(g => ({ ...g })); G.q = p.q; $('g-q').value = String(p.q); $('g-blurb').textContent = p.blurb; gTable(); gRender(); });
        $('g-q').replaceChildren(...[0.5, 0.9, 0.95, 0.99, 0.999].map(q => h('option', { value: String(q), text: qLabel(q) + ' percentile' })));
        $('g-q').value = String(G.q);
        $('g-q').addEventListener('change', () => { G.q = parseFloat($('g-q').value); gRender(); });
        $('g-reseed').addEventListener('click', () => { G.seed = (G.seed * 7919 + 13) % 1000003; gRender(); });
        const first = G.presets[0];
        G.groups = first.groups.map(g => ({ ...g }));
        $('g-blurb').textContent = first.blurb;
        markPreset($('g-presets'), first.key);
        gTable(); gRender(); gCounter();
    }

    /* ======================================================================
       2. Coordinated omission
       ====================================================================== */

    const C = { rate: 100, serviceMs: 2, stallLen: 5, stallStart: 30, duration: 60, jitter: false, seed: 5 };
    const C_SCHEMA = [
        { k: 'rate', label: 'Planned requests per second', min: 10, max: 2000, step: 10 },
        { k: 'serviceMs', label: 'Normal time per request (ms)', min: 0.1, max: 90, step: 0.5 },
        { k: 'stallLen', label: 'Length of the stall (s)', min: 0.5, max: 30, step: 0.5 },
        { k: 'stallStart', label: 'Stall starts at (s)', min: 1, max: 250, step: 1 },
        { k: 'duration', label: 'Test length (s)', min: 20, max: 300, step: 10 },
        { k: 'jitter', label: 'Random request times (not exactly equal)', type: 'check' }
    ];

    function coRender() {
        const p = { ...C };
        const T = 1000 / p.rate;
        if (p.serviceMs >= T * 0.95) p.serviceMs = Math.max(0.1, T * 0.5);
        if (p.stallStart + p.stallLen > p.duration - 5) p.stallStart = Math.max(1, p.duration - p.stallLen - 5);
        if (p.duration * p.rate > 600000) p.duration = Math.floor(600000 / p.rate);
        const r = Lab.runCO(p);
        const rows = [
            ['Requests counted', fmtInt(r.sent), fmtInt(r.correctedSorted.length), fmtInt(r.intended)],
            ['Mean', fmtMs(Lab.mean(r.naiveSorted)), fmtMs(Lab.mean(r.correctedSorted)), fmtMs(Lab.mean(r.trueSorted))]
        ];
        [[0.5, '50th percentile (median)'], [0.9, '90th percentile'], [0.99, '99th percentile'], [0.999, '99.9th percentile'], [1, 'Slowest request']].forEach(([q, name]) => {
            const a = Lab.quantile(r.naiveSorted, q), b = Lab.quantile(r.correctedSorted, q), c = Lab.quantile(r.trueSorted, q);
            rows.push({ cls: q === 0.99 ? 'truth' : '', cells: [name, { text: fmtMs(a), cls: a < c * 0.5 ? 'bad' : '' }, fmtMs(b), { text: fmtMs(c), cls: 'good' }] });
        });
        table($('co-results'), ['', 'Naive tool', 'Corrected with HdrHistogram', 'What users planned to arrive saw'], rows, { num: [1, 2, 3], rowHead: true });
        const n99 = Lab.quantile(r.naiveSorted, 0.99), t99 = Lab.quantile(r.trueSorted, 0.99);
        const v = $('co-summary');
        v.className = 'verdict ' + (t99 > n99 * 3 ? 'bad' : 'warn');
        v.textContent = `The naive tool reports a 99th percentile of ${fmtMs(n99)}. Users arriving on the planned schedule actually saw ${fmtMs(t99)}. The tool counted ${fmtInt(r.sent)} of the ${fmtInt(r.intended)} planned requests. The ${fmtInt(r.intended - r.sent)} it skipped are the ones that would have waited during the stall.`;

        const caveat = ' The HdrHistogram correction is an approximation. It is closest at the extreme tail and can understate lower percentiles, because it cannot know about the queue that built up behind the stall.';
        const exact = !p.jitter && Math.abs(p.stallStart * p.rate - Math.round(p.stallStart * p.rate)) < 1e-9 && p.serviceMs / 1000 < 1 / p.rate;
        const chk = $('co-check');
        if (exact) {
            const pr99 = Lab.predictTrueQuantile(p, 0.99), pr999 = Lab.predictTrueQuantile(p, 0.999);
            chk.textContent = `Closed-form check: the latency of the j-th planned request after the stall begins is stall + service − j × (spacing − service). That predicts a true 99th percentile of ${fmtMs(pr99)} and a 99.9th of ${fmtMs(pr999)}. The simulation gave ${fmtMs(t99)} and ${fmtMs(Lab.quantile(r.trueSorted, 0.999))}.` + caveat;
        } else {
            chk.textContent = 'With random request times, or when the stall does not begin on a planned send time, there is no simple closed form, so the simulation result stands alone.' + caveat;
        }

        const dsT = downsampleMax(r.openT, r.openLat, 1500), dsN = downsampleMax(r.closedT, r.closedLat, 1500);
        const lineN = withGaps(dsN.x, dsN.y);
        const ymin = Math.max(0.05, p.serviceMs * 0.7), ymax = Math.max(maxOf(r.openLat), maxOf(r.closedLat)) * 1.3;
        plot($('co-time'), {
            title: 'Latency over time: naive tool against users arriving on the planned schedule',
            x: { min: 0, max: p.duration, label: 'Time (s)', fmt: (v) => v + 's' }, y: { type: 'log', min: ymin, max: ymax, label: 'Latency (ms)', fmt: tickMs },
            series: [{ x: dsT.x, y: dsT.y, color: '#34d399', width: 2, label: 'Users on the planned schedule (measured from planned time)' }, { x: lineN.x, y: lineN.y, color: '#f87171', width: 1.8, label: 'What the naive tool recorded (no line where it recorded nothing)' }],
            hoverText: (xv) => `${xv.toFixed(1)}s  planned ${fmtMs(dsT.y[nearestIndex(dsT.x, xv)])}   naive ${fmtMs(dsN.y[nearestIndex(dsN.x, xv)])}`
        });
        const cN = Lab.percentileCurve(r.naiveSorted, 240), cC = Lab.percentileCurve(r.correctedSorted, 240), cT = Lab.percentileCurve(r.trueSorted, 240);
        const xmax = Math.max(cN.x[cN.x.length - 1], cC.x[cC.x.length - 1], cT.x[cT.x.length - 1]);
        plot($('co-dist'), {
            title: 'Percentile distribution of the naive tool, the corrected tool and the true experience',
            x: { min: 0, max: xmax, ticks: pctTicks(xmax), label: 'Percentile' }, y: { type: 'log', min: ymin, max: ymax, label: 'Latency (ms)', fmt: tickMs },
            series: [{ x: cN.x, y: cN.y, color: '#f87171', width: 2.5, label: 'Naive tool' }, { x: cC.x, y: cC.y, color: '#fbbf24', width: 2, dash: '6 4', label: 'Corrected with HdrHistogram' }, { x: cT.x, y: cT.y, color: '#34d399', width: 2.5, label: 'What users saw' }],
            hoverText: (xv) => `${fmtPercentileX(xv)}  naive ${fmtMs(cN.y[nearestIndex(cN.x, xv)])}   corrected ${fmtMs(cC.y[nearestIndex(cC.x, xv)])}   true ${fmtMs(cT.y[nearestIndex(cT.x, xv)])}`
        });
        $('status').textContent = '';
        if (p.serviceMs !== C.serviceMs || p.stallStart !== C.stallStart || p.duration !== C.duration) $('status').textContent = 'Some settings were adjusted so the test stays valid: the service time must be shorter than the request spacing, the stall must end before the test does, and very large tests are capped.';
    }

    /* ======================================================================
       3. Fan-out
       ====================================================================== */

    const F = { n: 100, pct: '99', median: 10, p99: 1000, seed: 3 };
    const F_SCHEMA = [
        { k: 'n', label: 'Calls a user request waits for, in parallel', min: 1, max: 5000, step: 1 },
        { k: 'pct', label: 'A call is "slow" if slower than this percentile', type: 'select', options: [['90', '90th'], ['95', '95th'], ['99', '99th'], ['99.9', '99.9th'], ['99.99', '99.99th']] },
        { k: 'median', label: 'Typical single call (ms)', min: 1, max: 1000, step: 1 },
        { k: 'p99', label: 'Single call 99th percentile (ms)', min: 2, max: 60000, step: 10 }
    ];

    function fanRender() {
        const N = Math.round(F.n), pctNum = parseFloat(F.pct), pSlow = 1 - pctNum / 100;
        const exact = Lab.fanoutProb(pSlow, N);
        const trials = clamp(Math.floor(2e7 / N), 2000, 60000);
        const mc = Lab.fanoutMC(pSlow, N, trials, Lab.rng(F.seed * 101 + 7));
        const verdict = $('fan-summary');
        verdict.className = 'verdict ' + (exact > 0.2 ? 'bad' : 'warn');
        verdict.textContent = `Each call is slow only ${(pSlow * 100).toFixed(pSlow < 0.001 ? 2 : 1)}% of the time. A user request that waits for ${fmtInt(N)} of them is slow ${(exact * 100).toFixed(1)}% of the time.`;
        const paper = (N === 100 && pctNum === 99) ? 'Dean and Barroso report 63% for this case.' : (N === 2000 && pctNum === 99.99) ? 'Dean and Barroso report "almost one in five" for this case.' : '';
        table($('fan-results'), ['', 'Value', 'Note'], [
            ['Chance a single call is slow', (pSlow * 100).toFixed(pSlow < 0.001 ? 3 : 2) + '%', `A call slower than the ${F.pct}th percentile`],
            { cls: 'truth', cells: [`Chance a user request is slow (formula 1 − (1 − p)^${N})`, { text: (exact * 100).toFixed(2) + '%', cls: 'bad' }, paper || 'Exact, for independent calls'] },
            ['Same chance by simulation', (mc.p * 100).toFixed(2) + '%', `${fmtInt(mc.trials)} simulated requests, margin about ±${(2 * mc.se * 100).toFixed(2)} points (two standard errors)`]
        ], { num: [1], rowHead: true });

        // Chart: probability against number of calls
        const ns = []; for (let i = 0; i <= 90; i++) ns.push(Math.pow(10, (i / 90) * Math.log10(5000)));
        const colors = { '90': '#60a5fa', '95': '#22d3ee', '99': '#fbbf24', '99.9': '#fb923c', '99.99': '#f87171' };
        const series = ['90', '99', '99.9', '99.99'].map(k => ({ x: ns, y: ns.map(n => 100 * Lab.fanoutProb(1 - parseFloat(k) / 100, n)), color: colors[k], width: k === F.pct ? 3 : 1.6, label: `Call is slower than its ${k}th percentile` }));
        if (!['90', '99', '99.9', '99.99'].includes(F.pct)) series.push({ x: ns, y: ns.map(n => 100 * Lab.fanoutProb(pSlow, n)), color: colors[F.pct], width: 3, label: `Call is slower than its ${F.pct}th percentile` });
        plot($('fan-chart'), {
            title: 'Share of user requests that hit at least one slow call, by number of calls',
            x: { type: 'log', min: 1, max: 5000, label: 'Calls a user request waits for', fmt: (v) => fmtInt(v) }, y: { min: 0, max: 100, label: 'Share of user requests that are slow (%)', fmt: (v) => v + '%' },
            series,
            points: [{ x: 100, y: 100 * Lab.fanoutProb(0.01, 100), color: '#34d399', label: 'Paper: 100 servers, 1% slow gives 63%', r: 5 }, { x: 2000, y: 100 * Lab.fanoutProb(1e-4, 2000), color: '#a3e635', label: 'Paper: 2,000 servers, 1 in 10,000 slow gives almost 1 in 5', r: 5 }, { x: N, y: exact * 100, color: '#ffffff', label: 'Your setting', r: 6 }],
            hoverText: (xv) => `${xv < 10 ? xv.toFixed(1) : fmtInt(xv)} calls  ` + ['90', '99', '99.9', '99.99'].map(k => `${k}th: ${(100 * Lab.fanoutProb(1 - parseFloat(k) / 100, xv)).toFixed(1)}%`).join('   ')
        });

        // Latency of the slowest of N calls, lognormal single-call model
        const med = Math.max(1, F.median), p99 = Math.max(med * 1.01, F.p99);
        const sigma = Lab.lognormalSigma(med, p99, 0.99);
        const mcT = clamp(Math.floor(3e6 / N), 3000, 20000);
        const maxes = N <= 300 ? Lab.fanoutLatencyMC(med, sigma, N, mcT, Lab.rng(F.seed * 31 + 5)) : null;
        const rows = [0.5, 0.9, 0.99, 0.999].map(p => {
            const sp = Lab.maxQuantileSingleP(p, N);
            const exactV = Lab.lognormalQuantile(med, sigma, sp), single = Lab.lognormalQuantile(med, sigma, p);
            const enough = maxes && mcT * (1 - p) >= 100;
            const d = sp >= 0.99999 ? 5 : sp >= 0.999 ? 3 : 2;
            return [qLabel(p) + ' percentile' + (p === 0.5 ? ' (median)' : ''), (sp * 100).toFixed(d) + '%', fmtMs(single), { text: fmtMs(exactV), cls: exactV > single * 2 ? 'bad' : '' }, enough ? fmtMs(Lab.quantile(maxes, p)) : '–', (exactV / single).toFixed(1) + '×'];
        });
        table($('fan-latency'), ['User request percentile', 'Equals this percentile of one call', 'One call, same percentile', 'User request (exact)', 'User request (simulated)', 'Slower by'], rows, { num: [1, 2, 3, 4, 5], rowHead: true });
        $('fan-note').textContent = `Assumes every call has the same lognormal shape with median ${med} ms and 99th percentile ${fmtMs(p99)} (spread ${sigma.toFixed(2)}), and that calls are independent. The slowest of ${fmtInt(N)} calls has its p-th percentile at the p^(1/${fmtInt(N)}) percentile of a single call. ` +
            (N > 300 ? 'The simulated column is left out above 300 calls to keep the page fast.' : `Simulated values use ${fmtInt(mcT)} requests and are left out where that is too few to estimate the tail.`);
    }

    /* ======================================================================
       4. Histogram buckets
       ====================================================================== */

    const HB = { // bucket layouts, in ms
        prom: { label: 'Prometheus default buckets (5 ms to 10 s)', bounds: Lab.PROM_DEFAULT_MS },
        docs: { label: 'Prometheus documentation example (100, 200, 300, 450 ms)', bounds: [100, 200, 300, 450] },
        coarse: { label: 'Coarse (100, 500, 1000, 5000 ms)', bounds: [100, 500, 1000, 5000] },
        linear: { label: 'Linear, every 50 ms up to 1 s', bounds: Array.from({ length: 20 }, (_, i) => (i + 1) * 50) },
        fine: { label: 'Fine, 5% steps', bounds: null },
        custom: { label: 'Custom list', bounds: null }
    };
    const H = { dist: 'lognormal', center: 80, sigma: 0.6, layout: 'prom', custom: '50, 100, 200, 300, 500, 1000', slo: 300, q: 0.99, seed: 9 };
    const H_SCHEMA = [
        { k: 'dist', label: 'Shape of the real latencies', type: 'select', options: [['lognormal', 'Typical service (lognormal)'], ['cluster', 'Almost all requests about the same'], ['bimodal', 'Two modes (fast cache hit, slow miss)'], ['heavy', 'Typical, plus 1% ten times slower']] },
        { k: 'center', label: 'Typical latency (ms)', min: 1, max: 5000, step: 5 },
        { k: 'sigma', label: 'Spread', small: 'Larger means a longer tail', min: 0.05, max: 1.5, step: 0.05, needs: (s) => s.dist !== 'cluster' },
        { k: 'layout', label: 'Bucket layout', type: 'select', options: Object.entries(HB).map(([k, v]) => [k, v.label]) },
        { k: 'custom', label: 'Custom bucket bounds (ms, comma separated)', type: 'text', needs: (s) => s.layout === 'custom' },
        { k: 'slo', label: 'Objective threshold (ms)', min: 1, max: 20000, step: 5 },
        { k: 'q', label: 'Percentile to highlight', type: 'select', options: [['0.5', '50th'], ['0.9', '90th'], ['0.95', '95th'], ['0.99', '99th'], ['0.999', '99.9th']] }
    ];
    const H_PRESETS = [
        { key: 'typical', label: 'Typical service', blurb: 'A lognormal service with the default Prometheus buckets. Look at how wide the bucket around the 99th percentile is.', set: { dist: 'lognormal', center: 80, sigma: 0.6, layout: 'prom', slo: 300, q: 0.99 } },
        { key: 'doc220', label: 'Prometheus docs: 220 ms', blurb: 'The documentation\'s example: almost every request takes about 220 ms and the buckets are 100, 200, 300 and 450 ms. The documentation says the 95th percentile is estimated at 295 ms.', set: { dist: 'cluster', center: 220, layout: 'docs', slo: 300, q: 0.95 } },
        { key: 'doc320', label: 'Prometheus docs: 320 ms', blurb: 'The same example after a routing change adds 100 ms. The documentation says the estimate jumps to 443 ms, although the true value is about 320 ms.', set: { dist: 'cluster', center: 320, layout: 'docs', slo: 300, q: 0.95 } },
        { key: 'bimodal', label: 'Cache hits and misses', blurb: 'Most requests are fast, some are slow. The slow mode sits in wide buckets, so its percentiles are the least precise.', set: { dist: 'bimodal', center: 100, sigma: 0.4, layout: 'prom', slo: 100, q: 0.99 } }
    ];

    function hSamples() {
        const r = Lab.rng(H.seed * 17 + 3), n = 100000, out = new Float64Array(n), c = H.center, s = H.sigma;
        for (let i = 0; i < n; i++) {
            const z = Lab.normal(r);
            if (H.dist === 'cluster') out[i] = c * Math.exp(0.01 * z);
            else if (H.dist === 'bimodal') out[i] = r() < 0.85 ? c * 0.1 * Math.exp(0.3 * z) : c * Math.exp(s * z);
            else if (H.dist === 'heavy') out[i] = (r() < 0.01 ? c * 10 : c) * Math.exp(s * z);
            else out[i] = c * Math.exp(s * z);
        }
        out.sort();
        return out;
    }
    function hBounds(sortedMax) {
        if (H.layout === 'fine') return Lab.expBounds(1, 1.05, sortedMax);
        if (H.layout === 'custom') {
            const b = H.custom.split(',').map(x => parseFloat(x.trim())).filter(x => isFinite(x) && x > 0);
            return Array.from(new Set(b)).sort((x, y) => x - y);
        }
        return HB[H.layout].bounds;
    }

    function hRender() {
        const data = hSamples();
        const bounds = hBounds(data[data.length - 1]);
        const status = $('status');
        if (!bounds.length) { $('h-summary').textContent = 'Enter at least one bucket bound above zero.'; return; }
        status.textContent = '';
        const buckets = Lab.histogram(data, bounds);
        const rows = [0.5, 0.9, 0.95, 0.99, 0.999].map(q => {
            const t = Lab.quantile(data, q), e = Lab.bucketQuantile(q, buckets), b = Lab.bucketOf(q, buckets);
            const range = b.hi === Infinity ? `above ${fmtMs(b.lo)}` : `${fmtMs(b.lo)} to ${fmtMs(b.hi)}`;
            const err = (e - t) / t;
            return { cls: q === H.q ? 'truth' : '', cells: [qLabel(q) + ' percentile' + (q === 0.5 ? ' (median)' : ''), fmtMs(t), fmtMs(e), { text: fmtSigned(err), cls: Math.abs(err) > 0.2 ? 'bad' : Math.abs(err) > 0.05 ? 'warn' : 'good' }, range] };
        });
        table($('h-results'), ['Percentile', 'True value', 'Histogram estimate', 'Error', 'The true value could be anywhere in'], rows, { num: [1, 2, 3], rowHead: true });
        const t = Lab.quantile(data, H.q), e = Lab.bucketQuantile(H.q, buckets), b = Lab.bucketOf(H.q, buckets), err = (e - t) / t;
        const v = $('h-summary');
        v.className = 'verdict ' + (Math.abs(err) > 0.2 ? 'bad' : Math.abs(err) > 0.05 ? 'warn' : 'good');
        v.textContent = `At the ${qLabel(H.q)} percentile the histogram says ${fmtMs(e)}. The true value is ${fmtMs(t)} (${fmtSigned(err)}). All the histogram knows is that it lies ${b.hi === Infinity ? 'above ' + fmtMs(b.lo) : 'between ' + fmtMs(b.lo) + ' and ' + fmtMs(b.hi)}.`;

        const cT = Lab.percentileCurve(data, 260);
        const cE = { x: cT.x, y: cT.p.map(p => (p >= 1 ? Lab.bucketQuantile(1, buckets) : Lab.bucketQuantile(p, buckets))) };
        const xmax = cT.x[cT.x.length - 1];
        const ys = cT.y.concat(cE.y).filter(isFinite);
        const ymin = Math.max(0.5, Math.min(...ys) * 0.7), ymax = Math.max(...ys) * 1.4;
        plot($('h-chart'), {
            title: 'True percentile distribution against what the histogram reports',
            x: { min: 0, max: xmax, ticks: pctTicks(xmax), label: 'Percentile' }, y: { type: 'log', min: ymin, max: ymax, label: 'Latency (ms)', fmt: tickMs },
            series: [{ x: cT.x, y: cT.y, color: '#34d399', width: 2.5, label: 'True values' }, { x: cE.x, y: cE.y, color: '#f87171', width: 2, label: 'Histogram estimate' }],
            hlines: bounds.map(y => ({ y })), hlinesLabel: 'Bucket boundaries (dotted)',
            hoverText: (xv) => `${fmtPercentileX(xv)}  true ${fmtMs(cT.y[nearestIndex(cT.x, xv)])}   histogram ${fmtMs(cE.y[nearestIndex(cE.x, xv)])}`
        });

        const trueShare = (() => { let lo = 0, hi = data.length; while (lo < hi) { const m = (lo + hi) >> 1; if (data[m] <= H.slo) lo = m + 1; else hi = m; } return lo / data.length; })();
        const onBound = bounds.some(x => Math.abs(x - H.slo) < 1e-9);
        const estShare = Lab.bucketFractionBelow(H.slo, buckets);
        let lo = 0, hi = Infinity; bounds.forEach(x => { if (x < H.slo) lo = x; if (x > H.slo && hi === Infinity) hi = x; });
        $('h-slo-text').textContent = onBound
            ? `A bucket boundary sits exactly at ${fmtMs(H.slo)}, so the share of requests at or below it is counted, not estimated: ${fmtPct(trueShare, 2)}. The histogram says ${fmtPct(estShare, 2)}.`
            : `There is no bucket boundary at ${fmtMs(H.slo)}. The true share of requests at or below it is ${fmtPct(trueShare, 2)}, and the histogram estimates ${fmtPct(estShare, 2)} by interpolating between ${fmtMs(lo)} and ${hi === Infinity ? 'infinity' : fmtMs(hi)}. Add a bucket at exactly ${fmtMs(H.slo)} to make this exact.`;
    }

    /* ======================================================================
       5. Self-checks
       ====================================================================== */

    function runChecks() {
        const t0 = performance.now();
        const res = Lab.selfCheck();
        const pass = res.filter(r => r.pass).length;
        const v = $('check-summary');
        v.className = 'verdict ' + (pass === res.length ? 'good' : 'bad');
        v.textContent = `${pass} of ${res.length} checks passed (${Math.round(performance.now() - t0)} ms).`;
        table($('check-table'), ['Check', 'Result', 'Expected', 'Source or reason', ''], res.map(r => [r.name, r.fmt(r.got), r.fmt(r.expected) + (r.tol > 0 ? (r.fmt(r.tol) === '0' ? ' (to rounding)' : ' (±' + r.fmt(r.tol) + ')') : ''), r.source, { text: r.pass ? 'Pass' : 'FAIL', cls: r.pass ? 'good' : 'bad' }]), { num: [1, 2] });
    }

    /* ---------- Tabs and start ---------- */

    const TABS = [
        ['groups', '1. Averaged percentiles'], ['co', '2. Missing slow requests'], ['fan', '3. Many calls at once'], ['hist', '4. Histogram buckets'], ['check', '5. Check the maths']
    ];
    function showTab(id) {
        TABS.forEach(([t]) => {
            const on = t === id;
            $('tab-' + t).setAttribute('aria-selected', on ? 'true' : 'false');
            $('tab-' + t).tabIndex = on ? 0 : -1;
            $('panel-' + t).hidden = !on;
        });
        $('status').textContent = '';
        if (id === 'co') coRender();
        if (id === 'fan') fanRender();
        if (id === 'hist') hRender();
        if (id === 'check' && !$('check-table').firstChild) runChecks();
    }

    function init() {
        const list = $('tablist');
        TABS.forEach(([id, label], i) => {
            const b = h('button', { type: 'button', role: 'tab', id: 'tab-' + id, 'aria-controls': 'panel-' + id, 'aria-selected': i === 0 ? 'true' : 'false', tabindex: i === 0 ? '0' : '-1', text: label });
            b.addEventListener('click', () => showTab(id));
            b.addEventListener('keydown', (e) => {
                let n = -1;
                if (e.key === 'ArrowRight') n = (i + 1) % TABS.length; else if (e.key === 'ArrowLeft') n = (i - 1 + TABS.length) % TABS.length;
                else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = TABS.length - 1;
                if (n >= 0) { e.preventDefault(); showTab(TABS[n][0]); $('tab-' + TABS[n][0]).focus(); }
            });
            list.append(b);
        });

        gInit();

        const coDebounced = debounce(coRender, 120);
        buildControls($('co-controls'), C_SCHEMA, C, coDebounced, 'co-');
        const fanDebounced = debounce(fanRender, 150);
        buildControls($('fan-controls'), F_SCHEMA, F, fanDebounced, 'fan-');

        const hDebounced = debounce(hRender, 150);
        const hc = buildControls($('h-controls'), H_SCHEMA, H, () => { H.q = parseFloat(H.q); markPreset($('h-presets'), null); hDebounced(); }, 'h-');
        presetButtons($('h-presets'), H_PRESETS, (p) => { Object.assign(H, p.set); H.q = p.set.q; hc.fill(); $('h-blurb').textContent = p.blurb; hRender(); });
        $('h-blurb').textContent = H_PRESETS[0].blurb;
        markPreset($('h-presets'), 'typical');

        $('run-checks').addEventListener('click', runChecks);
        $('export-values').addEventListener('click', () => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(Lab.exportValues())], { type: 'application/json' }));
            const a = h('a', { href: url, download: 'dashboard-lies-values.json' });
            document.body.append(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
        });
        window.DashboardLies = { G, C, F, H, gRender, coRender, fanRender, hRender, runChecks, showTab };
    }

    init();
})();
