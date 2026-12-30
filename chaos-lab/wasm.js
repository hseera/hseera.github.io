/* wasm.js
 * A tiny WebAssembly assembler and the two workload modules used by Chaos Lab.
 * There is no compiler toolchain: the modules are built from opcodes in the browser,
 * so the site has no build step. Loaded in the worker (importScripts) and in tests.
 * No DOM access.
 */
(function (root) {
  'use strict';

  // ---------- encoding helpers ----------
  function leb(n) { const o = []; n >>>= 0; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; }
  function sleb(n) {
    const o = []; n |= 0;
    for (;;) {
      const b = n & 0x7f; n >>= 7;
      if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) { o.push(b); return o; }
      o.push(b | 0x80);
    }
  }
  function name(s) { const b = []; for (let i = 0; i < s.length; i++) b.push(s.charCodeAt(i)); return [...leb(b.length), ...b]; }
  const F = (...a) => a.flat(Infinity);
  function section(id, bytes) { return [id, ...leb(bytes.length), ...bytes]; }
  function vec(items) { return [...leb(items.length), ...items.flat()]; }

  const I32 = 0x7f;

  // ---------- opcode helpers ----------
  const K = (n) => [0x41, ...sleb(n)];
  const get = (i) => [0x20, ...leb(i)];
  const set = (i) => [0x21, ...leb(i)];
  const gget = (i) => [0x23, ...leb(i)];
  const gset = (i) => [0x24, ...leb(i)];
  const call = (i) => [0x10, ...leb(i)];
  const br = (d) => [0x0c, ...leb(d)];
  const brif = (d) => [0x0d, ...leb(d)];
  const block = (...b) => [0x02, 0x40, ...F(b), 0x0b];
  const loop = (...b) => [0x03, 0x40, ...F(b), 0x0b];
  const iff = (...b) => [0x04, 0x40, ...F(b), 0x0b];
  const load = (addr) => [...K(addr), 0x28, 2, 0];   // i32.load at constant address
  const loadAt = (off) => [0x28, 2, ...leb(off)];     // i32.load, address already on the stack
  const storeAt = (off) => [0x36, 2, ...leb(off)];    // i32.store, address and value on the stack
  const STORE8 = [0x3a, 0, 0];
  const RET = [0x0f];
  const MEMSIZE = [0x3f, 0x00];
  const MEMGROW = [0x40, 0x00];
  const EQZ = [0x45], EQ = [0x46], GEU = [0x4f], GTU = [0x4b];
  const ADD = [0x6a], SUB = [0x6b], MUL = [0x6c], REMU = [0x70];
  const AND = [0x71], XOR = [0x73], SHL = [0x74], SHRU = [0x76];

  // ---------- module builder ----------
  // spec: { types:[{p:[],r:[]}], imports:[{kind:'func',mod,name,type}|{kind:'mem',mod,name,min}],
  //         funcs:[{type,locals:[[count,type]],body:[]}], globals:[{mut,init}], exports:[{name,kind,index}] }
  function build(spec) {
    const types = vec(spec.types.map((t) => [0x60, ...vec(t.p.map((x) => [x])), ...vec(t.r.map((x) => [x]))]));
    const imports = vec(spec.imports.map((im) => im.kind === 'func'
      ? [...name(im.mod), ...name(im.name), 0x00, ...leb(im.type)]
      : [...name(im.mod), ...name(im.name), 0x02, 0x00, ...leb(im.min)]));
    const funcs = vec(spec.funcs.map((f) => leb(f.type)));
    const globals = vec(spec.globals.map((g) => [I32, g.mut ? 1 : 0, ...K(g.init), 0x0b]));
    const exps = vec(spec.exports.map((e) => [...name(e.name), e.kind === 'func' ? 0 : 3, ...leb(e.index)]));
    const code = vec(spec.funcs.map((f) => {
      const body = [...vec((f.locals || []).map(([n, t]) => [...leb(n), t])), ...F(f.body), 0x0b];
      return [...leb(body.length), ...body];
    }));
    return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ...section(1, types), ...section(2, imports), ...section(3, funcs),
      ...section(6, globals), ...section(7, exps), ...section(10, code)]);
  }

  // Host imports shared by both modules, in index order.
  const T_V_I = 0;   // (i32) -> ()
  const T_I_II = 1;  // (i32,i32) -> i32
  const T_I_V = 2;   // () -> i32
  const T_I_I = 3;   // (i32) -> i32
  const TYPES = [
    { p: [I32], r: [] },
    { p: [I32, I32], r: [I32] },
    { p: [], r: [I32] },
    { p: [I32], r: [I32] },
  ];
  const IMPORTS = [
    { kind: 'func', mod: 'env', name: 'span_begin', type: T_V_I },   // 0
    { kind: 'func', mod: 'env', name: 'span_end', type: T_V_I },     // 1
    { kind: 'func', mod: 'env', name: 'io_read', type: T_I_II },     // 2
    { kind: 'func', mod: 'env', name: 'checkpoint', type: T_V_I },   // 3
    { kind: 'func', mod: 'env', name: 'event', type: T_V_I },        // 4
    { kind: 'func', mod: 'env', name: 'rand', type: T_I_V },         // 5
    { kind: 'mem', mod: 'env', name: 'mem', min: 1 },
  ];
  const F_SPAN_BEGIN = 0, F_SPAN_END = 1, F_IO = 2, F_CHECKPOINT = 3, F_EVENT = 4, F_RAND = 5;
  const F_ALLOC = 6, F_CPU = 7, F_HANDLE = 8;

  // Span name ids used inside the modules, and event ids.
  const SPAN_NAMES = { 1: 'handle', 2: 'parse', 3: 'cache.lookup', 4: 'db.query', 5: 'alloc.buffer', 6: 'render', 10: 'physics' };
  const EVENT_NAMES = { 1: 'oom: memory.grow failed', 2: 'retry', 3: 'cache.miss', 4: 'restart: heap reset after repeated OOM' };

  // Parameter block at the start of linear memory, written by the host (byte offsets).
  const P = { PARSE: 0, RENDER: 4, HIT: 8, RETRIES: 12, RETAIN: 16, ALLOC: 20, IOBYTES: 24 };
  const HEAP_BASE = 1024;

  // ---------- workload 1: request handler ----------
  // globals: 0 heap_top, 1 sink, 2 consecutive OOM count
  function apiModule() {
    // alloc(n) -> pointer, or 0 when memory.grow fails. Touches every 4 KB so pages are really used.
    const alloc = F(
      gget(0), set(1),
      get(1), get(0), ADD, set(2),
      MEMSIZE, K(16), SHL, set(3),
      get(2), get(3), GTU, iff(
        get(2), get(3), SUB, K(16), SHRU, K(1), ADD, set(4),
        get(4), MEMGROW, K(-1), EQ, iff(K(0), RET)
      ),
      get(1), set(5),
      block(loop(
        get(5), get(2), GEU, brif(1),
        get(5), K(1), STORE8,
        get(5), K(4096), ADD, set(5),
        br(0)
      )),
      get(2), gset(0),
      get(1)
    );

    // cpu(n): n rounds of 5000 integer operations, calling checkpoint after each round.
    const cpu = F(
      block(loop(
        get(0), EQZ, brif(1),
        K(0), set(1),
        block(loop(
          get(1), K(5000), GEU, brif(1),
          get(2), K(31), MUL, get(1), ADD, get(2), K(7), SHRU, XOR, set(2),
          get(1), K(1), ADD, set(1),
          br(0)
        )),
        get(2), gset(1),
        K(1), call(F_CHECKPOINT),
        get(0), K(1), SUB, set(0),
        br(0)
      ))
    );

    // handle(req) -> 0 ok, 1 failed
    const handle = F(
      gget(0), set(1),                       // save = heap_top
      K(0), set(5),                          // status = 0
      K(1), call(F_SPAN_BEGIN),              // span: handle
      K(2), call(F_SPAN_BEGIN), load(P.PARSE), call(F_CPU), K(0), call(F_SPAN_END),
      K(3), call(F_SPAN_BEGIN),              // span: cache.lookup
      call(F_RAND), K(100), REMU, set(2),
      get(2), load(P.HIT), GEU, iff(K(3), call(F_EVENT)),
      K(0), call(F_SPAN_END),
      block(
        get(2), load(P.HIT), GEU, iff(       // cache miss: query the database
          K(4), call(F_SPAN_BEGIN),
          K(0), set(3),
          block(loop(
            K(0), load(P.IOBYTES), call(F_IO), set(4),
            get(4), EQZ, brif(1),
            K(2), call(F_EVENT),
            get(3), load(P.RETRIES), GEU, brif(1),
            get(3), K(1), ADD, set(3),
            br(0)
          )),
          get(4), call(F_SPAN_END),
          get(4), iff(K(1), set(5), br(2))
        ),
        K(5), call(F_SPAN_BEGIN),            // span: alloc.buffer
        load(P.ALLOC), call(F_ALLOC), set(6),
        get(6), EQZ, iff(
          K(1), call(F_EVENT),
          K(1), call(F_SPAN_END),
          gget(2), K(1), ADD, gset(2),
          gget(2), K(3), GEU, iff(K(HEAP_BASE), gset(0), K(0), gset(2), K(4), call(F_EVENT)),
          K(1), set(5),
          br(1)
        ),
        K(0), call(F_SPAN_END),
        K(6), call(F_SPAN_BEGIN), load(P.RENDER), call(F_CPU), K(0), call(F_SPAN_END),
        get(1), load(P.RETAIN), ADD, gset(0), // keep `retain` bytes: a cache that grows
        K(0), gset(2)
      ),
      get(5), call(F_SPAN_END),              // end span: handle
      get(5)
    );

    return build({
      types: TYPES,
      imports: IMPORTS,
      funcs: [
        { type: T_I_I, locals: [[5, I32]], body: alloc },
        { type: T_V_I, locals: [[2, I32]], body: cpu },
        { type: T_I_I, locals: [[6, I32]], body: handle },
      ],
      globals: [{ mut: true, init: HEAP_BASE }, { mut: true, init: 0 }, { mut: true, init: 0 }],
      exports: [
        { name: 'handle', kind: 'func', index: F_HANDLE },
        { name: 'cpu', kind: 'func', index: F_CPU },
        { name: 'alloc', kind: 'func', index: F_ALLOC },
        { name: 'heap_top', kind: 'global', index: 0 },
      ],
    });
  }

  // ---------- workload 2: particle frame loop ----------
  // Particle i is at 4096 + 16*i as x, y, vx, vy (fixed point, 64 per pixel). Parameter at address 0: substeps.
  const FRAME_W = 320, FRAME_H = 180, FP = 64, PART_BASE = 4096;
  function frameModule() {
    const W = FRAME_W * FP, H = FRAME_H * FP;
    const addr = F(get(1), K(4), SHL, K(PART_BASE), ADD, set(2));
    const init = F(
      K(0), set(1),
      block(loop(
        get(1), get(0), GEU, brif(1),
        addr,
        get(2), get(1), K(7919), MUL, K(W), REMU, storeAt(0),
        get(2), get(1), K(104729), MUL, K(H), REMU, storeAt(4),
        get(2), get(1), K(31), MUL, K(129), REMU, K(64), SUB, storeAt(8),
        get(2), get(1), K(17), MUL, K(129), REMU, K(64), SUB, storeAt(12),
        get(1), K(1), ADD, set(1),
        br(0)
      ))
    );
    // locals: 1 i, 2 addr, 3 k, 4 x, 5 vx, 6 y, 7 vy
    const bounce = (pos, vel, limit) => iff(
      K(0), get(vel), SUB, set(vel),
      get(pos), get(vel), ADD, get(vel), ADD, set(pos)
    );
    const step = F(
      K(10), call(F_SPAN_BEGIN),
      K(0), set(1),
      block(loop(
        get(1), get(0), GEU, brif(1),
        addr,
        load(0), set(3),
        get(2), loadAt(0), set(4),
        get(2), loadAt(4), set(6),
        get(2), loadAt(8), set(5),
        get(2), loadAt(12), set(7),
        block(loop(
          get(3), EQZ, brif(1),
          get(4), get(5), ADD, set(4),
          get(6), get(7), ADD, set(6),
          get(4), K(W), GEU, bounce(4, 5),
          get(6), K(H), GEU, bounce(6, 7),
          get(3), K(1), SUB, set(3),
          br(0)
        )),
        get(2), get(4), storeAt(0),
        get(2), get(6), storeAt(4),
        get(2), get(5), storeAt(8),
        get(2), get(7), storeAt(12),
        get(1), K(255), AND, K(255), EQ, iff(K(1), call(F_CHECKPOINT)),
        get(1), K(1), ADD, set(1),
        br(0)
      )),
      K(1), call(F_CHECKPOINT),
      K(0), call(F_SPAN_END)
    );
    return build({
      types: TYPES,
      imports: IMPORTS,
      funcs: [
        { type: T_V_I, locals: [[2, I32]], body: init },   // 6
        { type: T_V_I, locals: [[7, I32]], body: step },   // 7
      ],
      globals: [],
      exports: [
        { name: 'init', kind: 'func', index: 6 },
        { name: 'step', kind: 'func', index: 7 },
      ],
    });
  }

  root.ChaosWasm = {
    apiModule, frameModule, build, leb, sleb,
    SPAN_NAMES, EVENT_NAMES, P, HEAP_BASE, PART_BASE, FRAME_W, FRAME_H, FP,
  };
})(typeof self !== 'undefined' ? self : this);
