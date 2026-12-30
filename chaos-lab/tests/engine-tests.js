/* Engine tests. Run from the site folder with any engine that has WebAssembly and
 * performance.now, for example JavaScriptCore's shell on macOS:
 *   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/engine-tests.js
 * or Node:  node tests/engine-tests.js
 */
var isNode = typeof require === 'function' && typeof process !== 'undefined';
if (isNode) { global.self = global; require('../wasm.js'); require('../engine.js'); }
else { load('wasm.js'); load('engine.js'); }
var out = isNode ? console.log : print;
var E = ChaosEngine, fails = 0, checks = 0;
function ok(c, msg) { checks++; if (!c) { fails++; out('FAIL: ' + msg); } }
function mk(cfg) {
  var posted = [];
  var eng = E.createEngine({ now: function () { return performance.now(); }, origin: 0, post: function (m) { posted.push(m); }, canvas: null });
  var info = eng.prepare(cfg);
  return { eng: eng, info: info, posted: posted };
}
function mean(a) { return a.reduce(function (x, y) { return x + y; }, 0) / (a.length || 1); }
function dur(s) { return s.e - s.s; }
function spansNamed(t, n) { return t.spans.filter(function (s) { return s.n === n; }); }

// Structural rules every trace must follow.
function invariants(t) {
  var byId = {}, roots = 0, bad = [];
  t.spans.forEach(function (s) { byId[s.id] = s; if (s.p === null) roots++; });
  if (roots !== 1) bad.push('roots=' + roots);
  t.spans.forEach(function (s) {
    if (s.e < s.s) bad.push('negative duration ' + s.n);
    s.ev.forEach(function (ev) { if (ev.t < s.s - 0.05 || ev.t > s.e + 0.05) bad.push('event outside span ' + s.n); });
    if (s.p !== null) {
      var p = byId[s.p];
      if (!p) { bad.push('missing parent for ' + s.n); return; }
      if (s.s < p.s - 0.05 || s.e > p.e + 0.05) bad.push(s.n + ' outside ' + p.n);
    }
  });
  t.spans.forEach(function (p) {
    var kids = t.spans.filter(function (s) { return s.p === p.id; });
    var sum = kids.reduce(function (a, s) { return a + dur(s); }, 0);
    if (sum > dur(p) + 0.1 + 0.02 * kids.length) bad.push('children of ' + p.n + ' exceed parent: ' + sum.toFixed(2) + ' > ' + dur(p).toFixed(2));
  });
  return bad;
}
function runApi(cfg, n) {
  var m = mk(cfg), traces = [], t0 = performance.now();
  for (var i = 0; i < n; i++) traces.push(m.eng.requestOnce(i, performance.now()));
  return { m: m, traces: traces, ms: performance.now() - t0 };
}

// 1. Baseline
var r = runApi({ seed: 7 }, 120);
ok(r.traces.every(function (t) { return t.st === 0; }), 'baseline: all requests succeed');
ok(r.traces.every(function (t) { return invariants(t).length === 0; }), 'baseline: trace invariants: ' + r.traces.map(invariants).filter(function (b) { return b.length; }).slice(0, 2).join(' | '));
var parse = mean(r.traces.map(function (t) { return dur(spansNamed(t, 'parse')[0]); }));
ok(parse > 1 && parse < 4, 'baseline: parse span about 2 ms, got ' + parse.toFixed(2));
var miss = r.traces.filter(function (t) { return spansNamed(t, 'db.query').length; }).length / r.traces.length;
ok(miss > 0.15 && miss < 0.45, 'baseline: cache miss ratio about 30%, got ' + miss.toFixed(2));
out('  baseline: ' + r.traces.length + ' requests, parse ' + parse.toFixed(2) + ' ms, miss ' + (miss * 100).toFixed(0) + '%');

