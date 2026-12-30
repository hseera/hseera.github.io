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

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Browsers do not start workers from a file opened directly. Stalls and throttling keep one CPU core busy, so press Stop when you are done.

## Tests
`tests/engine-tests.js` drives the engine without a browser and checks 29 things: trace structure, same seed gives the same choices, stall and timeout and retry behaviour, OOM and restart, the CPU throttle ratio, queue wait, frame timing, and input clamping.
```
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/engine-tests.js
```
(or `node tests/engine-tests.js`). The page also checks every trace it receives (one root, children inside parents, durations that add up) and reports the result under "Keep or share a run".

## Privacy
No network requests (a Content Security Policy forbids them), nothing stored, nothing loaded from another site.

## Files
- `index.html`, `style.css`, `app.js`: the interface, charts, waterfall and flamegraph.
- `worker.js`: hosts the workload off the main thread.
- `engine.js`: runs the workload and injects the faults. No DOM access.
- `wasm.js`: a small WebAssembly assembler and the two workload modules, built from opcodes in the browser. There is no compiler and no build step.
- `tests/`: the engine tests.
