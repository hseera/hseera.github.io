# Dependency availability calculator

Five services at 99.9% in a row give about 99.5%, which is roughly 44 hours of failure a year, not 8.8. Enter your own dependencies, replicas and shared failures to see the availability a request can reach, the downtime it allows, and which dependency costs the most.

**Live:** https://hseera.github.io/dependency-availability/

## What it does
- **Chains.** A request that needs every dependency succeeds with the product of their availabilities.
- **Replicas.** Each dependency can have `n` replicas of which `k` must be up (for example 2 of 3).
- **Shared failures.** A slider sets how much of each replica's downtime is a shared cause that takes all replicas down together (the beta-factor model). Replicas that fail together help far less than their count suggests.
- **Optional dependencies.** Untick "Required" for a dependency the request survives without.
- **Where the downtime comes from.** Each dependency's share of the total, and what the total would be if that one failed ten times less often.
- **Targets.** Whether the chain meets a target, what caps it, and what each dependency would need to be.

## How to trust it
Read [VERIFICATION.md](VERIFICATION.md). In short:
- 14 checks against closed-form values run in the page.
- `verification/verify.py` recomputes 345 quantities with separate code (exact fractions, state enumeration, and a seeded Monte Carlo run):
  ```
  python3 verification/verify.py verification/vectors.json
  ```
- The model is simple and its limits are listed on the page: independence between dependencies, no retries, long-run averages only.

## Privacy
No network requests (a Content Security Policy forbids them), nothing stored, nothing loaded from another site.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Opening `index.html` directly also works.

## Files
`index.html`, `style.css`, `calc.js` (all calculations, no DOM), `app.js` (interface), `verification/`. No build step and no dependencies.

## Source
The beta-factor common-cause model is described in IEC 61508-6 (Annex D). The values here are illustrative and not any vendor's published figures.