// 2. Determinism: same seed, same sequence of choices
function shape(traces) { return traces.map(function (t) { return t.spans.map(function (s) { return s.n + (s.st ? '!' : '') + s.ev.length; }).sort().join(','); }).join('|'); }
var a = runApi({ seed: 99, stallPct: 30, stallMs: 20, retries: 1 }, 80), b = runApi({ seed: 99, stallPct: 30, stallMs: 20, retries: 1 }, 80), c = runApi({ seed: 100, stallPct: 30, stallMs: 20, retries: 1 }, 80);
ok(shape(a.traces) === shape(b.traces), 'determinism: same seed gives same trace shapes');
ok(shape(a.traces) !== shape(c.traces), 'determinism: different seed gives different shapes');

// 3. I/O stall beyond the timeout, with retries
var s = runApi({ seed: 3, hitPct: 0, stallPct: 100, stallMs: 400, timeoutMs: 100, retries: 2 }, 6);
ok(s.traces.every(function (t) { return t.st === 1; }), 'stall: every request fails when each attempt times out');
ok(s.traces.every(function (t) { return spansNamed(t, 'io.read').length === 3; }), 'stall: 1 attempt + 2 retries = 3 io.read spans');
ok(s.traces.every(function (t) { return spansNamed(t, 'io.read').every(function (x) { return x.a['io.outcome'] === 'timeout' && dur(x) >= 99 && dur(x) < 140; }); }), 'stall: each attempt waits the timeout');
ok(s.traces.every(function (t) { return invariants(t).length === 0; }), 'stall: invariants');
var s2 = runApi({ seed: 3, hitPct: 0, stallPct: 100, stallMs: 30, timeoutMs: 100, retries: 0 }, 5);
ok(s2.traces.every(function (t) { return t.st === 0 && dur(spansNamed(t, 'io.read')[0]) >= 32; }), 'stall: a stall below the timeout only adds latency');
var e = runApi({ seed: 3, hitPct: 0, ioErrPct: 100, retries: 1 }, 4);
ok(e.traces.every(function (t) { return t.st === 1 && spansNamed(t, 'io.read').length === 2 && spansNamed(t, 'io.read')[0].a['io.outcome'] === 'error'; }), 'io errors: attempt fails fast and retries');

// 4. Memory pressure: a leaking cache hits the limit, then the instance "restarts"
var mm = runApi({ seed: 5, memMB: 1, leakKB: 48, allocKB: 64, hitPct: 100 }, 80);
var fails1 = mm.traces.filter(function (t) { return t.st === 1; }).length;
var oomEv = mm.traces.reduce(function (n, t) { return n + t.spans.reduce(function (k, sp) { return k + sp.ev.filter(function (x) { return /^oom/.test(x.n); }).length; }, 0); }, 0);
var restartEv = mm.traces.reduce(function (n, t) { return n + t.spans.reduce(function (k, sp) { return k + sp.ev.filter(function (x) { return /^restart/.test(x.n); }).length; }, 0); }, 0);
ok(fails1 > 0 && fails1 < 80, 'memory: some requests fail from OOM, got ' + fails1);
ok(oomEv === fails1, 'memory: one OOM event per failed request (' + oomEv + ' vs ' + fails1 + ')');
ok(restartEv >= 1, 'memory: heap resets after repeated OOM, restarts=' + restartEv);
ok(mm.traces.every(function (t) { return invariants(t).length === 0; }), 'memory: invariants');
var first = mm.traces[0].spans.filter(function (x) { return x.p === null; })[0].a['wasm.memory.bytes'];
var last = Math.max.apply(null, mm.traces.map(function (t) { return t.spans.filter(function (x) { return x.p === null; })[0].a['wasm.memory.bytes']; }));
ok(last > first && last <= 16 * 65536, 'memory: wasm memory grows but never beyond the 1 MB limit (' + first + ' -> ' + last + ')');
var noleak = runApi({ seed: 5, memMB: 1, leakKB: 0, allocKB: 64, hitPct: 100 }, 80);
ok(noleak.traces.every(function (t) { return t.st === 0; }), 'memory: no leak means no OOM even with a small limit');
out('  memory: ' + fails1 + ' OOM failures, ' + restartEv + ' restart(s), memory ' + first + ' -> ' + last + ' bytes');

