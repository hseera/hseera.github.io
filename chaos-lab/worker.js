/* worker.js
 * Hosts the WebAssembly workload off the main thread, so a stalled or throttled
 * workload never freezes the page. Talks to app.js by messages.
 */
importScripts('wasm.js', 'engine.js');

(function () {
  'use strict';
  const mc = new MessageChannel();
  const waiting = [];
  mc.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
  const yieldNow = () => new Promise((r) => { waiting.push(r); mc.port2.postMessage(0); });

  let engine = null;
  const env = {
    now: () => performance.now(),
    origin: performance.timeOrigin,
    post: (m) => self.postMessage(m),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    yieldNow,
    canvas: null,
  };

  self.onmessage = (e) => {
    const m = e.data;
    try {
      if (m.type === 'start') {
        if (engine) engine.stop();
        env.canvas = m.canvas || null;
        engine = ChaosEngine.createEngine(env);
        engine.start(m.cfg).catch((err) => self.postMessage({ type: 'error', text: String((err && err.message) || err) }));
      } else if (m.type === 'cfg' && engine) {
        engine.setCfg(m.cfg);
      } else if (m.type === 'stop' && engine) {
        engine.stop();
      }
    } catch (err) {
      self.postMessage({ type: 'error', text: String((err && err.message) || err) });
    }
  };
})();
