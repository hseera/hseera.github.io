# Verification

This page makes claims about how latency numbers mislead. This file lists each claim, what supports it, and how it is tested, so you can check the work instead of trusting it.

## How to check it yourself
1. **In the page.** Open "5. Check the maths" and press "Run all checks". Each row recomputes a known result and shows the source.
2. **With separate code.** On the same tab, press "Download values for the independent check", then run:
   ```
   python3 verification/verify.py dashboard-lies-values.json
   ```
   `verify.py` uses only Python's standard library and shares no code with the page. It recomputes 82 quantities from the raw data in the file and compares them. It prints `mismatches: 0` and exits with status 0 when everything agrees. To see that it can fail, edit a number in the JSON file and run it again.

## Claims, evidence and tests

| Claim | Kind of evidence | Source | How it is tested |
|---|---|---|---|
| You cannot compute the p99 of combined data from the p99 of each part | Mathematical (proof by counterexample) | Prometheus docs: "you cannot aggregate quantiles"; "averaging the quantiles yields statistically nonsensical values" | Two fixed scenarios with identical group sizes and group p99 values (100 ms and 10 ms) and overall p99 values of 100 ms and 10 ms. Checked in the page and in Python. |
| Traffic-weighted means of group means equal the overall mean | Arithmetic | Definition | Compared to the overall mean in the page and in Python. |
| Histograms merge by adding counts | Arithmetic | Prometheus docs; DDSketch paper for mergeable sketches | Every bucket of merged histograms equals the bucket of the combined data. |
| P(at least one of N independent calls is slow) = 1 − (1 − p)^N | Mathematical identity | Dean and Barroso 2013 give 63% (N = 100, p = 1%) and "almost one in five" (N = 2,000, p = 1 in 10,000) | Page gives 63.40% and 18.13%. A simulation agrees within four standard errors. Python recomputes with exact fractions. |
| The p-th percentile of the slowest of N identical calls is the p^(1/N) percentile of one call | Mathematical identity: P(max ≤ x) = F(x)^N | Standard result for the maximum of independent variables | Simulated median of the slowest of 10 lognormal calls against the exact value, within 1.5%. |
| A client that waits for each response records almost none of the slow requests during a stall | Mechanism, stated by the tool's author | wrk2 README, "A note about wrk2's latency measurement technique" | Deterministic model with a closed-form answer. For a stall of P seconds, service time s and spacing T, the j-th planned request after the stall begins has latency P + s − j(T − s). The page's true p99 (4,522 ms) equals this prediction. Python rebuilds the model from its written description. |
| HdrHistogram's expected-interval correction adds values `v − k × interval` while they stay at or above the interval | Source code | `AbstractHistogram.recordSingleValueWithExpectedInterval` | 5,002 ms at a 10 ms interval adds 499 values, the smallest being 12 ms. Python repeats the loop. |
| That correction is only an approximation | Derived here | Compare the correction with the closed form | The corrected p99 is 4,402 ms against a true 4,522 ms. At p90 it gives 2 ms against a true 202 ms, because the correction cannot know about the queue behind the stall. |
| Histogram percentiles are interpolated and can be far from the true value | Documentation and source | Prometheus docs; `BucketQuantile` in `promql/quantile.go` | The page reproduces the documentation's own examples: 295 ms and 443 ms. A hand-worked bucket case (1.25) and the +Inf bucket rule are also checked. Python re-implements the algorithm. |
| Prometheus default buckets are 5 ms to 10 s | Source code | `DefBuckets` in `client_golang/prometheus/histogram.go` | Used as the default layout. |
| Counting requests at or below a bucket boundary is exact | Documentation | Prometheus docs (the `le` label is an inclusive upper bound) | Boundary at the objective: counts equal the true counts. |

## What was read directly, and what was not
- Read directly: the Prometheus histogram documentation and `promql/quantile.go`; the Prometheus Go client `DefBuckets`; the HdrHistogram `AbstractHistogram` source; the wrk2 README; the passages of "The Tail at Scale" that give the fan-out figures and describe hedged and tied requests (text extracted from the author's PDF); the DDSketch abstract and publication details.
- Not consulted: Gil Tene's conference talks on latency. The wrk2 README, written by him, is the source used for coordinated omission.
- Not verified against live systems: no real servers, load generators or dashboards were measured. All request times on the page are generated.

## Limits
- Generated data is lognormal or a simple mixture. Real latencies are messier. The mechanisms hold for any data, but the size of each error depends on yours.
- The percentile definition is nearest rank, matching HdrHistogram's `getValueAtPercentile`. Prometheus's own `quantile` over raw samples interpolates between neighbours, and Python's `statistics.quantiles` defaults to another method. They differ slightly on small samples and agree on large ones.
- The stall model has one server and one client. The "naive" client sends its next request when the previous response arrives, or at its planned spacing, whichever is later. Other client behaviours would change the details of what is missed, though not the principle.
- The fan-out calculation assumes independent, identically distributed calls. Shared causes of slowness change the numbers.
- Histogram behaviour follows Prometheus classic histograms. Native histograms and other systems interpolate differently.
- The random numbers come from a small seeded generator (mulberry32) and the inverse normal function is Acklam's approximation (relative error about 1e-9). Both were checked against Python's standard library.
