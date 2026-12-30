# Chaos Lab

Run a small service compiled to WebAssembly in a worker, break it on purpose, and watch OpenTelemetry-style traces and a flamegraph update live. It runs entirely in your browser.

**Status:** prototype. Not published yet.

## What it shows
- **Two workloads.** A request handler (parse, cache lookup, database read with retries, buffer allocation, render) and a 60 fps particle loop drawn from the worker.
- **Four faults, injected live.**
  - Memory pressure: a hard `WebAssembly.Memory` maximum plus a cache that keeps memory per request. `memory.grow` fails inside the workload, and after repeated failures the instance resets.
  - I/O stalls and errors: the workload's database read is a host function that can wait, fail or time out. Retries re-run it.
  - CPU throttle: the workload calls `checkpoint()` every few microseconds and the host waits there, so it runs a chosen share of the time.
  - Frame jank: random pauses in the frame loop, measured against a 16.7 ms budget.
- **Traces.** Every request or frame is a trace of spans with attributes and events. Pick one to see a waterfall. Queue time is its own span, so an overloaded worker shows up as waiting, not as slow work.
- **Flamegraph.** The last 10 seconds of traces merged by span path, with a list of where self time goes.
- **Scenarios** with things to try: healthy baseline, slow database, retry storm, memory leak, CPU starved, smooth frames, janky frames, throttled frames.
- **Export and share.** Download the traces as OTLP JSON, or copy a link that holds the settings. Add `&run` to the link's hash to start straight away.

## What is real and what is not
Read the "What is real and what is simulated" section on the page. In short: the WebAssembly, the worker, the timings and the memory limit are real. Faults are injected at the host boundary of the sandbox, CPU throttling is cooperative, and the flamegraph is built from reported spans, not from a sampling profiler. There is no network and no real database.

## Help built into the page
- **Guided tour.** Ten steps, from the healthy baseline through a slow database, a short timeout, a retry storm and its fix, a memory leak and CPU starvation, to the frame loop with jank and throttling. Each step says what to do, what to look at and what it means. Steps after the first change the running test, so you see the effect (and the recovery) on the same charts.
- **Status line.** Above the charts (and inside the tour) a sentence explains in plain words what the live numbers mean, for example "Requests are queuing" with the likely cause from your settings and one thing to try.
- **"?" on every setting** (what it is, what it does, a thing to try), **"How to read this" under every chart, the traces and the flamegraph**, an explanation of each headline number, a "what you should see" list for each scenario, and a glossary.
- The wording lives in `guide.js`, separate from the interface.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. If you open `index.html` as a file instead, Edge and Chrome refuse to start the worker, so the page falls back to running the same engine on the main thread (the page can freeze briefly during stalls and throttling, and it says so). Firefox allows workers from a file. Stalls and throttling keep one CPU core busy, so press Stop when you are done.

## Tests
Two test files run without a browser, on any JavaScript engine that has WebAssembly:
```
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/engine-tests.js
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/guide-tests.js
```
(or `node tests/engine-tests.js` and `node tests/guide-tests.js`).
- `engine-tests.js` (29 checks): trace structure, same seed gives the same choices, stall and timeout and retry behaviour, OOM and restart, the CPU throttle ratio, queue wait, frame timing, and input clamping.
- `guide-tests.js` (141 checks): every setting has help, the tour only uses valid settings and keeps them inside their limits, and the status line says the right thing for each situation.

The page also checks every trace it receives (one root, children inside parents, durations that add up) and reports the result under "Keep or share a run".

## Privacy
No network requests (a Content Security Policy forbids them), nothing stored, nothing loaded from another site.

## Files
- `index.html`, `style.css`, `app.js`: the interface, charts, waterfall and flamegraph.
- `worker.js`: hosts the workload off the main thread.
- `engine.js`: runs the workload and injects the faults. No DOM access.
- `guide.js`: the plain-English help, tour, expectations, glossary and the status-line logic. No DOM access.
- `wasm.js`: a small WebAssembly assembler and the two workload modules, built from opcodes in the browser. There is no compiler and no build step.
- `tests/`: the engine tests.
