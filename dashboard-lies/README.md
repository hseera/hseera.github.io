# Why your dashboard lies

Four common ways latency numbers mislead, each reproduced in your browser with exact maths or a worked example from the tools' own documentation. The page can check its own work.

**Live:** https://hseera.github.io/dashboard-lies/

## What it shows
1. **Averaged percentiles.** Averaging each server's 99th percentile (or each minute's) does not give the 99th percentile of all requests. A proof by example shows no formula can work from per-group percentiles alone, and merging histograms is compared with the wrong methods.
2. **Missing slow requests (coordinated omission).** A load generator that waits for each response stops sending during a stall and records almost none of the slow requests. Compares the naive tool, HdrHistogram's correction and what users arriving on schedule experienced.
3. **Many calls at once.** If a user request waits for 100 calls that are each slow 1% of the time, 63% of requests are slow. Reproduces the figures in "The Tail at Scale".
4. **Histogram buckets.** A percentile from a histogram is interpolated inside a bucket, so the buckets set the error. Reproduces the Prometheus documentation's 295 ms and 443 ms examples.
5. **Check the maths.** 26 built-in checks with their sources, a list of references and the limits of the model.

## How to trust it
Read [VERIFICATION.md](VERIFICATION.md). In short:
- Every number that reproduces a published result is checked in the page ("5. Check the maths").
- `verification/verify.py` recomputes 82 quantities with separate code using only the Python standard library:
  ```
  python3 verification/verify.py dashboard-lies-values.json
  ```
  (Download the JSON file from the page's last tab.)
- The data is synthetic, and the model is a simplified one. The page says so and lists the limits.

## Privacy
- The page makes no network requests, and a Content Security Policy forbids them.
- Nothing is stored. A seeded random generator means the same settings always give the same numbers.
- Nothing is loaded from another site.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Opening `index.html` directly also works.

## Files
`index.html`, `style.css`, `lab.js` (all calculations, no DOM) and `app.js` (interface). `verification/verify.py` is the independent check. There is no build step and no dependencies.

## Sources
- Dean and Barroso, "The Tail at Scale", Communications of the ACM 56(2), 2013. doi:10.1145/2408776.2408794
- Gil Tene, wrk2 README (coordinated omission). github.com/giltene/wrk2
- HdrHistogram, `AbstractHistogram`. github.com/HdrHistogram/HdrHistogram
- Prometheus, "Histograms and summaries" and `promql/quantile.go`. prometheus.io, github.com/prometheus/prometheus
- Prometheus Go client, `DefBuckets`. github.com/prometheus/client_golang
- Masson, Rim and Lee, "DDSketch", PVLDB 12(12), 2019. doi:10.14778/3352063.3352135
