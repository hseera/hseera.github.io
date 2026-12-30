/* engine.js
 * Runs a WebAssembly workload and injects faults at its host boundary.
 * It has no DOM access. In the page it runs inside a worker (worker.js); the
 * tests drive it directly.
 *
 * What is injected, and where:
 *   memory pressure  the WebAssembly.Memory has a hard maximum, so memory.grow fails inside the workload
 *   I/O stalls       the workload's only way to do I/O is the io_read import, which the host delays or fails
 *   CPU throttle     the workload calls checkpoint() every few microseconds, and the host waits there
 *   frame jank       the host blocks the frame loop for a while
 * Time is real (performance.now). Random choices use a seeded generator.
 */
(function (root) {
  'use strict';
  const W = root.ChaosWasm;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const DEFAULTS = {
    workload: 'api', rate: 10, seed: 1,
    memMB: 4, leakKB: 0, allocKB: 64, hitPct: 70, baseIoMs: 3,
    stallPct: 0, stallMs: 150, ioErrPct: 0, timeoutMs: 250, retries: 0,
    cpuPct: 100, particles: 2000, jankPct: 0, jankMs: 30,
  };
  const LIMITS = {
    rate: [1, 60], seed: [0, 2147483647], memMB: [1, 16], leakKB: [0, 64], allocKB: [4, 256], hitPct: [0, 100], baseIoMs: [1, 20],
    stallPct: [0, 100], stallMs: [0, 2000], ioErrPct: [0, 100], timeoutMs: [10, 3000], retries: [0, 5],
    cpuPct: [5, 100], particles: [200, 4000], jankPct: [0, 100], jankMs: [0, 200],
  };
  function sanitize(c) {
    const o = Object.assign({}, DEFAULTS);
    for (const k in DEFAULTS) {
      if (!(k in c)) continue;
      if (k === 'workload') { o.workload = c.workload === 'frames' ? 'frames' : 'api'; continue; }
      const v = Number(c[k]);
      if (!isFinite(v)) continue;
      o[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(v)));
    }
    return o;
  }

  const FRAME_BUDGET_MS = 1000 / 60;

  // env: { now(), post(msg), sleep(ms), yieldNow(), canvas }
  function createEngine(env) {
    let cfg = sanitize({});
    let rng = mulberry32(1), idRng = mulberry32(2);
    let apiMod = null, frameMod = null;
    let mem = null, ex = null, pages = 0;
    let stack = [], cur = null, out = [];
    let running = false, calibrating = false, lastCp = 0, lastFlush = 0, shed = 0;
    let apiUnits = { parse: 300, render: 450 };
    let frameSub = 50;
    let nextArrival = 0, reqNo = 0, lastEnd = 0;
    const now = () => env.now();

    function hex(n) {
      let s = '';
      for (let i = 0; i < n; i += 8) s += ((idRng() * 4294967296) >>> 0).toString(16).padStart(8, '0');
      return s.slice(0, n);
    }
    function begin(name) {
      const sp = { id: hex(16), p: stack.length ? stack[stack.length - 1].id : null, n: name, s: now(), e: 0, st: 0, a: {}, ev: [] };
      stack.push(sp); lastCp = sp.s; return sp;
    }
    function end(st) {
      const sp = stack.pop(); sp.e = now(); sp.st = st ? 1 : 0; cur.spans.push(sp); lastCp = sp.e; return sp;
    }
    function busy(ms) { const e = now() + ms; while (now() < e) { /* hold the thread, like a blocked call */ } }

    // ---------- host functions the workloads import ----------
    function ioRead(bytes) {
      const sp = begin('io.read');
      sp.a['io.bytes'] = bytes;
      const rs = rng() * 100, re = rng() * 100;             // always draw both, so the sequence is stable
      const stall = rs < cfg.stallPct ? cfg.stallMs : 0;
      const failed = re < cfg.ioErrPct;
      const total = cfg.baseIoMs + stall;
      let rc = 0;
      if (stall) sp.a['io.stall_ms'] = stall;
      if (failed) { busy(1); sp.a['io.outcome'] = 'error'; rc = 1; }
      else if (total > cfg.timeoutMs) { busy(cfg.timeoutMs); sp.a['io.outcome'] = 'timeout'; rc = 1; }
      else { busy(total); sp.a['io.outcome'] = 'ok'; }
      end(rc);
      return rc;
    }
    function checkpoint() {
      if (calibrating || cfg.cpuPct >= 100) return;
      const t = now(), work = t - lastCp;
      if (work > 0) {
        const wait = Math.min(work * (100 / cfg.cpuPct - 1), 60);
        busy(wait);
        const top = stack[stack.length - 1];
        if (top) top.a['cpu.throttled_ms'] = Math.round(((top.a['cpu.throttled_ms'] || 0) + wait) * 100) / 100;
      }
      lastCp = now();
    }
    function makeImports() {
      return {
        env: {
          span_begin: (id) => { begin(W.SPAN_NAMES[id] || ('span' + id)); },
          span_end: (st) => { end(st); },
          io_read: (kind, bytes) => ioRead(bytes),
          checkpoint: () => checkpoint(),
          event: (code) => { const sp = stack[stack.length - 1]; if (sp) sp.ev.push({ t: now(), n: W.EVENT_NAMES[code] || ('event' + code) }); },
          rand: () => (rng() * 2147483648) | 0,
          mem,
        },
      };
    }

    // ---------- instance setup ----------
    function makeInstance() {
      if (!apiMod) { apiMod = new WebAssembly.Module(W.apiModule()); frameMod = new WebAssembly.Module(W.frameModule()); }
      if (cfg.workload === 'api') pages = Math.max(2, cfg.memMB * 16); else pages = 16;
      mem = new WebAssembly.Memory({ initial: Math.min(4, pages), maximum: pages });
      const inst = new WebAssembly.Instance(cfg.workload === 'api' ? apiMod : frameMod, makeImports());
      ex = inst.exports;
      stack = [];
    }
    function writeParams() {
      const v = new Int32Array(mem.buffer, 0, 8);
      const alloc = cfg.allocKB * 1024;
      v[0] = apiUnits.parse; v[1] = apiUnits.render; v[2] = cfg.hitPct; v[3] = cfg.retries;
      v[4] = Math.min(cfg.leakKB * 1024, alloc); v[5] = alloc; v[6] = 4096;
    }
    // Time fn after a warm-up, so the engine's JIT has settled. Returns the best of four runs.
    function timeIt(fn) {
      for (let i = 0; i < 4; i++) fn();
      let best = Infinity;
      for (let i = 0; i < 4; i++) { const t = now(); fn(); best = Math.min(best, now() - t); }
      return Math.max(0.001, best);
    }
    function calibrate() {
      calibrating = true; cur = { id: '', spans: [] };
      if (cfg.workload === 'api') {
        const dt = timeIt(() => ex.cpu(60));
        const perMs = Math.min(1e5, 60 / dt);                          // rounds of work per millisecond
        apiUnits = { parse: Math.max(1, Math.round(2 * perMs)), render: Math.max(1, Math.round(3 * perMs)) };
      } else {
        ex.init(cfg.particles);
        new Int32Array(mem.buffer, 0, 1)[0] = 20;
        const dt = timeIt(() => ex.step(cfg.particles));
        frameSub = Math.max(1, Math.min(4000, Math.round(20 * 6 / dt)));   // aim for about 6 ms per frame
      }
      calibrating = false; stack = []; cur = null;
    }
    function prepare(newCfg) {
      cfg = sanitize(newCfg || {});
      rng = mulberry32(cfg.seed); idRng = mulberry32(cfg.seed ^ 0x9e3779b9);
      out = []; shed = 0; reqNo = 0;
      makeInstance(); calibrate();
      if (cfg.workload === 'frames') { ex.init(cfg.particles); }
      return { apiUnits, frameSub, pages };
    }

    // ---------- one request / one frame ----------
    function requestOnce(i, arrival) {
      cur = { id: hex(32), spans: [] };
      stack = [];
      writeParams();
      let status = 0, error = null;
      try { status = ex.handle(i); }
      catch (e) {
        status = 1; error = String((e && e.message) || e);
        while (stack.length) { stack[stack.length - 1].a.error = error; end(1); }
      }
      const rootSp = cur.spans.find((s) => s.p === null);
      const start = rootSp.s;
      rootSp.a['req.id'] = i;
      rootSp.a['wasm.memory.bytes'] = mem.buffer.byteLength;
      rootSp.a['wasm.memory.limit.bytes'] = pages * 65536;
      rootSp.a['wasm.heap.top'] = ex.heap_top.value;
      rootSp.a['cpu.speed_pct'] = cfg.cpuPct;
      const qw = start - arrival;
      rootSp.a['queue.wait_ms'] = Math.round(Math.max(0, qw) * 100) / 100;
      if (qw > 0.5) cur.spans.push({ id: hex(16), p: rootSp.id, n: 'queue.wait', s: arrival, e: start, st: 0, a: {}, ev: [] });
      rootSp.s = Math.min(arrival, start);
      return { id: cur.id, k: 'api', t0: rootSp.s, t1: rootSp.e, st: rootSp.st, lat: rootSp.e - arrival, spans: cur.spans };
    }
    function draw() {
      const c = env.canvas; if (!c) return;
      const g = c.getContext('2d');
      g.fillStyle = '#0b1220'; g.fillRect(0, 0, W.FRAME_W, W.FRAME_H);
      g.fillStyle = '#818cf8';
      const v = new Int32Array(mem.buffer, W.PART_BASE, cfg.particles * 4);
      for (let i = 0; i < cfg.particles; i++) g.fillRect(v[i * 4] >> 6, v[i * 4 + 1] >> 6, 2, 2);
    }
    function frameOnce() {
      cur = { id: hex(32), spans: [] };
      stack = [];
      new Int32Array(mem.buffer, 0, 1)[0] = frameSub;
      const rootSp = begin('frame');
      const rj = rng() * 100;
      if (rj < cfg.jankPct) { const sp = begin('jank.injected'); sp.a['jank.ms'] = cfg.jankMs; busy(cfg.jankMs); end(0); }
      ex.step(cfg.particles);
      begin('draw'); draw(); end(0);
      end(0);
      const dur = rootSp.e - rootSp.s;
      const missed = Math.floor(dur / FRAME_BUDGET_MS);
      rootSp.a['frame.ms'] = Math.round(dur * 100) / 100;
      rootSp.a['frame.missed_vsyncs'] = missed;
      rootSp.a['cpu.speed_pct'] = cfg.cpuPct;
      rootSp.a['particles'] = cfg.particles;
      return { id: cur.id, k: 'frame', t0: rootSp.s, t1: rootSp.e, st: 0, lat: dur, miss: missed, spans: cur.spans };
    }

    // ---------- run loops ----------
    function flush(force) {
      const t = now();
      if (force || t - lastFlush >= 100) {
        env.post({ type: 'traces', traces: out, now: t, shed });
        out = []; lastFlush = t;
      }
    }
    async function runApi() {
      nextArrival = now(); lastEnd = 0;
      while (running) {
        const t = now();
        if (nextArrival > t + 1) { flush(false); await env.sleep(Math.min(nextArrival - t, 40)); continue; }
        const period = 1000 / cfg.rate;
        if (t - nextArrival > 5000) {                                  // far behind: shed the oldest arrivals
          const skip = Math.floor((t - nextArrival) / period) - 50;
          nextArrival += skip * period; shed += skip;
        }
        // Queue wait only counts when the previous request was still running at the arrival time.
        // If the worker was idle, a late timer wake-up is not queueing, so measure from now.
        const due = nextArrival;
        nextArrival += period * (0.8 + 0.4 * rng());
        out.push(requestOnce(reqNo++, due < lastEnd ? due : now()));
        lastEnd = now();
        flush(false);
        await env.yieldNow();
      }
      flush(true);
    }
    async function runFrames() {
      let next = now();
      while (running) {
        const t = now();
        if (next > t + 0.5) { flush(false); await env.sleep(Math.max(0, Math.min(next - t - 1, 20))); continue; }
        const tr = frameOnce();
        out.push(tr);
        next = tr.t0 + FRAME_BUDGET_MS * (1 + tr.miss);                // wait for the next vsync after the frame finished
        flush(false);
        await env.yieldNow();
      }
      flush(true);
    }

    return {
      prepare, requestOnce, frameOnce,
      get config() { return cfg; },
      get exports() { return ex; },
      get memory() { return mem; },
      async start(newCfg) {
        const info = prepare(newCfg);
        running = true; lastFlush = now();
        env.post({ type: 'started', origin: env.origin, cfg, calib: info });
        if (cfg.workload === 'api') await runApi(); else await runFrames();
        env.post({ type: 'stopped' });
      },
      setCfg(patch) {
        const old = cfg;
        cfg = sanitize(Object.assign({}, cfg, patch, { workload: cfg.workload, seed: cfg.seed }));
        if (cfg.workload === 'api' && cfg.memMB !== old.memMB) {
          makeInstance();
          env.post({ type: 'note', text: 'Instance restarted with a ' + cfg.memMB + ' MB memory limit' });
        }
        if (cfg.workload === 'frames' && cfg.particles !== old.particles) { ex.init(cfg.particles); }
      },
      stop() { running = false; },
      flush,
      DEFAULTS, sanitize,
    };
  }

  root.ChaosEngine = { createEngine, sanitize, DEFAULTS, LIMITS, FRAME_BUDGET_MS, mulberry32 };
})(typeof self !== 'undefined' ? self : this);
