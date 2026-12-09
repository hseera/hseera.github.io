/* Interface for the cost of indecision calculator. All maths is in calc.js. */
(function () {
    'use strict';
    var C = window.Indecision;

    var HINTS = {
        people: 'Everyone who attends.',
        rateLow: 'Salary plus on-costs, per person per working day. Use a range if you would rather not use real figures.',
        rateHigh: 'The top of the range. Use the same number as the low figure for a single figure.',
        hoursPerDay: 'Used to turn a daily cost into an hourly one.',
        duration: 'How long each meeting runs.',
        prep: 'Reading and preparation before each meeting, per person. 0 if none.',
        refocus: 'Optional. Time to get back into work after a meeting. Starts at 0 because estimates vary.',
        rounds: 'How many meetings ended without a decision. Do not count the one that decides.',
        gap: 'Working days between one meeting and the next.',
        delay: 'What each working day without a decision costs: a blocked team, a rising price, a slipping project. 0 counts meeting time only.'
    };

    var DEFAULTS = { rateLow: '400', rateHigh: '800', hoursPerDay: '8', refocus: '0', delay: '500' };

    var READY_FIELDS = [
        { key: 'decision', label: 'The decision needed', hint: 'One sentence, for example "Choose the vendor for X".', tbc: true },
        { key: 'decider', label: 'Who decides', hint: 'One named person, not a group.' },
        { key: 'options', label: 'Options', hint: 'For example "A; B; do nothing".' },
        { key: 'preread', label: 'What to read beforehand', hint: 'A document title or link.' },
        { key: 'deadline', label: 'Decide by', hint: 'A date.' },
        { key: 'fallback', label: 'If there is no agreement', hint: 'For example "The decider chooses on the day".' }
    ];

    function $(id) { return document.getElementById(id); }
    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function money(n) {
        var v = Math.round(n);
        return '$' + v.toLocaleString('en-US');
    }
    function range(o) {
        var lo = Math.round(o.low), hi = Math.round(o.high);
        return lo === hi ? money(lo) : money(lo) + ' to ' + money(hi);
    }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

    // ---- inputs -----------------------------------------------------------
    var inputs = {};

    function addField(parent, id, label, hint, cls) {
        var f = el('div', 'field' + (cls ? ' ' + cls : ''));
        var l = el('label', '', label);
        l.setAttribute('for', id);
        if (hint) { l.appendChild(el('small', '', hint)); }
        f.appendChild(l);
        parent.appendChild(f);
        return f;
    }

    function buildInputs() {
        var host = $('inputs');
        C.FIELD_ORDER.forEach(function (key) {
            var id = 'f-' + key;
            var f = addField(host, id, C.FIELDS[key].label, HINTS[key]);
            var inp = el('input');
            inp.type = 'text';
            inp.id = id;
            inp.setAttribute('inputmode', 'decimal');
            inp.setAttribute('autocomplete', 'off');
            inp.addEventListener('input', update);
            f.appendChild(inp);
            var err = el('span', 'err');
            err.id = 'err-' + key;
            f.appendChild(err);
            inp.setAttribute('aria-describedby', err.id);
            inputs[key] = inp;
        });
    }

    function readRaw() {
        var raw = {};
        C.FIELD_ORDER.forEach(function (key) { raw[key] = inputs[key].value; });
        return raw;
    }

    function setPreset(id) {
        var p = null;
        C.PRESETS.forEach(function (x) { if (x.id === id) p = x; });
        if (!p) return;
        ['people', 'duration', 'prep', 'rounds', 'gap'].forEach(function (k) { inputs[k].value = String(p[k]); });
        $('preset-note').textContent = p.note + ' These numbers are illustrative. Replace them with your own.';
        update();
    }

    // ---- results ----------------------------------------------------------
    function row(table, label, o, strong) {
        var tr = el('tr', strong ? 'strong' : '');
        tr.appendChild(el('th', '', label));
        tr.lastChild.setAttribute('scope', 'row');
        tr.appendChild(el('td', 'num', money(o.low)));
        tr.appendChild(el('td', 'num', money(o.avg)));
        tr.appendChild(el('td', 'num', money(o.high)));
        table.appendChild(tr);
    }

    function renderResults(v, r) {
        var host = $('results');
        host.textContent = '';

        var big = el('div', 'big');
        big.appendChild(el('span', 'num', money(r.total.avg)));
        big.appendChild(el('span', 'sub', 'cost of indecision' + (r.total.low === r.total.high ? '' : ' (average of ' + range(r.total) + ')')));
        host.appendChild(big);

        var line;
        if (v.rounds === 0) {
            line = 'No meetings ended without a decision, so there is no indecision cost. The meeting that decides costs ' + range(r.meeting) + '.';
        } else {
            line = plural(v.rounds, 'meeting', 'meetings') + ' without a decision cost ' + range(r.wasted) + ' in people\'s time. Waiting ' + plural(r.daysWaiting, 'working day', 'working days') +
                ' cost ' + money(r.delay.avg) + '.';
            if (r.delay.avg > 0) line += ' Waiting is ' + Math.round(r.delayShare * 100) + '% of the total.';
        }
        host.appendChild(el('p', 'verdict', line));

        var wrap = el('div', 'tablewrap');
        var t = el('table');
        var head = el('tr');
        ['', 'Low', 'Average', 'High'].forEach(function (h, i) {
            var th = el('th', i ? 'num' : '', h);
            th.setAttribute('scope', 'col');
            head.appendChild(th);
        });
        t.appendChild(head);
        row(t, 'One meeting', r.meeting);
        row(t, plural(v.rounds, 'meeting', 'meetings') + ' with no decision', r.wasted);
        row(t, 'Waiting (' + plural(r.daysWaiting, 'working day', 'working days') + ')', r.delay);
        row(t, 'Cost of indecision', r.total, true);
        row(t, 'Plus the meeting that decides', r.allIn);
        wrap.appendChild(t);
        host.appendChild(wrap);

        host.appendChild(el('p', 'hint', 'Each further round without a decision costs about ' + range(r.extraRound) + ': one more meeting' +
            (v.gap > 0 && v.delay > 0 ? ' and ' + plural(v.gap, 'more working day', 'more working days') + ' of waiting' : '') + '.'));
    }


    // ---- chart: cumulative cost over time (inline SVG, no libraries) ---------
    var SVGNS = 'http://www.w3.org/2000/svg';
    function svg(name, attrs, text) {
        var e = document.createElementNS(SVGNS, name);
        if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
        if (text !== undefined) e.textContent = text;
        return e;
    }
    function shortMoney(n) {
        if (n >= 1e6) return '$' + (Math.round(n / 1e5) / 10) + 'M';
        if (n >= 1e3) return '$' + (Math.round(n / 100) / 10) + 'k';
        return '$' + Math.round(n);
    }
    function dayText(n) { return String(Math.round(n * 10) / 10); }

    function renderChart(v, r) {
        var host = $('chart-wrap');
        host.textContent = '';
        if (v.rounds === 0 || r.daysWaiting === 0) {
            if (v.rounds > 0) {
                host.appendChild(el('p', 'hint', 'The graph needs time between meetings. With 0 working days between them, every meeting happens at once, so there is no line to draw.'));
            }
            return;
        }
        var tl = C.timeline(v);
        var W = 640, H = 330, ml = 62, mr = 18, mt = 22, mb = 48;
        var pw = W - ml - mr, ph = H - mt - mb;
        var yt = C.niceTicks(tl.high[tl.high.length - 1][1], 5);
        var xt = C.niceTicks(tl.days, 6, 1);
        function X(d) { return ml + (d / tl.days) * pw; }
        function Y(c) { return mt + (1 - c / yt.max) * ph; }
        function pts(list) { return list.map(function (p) { return X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1); }).join(' '); }

        var wrap = el('div', 'chart');
        wrap.appendChild(el('h3', '', 'Building up over time'));
        wrap.appendChild(el('p', 'hint', 'Total cost of indecision, by working day. It steps up at each meeting and climbs while people wait.'));

        var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-labelledby': 'chart-title chart-desc' });
        s.appendChild(svg('title', { id: 'chart-title' }, 'Cost of indecision over time'));
        s.appendChild(svg('desc', { id: 'chart-desc' }, 'Cost rises from $0 on day 0 to ' + money(r.total.avg) + ' on day ' + dayText(tl.days) + ', when the decision is made. The numbers are listed below the chart.'));

        yt.ticks.forEach(function (t) {
            s.appendChild(svg('line', { x1: ml, x2: W - mr, y1: Y(t).toFixed(1), y2: Y(t).toFixed(1), 'class': 'gridline' }));
            s.appendChild(svg('text', { x: ml - 8, y: (Y(t) + 4).toFixed(1), 'text-anchor': 'end', 'class': 'tick' }, shortMoney(t)));
        });
        xt.ticks.forEach(function (t) {
            if (t > tl.days + 1e-9) return;
            s.appendChild(svg('line', { x1: X(t).toFixed(1), x2: X(t).toFixed(1), y1: mt + ph, y2: mt + ph + 5, 'class': 'axis' }));
            s.appendChild(svg('text', { x: X(t).toFixed(1), y: mt + ph + 19, 'text-anchor': 'middle', 'class': 'tick' }, dayText(t)));
        });
        s.appendChild(svg('line', { x1: ml, x2: W - mr, y1: mt + ph, y2: mt + ph, 'class': 'axis' }));
        s.appendChild(svg('line', { x1: ml, x2: ml, y1: mt, y2: mt + ph, 'class': 'axis' }));
        s.appendChild(svg('text', { x: ml + pw / 2, y: H - 8, 'text-anchor': 'middle', 'class': 'axis-title' }, 'Working days'));

        if (r.total.low !== r.total.high) {
            s.appendChild(svg('polygon', { points: pts(tl.low) + ' ' + pts(tl.high.slice().reverse()), 'class': 'band' }));
        }
        // the day the decision is made
        s.appendChild(svg('line', { x1: X(tl.days).toFixed(1), x2: X(tl.days).toFixed(1), y1: mt, y2: mt + ph, 'class': 'decide' }));
        s.appendChild(svg('text', { x: (X(tl.days) - 6).toFixed(1), y: mt + 12, 'text-anchor': 'end', 'class': 'decide-label' }, 'Decision made, day ' + dayText(tl.days)));
        if (v.delay > 0) {
            s.appendChild(svg('polyline', { points: pts(tl.waiting), 'class': 'line-wait' }));
        }
        s.appendChild(svg('polyline', { points: pts(tl.avg), 'class': 'line-avg' }));
        if (v.rounds <= 20) {
            tl.meetingDays.forEach(function (d, i) {
                s.appendChild(svg('circle', { cx: X(d).toFixed(1), cy: Y(tl.avg[2 * i + 1][1]).toFixed(1), r: 4, 'class': 'dot' }));
            });
        }
        wrap.appendChild(s);

        var lg = el('ul', 'legend');
        function item(swCls, text) {
            var li = el('li');
            li.appendChild(el('span', 'sw ' + swCls));
            li.appendChild(el('span', '', text));
            lg.appendChild(li);
        }
        item('', 'Average cost of indecision (a dot for each meeting with no decision)');
        if (r.total.low !== r.total.high) item('band', 'Low to high');
        if (v.delay > 0) item('wait', 'Waiting alone');
        wrap.appendChild(lg);

        var det = el('details');
        det.appendChild(el('summary', '', 'Show the numbers'));
        var wr = el('div', 'tablewrap');
        var t = el('table');
        var head = el('tr');
        ['Working day', 'What happens', 'Total so far (average)', 'Low to high'].forEach(function (h, i) {
            var th = el('th', i > 1 ? 'num' : '', h);
            th.setAttribute('scope', 'col');
            head.appendChild(th);
        });
        t.appendChild(head);
        function addRow(day, what, i0, p) {
            var tr = el('tr');
            tr.appendChild(el('td', 'num', dayText(day)));
            tr.appendChild(el('td', '', what));
            tr.appendChild(el('td', 'num', money(tl.avg[p][1])));
            tr.appendChild(el('td', 'num', money(tl.low[p][1]) + ' to ' + money(tl.high[p][1])));
            t.appendChild(tr);
        }
        tl.meetingDays.forEach(function (d, i) {
            addRow(d, 'Meeting ' + (i + 1) + ' ends with no decision', i, 2 * i + 1);
        });
        addRow(tl.days, 'The decision is made', v.rounds, tl.avg.length - 1);
        wr.appendChild(t);
        det.appendChild(wr);
        wrap.appendChild(det);
        host.appendChild(wrap);
    }

    function renderCompare(v) {
        var host = $('compare');
        host.textContent = '';
        var list = C.compare(v);
        var max = 0;
        list.forEach(function (x) { if (x.result.total.avg > max) max = x.result.total.avg; });
        var bars = el('div', 'bars');
        list.forEach(function (x) {
            var p = x.preset, res = x.result;
            var b = el('div', 'bar');
            var name = el('div', 'name');
            name.appendChild(el('strong', '', p.label));
            name.appendChild(el('span', 'meta', p.people + ' people, ' + p.duration + ' h, ' + plural(p.rounds, 'meeting', 'meetings') + ' with no decision, ' + plural(p.gap, 'day', 'days') + ' apart'));
            b.appendChild(name);
            var track = el('div', 'track');
            track.setAttribute('aria-hidden', 'true');
            var fill = el('div', 'fill');
            fill.style.width = (max > 0 ? Math.max(res.total.avg / max * 100, 0.5) : 0.5) + '%';
            track.appendChild(fill);
            b.appendChild(track);
            b.appendChild(el('div', 'val', money(res.total.avg) + ' (' + range(res.total) + ')'));
            bars.appendChild(b);
        });
        host.appendChild(bars);
    }

    function update() {
        var val = C.validate(readRaw());
        C.FIELD_ORDER.forEach(function (key) {
            var bad = !!val.errors[key];
            inputs[key].setAttribute('aria-invalid', bad ? 'true' : 'false');
            $('err-' + key).textContent = bad ? val.errors[key] : '';
        });
        var st = $('status');
        if (!val.ok) {
            st.className = 'status bad';
            st.textContent = 'Some inputs need attention. Results are hidden until they are fixed.';
            $('results').textContent = '';
            $('chart-wrap').textContent = '';
            $('compare').textContent = '';
            return;
        }
        st.className = 'status';
        st.textContent = '';
        var r = C.compute(val.values);
        renderResults(val.values, r);
        renderChart(val.values, r);
        renderCompare(val.values);
    }

    // ---- checklist --------------------------------------------------------
    var ready = {};

    function buildReady() {
        var host = $('ready-inputs');
        READY_FIELDS.forEach(function (f) {
            var id = 'r-' + f.key;
            var wrap = addField(host, id, f.label, f.hint, f.key === 'decision' ? 'wide' : '');
            var inp = el('input');
            inp.type = 'text';
            inp.id = id;
            inp.maxLength = 200;
            inp.setAttribute('autocomplete', 'off');
            inp.addEventListener('input', updateReady);
            wrap.appendChild(inp);
            ready[f.key] = inp;
        });
    }

    function readFields() {
        var o = {};
        READY_FIELDS.forEach(function (f) { o[f.key] = ready[f.key].value; });
        return o;
    }

    function updateReady() {
        var f = readFields();
        var rd = C.readiness(f);
        var v = $('ready-verdict');
        var cls = rd.ready === rd.total ? 'good' : (rd.ready >= 3 ? 'warn' : 'bad');
        v.className = 'verdict ' + cls;
        v.textContent = rd.ready === rd.total
            ? 'Ready to decide: all ' + rd.total + ' are in place.'
            : 'Ready to decide: ' + rd.ready + ' of ' + rd.total + '. Missing: ' + rd.missing.join(', ') + '.';
        $('agenda-out').value = C.agenda(f);
        $('copy-status').textContent = '';
    }

    function copyAgenda() {
        var ta = $('agenda-out');
        var done = function (ok) {
            $('copy-status').textContent = ok ? 'Copied.' : 'Could not copy. Select the text and copy it.';
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(ta.value).then(function () { done(true); }, function () {
                ta.focus(); ta.select();
                done(false);
            });
        } else {
            ta.focus(); ta.select();
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
            done(ok);
        }
    }

    // ---- self-check -------------------------------------------------------
    function renderChecks() {
        var checks = C.selfCheck();
        var pass = checks.filter(function (c) { return c.ok; }).length;
        var sum = $('check-summary');
        sum.textContent = pass + ' of ' + checks.length + ' checks pass.';
        sum.className = 'verdict ' + (pass === checks.length ? 'good' : 'bad');
        var tbl = $('check-table');
        tbl.textContent = '';
        var head = el('tr');
        ['Check', 'Result'].forEach(function (h) {
            var th = el('th', '', h);
            th.setAttribute('scope', 'col');
            head.appendChild(th);
        });
        tbl.appendChild(head);
        checks.forEach(function (c) {
            var tr = el('tr');
            tr.appendChild(el('td', '', c.name));
            tr.appendChild(el('td', c.ok ? 'good' : 'bad', c.ok ? 'pass' : 'FAIL ' + (c.detail || '')));
            tbl.appendChild(tr);
        });
    }

    // ---- start ------------------------------------------------------------
    function init() {
        buildInputs();
        buildReady();
        var sel = $('preset');
        C.PRESETS.forEach(function (p) {
            var o = el('option', '', p.label);
            o.value = p.id;
            sel.appendChild(o);
        });
        sel.value = 'enterprise';
        sel.addEventListener('change', function () { setPreset(sel.value); });
        Object.keys(DEFAULTS).forEach(function (k) { inputs[k].value = DEFAULTS[k]; });
        $('copy').addEventListener('click', copyAgenda);
        setPreset('enterprise');
        updateReady();
        renderChecks();
    }
    init();
})();
