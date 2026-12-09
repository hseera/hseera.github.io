/* Cost of indecision calculator: all calculations, no DOM.
 *
 * Model (stated, not measured):
 *  - One meeting costs   people x (daily cost / working hours in a day) x hours,
 *    where hours = meeting length + prep + refocus time, per person.
 *    The daily cost is a range (low to high), so every cost is a range.
 *  - A meeting that ends without a decision is counted as indecision cost.
 *    The meeting that finally decides is not: it is shown separately.
 *  - Waiting costs  (rounds without a decision x working days between them)
 *    x (cost of a working day without a decision). That last figure is
 *    entered by the user. It is not estimated here.
 *  - Total indecision cost = cost of meetings with no decision + cost of waiting.
 *  - One more round without a decision costs one more meeting plus one more gap.
 *  - Over time: meeting i with no decision is held on working day (i - 1) x gap and
 *    adds one meeting cost in a step. Waiting adds the daily cost every working day.
 *    The decision is made on day rounds x gap, where the line ends at the total.
 */
(function (root) {
    'use strict';

    // Input rules. min/max are inclusive unless minExclusive is set.
    var FIELDS = {
        people:     { label: 'Number of people',                   min: 1, max: 500, int: true },
        rateLow:    { label: 'Cost per person per day (low)',      min: 0, max: 100000 },
        rateHigh:   { label: 'Cost per person per day (high)',     min: 0, max: 100000 },
        hoursPerDay:{ label: 'Working hours in a day',             min: 0, max: 24, minExclusive: true },
        duration:   { label: 'Meeting length (hours)',             min: 0, max: 24, minExclusive: true },
        prep:       { label: 'Prep per person (hours)',            min: 0, max: 24 },
        refocus:    { label: 'Time to refocus (minutes)',          min: 0, max: 240 },
        rounds:     { label: 'Meetings with no decision',          min: 0, max: 100, int: true },
        gap:        { label: 'Working days between meetings',      min: 0, max: 260 },
        delay:      { label: 'Cost per working day of no decision',min: 0, max: 1e9 }
    };
    var FIELD_ORDER = ['people', 'rateLow', 'rateHigh', 'hoursPerDay', 'duration', 'prep', 'refocus', 'rounds', 'gap', 'delay'];

    // Illustrative structures. The rates and the cost of delay come from the user.
    var PRESETS = [
        { id: 'startup',    label: 'Startup: small group, decides fast',
          note: 'Four people, a short meeting, and a decision by the second meeting at most.',
          people: 4,  duration: 0.5, prep: 0,   rounds: 1, gap: 1 },
        { id: 'enterprise', label: 'Enterprise: larger group, slower cycle',
          note: 'Ten people, an hour of meeting plus prep, and a follow-up each week until it is decided.',
          people: 10, duration: 1,   prep: 0.5, rounds: 3, gap: 5 },
        { id: 'committee',  label: 'Large committee: many people, fortnightly',
          note: 'Fifteen people, a longer meeting, and a fortnight between meetings.',
          people: 15, duration: 1.5, prep: 0.5, rounds: 5, gap: 10 }
    ];

    // Parse "1,234.50", "$400", "0.5". Returns NaN for anything else.
    function parseNum(text) {
        if (typeof text === 'number') return isFinite(text) ? text : NaN;
        var s = String(text === undefined || text === null ? '' : text).trim().replace(/^\$/, '');
        if (s === '') return NaN;
        if (s.indexOf(',') !== -1) {
            if (!/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return NaN;
            s = s.replace(/,/g, '');
        }
        if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
        return parseFloat(s);
    }

    // raw: object of strings (or numbers) keyed like FIELDS.
    // Returns { ok, values, errors } where errors maps a key to a message.
    function validate(raw) {
        var values = {}, errors = {}, i, key, f, n;
        for (i = 0; i < FIELD_ORDER.length; i++) {
            key = FIELD_ORDER[i];
            f = FIELDS[key];
            n = parseNum(raw[key]);
            if (isNaN(n)) { errors[key] = f.label + ': enter a number.'; continue; }
            if (f.int && Math.floor(n) !== n) { errors[key] = f.label + ': enter a whole number.'; continue; }
            if (f.minExclusive ? n <= f.min : n < f.min) {
                errors[key] = f.label + ': must be ' + (f.minExclusive ? 'more than ' : 'at least ') + f.min + '.';
                continue;
            }
            if (n > f.max) { errors[key] = f.label + ': must be ' + f.max + ' or less.'; continue; }
            values[key] = n;
        }
        if (!errors.rateLow && !errors.rateHigh && values.rateLow > values.rateHigh) {
            errors.rateLow = 'Low cost per day cannot be more than the high cost.';
        }
        var ok = true;
        for (key in errors) { if (Object.prototype.hasOwnProperty.call(errors, key)) ok = false; }
        return { ok: ok, values: values, errors: errors };
    }

    // v: validated numeric values. Returns every figure the page shows.
    function compute(v) {
        var hours = v.duration + v.prep + v.refocus / 60;
        var perHourLow = v.rateLow / v.hoursPerDay;
        var perHourHigh = v.rateHigh / v.hoursPerDay;
        var meetLow = v.people * perHourLow * hours;
        var meetHigh = v.people * perHourHigh * hours;
        var wastedLow = v.rounds * meetLow;
        var wastedHigh = v.rounds * meetHigh;
        var daysWaiting = v.rounds * v.gap;
        var delayCost = v.delay * daysWaiting;
        var totalLow = wastedLow + delayCost;
        var totalHigh = wastedHigh + delayCost;
        var totalAvg = (totalLow + totalHigh) / 2;
        return {
            hoursPerPerson: hours,
            meeting: { low: meetLow, high: meetHigh, avg: (meetLow + meetHigh) / 2 },
            wasted: { low: wastedLow, high: wastedHigh, avg: (wastedLow + wastedHigh) / 2 },
            daysWaiting: daysWaiting,
            delay: { low: delayCost, high: delayCost, avg: delayCost },
            total: { low: totalLow, high: totalHigh, avg: totalAvg },
            allIn: { low: totalLow + meetLow, high: totalHigh + meetHigh, avg: totalAvg + (meetLow + meetHigh) / 2 },
            extraRound: {
                low: meetLow + v.gap * v.delay,
                high: meetHigh + v.gap * v.delay,
                avg: (meetLow + meetHigh) / 2 + v.gap * v.delay
            },
            delayShare: totalAvg > 0 ? delayCost / totalAvg : 0
        };
    }

    // Same rates, hours per day, refocus time and cost of delay as the user's
    // values, but each preset's meeting structure.
    function compare(v) {
        return PRESETS.map(function (p) {
            var w = {
                people: p.people, rateLow: v.rateLow, rateHigh: v.rateHigh, hoursPerDay: v.hoursPerDay,
                duration: p.duration, prep: p.prep, refocus: v.refocus,
                rounds: p.rounds, gap: p.gap, delay: v.delay
            };
            return { preset: p, result: compute(w) };
        });
    }

    // Cumulative cost against working days. Meeting i (no decision) is held on
    // day (i - 1) x gap and adds one meeting cost as a step. Waiting adds the
    // daily cost every day. The line ends on the day of the decision.
    function timelineSeries(meet, v) {
        var pts = [], i, t;
        for (i = 1; i <= v.rounds; i++) {
            t = (i - 1) * v.gap;
            pts.push([t, (i - 1) * meet + v.delay * t]);   // just before the meeting
            pts.push([t, i * meet + v.delay * t]);         // just after it
        }
        var end = v.rounds * v.gap;
        pts.push([end, v.rounds * meet + v.delay * end]);
        return pts;
    }

    function timeline(v) {
        var m = compute(v), days = [], i;
        for (i = 1; i <= v.rounds; i++) days.push((i - 1) * v.gap);
        return {
            days: v.rounds * v.gap,
            meetingDays: days,
            low: timelineSeries(m.meeting.low, v),
            high: timelineSeries(m.meeting.high, v),
            avg: timelineSeries(m.meeting.avg, v),
            waiting: [[0, 0], [v.rounds * v.gap, v.delay * v.rounds * v.gap]]
        };
    }

    // Round axis labels: 1, 2 or 5 times a power of ten. Returns { ticks, max }
    // where max is the last tick and is at least the given maximum.
    function niceTicks(max, target, minStep) {
        var floor = minStep || 0;
        if (!(max > 0)) return { ticks: [0, floor || 1], max: floor || 1 };
        var raw = max / target;
        var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
        var res = raw / mag;
        var step = (res <= 1 ? 1 : res <= 2 ? 2 : res <= 5 ? 5 : 10) * mag;
        if (step < floor) step = floor;
        var n = Math.ceil(max / step - 1e-9), ticks = [], i;
        for (i = 0; i <= n; i++) ticks.push(Math.round(i * step * 1e9) / 1e9);
        return { ticks: ticks, max: ticks[ticks.length - 1] };
    }

    // ---- the "ready to decide?" checklist ---------------------------------
    var READY_ITEMS = [
        { key: 'decider',  label: 'A named person who decides' },
        { key: 'options',  label: 'Options written down' },
        { key: 'preread',  label: 'What to read beforehand' },
        { key: 'deadline', label: 'A date to decide by' },
        { key: 'fallback', label: 'What happens if there is no agreement' }
    ];
    var MAX_TEXT = 200;
    var TBC = '[to be agreed]';

    function clean(text) {
        return String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    }

    function readiness(fields) {
        var missing = [], i;
        for (i = 0; i < READY_ITEMS.length; i++) {
            if (clean(fields[READY_ITEMS[i].key]) === '') missing.push(READY_ITEMS[i].label);
        }
        return { ready: READY_ITEMS.length - missing.length, total: READY_ITEMS.length, missing: missing };
    }

    function agenda(fields) {
        function v(k) { var c = clean(fields[k]); return c === '' ? TBC : c; }
        return [
            'Decision needed: ' + v('decision'),
            'Decider: ' + v('decider'),
            'Options: ' + v('options'),
            'Read beforehand: ' + v('preread'),
            'Decide by: ' + v('deadline'),
            'If there is no agreement: ' + v('fallback')
        ].join('\n');
    }

    // ---- self-checks against values worked out by hand --------------------
    function close(a, b) {
        return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1);
    }

    function base() {
        return { people: 5, rateLow: 400, rateHigh: 800, hoursPerDay: 8, duration: 1, prep: 0, refocus: 0, rounds: 3, gap: 5, delay: 500 };
    }
    function withChange(change) {
        var b = base(), k;
        for (k in change) { if (Object.prototype.hasOwnProperty.call(change, k)) b[k] = change[k]; }
        return b;
    }
    function asText(o) {
        var t = {}, k;
        for (k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) t[k] = String(o[k]); }
        return t;
    }

    function selfCheck() {
        var out = [];
        function add(name, ok, detail) { out.push({ name: name, ok: !!ok, detail: detail }); }
        var r, r2, val;

        r = compute(base());
        add('5 people, $400 to $800 a day, 8-hour day, 1 hour: $250 to $500 per meeting',
            close(r.meeting.low, 250) && close(r.meeting.high, 500) && close(r.meeting.avg, 375),
            'got ' + r.meeting.low + ' to ' + r.meeting.high);
        add('3 meetings with no decision: $750 to $1,500',
            close(r.wasted.low, 750) && close(r.wasted.high, 1500), 'got ' + r.wasted.low + ' to ' + r.wasted.high);
        add('3 meetings, 5 working days apart: 15 working days waiting',
            r.daysWaiting === 15, 'got ' + r.daysWaiting);
        add('15 working days at $500: $7,500 of delay', close(r.delay.avg, 7500), 'got ' + r.delay.avg);
        add('Total indecision: $8,250 to $9,000, average $8,625',
            close(r.total.low, 8250) && close(r.total.high, 9000) && close(r.total.avg, 8625), 'got ' + r.total.low + ' to ' + r.total.high);
        add('One more round without a decision: $2,750 to $3,000',
            close(r.extraRound.low, 2750) && close(r.extraRound.high, 3000), 'got ' + r.extraRound.low + ' to ' + r.extraRound.high);
        add('The deciding meeting is extra: all-in $8,500 to $9,500',
            close(r.allIn.low, 8500) && close(r.allIn.high, 9500), 'got ' + r.allIn.low + ' to ' + r.allIn.high);
        add('Delay share of the total is 7,500 / 8,625',
            close(r.delayShare, 7500 / 8625), 'got ' + r.delayShare);

        r2 = compute(withChange({ duration: 2 }));
        add('Doubling the meeting length doubles the meeting cost', close(r2.meeting.low, 2 * r.meeting.low), 'got ' + r2.meeting.low);

        r2 = compute(withChange({ duration: 0.5, prep: 0.5, refocus: 30 }));
        add('0.5 h meeting + 0.5 h prep + 30 min refocus costs the same as a 1.5 h meeting',
            close(r2.meeting.low, compute(withChange({ duration: 1.5 })).meeting.low), 'got ' + r2.meeting.low);

        r2 = compute(withChange({ rounds: 0 }));
        add('No meetings without a decision: no indecision cost, deciding meeting still costs money',
            r2.total.low === 0 && r2.total.high === 0 && close(r2.allIn.low, 250), 'got total ' + r2.total.low + ', all-in ' + r2.allIn.low);

        r2 = compute(withChange({ delay: 0 }));
        add('Delay cost of 0 leaves meeting time only', close(r2.total.low, 750) && close(r2.total.high, 1500) && r2.delayShare === 0, 'got ' + r2.total.low);

        r2 = compute(withChange({ rateLow: 600, rateHigh: 600 }));
        add('Equal low and high costs give one figure', close(r2.meeting.low, r2.meeting.high) && close(r2.meeting.low, 375), 'got ' + r2.meeting.low);

        add('low <= average <= high for every total',
            r.total.low <= r.total.avg && r.total.avg <= r.total.high && r.meeting.low <= r.meeting.avg && r.meeting.avg <= r.meeting.high, '');

        var c = compare(base());
        add('Comparison keeps your rates and cost of delay, and orders startup < enterprise < committee',
            c.length === 3 && c[0].result.total.avg < c[1].result.total.avg && c[1].result.total.avg < c[2].result.total.avg,
            c.map(function (x) { return Math.round(x.result.total.avg); }).join(', '));

        add('Parses "1,234.50", "$400", ".5" and "7"',
            parseNum('1,234.50') === 1234.5 && parseNum('$400') === 400 && parseNum('.5') === 0.5 && parseNum(' 7 ') === 7, '');
        add('Rejects "", "abc", "1,23", "-5", "1e3" and "Infinity"',
            isNaN(parseNum('')) && isNaN(parseNum('abc')) && isNaN(parseNum('1,23')) && isNaN(parseNum('-5')) && isNaN(parseNum('1e3')) && isNaN(parseNum('Infinity')), '');

        val = validate(asText(base()));
        add('The default values are valid', val.ok, '');
        val = validate(asText(withChange({ rateLow: 900, rateHigh: 100 })));
        add('Low cost above high cost is rejected', !val.ok && !!val.errors.rateLow, '');
        val = validate(asText(withChange({ people: 2.5 })));
        add('A fraction of a person is rejected', !val.ok && !!val.errors.people, '');
        val = validate(asText(withChange({ duration: 0 })));
        add('A meeting of zero hours is rejected', !val.ok && !!val.errors.duration, '');
        val = validate(asText(withChange({ delay: -1 })));
        add('A negative cost is rejected', !val.ok && !!val.errors.delay, '');

        var tl = timeline(base());
        add('Timeline: 3 meetings 5 working days apart ends on day 15 at the total ($8,250 to $9,000)',
            tl.days === 15 && close(tl.low[tl.low.length - 1][1], 8250) && close(tl.high[tl.high.length - 1][1], 9000) && close(tl.avg[tl.avg.length - 1][1], 8625),
            'got day ' + tl.days + ', ' + tl.low[tl.low.length - 1][1]);
        add('Timeline: meetings fall on days 0, 5 and 10; the second adds $250 to $500 on top of waiting',
            tl.meetingDays.join() === '0,5,10' && close(tl.low[2][1], 250 + 2500) && close(tl.low[3][1], 500 + 2500) && close(tl.high[3][1] - tl.high[2][1], 500),
            tl.meetingDays.join());
        var mono = true, jumps = true, p;
        for (p = 1; p < tl.avg.length; p++) {
            if (tl.avg[p][0] < tl.avg[p - 1][0] || tl.avg[p][1] < tl.avg[p - 1][1]) mono = false;
        }
        add('Timeline: cost never goes down, and time never runs backwards', mono, '');
        add('Timeline: waiting-only line reaches $7,500 on day 15', close(tl.waiting[1][1], 7500) && tl.waiting[1][0] === 15, '');
        var tl0 = timeline(withChange({ delay: 0 }));
        add('Timeline: with no cost of waiting, cost only moves at meetings',
            tl0.avg[1][1] === tl0.avg[2][1] && tl0.waiting[1][1] === 0, '');
        var nt = niceTicks(10875, 5);
        add('Axis labels: 10,875 gets 0, 5,000, 10,000, 15,000', nt.ticks.join() === '0,5000,10000,15000' && nt.max === 15000, nt.ticks.join());
        nt = niceTicks(100, 5);
        add('Axis labels: 100 gets steps of 20 up to 100', nt.ticks.join() === '0,20,40,60,80,100', nt.ticks.join());
        nt = niceTicks(1, 6, 1);
        add('Axis labels: a one-day timeline keeps whole days', nt.ticks.join() === '0,1', nt.ticks.join());

        var f = { decision: 'Pick a vendor', decider: 'Sam', options: '', preread: '  ', deadline: 'Fri 12th', fallback: 'Sam decides' };
        var rd = readiness(f);
        add('Checklist counts filled items: 3 of 5, missing options and reading',
            rd.ready === 3 && rd.total === 5 && rd.missing.length === 2 && rd.missing[0] === 'Options written down' && rd.missing[1] === 'What to read beforehand', rd.ready + ' of ' + rd.total);
        add('The agenda line marks unfilled items',
            agenda(f).indexOf('Options: [to be agreed]') !== -1 && agenda(f).indexOf('Decider: Sam') !== -1, '');
        add('Pasted line breaks and long text are flattened and capped',
            clean('a\n\n b\t c') === 'a b c' && clean(new Array(400).join('x')).length === MAX_TEXT, '');

        return out;
    }

    // Seeded pseudo-random cases that the independent Python script recomputes.
    function vectors() {
        var seed = 20240611;
        function rnd() {
            seed = (seed + 0x6D2B79F5) | 0;
            var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        }
        function pick(list) { return list[Math.floor(rnd() * list.length)]; }
        var rates = [[400, 800], [250, 250], [1000, 2000], [0, 300], [123.45, 678.9]];
        var cases = [], i, v, r;
        cases.push(base());
        for (i = 0; i < 300; i++) {
            var rp = pick(rates);
            v = {
                people: pick([1, 2, 5, 12, 40]),
                rateLow: rp[0], rateHigh: rp[1],
                hoursPerDay: pick([7.6, 8, 10]),
                duration: pick([0.25, 0.5, 1, 2.5]),
                prep: pick([0, 0.25, 0.5]),
                refocus: pick([0, 15, 23]),
                rounds: pick([0, 1, 3, 7]),
                gap: pick([0, 1, 5, 10]),
                delay: pick([0, 500, 1234.5])
            };
            cases.push(v);
        }
        return cases.map(function (inp) {
            r = compute(inp);
            var tl = timeline(inp);
            return {
                input: inp,
                timeline: { low: tl.low, high: tl.high, avg: tl.avg, waiting: tl.waiting },
                meeting: [r.meeting.low, r.meeting.high],
                wasted: [r.wasted.low, r.wasted.high],
                daysWaiting: r.daysWaiting,
                delay: r.delay.avg,
                total: [r.total.low, r.total.high, r.total.avg],
                allIn: [r.allIn.low, r.allIn.high],
                extraRound: [r.extraRound.low, r.extraRound.high],
                delayShare: r.delayShare
            };
        });
    }

    root.Indecision = {
        FIELDS: FIELDS, FIELD_ORDER: FIELD_ORDER, PRESETS: PRESETS, READY_ITEMS: READY_ITEMS,
        parseNum: parseNum, validate: validate, compute: compute, compare: compare,
        timeline: timeline, niceTicks: niceTicks,
        readiness: readiness, agenda: agenda, clean: clean,
        selfCheck: selfCheck, vectors: vectors
    };
})(typeof window !== 'undefined' ? window : this);
