/* Guide tests: every setting has help, the tour only uses valid settings, and the status line
 * says the right thing for each situation.
 *   jsc tests/guide-tests.js      or      node tests/guide-tests.js
 */
var isNode = typeof require === 'function' && typeof process !== 'undefined';
if (isNode) { global.self = global; require('../wasm.js'); require('../engine.js'); require('../guide.js'); }
else { load('wasm.js'); load('engine.js'); load('guide.js'); }
var out = isNode ? console.log : print;
var G = ChaosGuide, E = ChaosEngine, fails = 0, checks = 0;
function ok(c, msg) { checks++; if (!c) { fails++; out('FAIL: ' + msg); } }

// 1. Every slider has complete help
var sliders = ['rate', 'hitPct', 'particles', 'memMB', 'leakKB', 'allocKB', 'stallPct', 'stallMs', 'ioErrPct', 'timeoutMs', 'retries', 'cpuPct', 'jankPct', 'jankMs'];
sliders.forEach(function (k) {
  var h = G.KNOBS[k];
  ok(h && h.what && h.effect && h.try, 'help for ' + k + ' has what, effect and try');
  ok(k in E.DEFAULTS, k + ' is a real setting');
});
Object.keys(G.KNOBS).forEach(function (k) { ok(sliders.indexOf(k) >= 0, 'help for unknown setting ' + k); });

// 2. Charts, scenarios, glossary
['api', 'frames'].forEach(function (w) { ['lat', 'out', 'res'].forEach(function (c) { var h = G.CHARTS[w][c]; ok(h && h.what && h.healthy && h.watch.length, 'chart help ' + w + '.' + c); }); });
ok(G.CHARTS.waterfall.watch.length && G.CHARTS.flame.watch.length, 'waterfall and flamegraph help');
ok(G.CHARTS.kpis.api.length === 6 && G.CHARTS.kpis.frames.length === 6, 'six numbers explained per workload');
['base', 'slowdb', 'storm', 'leak', 'cpu', 'frames', 'jank', 'fcpu'].forEach(function (id) { ok(G.EXPECT[id] && G.EXPECT[id].length >= 3, 'expectations for scenario ' + id); });
ok(G.GLOSSARY.length >= 15 && G.GLOSSARY.every(function (g) { return g[0] && g[1].length > 20; }), 'glossary entries');

// 3. The tour only uses valid settings and every step explains itself
ok(G.TOUR.length >= 8, 'tour has steps');
G.TOUR.forEach(function (s, i) {
  ok(s.title && s.do && s.look.length >= 2 && s.means, 'tour step ' + (i + 1) + ' is complete');
  Object.keys(s.cfg).forEach(function (k) {
    ok(k in E.DEFAULTS, 'tour step ' + (i + 1) + ' uses a real setting: ' + k);
    if (k === 'workload') return;
    ok(s.cfg[k] >= E.LIMITS[k][0] && s.cfg[k] <= E.LIMITS[k][1], 'tour step ' + (i + 1) + ' keeps ' + k + ' inside its limits');
  });
});
ok(G.TOUR[0].fresh === true, 'the tour begins with a fresh run');

// 4. The status line
var base = { running: true, wl: 'api', n: 50, secs: 5, p50: 10, p95: 14, errPct: 0, qw: 0.1, memPct: 0.06, oomN: 0, restartN: 0, retryN: 0, timeoutN: 0, ioErrN: 0, stallN: 0, jankN: 0, fps: 0, latePct: 0,
  cfg: { rate: 10, memMB: 4, leakKB: 0, allocKB: 64, stallPct: 0, stallMs: 150, timeoutMs: 250, retries: 0, ioErrPct: 0, cpuPct: 100, particles: 2000, jankPct: 0, jankMs: 30 } };
