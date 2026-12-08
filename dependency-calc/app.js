/* Interface for the dependency availability calculator. All maths is in calc.js. */
(function () {
    'use strict';
    var A = window.Avail;

    var PRESETS = [
        {
            id: 'five', label: 'Five services at 99.9% in a row', beta: 0,
            note: 'The headline case. Five required services, one instance each, each available 99.9% of the time.',
            deps: [['Service A', '99.9', 1, 1, true], ['Service B', '99.9', 1, 1, true], ['Service C', '99.9', 1, 1, true], ['Service D', '99.9', 1, 1, true], ['Service E', '99.9', 1, 1, true]]
        },
        {
            id: 'web', label: 'A typical web request (illustrative)', beta: 10,
            note: 'Illustrative numbers, not any vendor\'s. App servers need 2 of 3 up, the database is a primary plus a standby, and the cache is optional because the request falls back to the database.',
            deps: [['Load balancer', '99.99', 1, 1, true], ['App servers', '99.95', 3, 2, true], ['Database', '99.95', 2, 1, true], ['Cache', '99.9', 1, 1, false], ['Auth service', '99.9', 1, 1, true], ['Payments API', '99.5', 1, 1, true]]
        },
        {
            id: 'weak', label: 'Four strong links and one weak one', beta: 0,
            note: 'Four dependencies at 99.99% and one at 99%. The weak one sets the result, and improving the others barely helps.',
            deps: [['Gateway', '99.99', 1, 1, true], ['Orders', '99.99', 1, 1, true], ['Inventory', '99.99', 1, 1, true], ['Pricing', '99.99', 1, 1, true], ['Legacy partner feed', '99', 1, 1, true]]
        },
        {
            id: 'indep', label: 'Three replicas that fail independently', beta: 0,
            note: 'One service, three replicas at 99.9% each, one needed. Independent failures give a very high figure. Move the shared-failure slider up to see how much of it is lost.',
            deps: [['Service', '99.9', 3, 1, true]]
        },
        {
            id: 'corr', label: 'Three replicas that fail together', beta: 30,
            note: 'The same service, with 30% of each replica\'s downtime caused by something shared (a bad deploy, one zone, one config). The replicas help far less than their count suggests.',
            deps: [['Service', '99.9', 3, 1, true]]
        }
    ];

    var state = { deps: [], beta: 0, nextId: 1 };

    function $(id) { return document.getElementById(id); }
    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function addDep(name, availText, n, k, required) {
        state.deps.push({ id: state.nextId++, name: name, availText: availText, n: String(n), k: String(k), required: required });
    }

    function loadPreset(id) {
        var p = null;
        for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) p = PRESETS[i];
        if (!p) return;
        state.deps = [];
        p.deps.forEach(function (d) { addDep(d[0], d[1], d[2], d[3], d[4]); });
        state.beta = p.beta;
        $('beta').value = String(p.beta);
        $('beta-out').textContent = p.beta + '%';
        $('preset-note').textContent = p.note;
        buildRows();
        update();
    }

    // ---- rows ----------------------------------------------------------

    function field(cls, labelText, input, id) {
        var f = el('div', 'field ' + cls);
        var l = el('label', null, labelText);
        l.htmlFor = id;
        f.appendChild(l);
        f.appendChild(input);
        return f;
    }

    function buildRows() {
        var host = $('rows');
        host.textContent = '';
        state.deps.forEach(function (d, idx) {
            var row = el('div', 'dep' + (d.required ? '' : ' optional'));
            row.dataset.id = String(d.id);

            var name = el('input'); name.type = 'text'; name.id = 'name-' + d.id; name.value = d.name; name.maxLength = 60; name.autocomplete = 'off';
            name.addEventListener('input', function () { d.name = name.value; update(); });
            row.appendChild(field('name-f', 'Name', name, name.id));

            var av = el('input'); av.type = 'text'; av.id = 'av-' + d.id; av.value = d.availText; av.inputMode = 'decimal'; av.autocomplete = 'off';
            av.addEventListener('input', function () { d.availText = av.value; update(); });
            row.appendChild(field('', 'Availability (%)', av, av.id));

            var n = el('input'); n.type = 'number'; n.id = 'n-' + d.id; n.min = '1'; n.max = String(A.MAX_REPLICAS); n.step = '1'; n.value = d.n;
            n.addEventListener('input', function () { d.n = n.value; update(); });
            row.appendChild(field('', 'Replicas', n, n.id));

            var k = el('input'); k.type = 'number'; k.id = 'k-' + d.id; k.min = '1'; k.max = String(A.MAX_REPLICAS); k.step = '1'; k.value = d.k;
            k.addEventListener('input', function () { d.k = k.value; update(); });
            row.appendChild(field('', 'Needed up', k, k.id));

            var req = el('input'); req.type = 'checkbox'; req.id = 'req-' + d.id; req.checked = d.required;
            req.addEventListener('change', function () {
                d.required = req.checked;
                row.className = 'dep' + (d.required ? '' : ' optional');
                update();
            });
            var rf = el('div', 'field check');
            rf.appendChild(req);
            var rl = el('label', null, 'Required'); rl.htmlFor = req.id;
            rf.appendChild(rl);
            row.appendChild(rf);

            var del = el('button', 'small del', 'Remove');
            del.type = 'button';
            del.setAttribute('aria-label', 'Remove ' + (d.name || 'dependency ' + (idx + 1)));
            del.addEventListener('click', function () {
                state.deps = state.deps.filter(function (x) { return x.id !== d.id; });
                buildRows();
                update();
            });
            row.appendChild(del);
            host.appendChild(row);
        });
    }

    // ---- reading the inputs -------------------------------------------

    function readModel() {
        var deps = [], errors = [];
        state.deps.forEach(function (d, i) {
            var label = (d.name || 'Dependency ' + (i + 1));
            var avInput = $('av-' + d.id), nInput = $('n-' + d.id), kInput = $('k-' + d.id);
            var text = String(d.availText).replace('%', '').trim();
            var av = text === '' ? NaN : Number(text);
            var n = Number(d.n), k = Number(d.k);
            var okAv = isFinite(av) && av >= 0 && av <= 100;
            var okN = Math.floor(n) === n && n >= 1 && n <= A.MAX_REPLICAS && d.n !== '';
            var okK = okN && Math.floor(k) === k && k >= 1 && k <= n && d.k !== '';
            if (avInput) avInput.setAttribute('aria-invalid', okAv ? 'false' : 'true');
            if (nInput) nInput.setAttribute('aria-invalid', okN ? 'false' : 'true');
            if (kInput) kInput.setAttribute('aria-invalid', okK ? 'false' : 'true');
            if (!okAv) errors.push(label + ': availability must be a number from 0 to 100.');
            if (!okN) errors.push(label + ': replicas must be a whole number from 1 to ' + A.MAX_REPLICAS + '.');
            else if (!okK) errors.push(label + ': "needed up" must be a whole number from 1 to the number of replicas.');
            if (okAv && okN && okK) deps.push({ name: label, avail: av / 100, n: n, k: k, required: d.required });
        });
        return { deps: deps, errors: errors };
    }

    // ---- results -------------------------------------------------------

    function pct(x, digits) { return (100 * x).toFixed(digits === undefined ? 1 : digits) + '%'; }

    function renderResults(res) {
        var host = $('results');
        host.textContent = '';
        var u = res.unavail;

        var big = el('div', 'big');
        big.appendChild(el('span', 'num', A.fmtPercent(u)));
        var n9 = A.nines(u);
        big.appendChild(el('span', 'sub', res.requiredCount === 0 ? 'no required dependencies' : 'available, about ' + (isFinite(n9) ? n9.toFixed(2) : 'infinite') + ' nines'));
        host.appendChild(big);

        var wrap = el('div', 'tablewrap');
        var tbl = el('table');
        var head = el('tr');
        head.appendChild(el('th', null, 'Window'));
        head.appendChild(el('th', 'num', 'Time the request cannot succeed'));
        tbl.appendChild(head);
        A.WINDOWS.forEach(function (w) {
            var tr = el('tr');
            tr.appendChild(el('td', null, w.label));
            tr.appendChild(el('td', 'num', A.fmtDuration(A.downtimeMinutes(u, w.days))));
            tbl.appendChild(tr);
        });
        wrap.appendChild(tbl);
        host.appendChild(wrap);

        var req = res.groups.filter(function (g) { return g.required; });
        if (req.length) {
            host.appendChild(el('h3', null, 'Where the downtime comes from'));
            host.appendChild(el('p', 'hint', 'Each bar is that dependency\'s share of the chain\'s downtime. The figure on the right is the chain\'s availability if that one dependency failed ten times less often.'));
            var maxShare = 0, atMax = 0;
            req.forEach(function (g) { if (g.share > maxShare + 1e-9) maxShare = g.share; });
            req.forEach(function (g) { if (Math.abs(g.share - maxShare) <= 1e-9) atMax++; });
            var bars = el('div', 'bars');
            req.forEach(function (g) {
                var b = el('div', 'bar' + (atMax === 1 && Math.abs(g.share - maxShare) <= 1e-9 ? ' top1' : ''));
                var label = g.name;
                if (g.n > 1) label += ' (' + g.k + ' of ' + g.n + ')';
                b.appendChild(el('div', 'name', label));
                var track = el('div', 'track');
                var fill = el('div', 'fill');
                fill.style.width = (g.share * 100).toFixed(1) + '%';
                track.appendChild(fill);
                b.appendChild(track);
                var own = g.n > 1 ? ' | as a group ' + A.fmtPercent(g.groupU) : '';
                b.appendChild(el('div', 'val', (g.share * 100).toFixed(1) + '% | 10x better: ' + A.fmtPercent(g.ifTenfold) + own));
                b.title = label;
                bars.appendChild(b);
            });
            host.appendChild(bars);
        }
    }

    function renderTarget(res) {
        var host = $('target-out');
        host.textContent = '';
        var text = $('target').value.replace('%', '').trim();
        var t = text === '' ? NaN : Number(text);
        var tInput = $('target');
        var ok = isFinite(t) && t > 0 && t < 100;
        tInput.setAttribute('aria-invalid', ok ? 'false' : 'true');
        if (!ok) {
            host.appendChild(el('p', 'hint', 'Enter a target above 0 and below 100, for example 99.9.'));
            return;
        }
        var tu = 1 - t / 100;
        var u = res.unavail;
        var v;
        if (u <= tu) {
            v = el('p', 'verdict good', 'Meets ' + t + '%. The chain gives ' + A.fmtPercent(u) + ', which allows ' + A.fmtDuration(A.downtimeMinutes(u, 365)) + ' a year against the ' + A.fmtDuration(A.downtimeMinutes(tu, 365)) + ' the target permits.');
        } else {
            v = el('p', 'verdict bad', 'Misses ' + t + '%. The chain gives ' + A.fmtPercent(u) + ', which is ' + A.fmtDuration(A.downtimeMinutes(u, 365)) + ' a year against the ' + A.fmtDuration(A.downtimeMinutes(tu, 365)) + ' the target permits (' + (u / tu).toFixed(1) + ' times too much).');
        }
        host.appendChild(v);

        var req = res.groups.filter(function (g) { return g.required; });
        if (req.length) {
            var weakest = req[0];
            req.forEach(function (g) { if (g.groupU > weakest.groupU) weakest = g; });
            host.appendChild(el('p', null, 'Ceiling: even if every other dependency never failed, "' + weakest.name + '" alone would cap the request at ' + A.fmtPercent(weakest.groupU) + '.'));
            if (req.length > 1) {
                var each = A.equalShareUnavail(tu, req.length);
                host.appendChild(el('p', null, 'Budget: with ' + req.length + ' required dependencies of equal reliability, each would need to be ' + A.fmtPercent(each) + ' available (as a group, after replicas) to reach ' + t + '%.'));
            }
        } else {
            host.appendChild(el('p', 'hint', 'No required dependencies, so nothing limits the request in this model.'));
        }
    }

    function update() {
        var m = readModel();
        var status = $('status');
        if (state.deps.length === 0) {
            status.className = 'status';
            status.textContent = 'Add a dependency to begin.';
            $('results').textContent = '';
            $('target-out').textContent = '';
            return;
        }
        if (m.errors.length) {
            status.className = 'status bad';
            status.textContent = m.errors[0] + (m.errors.length > 1 ? ' (and ' + (m.errors.length - 1) + ' more)' : '');
            $('results').textContent = '';
            $('target-out').textContent = '';
            return;
        }
        status.className = 'status';
        status.textContent = '';
        var res = A.compute(m.deps, state.beta / 100); // slider is a percentage, calc.js wants a fraction
        renderResults(res);
        renderTarget(res);
    }

    // ---- self-check ----------------------------------------------------

    function renderChecks() {
        var checks = A.selfCheck();
        var pass = checks.filter(function (c) { return c.ok; }).length;
        var sum = $('check-summary');
        sum.textContent = pass + ' of ' + checks.length + ' checks pass.';
        sum.className = 'verdict ' + (pass === checks.length ? 'good' : 'bad');
        var tbl = $('check-table');
        tbl.textContent = '';
        var head = el('tr');
        ['Check', 'Result'].forEach(function (h) { head.appendChild(el('th', null, h)); });
        tbl.appendChild(head);
        checks.forEach(function (c) {
            var tr = el('tr');
            tr.appendChild(el('td', null, c.name));
            tr.appendChild(el('td', c.ok ? 'good' : 'bad', c.ok ? 'pass' : 'FAIL ' + c.detail));
            tbl.appendChild(tr);
        });
    }

    // ---- start ---------------------------------------------------------

    function init() {
        var sel = $('preset');
        PRESETS.forEach(function (p) {
            var o = el('option', null, p.label);
            o.value = p.id;
            sel.appendChild(o);
        });
        sel.addEventListener('change', function () { loadPreset(sel.value); });
        $('add').addEventListener('click', function () {
            if (state.deps.length >= 20) { $('status').textContent = 'The limit is 20 dependencies.'; return; }
            addDep('Dependency ' + (state.deps.length + 1), '99.9', 1, 1, true);
            buildRows();
            update();
            var last = state.deps[state.deps.length - 1];
            var inp = $('name-' + last.id);
            if (inp) inp.focus();
        });
        $('beta').addEventListener('input', function () {
            state.beta = Number($('beta').value);
            $('beta-out').textContent = state.beta + '%';
            update();
        });
        $('target').addEventListener('input', update);
        renderChecks();
        loadPreset('five');
    }

    init();
})();
