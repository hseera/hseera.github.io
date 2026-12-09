# Verification

## What is checked
1. **In the page (33 checks).** Values that can be worked out by hand, for example:
   - 5 people at $400 to $800 a day, 8-hour day, 1 hour: $250 to $500 per meeting.
   - 3 meetings with no decision, 5 working days apart, $500 a day: $750 to $1,500 of meetings plus $7,500 of waiting. Total $8,250 to $9,000.
   - One more round: $2,750 to $3,000.
   - A 0.5 h meeting plus 0.5 h prep plus 30 minutes of refocus costs the same as a 1.5 h meeting.
   - With no meetings without a decision, the indecision cost is 0 and the deciding meeting still costs money.
   - The timeline: 3 meetings 5 working days apart end on day 15 at the total, the second meeting adds one step on top of waiting, cost never decreases, and axis labels are round numbers.
   - Input parsing and validation (commas, "$", negatives, fractions of a person, low above high).
   - The checklist counts, the invite text and the flattening of pasted text.
2. **Independent script (18,734 comparisons).** `verification/verify.py` uses Python's standard library only and shares no code with `calc.js`:
   - Exact rational arithmetic (`fractions.Fraction`), so 123.45 means exactly 12345/100.
   - It adds up each attendee one at a time, in minutes, instead of multiplying by the head count.
   - It takes the average from a separate calculation at the mid-point rate.
   - It rebuilds each cost-over-time line by walking the timeline event by event (advance the clock, add the waiting, add the meeting), where `calc.js` uses a closed-form expression for each point. Every point of the low, high, average and waiting-only lines is compared, and each line must end at the total in the table.
   - 300 seeded cases plus the default case, and eleven hand-worked anchors.

   Result: 301 cases, 18,734 quantities compared, 0 mismatches.
3. **Browser tests.** 37 checks of the interface in headless Edge: default and preset values, the chart (drawn, labelled, one dot per meeting, the line ends at the total, no chart when there is no time between meetings, no waiting line when waiting costs 0, no band when low equals high), invalid input and recovery, zero rounds and zero delay messages, the checklist states, markup typed into fields staying as text, unique ids, labelled inputs, no script errors and no Content Security Policy violations. The page was also measured at 390 px wide with no horizontal overflow.

## Regenerating the test vectors
`verification/vectors.json` is `Indecision.vectors()` from `calc.js`. To rebuild it, open the page, run this in the browser console, and save the output:
```
JSON.stringify(Indecision.vectors())
```

## What this does not prove
Both programs implement the same model, so agreement shows the JavaScript matches the model as written. It does not show the model describes your organisation. The page lists the limits: a meeting with no decision can still have value, a fast decision can be the wrong one, salary is not the value of the time, and the cost of waiting is your own estimate.
