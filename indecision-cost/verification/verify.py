#!/usr/bin/env python3
"""Independent check of calc.js. Standard library only.

calc.js multiplies floating-point numbers. This script does not share any code
with it and works differently:
  1. exact rational arithmetic (fractions.Fraction), so 123.45 means exactly 12345/100;
  2. it adds up each attendee's time one person at a time, minute by minute,
     instead of multiplying by the head count;
  3. it takes the average from a separate calculation at the mid-point rate,
     not from the average of the low and high results;
  4. it rebuilds the cost-over-time line by walking the timeline event by event
     (advance the clock, add the waiting, add the meeting), where calc.js uses a
     closed-form expression for each point.
It also checks a few hand-worked anchors.

Usage:
    python3 verification/verify.py verification/vectors.json

vectors.json comes from calc.js: Indecision.vectors() serialised as JSON (see
VERIFICATION.md). Both programs describe the same model, so this shows the
JavaScript implements the model as written. It does not show the model is
right; VERIFICATION.md covers that.
"""
import json
import sys
from fractions import Fraction

REL_TOL = Fraction(1, 10 ** 11)


def frac(x):
    # Shortest decimal string, so 0.999 means exactly 999/1000.
    return Fraction(repr(float(x)))


def person_cost(rate_per_day, hours_per_day, meeting_h, prep_h, refocus_min):
    """One attendee's cost for one meeting, built up in minutes."""
    minutes = meeting_h * 60 + prep_h * 60 + refocus_min
    per_minute = rate_per_day / (hours_per_day * 60)
    return per_minute * minutes


def meeting_cost(inp, rate):
    total = Fraction(0)
    for _ in range(int(inp["people"])):
        total += person_cost(rate, frac(inp["hoursPerDay"]), frac(inp["duration"]),
                             frac(inp["prep"]), frac(inp["refocus"]))
    return total


def expected(inp):
    low_rate, high_rate = frac(inp["rateLow"]), frac(inp["rateHigh"])
    mid_rate = (low_rate + high_rate) / 2
    rounds = int(inp["rounds"])
    gap = frac(inp["gap"])
    delay_per_day = frac(inp["delay"])

    m_low = meeting_cost(inp, low_rate)
    m_high = meeting_cost(inp, high_rate)
    m_mid = meeting_cost(inp, mid_rate)

    days = rounds * gap
    delay = Fraction(0)
    for _ in range(rounds):  # add the waiting one gap at a time
        delay += gap * delay_per_day

    w_low = sum((m_low for _ in range(rounds)), Fraction(0))
    w_high = sum((m_high for _ in range(rounds)), Fraction(0))
    w_mid = sum((m_mid for _ in range(rounds)), Fraction(0))

    t_low, t_high, t_avg = w_low + delay, w_high + delay, w_mid + delay
    share = delay / t_avg if t_avg != 0 else Fraction(0)
    return {
        "meeting": [m_low, m_high],
        "wasted": [w_low, w_high],
        "daysWaiting": days,
        "delay": delay,
        "total": [t_low, t_high, t_avg],
        "allIn": [t_low + m_low, t_high + m_high],
        "extraRound": [m_low + gap * delay_per_day, m_high + gap * delay_per_day],
        "delayShare": share,
    }


def simulate_timeline(inp, meeting, delay_per_day):
    """Walk the timeline: advance the clock, add the waiting, then add the meeting."""
    gap = frac(inp["gap"])
    rounds = int(inp["rounds"])
    clock = Fraction(0)
    value = Fraction(0)
    pts = []
    for i in range(rounds):
        held_on = i * gap
        value += delay_per_day * (held_on - clock)
        clock = held_on
        pts.append((clock, value))      # just before the meeting
        value += meeting
        pts.append((clock, value))      # just after it
    end = rounds * gap
    value += delay_per_day * (end - clock)
    pts.append((end, value))
    return pts


def expected_timeline(inp):
    low_rate, high_rate = frac(inp["rateLow"]), frac(inp["rateHigh"])
    mid_rate = (low_rate + high_rate) / 2
    d = frac(inp["delay"])
    end = int(inp["rounds"]) * frac(inp["gap"])
    return {
        "low": simulate_timeline(inp, meeting_cost(inp, low_rate), d),
        "high": simulate_timeline(inp, meeting_cost(inp, high_rate), d),
        "avg": simulate_timeline(inp, meeting_cost(inp, mid_rate), d),
        "waiting": [(Fraction(0), Fraction(0)), (end, d * end)],
    }


def close(js, exact):
    a = frac(js)
    scale = max(abs(a), abs(exact), Fraction(1))
    return abs(a - exact) <= REL_TOL * scale


