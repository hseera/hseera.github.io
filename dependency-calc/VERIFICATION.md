# Verification

## What is checked
1. **In the page (14 checks).** Closed-form values that can be worked out by hand, for example:
   - 0.999^5 = 0.995009990004999.
   - Two independent 99% replicas, one needed: 99.99%.
   - Two of three replicas at 90%: 97.2%.
   - 99.9% allows 525.6 minutes a year; 99.99% allows 52.56.
   - With a shared-failure share of 100%, replicas add nothing. A single instance ignores the setting.
   - More shared failure never raises availability.
   - Precision holds for very small unavailability (2e-12).
   - Untick "Required" removes a dependency; shares add to 100%.
2. **Independent script (345 comparisons).** `verification/verify.py` uses Python's standard library only and does not share any code with `calc.js`:
   - Exact rational arithmetic (`fractions.Fraction`), so 0.999 means exactly 999/1000.
   - Enumeration of every up/down state of the replicas instead of a binomial formula.
   - 60-digit decimal logarithms for the shares.
   - Three closed-form anchors.
   - A seeded Monte Carlo run (400,000 trials) of the shared-failure model on a deliberately unreliable chain. Result: exact 0.07288, simulated 0.07310, 0.5 standard errors apart.

   Result: 345 quantities compared, 0 mismatches. A typo in one hand-written anchor (a wrong digit in 0.999^5) was caught by this script during development and corrected.
3. **Browser tests.** 25 checks of the interface in headless Edge: values, editing, invalid input, removing and adding rows, every example, target messages, unique ids, labelled inputs, no script errors and no Content Security Policy violations.

## Regenerating the test vectors
`verification/vectors.json` is `Avail.vectors()` from `calc.js`. To rebuild it, open the page, run this in the browser console, and save the output:
```
JSON.stringify(Avail.vectors())
```

## What this does not prove
Both programs implement the same model, so agreement shows the JavaScript matches the model as written. It does not show the model describes your system. The page lists the limits: independence between dependencies, no retries, long-run averages, one request type, and availability figures that are promises rather than measurements.
