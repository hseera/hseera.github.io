# Resilience Patterns Simulator

Break a service on purpose, then see which safeguards actually help. An interactive simulation of timeouts, retries, backoff, retry budgets, circuit breakers, load shedding and request cancellation. It runs entirely in your browser.

**Live:** https://hseera.github.io/resilience-sim/

## What it shows
A client sends requests to an API, which calls a dependency (a database or another service). Pick something that goes wrong, switch safeguards on and off, and watch whether the system survives and whether it recovers.

- **Scenarios:** retry storm, slow dependency, traffic spike, dependency errors, and a healthy baseline.
- **Safeguards:** client timeout, retries (with fixed or doubling backoff, jitter and a retry budget), a timeout on the dependency call, a circuit breaker, queue limits, dropping stale requests, and cancelling abandoned work.
- **Results:** a plain-English verdict, the share of users served, the slowest 1% of requests, how much retries multiplied the traffic, how much work was wasted, and whether and when the system recovered.
- **Charts:** traffic, users served, latency, queues and busy workers, and where requests fail. Hover for values.
- **Compare:** pin a run as the baseline and change a safeguard to see the difference. The same random seed means both runs see identical traffic.
- **Suggestions:** one-click things to try, based on what went wrong.
- **Share:** copy a link that holds your setup, or download the per-second data as CSV.

## A few things worth seeing
- In **Retry storm**, a 10-second traffic bump leaves the service broken for good. A retry budget, cancelling abandoned work, dropping stale requests or a queue limit each fix it. Backoff with jitter alone does not.
- In **Slow dependency**, a timeout on the dependency call is not enough by itself. Add a circuit breaker and it recovers.
- In the retry storm, the circuit breaker never opens, because the dependency is answering and the delay is in queues in front of it. The app says so.

## How it works
It is a discrete-event simulation in plain JavaScript (`sim.js`). Requests arrive at random, wait for an API worker, then for a dependency server. Service times are random around the averages you set. An API worker stays busy until the dependency answers or the API gives up.

It is deliberately simple: one API, one dependency, no CPU, memory, network or autoscaling. Use it to build intuition about direction and shape. Do not use the numbers for capacity planning.

## Privacy
- The page makes no network requests. A Content Security Policy forbids them.
- Nothing is stored. Your setup exists only in the link you copy.
- Nothing is loaded from another site.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Opening `index.html` directly also works.

## Files
`index.html`, `style.css`, `sim.js` (the engine) and `app.js` (the interface). There is no build step and no dependencies.