def flat(case_js, exp):
    pairs = []
    for key in ("meeting", "wasted", "total", "allIn", "extraRound"):
        for i, e in enumerate(exp[key]):
            pairs.append((key + "[" + str(i) + "]", case_js[key][i], e))
    pairs.append(("daysWaiting", case_js["daysWaiting"], exp["daysWaiting"]))
    pairs.append(("delay", case_js["delay"], exp["delay"]))
    pairs.append(("delayShare", case_js["delayShare"], exp["delayShare"]))
    return pairs


def timeline_pairs(case_js, inp):
    pairs = []
    exp = expected_timeline(inp)
    for name in ("low", "high", "avg", "waiting"):
        js_pts = case_js["timeline"][name]
        ex_pts = exp[name]
        if len(js_pts) != len(ex_pts):
            pairs.append(("timeline." + name + " length", len(js_pts), Fraction(len(ex_pts))))
            continue
        for i, (jp, ep) in enumerate(zip(js_pts, ex_pts)):
            pairs.append(("timeline." + name + "[" + str(i) + "].day", jp[0], ep[0]))
            pairs.append(("timeline." + name + "[" + str(i) + "].cost", jp[1], ep[1]))
    # The line must finish at the total the table shows.
    pairs.append(("timeline.low end = total low", case_js["timeline"]["low"][-1][1], expected(inp)["total"][0]))
    pairs.append(("timeline.high end = total high", case_js["timeline"]["high"][-1][1], expected(inp)["total"][1]))
    pairs.append(("timeline.avg end = total avg", case_js["timeline"]["avg"][-1][1], expected(inp)["total"][2]))
    return pairs


def anchors():
    """Hand-worked values. Returns a list of (name, ok)."""
    base = {"people": 5, "rateLow": 400, "rateHigh": 800, "hoursPerDay": 8, "duration": 1,
            "prep": 0, "refocus": 0, "rounds": 3, "gap": 5, "delay": 500}
    e = expected(base)
    out = []
    out.append(("one meeting is $250 to $500", e["meeting"] == [250, 500]))
    out.append(("3 meetings with no decision: $750 to $1,500", e["wasted"] == [750, 1500]))
    out.append(("15 working days waiting, $7,500 of delay", e["daysWaiting"] == 15 and e["delay"] == 7500))
    out.append(("total $8,250 to $9,000, average $8,625", e["total"] == [8250, 9000, 8625]))
    out.append(("one more round $2,750 to $3,000", e["extraRound"] == [2750, 3000]))
    out.append(("all-in $8,500 to $9,500", e["allIn"] == [8500, 9500]))
    out.append(("delay share is 7500/8625 = 100/115", e["delayShare"] == Fraction(7500, 8625)))
    zero = dict(base, rounds=0)
    ez = expected(zero)
    out.append(("no rounds: total 0, deciding meeting still costs money",
                ez["total"] == [0, 0, 0] and ez["allIn"] == [250, 500]))
    tl = expected_timeline(base)
    out.append(("timeline: 7 points for 3 meetings, ends on day 15 at $8,250 / $9,000 / $8,625",
                len(tl["low"]) == 7 and tl["low"][-1] == (15, 8250) and tl["high"][-1] == (15, 9000) and tl["avg"][-1] == (15, 8625)))
    out.append(("timeline: just before and after the second meeting (day 5): $2,750 then $3,000 (low)",
                tl["low"][2] == (5, 2750) and tl["low"][3] == (5, 3000)))
    # 7.6-hour day, 23 minutes refocus: exact value worked out by hand.
    odd = dict(base, hoursPerDay=7.6, refocus=23, rounds=1, gap=1, delay=0, rateLow=380, rateHigh=380, prep=0)
    eo = expected(odd)
    # 5 people x (380 / 7.6 = 50 per hour) x (1 h + 23/60 h) = 250 x 83/60 = 1037.5/3 = 345.8333...
    out.append(("7.6 h day with 23 min refocus: 5 x $50 x 83/60 h", eo["meeting"][0] == Fraction(250) * Fraction(83, 60)))
    return out


def main(path):
    with open(path) as fh:
        cases = json.load(fh)
    compared = mismatches = 0
    for idx, case in enumerate(cases):
        exp = expected(case["input"])
        for name, js, ex in flat(case, exp) + timeline_pairs(case, case["input"]):
            compared += 1
            if not close(js, ex):
                mismatches += 1
                if mismatches <= 10:
                    print("MISMATCH case", idx, name, "js", js, "exact", float(ex), "input", case["input"])
    for name, ok in anchors():
        compared += 1
        if not ok:
            mismatches += 1
            print("ANCHOR FAILED:", name)
    print("%d cases, %d quantities compared, %d mismatches" % (len(cases), compared, mismatches))
    return 1 if mismatches else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "verification/vectors.json"))
