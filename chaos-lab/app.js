/* app.js: the interface. Starts the worker, receives traces, draws charts, waterfalls and the flamegraph. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const G = window.ChaosGuide;

  const DEF = {
    workload: 'api', rate: 10, seed: 1, memMB: 4, leakKB: 0, allocKB: 64, hitPct: 70,
    stallPct: 0, stallMs: 150, ioErrPct: 0, timeoutMs: 250, retries: 0, cpuPct: 100,
    particles: 2000, jankPct: 0, jankMs: 30,
  };

  // ---------- controls ----------
  const KNOBS = [
    { group: 'Load', why: 'How much work arrives.', wl: 'both', items: [
      { k: 'rate', label: 'Requests per second', min: 1, max: 60, unit: '/s', wl: 'api' },
      { k: 'hitPct', label: 'Cache hit rate', min: 0, max: 100, unit: '%', wl: 'api' },
      { k: 'particles', label: 'Particles per frame', min: 200, max: 4000, step: 100, wl: 'frames' },
    ] },
    { group: 'Memory pressure', why: 'The workload runs with a hard memory limit. A cache that never evicts fills it, then allocation fails.', wl: 'api', items: [
      { k: 'memMB', label: 'Memory limit', min: 1, max: 16, unit: ' MB' },
      { k: 'leakKB', label: 'Kept per request (leak)', min: 0, max: 64, unit: ' KB' },
      { k: 'allocKB', label: 'Buffer per request', min: 4, max: 256, unit: ' KB' },
    ] },
    { group: 'I/O stalls and errors', why: 'Database reads go through a host function, which can wait, fail, or time out. Retries re-run the call.', wl: 'api', items: [
      { k: 'stallPct', label: 'Reads that stall', min: 0, max: 100, unit: '%' },
      { k: 'stallMs', label: 'Stall length', min: 0, max: 2000, step: 10, unit: ' ms' },
      { k: 'ioErrPct', label: 'Reads that fail', min: 0, max: 100, unit: '%' },
      { k: 'timeoutMs', label: 'Read timeout', min: 10, max: 3000, step: 10, unit: ' ms' },
      { k: 'retries', label: 'Retries', min: 0, max: 5, unit: '' },
    ] },
    { group: 'CPU throttle', why: 'The workload hands control to the host every few microseconds, and the host waits so it only runs this share of the time.', wl: 'both', items: [
      { k: 'cpuPct', label: 'CPU speed', min: 5, max: 100, step: 5, unit: '%' },
    ] },
    { group: 'Frame jank', why: 'Blocks the frame loop at random, as a long task or a garbage collection pause would. A frame over 16.7 ms misses a refresh.', wl: 'frames', items: [
      { k: 'jankPct', label: 'Frames hit', min: 0, max: 100, unit: '%' },
      { k: 'jankMs', label: 'Pause length', min: 0, max: 200, step: 5, unit: ' ms' },
    ] },
  ];
  const LIM = {};
  KNOBS.forEach((g) => g.items.forEach((i) => { LIM[i.k] = [i.min, i.max]; }));
  LIM.seed = [0, 2147483647];

  const PRESETS = [
    { id: 'base', name: 'Healthy baseline', cfg: {},
      blurb: 'A request handler at 10 requests a second, with no faults. This is what normal looks like.',
      tryit: ['Open a trace: parse, cache lookup, then either a database read or a buffer and render step.', 'Look at the flamegraph to see which step takes most of the time.', 'Then pick another scenario.'] },
    { id: 'slowdb', name: 'Slow database', cfg: { stallPct: 35, stallMs: 180, timeoutMs: 400 },
      blurb: 'A third of database reads take 180 ms longer. The reads still succeed, so nothing fails, but the slow requests are easy to find.',
      tryit: ['The p95 line jumps while the median stays flat. An average would hide this.', 'Sort traces by slowest and find the long io.read bar.', 'Drag the timeout below the stall length and watch the same slowness turn into errors.'] },
    { id: 'storm', name: 'Retry storm', cfg: { rate: 14, stallPct: 60, stallMs: 400, timeoutMs: 250, retries: 3 },
      blurb: 'Most reads stall past the 250 ms timeout, and each failed read is retried up to 3 times. The retries keep the worker busy, so new requests queue up behind them.',
      tryit: ['Open a trace with a queue.wait bar at the front. The request did no slow work of its own.', 'Set retries to 0 and see the queue drain and latency recover.', 'Lower the request rate to see where the system tips over.'] },
    { id: 'leak', name: 'Memory leak', cfg: { memMB: 2, leakKB: 48, allocKB: 64, hitPct: 100 },
      blurb: 'Each request keeps 48 KB, and the memory limit is 2 MB. Memory climbs, allocation fails, and after three failures in a row the instance resets itself and starts again.',
      tryit: ['The memory chart is a sawtooth. Requests fail only near the top of each climb.', 'Open a failed trace and find the oom event on the alloc.buffer span.', 'Raise the limit or set the leak to 0 and the failures stop.'] },
    { id: 'cpu', name: 'CPU starved', cfg: { rate: 25, cpuPct: 12 },
      blurb: 'The CPU-bound steps (parse and render) run at 12% speed while 25 requests a second arrive. Each request takes longer than the gap between arrivals.',
      tryit: ['Compare the width of parse and render in the flamegraph with the baseline.', 'The queue.wait bar grows because the worker cannot keep up.', 'Raise CPU speed a little at a time and find the point where the queue stops growing.'] },
    { id: 'frames', name: 'Smooth frames', cfg: { workload: 'frames' },
      blurb: 'A particle simulation in WebAssembly, drawn from the worker at 60 frames a second. It uses about a third of each 16.7 ms frame.',
      tryit: ['Every frame is a trace with a physics span (WebAssembly) and a draw span (host).', 'Raise the particle count until frames start to miss the budget.'] },
    { id: 'jank', name: 'Janky frames', cfg: { workload: 'frames', jankPct: 15, jankMs: 40 },
      blurb: 'One frame in seven is blocked for 40 ms, which skips two or three screen refreshes. The average frame rate still looks fine.',
      tryit: ['The frame time chart shows spikes while the median stays low.', 'Filter to janky traces and find the jank.injected span.', 'Compare frames per second with the share of late frames.'] },
    { id: 'fcpu', name: 'Throttled frames', cfg: { workload: 'frames', cpuPct: 30 },
      blurb: 'The simulation gets 30% of the CPU. The physics step triples in length and every frame misses its refresh.',
      tryit: ['Watch the frame rate settle at a divisor of 60 (30, 20, 15), as on a real display.', 'Raise CPU speed to 60% and see the frame rate return to 60.'] },
  ];

  const S = {
    cfg: Object.assign({}, DEF), worker: null, running: false, traces: [], origin: 0, now: 0, marks: [],
    pinned: null, auto: null, filter: 'slow', checked: 0, bad: 0, badMsg: '', shed: 0, tick: 0, markAt: {}, note: '',
  };

  // ---------- helpers ----------
  const COLORS = {
    handle: '#818cf8', frame: '#818cf8', parse: '#38bdf8', physics: '#38bdf8', 'cache.lookup': '#34d399', 'db.query': '#fbbf24',
    'io.read': '#f59e0b', 'alloc.buffer': '#f472b6', render: '#a78bfa', draw: '#a78bfa', 'queue.wait': '#64748b', 'jank.injected': '#fb923c',
  };
  const BAD = '#f87171', GOOD = '#38bdf8', GRID = 'rgba(255,255,255,0.09)', TXT = '#94a3b8';
  const colorOf = (n) => COLORS[n] || '#94a3b8';
  const pad2 = (n) => String(n).padStart(2, '0');
  function pct(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0; }
  function fmtMs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms >= 100 ? Math.round(ms) + ' ms' : ms >= 10 ? ms.toFixed(1) + ' ms' : ms.toFixed(2) + ' ms'; }
  function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
  const isFrames = () => S.cfg.workload === 'frames';
  const isBad = (t) => (t.k === 'frame' ? t.miss > 0 : t.st === 1);
  function win(sec) {
    const cut = S.now - sec * 1000, out = [];
    for (let i = S.traces.length - 1; i >= 0; i--) { if (S.traces[i].t1 < cut) break; out.push(S.traces[i]); }
    return out.reverse();
  }
  function sizeCanvas(cv, h) {
    const r = window.devicePixelRatio || 1, w = cv.clientWidth || 300;
    cv.width = Math.round(w * r); cv.height = Math.round(h * r);
    const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.font = '11px system-ui, sans-serif';
    return { g, w, h };
  }
  function setStatus(text, cls) { ['status', 'tourMsg'].forEach((id) => { const el = $(id); el.textContent = text; el.className = 'status' + (cls ? ' ' + cls : ''); }); }
  const tip = $('tip');
  function showTip(e, text) {
    tip.textContent = text; tip.style.display = 'block';
    const x = Math.min(e.clientX + 14, window.innerWidth - 350), y = Math.min(e.clientY + 14, window.innerHeight - 120);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  const hideTip = () => { tip.style.display = 'none'; };
  function hits(cv, getHits, textOf) {
    cv.onmousemove = (e) => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const h = getHits().slice().reverse().find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
      if (h) showTip(e, textOf(h.d)); else hideTip();
    };
    cv.onmouseleave = hideTip;
  }
  function fmtAttrs(a) { return Object.keys(a).map((k) => '  ' + k + ' = ' + a[k]).join('\n'); }

  // ---------- trace checks (structure rules every trace must satisfy) ----------
  function check(t) {
    const byId = {}; let roots = 0, msg = '';
    t.spans.forEach((s) => { byId[s.id] = s; if (s.p === null) roots++; });
    if (roots !== 1) msg = 'a trace has ' + roots + ' root spans';
    t.spans.forEach((s) => {
      if (s.e < s.s) msg = msg || (s.n + ' ends before it starts');
      s.ev.forEach((ev) => { if (ev.t < s.s - 0.05 || ev.t > s.e + 0.05) msg = msg || ('an event lies outside ' + s.n); });
      if (s.p !== null) {
        const p = byId[s.p];
        if (!p) msg = msg || (s.n + ' has no parent');
        else if (s.s < p.s - 0.05 || s.e > p.e + 0.05) msg = msg || (s.n + ' lies outside ' + p.n);
      }
    });
    t.spans.forEach((p) => {
      let sum = 0, n = 0;
      t.spans.forEach((s) => { if (s.p === p.id) { sum += s.e - s.s; n++; } });
      if (sum > (p.e - p.s) + 0.1 + 0.02 * n) msg = msg || ('children of ' + p.n + ' are longer than it');
    });
    S.checked++;
    if (msg) { S.bad++; S.badMsg = S.badMsg || msg; }
  }

  // ---------- worker ----------
  function ingest(t) {
    t.root = t.spans.find((s) => s.p === null);
    if (t.k === 'api') { t.mem = t.root.a['wasm.memory.bytes']; t.lim = t.root.a['wasm.memory.limit.bytes']; t.qw = t.root.a['queue.wait_ms'] || 0; }
    check(t);
    S.traces.push(t);
  }
  function onMsg(e) {
    const m = e.data;
    if (m.type === 'started') {
      S.origin = m.origin;
      setStatus('Running. Calibrated so the CPU-bound steps take a few milliseconds on this machine.', '');
    } else if (m.type === 'traces') {
      S.now = m.now; S.shed = m.shed || 0;
      m.traces.forEach(ingest);
      if (S.traces.length > 9000) S.traces.splice(0, S.traces.length - 6500);
    } else if (m.type === 'note') {
      S.marks.push({ t: S.now, label: m.text });
    } else if (m.type === 'error') {
      setStatus('The workload stopped: ' + m.text, 'bad'); stopUi();
    }
  }
  function resetData() {
    S.traces = []; S.marks = []; S.now = 0; S.pinned = null; S.auto = null; S.checked = 0; S.bad = 0; S.badMsg = ''; S.shed = 0; S.markAt = {};
  }
  function showMode() { document.querySelectorAll('.modenote').forEach((el) => { el.textContent = MAIN_NOTE; el.classList.toggle('hidden', !(S.running && S.mode === 'main')); }); }
  function stopUi() { S.running = false; showMode(); $('run').textContent = 'Start'; $('run').className = 'primary'; }
  const MAIN_NOTE = 'Running on the page itself, because this browser did not allow a worker (this happens when the page is opened as a file). It works, but the page can freeze for a moment during stalls and throttling. For the real setup, serve this folder with python3 -m http.server and open http://localhost:8000/.';
  function stop() {
    S.runId = (S.runId || 0) + 1;
    if (S.worker) { S.worker.terminate(); S.worker = null; }
    if (S.inline) { S.inline.stop(); S.inline = null; }
    stopUi();
  }
  // Fallback: run the same engine on the main thread when no worker can be started.
  function startInline(cfg) {
    if (!window.ChaosEngine) { setStatus('This browser did not allow a worker and the page could not run without one. Serve this folder with python3 -m http.server and open http://localhost:8000/.', 'bad'); stopUi(); return; }
    S.mode = 'main';
    const id = S.runId;
    let canvas = null;
    if (cfg.workload === 'frames') {
      const old = $('frameView'), fresh = old.cloneNode(false); old.replaceWith(fresh); canvas = fresh;
    }
    const mc = new MessageChannel(), waiting = [];
    mc.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
    const env = {
      now: () => performance.now(), origin: performance.timeOrigin,
      post: (m) => { if (S.runId === id) onMsg({ data: m }); },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      yieldNow: () => new Promise((r) => { waiting.push(r); mc.port2.postMessage(0); }),
      canvas,
    };
    const eng = window.ChaosEngine.createEngine(env);
    S.inline = eng; S.running = true;
    $('run').textContent = 'Stop'; $('run').className = 'stop';
    setStatus('Starting and calibrating…', ''); showMode();
    layoutForWorkload();
    setTimeout(() => { if (S.inline === eng) eng.start(cfg).catch((err) => { setStatus('The workload stopped: ' + ((err && err.message) || err), 'bad'); stopUi(); }); }, 30);
  }
  function start() {
    stop(); resetData(); $('unpin').classList.add('hidden');
    const cfg = Object.assign({}, S.cfg); S.mode = 'worker'; S.started = false;
    let w = null;
    try { w = new Worker('worker.js'); } catch (err) { w = null; }
    const canOffscreen = cfg.workload !== 'frames' || !!$('frameView').transferControlToOffscreen;
    if (!w || !canOffscreen) { if (w) w.terminate(); S.running = true; startInline(cfg); return; }
    const transfer = []; let canvas = null;
    if (cfg.workload === 'frames') {
      const fresh = $('frameView').cloneNode(false); $('frameView').replaceWith(fresh);
      canvas = fresh.transferControlToOffscreen(); transfer.push(canvas);
    }
    const id = S.runId;
    w.onmessage = (e) => { if (e.data && e.data.type === 'started') S.started = true; onMsg(e); };
    w.onerror = () => {
      if (S.runId !== id) return;
      if (!S.started) { w.terminate(); S.worker = null; startInline(cfg); return; }   // the worker never started: run on the page instead
      setStatus('The workload stopped unexpectedly.', 'bad'); stopUi();
    };
    S.worker = w; S.running = true;
    $('run').textContent = 'Stop'; $('run').className = 'stop';
    setStatus('Starting and calibrating…', '');
    layoutForWorkload();
    w.postMessage({ type: 'start', cfg, canvas }, transfer);
  }
  let sendTimer = 0;
  function sendCfg() {
    if (!S.worker && !S.inline) return;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(() => {
      if (S.worker) S.worker.postMessage({ type: 'cfg', cfg: S.cfg });
      else if (S.inline) S.inline.setCfg(S.cfg);
    }, 40);
  }

  // ---------- control building ----------
  function buildKnobs() {
    const root = $('knobs'); root.textContent = '';
    KNOBS.forEach((g) => {
      const fs = document.createElement('fieldset'); fs.className = 'knob'; fs.dataset.wl = g.wl;
      const lg = document.createElement('legend'); lg.textContent = g.group; fs.appendChild(lg);
      const why = document.createElement('p'); why.className = 'why'; why.textContent = g.why; fs.appendChild(why);
      g.items.forEach((it) => {
        const row = document.createElement('div'); row.className = 'field'; row.dataset.wl = it.wl || g.wl;
        const lr = document.createElement('div'); lr.className = 'labrow';
        const lab = document.createElement('label'); lab.htmlFor = 'k-' + it.k; lab.textContent = it.label;
        const qb = document.createElement('button'); qb.type = 'button'; qb.className = 'q'; qb.textContent = '?';
        qb.setAttribute('aria-expanded', 'false'); qb.setAttribute('aria-controls', 'h-' + it.k); qb.setAttribute('aria-label', 'What does "' + it.label + '" do?');
        const help = document.createElement('div'); help.className = 'help hidden'; help.id = 'h-' + it.k;
        const H = G.KNOBS[it.k];
        [['What it is: ', H.what], ['What it does: ', H.effect], ['Try this: ', H.try]].forEach(([h, txt]) => {
          const p = document.createElement('p'); const s = document.createElement('strong'); s.textContent = h; p.append(s, txt); help.appendChild(p);
        });
        qb.addEventListener('click', () => { help.classList.toggle('hidden'); qb.setAttribute('aria-expanded', String(!help.classList.contains('hidden'))); });
        lr.append(lab, qb);
        const out = document.createElement('output'); out.id = 'o-' + it.k;
        const inp = document.createElement('input'); inp.type = 'range'; inp.id = 'k-' + it.k;
        inp.min = it.min; inp.max = it.max; inp.step = it.step || 1;
        inp.addEventListener('input', () => { setKnob(it.k, +inp.value, true); });
        row.append(lr, out, inp, help); fs.appendChild(row);
      });
      root.appendChild(fs);
    });
  }
  function unitOf(k) { for (const g of KNOBS) for (const i of g.items) if (i.k === k) return i.unit || ''; return ''; }
  function setKnob(k, v, fromUser) {
    S.cfg[k] = v;
    $('o-' + k).textContent = v + unitOf(k);
    if (fromUser) {
      sendCfg();
      if (S.running) {
        const t = performance.now();
        if (!S.markAt[k] || t - S.markAt[k] > 1500) {
          S.markAt[k] = t;
          const last = S.marks[S.marks.length - 1];
          if (last && last.user && S.now - last.t < 1500) last.label = 'Several settings changed';   // one marker for a batch of changes
          else S.marks.push({ t: S.now, label: k + ' = ' + v + unitOf(k), user: true });
        }
      }
    }
  }
  function syncKnobs() {
    Object.keys(S.cfg).forEach((k) => { const el = $('k-' + k); if (el) { el.value = S.cfg[k]; $('o-' + k).textContent = S.cfg[k] + unitOf(k); } });
    $('seed').value = S.cfg.seed;
    $('wl-api').setAttribute('aria-pressed', String(S.cfg.workload === 'api'));
    $('wl-frames').setAttribute('aria-pressed', String(S.cfg.workload === 'frames'));
    layoutForWorkload();
  }
  function layoutForWorkload() {
    const fr = isFrames();
    document.querySelectorAll('#knobs fieldset').forEach((fs) => {
      const rows = fs.querySelectorAll('.field'); let any = false;
      rows.forEach((r) => { const on = r.dataset.wl === 'both' || r.dataset.wl === S.cfg.workload; r.classList.toggle('hidden', !on); if (on) any = true; });
      fs.classList.toggle('hidden', !any);
    });
    $('frameView').classList.toggle('hidden', !fr);
    $('c-res').classList.toggle('hidden', fr);
    const L = fr ? [
      ['Frame time', 'How long each frame takes, per second: median and 95th percentile. Above the dashed line a frame misses a screen refresh.', [['#4ade80', 'median'], ['#f87171', 'p95'], ['#fbbf24', '16.7 ms budget']]],
      ['Frames per second', 'Frames that made their refresh, and late frames that missed at least one.', [[GOOD, 'on time'], [BAD, 'late']]],
      ['What the workload draws', 'Particles moved by WebAssembly and drawn by the worker.', []],
    ] : [
      ['Latency', 'Time from arrival to reply, per second: median and 95th percentile, including time spent queued.', [['#4ade80', 'median'], ['#f87171', 'p95']]],
      ['Requests per second', 'Requests that succeeded and requests that failed, by the second they finished.', [[GOOD, 'ok'], [BAD, 'failed']]],
      ['WebAssembly memory', 'Memory the workload has grown to, against its limit (dashed).', [['#c4b5fd', 'memory'], ['#f87171', 'limit']]],
    ];
    const CH = G.CHARTS[fr ? 'frames' : 'api'];
    ['lat', 'out', 'res'].forEach((id) => fillHelp($('hw-' + id), CH[id]));
    const kd = $('kpiHelp'); kd.textContent = '';
    G.CHARTS.kpis[fr ? 'frames' : 'api'].forEach(([k, v]) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; kd.append(dt, dd); });
    ['lat', 'out', 'res'].forEach((id, i) => {
      $('t-' + id).textContent = L[i][0]; $('d-' + id).textContent = L[i][1];
      const lg = $('l-' + id); lg.textContent = '';
      L[i][2].forEach(([c, t]) => { const s = document.createElement('span'); const ic = document.createElement('i'); ic.style.background = c; s.append(ic, t); lg.appendChild(s); });
    });
  }

  function fillHelp(el, h) {
    el.textContent = '';
    const p = document.createElement('p'); p.textContent = h.what; el.appendChild(p);
    const hp = document.createElement('p'); const s = document.createElement('span'); s.className = 'ok'; s.textContent = 'Healthy: '; hp.append(s, h.healthy); el.appendChild(hp);
    const lp = document.createElement('p'); lp.textContent = 'What to look for:'; el.appendChild(lp);
    const ul = document.createElement('ul'); h.watch.forEach((w) => { const li = document.createElement('li'); li.textContent = w; ul.appendChild(li); }); el.appendChild(ul);
  }

  // ---------- plain-English status line ----------
  function guideStats() {
    const w = win(5), n = w.length, secs = Math.max(0.1, Math.min(5, S.now / 1000)), lat = w.map((t) => t.lat).sort((a, b) => a - b);
    const o = { running: S.running, wl: S.cfg.workload, n, secs, p50: pct(lat, 0.5), p95: pct(lat, 0.95), errPct: 0, qw: 0, memPct: 0, oomN: 0, restartN: 0, retryN: 0, timeoutN: 0, ioErrN: 0, stallN: 0, jankN: 0, fps: n / secs, latePct: 0, cfg: S.cfg };
    if (!n) return o;
    o.latePct = o.errPct = 100 * w.filter(isBad).length / n;
    if (w[0].k === 'api') { o.qw = w.reduce((a, t) => a + t.qw, 0) / n; const l = w[n - 1]; o.memPct = l.lim ? l.mem / l.lim : 0; }
    w.forEach((t) => t.spans.forEach((sp) => {
      sp.ev.forEach((e) => { if (e.n.indexOf('oom') === 0) o.oomN++; else if (e.n === 'retry') o.retryN++; else if (e.n.indexOf('restart') === 0) o.restartN++; });
      if (sp.n === 'io.read') { const oc = sp.a['io.outcome']; if (oc === 'timeout') o.timeoutN++; else if (oc === 'error') o.ioErrN++; if (sp.a['io.stall_ms']) o.stallN++; }
      if (sp.n === 'jank.injected') o.jankN++;
    }));
    return o;
  }
  function drawVerdict() {
    const d = G.diagnose(guideStats());
    [['verdict', true], ['tourLive', false]].forEach(([id, full]) => {
      const el = $(id), k = el.children; el.className = 'verdict ' + d.level;
      k[0].textContent = d.head; k[1].textContent = d.body;
      if (full && k[2]) k[2].textContent = d.tip ? 'Try: ' + d.tip : '';
    });
  }

  // ---------- KPIs ----------
  function drawKpis() {
    const w = win(5), n = w.length, el = $('kpis'); el.textContent = '';
    const add = (val, label, cls) => { const d = document.createElement('div'); d.className = 'kpi' + (cls ? ' ' + cls : ''); const b = document.createElement('b'); b.textContent = val; const s = document.createElement('span'); s.textContent = label; d.append(b, s); el.appendChild(d); };
    const span = Math.max(1, Math.min(5, S.now / 1000));
    const lat = w.map((t) => t.lat).sort((a, b) => a - b);
    if (isFrames()) {
      const fps = n / span, late = w.filter(isBad).length, miss = w.reduce((a, t) => a + t.miss, 0);
      add(n ? fps.toFixed(0) : '–', 'frames per second', fps < 40 ? 'bad' : fps < 55 ? 'warn' : '');
      add(n ? fmtMs(pct(lat, 0.5)) : '–', 'frame time, median');
      add(n ? fmtMs(pct(lat, 0.95)) : '–', 'frame time, p95', pct(lat, 0.95) > 16.7 ? 'warn' : '');
      add(n ? (100 * late / n).toFixed(0) + '%' : '–', 'late frames', late / (n || 1) > 0.2 ? 'bad' : late / (n || 1) > 0.05 ? 'warn' : '');
      add(n ? (miss / span).toFixed(1) : '–', 'missed refreshes per second');
      add(String(S.cfg.particles), 'particles');
    } else {
      const err = w.filter(isBad).length, last = w.length ? w[w.length - 1] : null;
      const qw = n ? w.reduce((a, t) => a + t.qw, 0) / n : 0;
      add(n ? (n / span).toFixed(1) : '–', 'replies per second');
      add(n ? fmtMs(pct(lat, 0.5)) : '–', 'latency, median');
      add(n ? fmtMs(pct(lat, 0.95)) : '–', 'latency, p95', pct(lat, 0.95) > 500 ? 'warn' : '');
      add(n ? (100 * err / n).toFixed(0) + '%' : '–', 'failed', err / (n || 1) > 0.1 ? 'bad' : err ? 'warn' : '');
      add(last ? (last.mem / 1048576).toFixed(2) + ' MB' : '–', 'wasm memory (limit ' + S.cfg.memMB + ' MB)');
      add(n ? fmtMs(qw) : '–', 'queue wait, average', qw > 100 ? 'bad' : qw > 20 ? 'warn' : '');
    }
  }

  // ---------- charts ----------
  function buckets() {
    const B = Array.from({ length: 60 }, () => ({ n: 0, bad: 0, lat: [], mem: 0, lim: 0 })), end = Math.floor(S.now / 1000);
    for (let j = S.traces.length - 1; j >= 0; j--) {
      const t = S.traces[j], i = 59 - (end - Math.floor(t.t1 / 1000));
      if (i < 0) break; if (i > 59) continue;
      const b = B[i]; b.n++; if (isBad(t)) b.bad++; b.lat.push(t.lat);
      if (t.k === 'api' && !b.mem) { b.mem = t.mem; b.lim = t.lim; }
    }
    B.forEach((b) => b.lat.sort((x, y) => x - y));
    return B;
  }
  function frame(cv, ymax, fy) {
    const { g, w, h } = sizeCanvas(cv, 190), L = 44, R = 8, T = 8, Bm = 20;
    g.strokeStyle = GRID; g.fillStyle = TXT; g.textAlign = 'right';
    for (let i = 0; i <= 4; i++) { const y = T + (h - T - Bm) * (1 - i / 4); g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillText(fy(ymax * i / 4), L - 4, y + 4); }
    g.textAlign = 'center';
    [[0, '-60 s'], [30, '-30 s'], [59.5, 'now']].forEach(([i, t]) => g.fillText(t, L + (w - L - R) * (i + 0.5) / 60, h - 5));
    return { g, w, h, L, R, T, Bm, x: (i) => L + (w - L - R) * (i + 0.5) / 60, y: (v) => T + (h - T - Bm) * (1 - v / ymax), pw: (w - L - R) / 60 };
  }
  function marks(c) {
    const { g } = c; g.save(); g.setLineDash([3, 3]); g.strokeStyle = 'rgba(251,191,36,0.55)'; g.fillStyle = '#fbbf24'; g.textAlign = 'left';
    S.marks.forEach((m) => {
      const i = 59 - (S.now - m.t) / 1000; if (i < 0 || i > 60) return;
      const x = c.x(i - 0.5); g.beginPath(); g.moveTo(x, c.T); g.lineTo(x, c.h - c.Bm); g.stroke();
      g.save(); g.translate(x + 3, c.T + 4); g.rotate(Math.PI / 2); g.setLineDash([]); g.fillText(m.label.slice(0, 22), 0, 0); g.restore();
    });
    g.restore();
  }
  function line(c, vals, color, dash) {
    const g = c.g; g.strokeStyle = color; g.lineWidth = 1.8; g.setLineDash(dash || []); g.beginPath(); let first = true;
    vals.forEach((v, i) => { if (v === null) return; const x = c.x(i), y = c.y(v); first ? g.moveTo(x, y) : g.lineTo(x, y); first = false; });
    g.stroke(); g.setLineDash([]); g.lineWidth = 1;
  }
  function drawCharts() {
    const B = buckets(), fr = isFrames();
    const p50 = B.map((b) => (b.n ? pct(b.lat, 0.5) : null)), p95 = B.map((b) => (b.n ? pct(b.lat, 0.95) : null));
    const top = Math.max(fr ? 20 : 10, ...p95.map((v) => v || 0));
    let c = frame($('c-lat'), niceMax(top * 1.1), (v) => (v >= 1000 ? (v / 1000).toFixed(1) + 's' : Math.round(v) + 'ms'));
    if (fr) line(c, B.map(() => 16.67), '#fbbf24', [5, 4]);
    line(c, p50, '#4ade80'); line(c, p95, '#f87171'); marks(c);
    c = frame($('c-out'), niceMax(Math.max(fr ? 60 : 5, ...B.map((b) => b.n)) * 1.1), (v) => String(Math.round(v)));
    B.forEach((b, i) => {
      if (!b.n) return; const x = c.x(i) - c.pw / 2 + 1, w = Math.max(1, c.pw - 2);
      const hOk = c.y(0) - c.y(b.n - b.bad), hBad = c.y(0) - c.y(b.bad);
      c.g.fillStyle = GOOD; c.g.fillRect(x, c.y(0) - hOk, w, hOk);
      c.g.fillStyle = BAD; c.g.fillRect(x, c.y(0) - hOk - hBad, w, hBad);
    });
    marks(c);
    if (!fr) {
      const lim = (S.cfg.memMB || 4) * 1048576;
      c = frame($('c-res'), lim, (v) => (v / 1048576).toFixed(1) + 'M');
      const g = c.g; g.fillStyle = 'rgba(196,181,253,0.18)'; g.strokeStyle = '#c4b5fd'; g.lineWidth = 1.8;
      const pts = B.map((b, i) => (b.mem ? [c.x(i), c.y(Math.min(b.mem, lim))] : null)).filter(Boolean);
      if (pts.length) {
        g.beginPath(); g.moveTo(pts[0][0], c.y(0)); pts.forEach((p) => g.lineTo(p[0], p[1])); g.lineTo(pts[pts.length - 1][0], c.y(0)); g.fill();
        g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke();
      }
      g.lineWidth = 1; g.strokeStyle = '#f87171'; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(c.L, c.y(lim) + 0.5); g.lineTo(c.w - c.R, c.y(lim) + 0.5); g.stroke(); g.setLineDash([]);
      marks(c);
    }
  }

  // ---------- trace list and waterfall ----------
  function pickList() {
    if (S.filter === 'new') return win(15).slice(-10).reverse();
    if (S.filter === 'bad') return win(30).filter(isBad).slice(-10).reverse();
    return win(15).slice().sort((a, b) => b.lat - a.lat).slice(0, 10);
  }
  function selectedTrace() {
    if (S.pinned) return S.pinned;
    if (!S.auto || S.tick % 4 === 0) { const w = win(5); S.auto = w.length ? w.reduce((a, t) => (t.lat > a.lat ? t : a), w[0]) : S.auto; }
    return S.auto;
  }
  function drawList() {
    const el = $('tlist'); el.textContent = ''; const sel = selectedTrace();
    const list = pickList();
    if (!list.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = S.running ? 'Nothing matches yet.' : 'Start a run to see traces.'; el.appendChild(p); return; }
    list.forEach((t) => {
      const b = document.createElement('button'); b.type = 'button'; if (sel && sel.id === t.id) b.className = 'sel';
      const a = document.createElement('span'); a.textContent = Math.max(0, (S.now - t.t1) / 1000).toFixed(1) + ' s';
      const d = document.createElement('span'); d.textContent = fmtMs(t.lat) + ' · ' + t.spans.length + ' spans';
      const c = document.createElement('span'); const bad = isBad(t); c.className = 'chip ' + (bad ? (t.k === 'frame' ? 'warn' : 'bad') : 'ok'); c.textContent = bad ? (t.k === 'frame' ? 'late' : 'failed') : 'ok';
      b.append(a, d, c); b.addEventListener('click', () => { S.pinned = t; $('unpin').classList.remove('hidden'); drawList(); drawWaterfall(); });
      el.appendChild(b);
    });
  }
  let wfHits = [];
  function order(t) {
    const kids = {}; t.spans.forEach((s) => { (kids[s.p] = kids[s.p] || []).push(s); });
    Object.values(kids).forEach((a) => a.sort((x, y) => x.s - y.s));
    const out = []; (function walk(s, d) { out.push([s, d]); (kids[s.id] || []).forEach((c) => walk(c, d + 1)); })(t.root, 0);
    return out;
  }
  function drawWaterfall() {
    const t = selectedTrace(), cv = $('c-wf'); wfHits = [];
    if (!t) { sizeCanvas(cv, 60); $('wfInfo').textContent = ''; return; }
    const rows = order(t), H = 30 + rows.length * 24, { g, w } = sizeCanvas(cv, H), gut = 128, R = 10, dur = Math.max(0.01, t.t1 - t.t0);
    const x = (ms) => gut + (w - gut - R) * (ms - t.t0) / dur;
    $('wfInfo').textContent = (S.pinned ? 'Pinned' : 'Following the slowest of the last 5 s') + ': ' + (t.k === 'frame' ? 'frame' : 'request') + ' ' + t.id.slice(0, 8) + '…, ' + fmtMs(t.lat) + ', ' + (isBad(t) ? (t.k === 'frame' ? 'late' : 'failed') : 'ok') + '. Hover a bar for details.';
    g.strokeStyle = GRID; g.fillStyle = TXT; g.textAlign = 'center';
    for (let i = 0; i <= 4; i++) { const px = gut + (w - gut - R) * i / 4; g.beginPath(); g.moveTo(px, 16); g.lineTo(px, H - 4); g.stroke(); g.fillText(fmtMs(dur * i / 4), Math.min(Math.max(px, gut + 14), w - 24), 11); }
    rows.forEach(([s, d], r) => {
      const y = 22 + r * 24, x0 = x(s.s), x1 = Math.max(x0 + 2, x(s.e));
      g.textAlign = 'left'; g.fillStyle = '#e2e8f0'; g.fillText(('  '.repeat(Math.min(d, 4)) + s.n).slice(0, 24), 6, y + 13);
      g.fillStyle = s.st ? BAD : colorOf(s.n); g.fillRect(x0, y, x1 - x0, 17);
      if (s.st) { g.strokeStyle = '#fecaca'; g.strokeRect(x0 + 0.5, y + 0.5, x1 - x0 - 1, 16); }
      const label = fmtMs(s.e - s.s); g.fillStyle = '#0b1120';
      if (x1 - x0 > 56) { g.textAlign = 'left'; g.fillText(label, x0 + 4, y + 13); } else { g.fillStyle = '#cbd5e1'; g.textAlign = 'left'; g.fillText(label, Math.min(x1 + 4, w - 52), y + 13); }
      s.ev.forEach((ev) => { const ex = x(ev.t); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(ex, y + 1); g.lineTo(ex + 4, y + 8); g.lineTo(ex, y + 15); g.lineTo(ex - 4, y + 8); g.closePath(); g.fill(); });
      wfHits.push({ x: x0, y, w: Math.max(6, x1 - x0), h: 17, d: { s, t } });
    });
    hits(cv, () => wfHits, (d) => {
      const s = d.s; let txt = s.n + (s.st ? '  (failed)' : '') + '\nstarts +' + fmtMs(s.s - d.t.t0) + ', lasts ' + fmtMs(s.e - s.s) + '\nspan ' + s.id + '\ntrace ' + d.t.id;
      if (Object.keys(s.a).length) txt += '\nattributes\n' + fmtAttrs(s.a);
      if (s.ev.length) txt += '\nevents\n' + s.ev.map((e) => '  +' + fmtMs(e.t - d.t.t0) + '  ' + e.n).join('\n');
      return txt;
    });
  }

  // ---------- flamegraph ----------
  let flHits = [];
  function drawFlame() {
    const cv = $('c-fl'), ts = win(10); flHits = [];
    if (!ts.length) { sizeCanvas(cv, 60); $('flameList').textContent = ''; return; }
    const root = { n: ts[0].root.n, tot: 0, self: 0, c: 0, bad: 0, kids: new Map() };
    ts.forEach((t) => {
      const kids = {}; t.spans.forEach((s) => { (kids[s.p] = kids[s.p] || []).push(s); });
      (function add(s, node) {
        const d = s.e - s.s; node.tot += d; node.c++; if (s.st) node.bad++;
        let sum = 0;
        (kids[s.id] || []).forEach((k) => { let ch = node.kids.get(k.n); if (!ch) { ch = { n: k.n, tot: 0, self: 0, c: 0, bad: 0, kids: new Map() }; node.kids.set(k.n, ch); } sum += k.e - k.s; add(k, ch); });
        node.self += Math.max(0, d - sum);
      })(t.root, root);
    });
    let depth = 0; (function dd(n, d) { depth = Math.max(depth, d); n.kids.forEach((k) => dd(k, d + 1)); })(root, 0);
    const H = 12 + (depth + 1) * 26, { g, w } = sizeCanvas(cv, H), W = w - 4;
    (function lay(n, x, d) {
      const wd = W * n.tot / root.tot, y = 6 + d * 26;
      g.fillStyle = colorOf(n.n); g.fillRect(2 + x, y, Math.max(1, wd - 1), 22);
      if (n.bad / n.c > 0.2) { g.fillStyle = 'rgba(248,113,113,0.55)'; g.fillRect(2 + x, y, Math.max(1, wd - 1), 22); }
      if (wd > 46) { g.fillStyle = '#0b1120'; g.textAlign = 'left'; g.fillText((n.n + ' ' + (100 * n.tot / root.tot).toFixed(0) + '%').slice(0, Math.floor(wd / 6.5)), 6 + x, y + 15); }
      flHits.push({ x: 2 + x, y, w: Math.max(2, wd - 1), h: 22, d: n });
      let cx = x; [...n.kids.values()].sort((a, b) => b.tot - a.tot).forEach((k) => { lay(k, cx, d + 1); cx += W * k.tot / root.tot; });
    })(root, 0, 0);
    hits(cv, () => flHits, (n) => n.n + '\ntotal ' + fmtMs(n.tot / ts.length) + ' per trace (' + (100 * n.tot / root.tot).toFixed(1) + '% of the root)\nself ' + fmtMs(n.self / ts.length) + ' per trace\ncalls ' + n.c + ' in ' + ts.length + ' traces' + (n.bad ? '\nfailed ' + n.bad : ''));
    const flat = []; (function f(n) { flat.push(n); n.kids.forEach(f); })(root);
    const list = $('flameList'); list.textContent = '';
    flat.sort((a, b) => b.self - a.self).slice(0, 4).forEach((n) => {
      const li = document.createElement('li'); li.textContent = n.n + ': ' + (100 * n.self / root.tot).toFixed(0) + '% of all time is spent inside this span itself (' + fmtMs(n.self / ts.length) + ' per trace)'; list.appendChild(li);
    });
  }

  // ---------- export and share ----------
  function attrsOtlp(a) {
    return Object.keys(a).map((k) => {
      const v = a[k]; const value = typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) };
      return { key: k, value };
    });
  }
  function nano(ms) { return (BigInt(Math.round((S.origin + ms) * 1000)) * 1000n).toString(); }
  function exportOtlp() {
    const ts = S.traces.slice(-2000);
    if (!ts.length) { setStatus('No traces yet. Start a run first.', 'warn'); return; }
    const spans = [];
    ts.forEach((t) => t.spans.forEach((s) => spans.push({
      traceId: t.id, spanId: s.id, parentSpanId: s.p || '', name: s.n, kind: 1,
      startTimeUnixNano: nano(s.s), endTimeUnixNano: nano(s.e), attributes: attrsOtlp(s.a),
      events: s.ev.map((e) => ({ timeUnixNano: nano(e.t), name: e.n, attributes: [] })),
      status: { code: s.st ? 2 : 1 },
    })));
    const res = [{ key: 'service.name', value: { stringValue: 'chaos-lab-' + S.cfg.workload } }, { key: 'telemetry.sdk.name', value: { stringValue: 'chaos-lab' } }]
      .concat(Object.keys(S.cfg).map((k) => ({ key: 'chaos.cfg.' + k, value: typeof S.cfg[k] === 'number' ? { intValue: String(S.cfg[k]) } : { stringValue: String(S.cfg[k]) } })));
    const doc = { resourceSpans: [{ resource: { attributes: res }, scopeSpans: [{ scope: { name: 'chaos-lab', version: '1' }, spans }] }] };
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'chaos-lab-traces.otlp.json'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setStatus('Downloaded ' + ts.length + ' traces (' + spans.length + ' spans) in OTLP JSON.', '');
  }
  function shareLink() {
    const diff = {}; Object.keys(DEF).forEach((k) => { if (S.cfg[k] !== DEF[k]) diff[k] = S.cfg[k]; });
    const code = btoa(JSON.stringify(diff)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = location.href.split('#')[0] + '#c=' + code, out = $('shareOut');
    out.value = url; out.classList.remove('hidden'); out.select();
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).catch(() => {});
  }
  function readHash() {
    // #c=<settings>  restores settings.  Add &run to start straight away.
    const parts = location.hash.replace(/^#/, '').split('&'); let auto = false;
    parts.forEach((p) => {
      if (p === 'run') auto = true;
      else if (/^c=[A-Za-z0-9_-]+$/.test(p)) {
        try {
          const o = JSON.parse(atob(p.slice(2).replace(/-/g, '+').replace(/_/g, '/')));
          if (o.workload === 'frames') S.cfg.workload = 'frames';
          Object.keys(LIM).forEach((k) => { if (k in o && isFinite(+o[k])) S.cfg[k] = Math.min(LIM[k][1], Math.max(LIM[k][0], Math.round(+o[k]))); });
        } catch (e) { /* ignore a bad link */ }
      }
    });
    return auto;
  }

  // ---------- scenarios ----------
  let presetId = 'base';
  function buildPresets() {
    const box = $('presets');
    PRESETS.forEach((p) => {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'p-' + p.id; b.textContent = p.name;
      b.addEventListener('click', () => applyPreset(p.id, true)); box.appendChild(b);
    });
  }
  function setExpect(id) {
    const ul = $('expect'); ul.textContent = ''; const ex = id && G.EXPECT[id];
    $('expectH').classList.toggle('hidden', !ex);
    (ex || []).forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
  }
  function unpressPresets() { presetId = ''; PRESETS.forEach((q) => $('p-' + q.id).setAttribute('aria-pressed', 'false')); }
  // ----- guided tour -----
  let tourI = 0;
  function tourTarget(i) {
    let from = i; while (from > 0 && !G.TOUR[from].fresh) from--;
    const t = Object.assign({}, DEF, { seed: S.cfg.seed });
    for (let j = from; j <= i; j++) Object.assign(t, G.TOUR[j].cfg);
    return t;
  }
  function showTour() {
    const s = G.TOUR[tourI], n = G.TOUR.length;
    $('tourStep').textContent = 'Step ' + (tourI + 1) + ' of ' + n;
    const dots = $('tourDots'); dots.textContent = '';
    G.TOUR.forEach((_, i) => { const d = document.createElement('i'); d.className = i < tourI ? 'done' : i === tourI ? 'now' : ''; dots.appendChild(d); });
    $('tourTitle').textContent = s.title; $('tourDo').textContent = s.do;
    const ul = $('tourLook'); ul.textContent = ''; s.look.forEach((x) => { const li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
    $('tourMeans').textContent = s.means;
    $('tourApply').textContent = s.fresh ? 'Apply and start' : 'Apply to the running test';
    $('tourPrev').disabled = tourI === 0; $('tourNext').disabled = tourI === n - 1;
  }
  function applyTour() {
    const s = G.TOUR[tourI], target = tourTarget(tourI);
    const live = !s.fresh && S.running && S.cfg.workload === target.workload;
    unpressPresets(); setExpect('');
    $('blurb').textContent = 'Guided tour, step ' + (tourI + 1) + ': ' + s.title + '.'; $('tryit').textContent = '';
    if (live) {
      Object.keys(target).forEach((k) => { if (k !== 'workload' && k !== 'seed' && target[k] !== S.cfg[k]) setKnob(k, target[k], true); });
      syncKnobs();
      setStatus('Step applied to the running test. Watch the charts for the next 10 to 20 seconds.', '');
    } else { S.cfg = target; syncKnobs(); start(); }
  }
  function applyPreset(id, run) {
    const p = PRESETS.find((x) => x.id === id); presetId = id;
    S.cfg = Object.assign({}, DEF, p.cfg, { seed: S.cfg.seed });
    PRESETS.forEach((q) => $('p-' + q.id).setAttribute('aria-pressed', String(q.id === id)));
    $('blurb').textContent = p.blurb; setExpect(id);
    const ul = $('tryit'); ul.textContent = ''; p.tryit.forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
    syncKnobs();
    if (run) start();
  }
  function setWorkload(w) {
    if (S.cfg.workload === w) return;
    S.cfg.workload = w; unpressPresets(); setExpect('');
    syncKnobs();
    if (S.running) start();
  }

  // ---------- loop ----------
  function refresh() {
    S.tick++;
    drawKpis(); drawCharts();
    if (S.tick % 4 === 0 || !S.running) { drawList(); drawWaterfall(); drawFlame(); drawVerdict(); }
    const inv = $('inv');
    inv.className = 'hint inv' + (S.bad ? ' bad' : '');
    inv.textContent = S.checked ? ('Trace checks: ' + S.checked.toLocaleString() + ' traces checked for parent and child spans nesting and adding up, ' + (S.bad ? S.bad + ' with problems (first: ' + S.badMsg + ').' : 'no problems.')) : '';
    if (S.running && S.shed) setStatus('Overloaded: ' + S.shed.toLocaleString() + ' old arrivals were dropped because the worker fell more than 5 seconds behind.', 'warn');
  }

  // ---------- start up ----------
  buildKnobs(); buildPresets();
  applyPreset('base', false);
  const before = JSON.stringify(S.cfg), auto = readHash(); syncKnobs();
  if (JSON.stringify(S.cfg) !== before) { unpressPresets(); setExpect(''); $('blurb').textContent = 'Settings loaded from a link. Press Start to run them.'; $('tryit').textContent = ''; }
  fillHelp($('hw-wf'), G.CHARTS.waterfall); fillHelp($('hw-fl'), G.CHARTS.flame);
  { const gl = $('gloss'); G.GLOSSARY.forEach(([k, v]) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; gl.append(dt, dd); }); }
  showTour();
  $('tourPrev').addEventListener('click', () => { if (tourI > 0) { tourI--; showTour(); } });
  $('tourNext').addEventListener('click', () => { if (tourI < G.TOUR.length - 1) { tourI++; showTour(); } });
  $('tourApply').addEventListener('click', applyTour);
  $('run').addEventListener('click', () => { if (S.running) { stop(); setStatus('Stopped. The charts and traces stay on screen.', ''); } else start(); });
  $('wl-api').addEventListener('click', () => setWorkload('api'));
  $('wl-frames').addEventListener('click', () => setWorkload('frames'));
  $('seed').addEventListener('change', (e) => { S.cfg.seed = Math.min(LIM.seed[1], Math.max(0, Math.round(+e.target.value) || 0)); e.target.value = S.cfg.seed; if (S.running) start(); });
  [['f-slow', 'slow'], ['f-bad', 'bad'], ['f-new', 'new']].forEach(([id, f]) => $(id).addEventListener('click', () => {
    S.filter = f; [['f-slow', 'slow'], ['f-bad', 'bad'], ['f-new', 'new']].forEach(([i, v]) => $(i).setAttribute('aria-pressed', String(v === f))); drawList();
  }));
  $('unpin').addEventListener('click', () => { S.pinned = null; $('unpin').classList.add('hidden'); drawList(); drawWaterfall(); });
  $('exp').addEventListener('click', exportOtlp);
  $('share').addEventListener('click', shareLink);
  window.addEventListener('resize', refresh);
  setInterval(refresh, 250);
  refresh();
  setStatus('Pick a scenario above, or press Start to run the baseline.', '');
  if (auto) start();
})();