function d(over, cfg) { var s = JSON.parse(JSON.stringify(base)); Object.keys(over || {}).forEach(function (k) { s[k] = over[k]; }); Object.keys(cfg || {}).forEach(function (k) { s.cfg[k] = cfg[k]; }); return G.diagnose(s); }
function has(r, text) { return (r.head + ' ' + r.body + ' ' + r.tip).indexOf(text) >= 0; }
var r;
r = d({ running: false, n: 0 }); ok(r.level === 'idle' && /Not running/.test(r.head), 'not running');
r = d({ n: 2 }); ok(r.level === 'idle' && /Warming/.test(r.head), 'warming up');
r = d(); ok(r.level === 'good' && r.head === 'Healthy' && has(r, '10 ms'), 'healthy request handler');
r = d({ qw: 2500, p50: 3000, p95: 3800, retryN: 40, timeoutN: 30 }, { retries: 3, stallPct: 60 }); ok(r.level === 'bad' && r.head === 'Requests are queuing' && has(r, 'slow database reads') && has(r, 'Retries to 0'), 'retry storm is described as a queue caused by retries');
r = d({ qw: 900, p50: 1000, p95: 1500 }, { cpuPct: 12, rate: 25 }); ok(r.head === 'Requests are queuing' && has(r, '12% speed') && has(r, '40 ms between arrivals'), 'CPU starvation explains the queue');
r = d({ qw: 500, p50: 600 }, { rate: 40 }); ok(r.head === 'Requests are queuing' && has(r, 'faster than the worker'), 'plain overload explains the queue');
r = d({ errPct: 12, oomN: 6, restartN: 2, memPct: 1 }, { leakKB: 48, memMB: 2 }); ok(r.level === 'bad' && r.head === 'Out of memory' && has(r, '48 KB') && has(r, '2 time'), 'memory leak');
r = d({ errPct: 12, timeoutN: 9 }, { timeoutMs: 100, retries: 2 }); ok(r.level === 'bad' && r.head === 'Some requests are failing' && has(r, '100 ms timeout') && has(r, '2 retries'), 'timeouts cause failures');
r = d({ errPct: 3, ioErrN: 4 }, { retries: 0 }); ok(r.level === 'warn' && has(r, 'no retries'), 'outright I/O failures');
r = d({ p95: 190, stallN: 6 }, { stallPct: 35, stallMs: 180 }); ok(r.level === 'warn' && r.head === 'A slow tail' && has(r, '35% of reads') && has(r, 'average would hide'), 'slow tail from stalls');
r = d({ p50: 20 }, { cpuPct: 25 }); ok(r.head === 'The computing steps are slower' && has(r, '4.0 times'), 'CPU throttle without a queue');
var fb = { running: true, wl: 'frames', n: 300, secs: 5, p50: 4, p95: 6, errPct: 0, qw: 0, memPct: 0, oomN: 0, restartN: 0, retryN: 0, timeoutN: 0, ioErrN: 0, stallN: 0, jankN: 0, fps: 60, latePct: 0,
  cfg: { rate: 10, memMB: 4, leakKB: 0, allocKB: 64, stallPct: 0, stallMs: 150, timeoutMs: 250, retries: 0, ioErrPct: 0, cpuPct: 100, particles: 2000, jankPct: 0, jankMs: 40 } };
function f(over, cfg) { var s = JSON.parse(JSON.stringify(fb)); Object.keys(over || {}).forEach(function (k) { s[k] = over[k]; }); Object.keys(cfg || {}).forEach(function (k) { s.cfg[k] = cfg[k]; }); return G.diagnose(s); }
r = f(); ok(r.level === 'good' && r.head === 'Smooth' && has(r, '60 frames'), 'smooth frames');
r = f({ fps: 41, latePct: 19, jankN: 12, p50: 2, p95: 41 }, { jankPct: 15 }); ok(r.level === 'warn' && r.head === 'Stutter' && has(r, '40 ms pause') && has(r, 'looks acceptable'), 'jank is described as stutter');
r = f({ fps: 30, latePct: 100, p50: 20, p95: 22 }, { cpuPct: 30 }); ok(r.level === 'bad' && r.head === 'Every frame is too slow' && has(r, '30%') && has(r, 'about 30 frames'), 'throttled frames');
r = f({ fps: 40, latePct: 100, p50: 25, p95: 27 }); ok(r.head === 'Every frame is too slow' && has(r, '2000 particles'), 'too many particles');

out(fails ? ('\n' + fails + ' of ' + checks + ' checks FAILED') : ('\nAll ' + checks + ' guide checks passed'));
if (isNode) process.exit(fails ? 1 : 0);