// 5. CPU throttle slows the CPU-bound spans only
var full = runApi({ seed: 11, hitPct: 100, cpuPct: 100 }, 40), slow = runApi({ seed: 11, hitPct: 100, cpuPct: 25 }, 40);
var pf = mean(full.traces.map(function (t) { return dur(spansNamed(t, 'parse')[0]); })), ps = mean(slow.traces.map(function (t) { return dur(spansNamed(t, 'parse')[0]); }));
ok(ps / pf > 2.5 && ps / pf < 6, 'cpu: 25% speed makes parse about 4x slower, got ' + (ps / pf).toFixed(2) + 'x');
ok(slow.traces.every(function (t) { return invariants(t).length === 0; }), 'cpu: invariants');
ok(spansNamed(slow.traces[0], 'parse')[0].a['cpu.throttled_ms'] > 0, 'cpu: throttled time is recorded on the span');
out('  cpu: parse ' + pf.toFixed(2) + ' ms at 100%, ' + ps.toFixed(2) + ' ms at 25% (' + (ps / pf).toFixed(2) + 'x)');

// 6. Queue wait is a child of the root and counts toward latency
var q = mk({ seed: 1 }), arrival = performance.now() - 50, tq = q.eng.requestOnce(0, arrival);
ok(spansNamed(tq, 'queue.wait').length === 1 && dur(spansNamed(tq, 'queue.wait')[0]) >= 49, 'queue: wait span added');
ok(tq.lat >= 50 && invariants(tq).length === 0, 'queue: latency includes the wait and the trace is valid');

// 7. Frames
var fr = mk({ workload: 'frames', seed: 2, particles: 2000 }), ft = [];
for (var i = 0; i < 40; i++) ft.push(fr.eng.frameOnce());
var fm = mean(ft.map(function (t) { return t.lat; }));
ok(fm > 2 && fm < 14, 'frames: baseline frame takes a fraction of the 16.7 ms budget, got ' + fm.toFixed(2));
ok(ft.every(function (t) { return invariants(t).length === 0 && spansNamed(t, 'physics').length === 1; }), 'frames: invariants and a physics span in each frame');
var v = new Int32Array(fr.eng.memory.buffer, ChaosWasm.PART_BASE, 2000 * 4), inside = true;
for (var j = 0; j < 2000; j++) { if (v[j * 4] < 0 || v[j * 4] >= 320 * 64 || v[j * 4 + 1] < 0 || v[j * 4 + 1] >= 180 * 64) inside = false; }
ok(inside, 'frames: every particle stays inside the canvas');
var fj = mk({ workload: 'frames', seed: 2, particles: 2000, jankPct: 100, jankMs: 40 }), jt = [];
for (var k = 0; k < 10; k++) jt.push(fj.eng.frameOnce());
ok(jt.every(function (t) { return t.miss >= 2 && spansNamed(t, 'jank.injected').length === 1; }), 'frames: injected 40 ms jank misses at least 2 vsyncs');
var ft2 = mk({ workload: 'frames', seed: 2, particles: 2000, cpuPct: 30 }), tt = [];
for (var m2 = 0; m2 < 20; m2++) tt.push(ft2.eng.frameOnce());
ok(mean(tt.map(function (t) { return t.lat; })) > fm * 2, 'frames: 30% CPU speed makes frames more than 2x slower');
out('  frames: ' + fm.toFixed(2) + ' ms baseline, ' + mean(tt.map(function (t) { return t.lat; })).toFixed(2) + ' ms at 30% CPU, jank frames miss ' + jt[0].miss + ' vsyncs');

// 8. Config safety
var sc = E.sanitize({ rate: 1e9, memMB: -4, retries: 'x', workload: 'rm -rf', cpuPct: 0 });
ok(sc.rate === 60 && sc.memMB === 1 && sc.retries === E.DEFAULTS.retries && sc.workload === 'api' && sc.cpuPct === 5, 'sanitize clamps and ignores bad values');

out(fails ? ('\n' + fails + ' of ' + checks + ' checks FAILED') : ('\nAll ' + checks + ' checks passed'));
if (isNode) process.exit(fails ? 1 : 0);
