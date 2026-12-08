/* Dependency availability calculator: all calculations, no DOM.
 *
 * Everything works on unavailability u = 1 - availability, so that very
 * high availabilities (99.9999%) do not lose precision to subtraction.
 *
 * Model (stated, not measured):
 *  - A dependency is a group of n identical replicas that needs at least k
 *    of them up. n = 1, k = 1 is a single instance.
 *  - Each replica is down with probability u (from its availability).
 *  - Beta-factor common cause: a fraction beta of each replica's downtime is
 *    a shared event that takes the whole group down at once. The rest,
 *    (1 - beta) * u, is independent per replica.
 *      P(group down) = 1 - (1 - beta*u) * (1 - D)
 *    where D = P(fewer than k replicas up | independent failures only).
 *  - A request needs every "required" group. Groups fail independently of
 *    each other, so P(all up) is the product of the groups' availabilities.
 *  - Groups marked not required (the request degrades but still succeeds)
 *    are left out of the product.
 */
(function (root) {
    'use strict';

    var MIN_PER_DAY = 1440;
    var WINDOWS = [
        { id: 'year', label: 'per year', days: 365 },
        { id: 'month', label: 'per 30-day month', days: 30 },
        { id: 'week', label: 'per week', days: 7 },
        { id: 'day', label: 'per day', days: 1 }
    ];
    var MAX_REPLICAS = 12;

    function choose(n, f) {
        var r = 1;
        for (var i = 1; i <= f; i++) r = r * (n - f + i) / i;
        return r;
    }

    // P(fewer than k of n replicas up) when each is down with probability p,
    // independently. That is P(at least n-k+1 down). Summed directly so a
    // tiny result is not lost to 1 - (1 - tiny).
    function binomDown(n, k, p) {
        var s = 0;
        for (var f = n - k + 1; f <= n; f++) {
            s += choose(n, f) * Math.pow(p, f) * Math.pow(1 - p, n - f);
        }
        return s > 1 ? 1 : s;
    }

    // Unavailability of one group of n replicas needing k up.
    function groupUnavail(u, n, k, beta) {
        if (n === 1) return u;
        var common = beta * u;
        var d = binomDown(n, k, (1 - beta) * u);
        return common + d - common * d;
    }

    // Unavailability of a chain that needs every group up.
    function serialUnavail(us) {
        var s = 0;
        for (var i = 0; i < us.length; i++) {
            if (us[i] >= 1) return 1;
            s += Math.log1p(-us[i]);
        }
        var u = -Math.expm1(s);
        return u < 0 ? 0 : u;
    }

    // Unavailability each of N equal serial groups may have for the chain to
    // reach a target unavailability.
    function equalShareUnavail(targetU, count) {
        return -Math.expm1(Math.log1p(-targetU) / count);
    }

    function downtimeMinutes(u, days) { return u * days * MIN_PER_DAY; }

    function nines(u) {
        if (u <= 0) return Infinity;
        if (u >= 1) return 0;
        return -Math.log10(u);
    }

    // deps: [{ name, avail (0..1), n, k, required }]
    function compute(deps, beta) {
        var groups = [];
        var reqU = [];
        var i;
        for (i = 0; i < deps.length; i++) {
            var d = deps[i];
            var u = 1 - d.avail;
            var gu = groupUnavail(u, d.n, d.k, beta);
            groups.push({ name: d.name, required: d.required, u: u, n: d.n, k: d.k, groupU: gu });
            if (d.required) reqU.push(gu);
        }
        var total = serialUnavail(reqU);
        var logTotal = total >= 1 ? Infinity : -Math.log1p(-total);
        for (i = 0; i < groups.length; i++) {
            var g = groups[i];
            if (!g.required) { g.share = 0; g.ifTenfold = total; continue; }
            var logG = g.groupU >= 1 ? Infinity : -Math.log1p(-g.groupU);
            g.share = logTotal > 0 && isFinite(logTotal) ? logG / logTotal : 0;
            // Overall unavailability if this group's unavailability fell tenfold.
            var alt = [];
            for (var j = 0; j < groups.length; j++) {
                if (!groups[j].required) continue;
                alt.push(j === i ? groups[j].groupU / 10 : groups[j].groupU);
            }
            g.ifTenfold = serialUnavail(alt);
        }
        return { unavail: total, avail: 1 - total, groups: groups, requiredCount: reqU.length };
    }

    // Availability as a percentage string with about 3 significant digits of
    // the unavailability.
    function fmtPercent(u) {
        if (u <= 0) return '100%';
        if (u >= 1) return '0%';
        var d = Math.max(2, 2 - Math.floor(Math.log10(100 * u) + 1e-9));
        if (d > 12) d = 12;
        return (100 * (1 - u)).toFixed(d) + '%';
    }

    function fmtDuration(min) {
        var s = min * 60;
        if (s < 1) return '< 1 second';
        if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + ' seconds';
        if (min < 120) return min.toFixed(1) + ' minutes';
        return (min / 60).toFixed(1) + ' hours';
    }

    // Self-checks against closed-form values. Each returns {name, ok, detail}.
    function close(a, b, rel) {
        var tol = (rel || 1e-12) * Math.max(Math.abs(a), Math.abs(b), 1e-300);
        return Math.abs(a - b) <= tol;
    }

    function selfCheck() {
        var out = [];
        function add(name, ok, detail) { out.push({ name: name, ok: !!ok, detail: detail }); }
        var r;

        r = serialUnavail([0.001, 0.001, 0.001, 0.001, 0.001]);
        add('Five 99.9% in series give 0.999^5 = 99.5009990004999%', close(1 - r, Math.pow(0.999, 5), 1e-13), 'got ' + (1 - r));

        r = groupUnavail(0.01, 2, 1, 0);
        add('Two independent 99% replicas, one needed: 99.99%', close(r, 1e-4, 1e-12), 'unavailability ' + r);

        r = groupUnavail(0.1, 3, 2, 0);
        add('2 of 3 replicas at 90% each: 97.2%', close(1 - r, 0.972, 1e-12), 'got ' + (1 - r));

        r = groupUnavail(0.001, 3, 3, 0);
        add('3 of 3 needed: same as three in series', close(r, serialUnavail([0.001, 0.001, 0.001]), 1e-12), 'got ' + r);

        add('99.9% allows 525.6 minutes of downtime a year', close(downtimeMinutes(0.001, 365), 525.6, 1e-12), 'got ' + downtimeMinutes(0.001, 365));
        add('99.99% allows 52.56 minutes of downtime a year', close(downtimeMinutes(0.0001, 365), 52.56, 1e-12), 'got ' + downtimeMinutes(0.0001, 365));

        r = groupUnavail(0.001, 3, 1, 1);
        add('beta = 1: replicas add nothing (group = one replica)', close(r, 0.001, 1e-12), 'got ' + r);

        r = groupUnavail(0.001, 1, 1, 0.5);
        add('A single instance ignores beta', r === 0.001, 'got ' + r);

        var prev = -1, mono = true, b;
        for (b = 0; b <= 1.0001; b += 0.05) {
            var x = groupUnavail(0.001, 3, 1, Math.min(b, 1));
            if (x < prev - 1e-18) mono = false;
            prev = x;
        }
        add('More common-cause failure never raises availability', mono, '');

        var eq = equalShareUnavail(0.001, 5);
        add('Five equal links for 99.9% each need about 99.98%: round trip', close(serialUnavail([eq, eq, eq, eq, eq]), 0.001, 1e-12), 'each ' + eq);

        r = serialUnavail([1e-12, 1e-12]);
        add('Tiny unavailabilities keep precision (2e-12)', close(r, 2e-12, 1e-9), 'got ' + r);

        var res = compute([
            { name: 'a', avail: 0.999, n: 1, k: 1, required: true },
            { name: 'b', avail: 0.99, n: 1, k: 1, required: true },
            { name: 'c', avail: 0.5, n: 1, k: 1, required: false }
        ], 0);
        add('A dependency marked not required is left out', close(res.unavail, 1 - 0.999 * 0.99, 1e-12), 'got ' + res.unavail);
        add('Shares of unavailability add to 100%', close(res.groups[0].share + res.groups[1].share, 1, 1e-12), 'got ' + (res.groups[0].share + res.groups[1].share));

        res = compute([], 0);
        add('No required dependencies: 100% available', res.unavail === 0, 'got ' + res.unavail);

        return out;
    }

    // Fixed cases the independent Python script recomputes.
    function vectors() {
        var cases = [];
        var avs = [0.9, 0.99, 0.999, 0.9995, 0.99999];
        var betas = [0, 0.1, 0.5, 1];
        var ai, bi, n, k, c = 0;
        for (ai = 0; ai < avs.length; ai++) {
            for (bi = 0; bi < betas.length; bi++) {
                for (n = 1; n <= 5; n++) {
                    for (k = 1; k <= n; k++) {
                        var u = 1 - avs[ai];
                        cases.push({ kind: 'group', avail: avs[ai], n: n, k: k, beta: betas[bi], unavail: groupUnavail(u, n, k, betas[bi]) });
                        c++;
                    }
                }
            }
        }
        var chains = [
            { deps: [[0.999, 1, 1, 1], [0.999, 1, 1, 1], [0.999, 1, 1, 1], [0.999, 1, 1, 1], [0.999, 1, 1, 1]], beta: 0 },
            { deps: [[0.9999, 1, 1, 1], [0.9995, 3, 2, 1], [0.9995, 2, 1, 1], [0.999, 1, 1, 0], [0.999, 1, 1, 1], [0.995, 1, 1, 1]], beta: 0.1 },
            { deps: [[0.99, 2, 1, 1], [0.999, 3, 1, 1], [0.9, 3, 2, 1]], beta: 0.25 },
            { deps: [[0.9999, 1, 1, 1], [0.9999, 1, 1, 1], [0.9999, 1, 1, 1], [0.9999, 1, 1, 1], [0.99, 1, 1, 1]], beta: 0 }
        ];
        for (var i = 0; i < chains.length; i++) {
            var deps = chains[i].deps.map(function (d, idx) {
                return { name: 'd' + idx, avail: d[0], n: d[1], k: d[2], required: d[3] === 1 };
            });
            var res = compute(deps, chains[i].beta);
            cases.push({
                kind: 'chain', beta: chains[i].beta, deps: chains[i].deps,
                unavail: res.unavail,
                shares: res.groups.map(function (g) { return g.share; }),
                tenfold: res.groups.map(function (g) { return g.ifTenfold; })
            });
        }
        return cases;
    }

    root.Avail = {
        WINDOWS: WINDOWS, MAX_REPLICAS: MAX_REPLICAS,
        groupUnavail: groupUnavail, serialUnavail: serialUnavail,
        equalShareUnavail: equalShareUnavail, downtimeMinutes: downtimeMinutes,
        nines: nines, compute: compute, fmtPercent: fmtPercent, fmtDuration: fmtDuration,
        selfCheck: selfCheck, vectors: vectors
    };
})(typeof window !== 'undefined' ? window : this);
