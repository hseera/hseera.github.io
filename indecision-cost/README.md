# The cost of a meeting with no decision

Six people, an hour, and the meeting ends with "let's take this offline". Then it happens again next week. Enter who was in the room and what a day of waiting costs you, and see what the lack of a decision adds up to. Then check whether the next meeting is ready to decide.

**Just for fun.** This is a light-hearted calculator, not research and not advice.

**Live:** https://hseera.github.io/indecision-cost/

## What it does
- **Meeting cost.** People x (cost per day / working hours in a day) x hours, where hours is meeting length plus prep plus optional refocus time. The daily cost is a low-to-high range, so every figure is a range.
- **Indecision cost.** Meetings that ended with no decision, plus the cost of waiting between them (working days x the cost of a day without a decision, which you enter). The meeting that finally decides is shown separately.
- **Over time.** A graph of the cost building up by working day: a step at each meeting with no decision, a climb while people wait, and a band from the low to the high daily cost. It is drawn as inline SVG with no library, and the numbers are listed under it for anyone who cannot see the chart.
- **One more round.** What another meeting with no decision costs.
- **Fast and slow.** The same rates and cost of waiting applied to three illustrative ways of working: a small startup team, an enterprise group and a large committee.
- **Ready to decide?** A five-item checklist (decider, options, reading, deadline, fallback) that produces a short text block to paste into the meeting invite.

## How to trust it
Read [VERIFICATION.md](VERIFICATION.md). In short:
- 33 checks against values worked out by hand run in the page.
- `verification/verify.py` recomputes 18,734 quantities with separate code (exact fractions, one attendee at a time, and the timeline walked step by step):
  ```
  python3 verification/verify.py verification/vectors.json
  ```
- The limits are listed on the page. A meeting with no decision is not always wasted, deciding fast is not always better, and the cost of waiting is your estimate.

## Privacy
No network requests (a Content Security Policy forbids them), nothing stored, nothing loaded from another site. Text typed into the checklist stays in the page.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Opening `index.html` directly also works.

## Files
`index.html`, `style.css`, `calc.js` (all calculations, no DOM), `app.js` (interface), `verification/`. No build step and no dependencies.

Just for fun, and not advice. The default numbers are illustrative.
