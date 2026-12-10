"""Builds docs/generated/PMJDY_DECLINE_REPORT.html from a JSON export of the live numbers (see the query in the report's last page).
usage: python tools/reports/build_pmjdy_report.py <pmjdy.json> <out.html>"""
import json
import sys
from html import escape

data = json.load(open(sys.argv[1], encoding='utf-8'))
out_path = sys.argv[2]
MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']


def n0(v):
    s = f'{int(round(v)):,}'
    # Indian grouping
    x = int(round(v))
    neg = x < 0
    x = abs(x)
    t = str(x)
    if len(t) > 3:
        head, tail = t[:-3], t[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        t = ','.join(parts) + ',' + tail
    return ('-' if neg else '') + t


def pct(a, b):
    return None if not b else round((a - b) / b * 100)


def sgn(v):
    return '—' if v is None else (f'+{v}%' if v > 0 else f'{v}%')


def dlabel(d):
    return f'{int(d[8:10])} {MON[int(d[5:7]) - 1]}'


m = {r['m']: r for r in data['monthly']}
sep, octo, nov = m['2026-09'], m['2026-10'], m['2026-11']
aug, jul = m['2026-08'], m['2026-07']
nov_pace = nov['pmjdy'] / nov['days'] * 30
per_day = {k: r['pmjdy'] / r['days'] for k, r in m.items()}
target = 4910


def idx(field, k):
    return round(m[k][field] / m[k]['days'] / (m['2026-09'][field] / m['2026-09']['days']) * 100)


APY_O, APY_N = idx('apy', '2026-10'), idx('apy', '2026-11')
JJ_O, JJ_N = idx('pmjjby', '2026-10'), idx('pmjjby', '2026-11')
SB_O, SB_N = idx('pmsby', '2026-10'), idx('pmsby', '2026-11')

# ---------- charts (inline SVG) ----------
BLUE, RED, GREY, GREEN, AMBER = '#1a73e8', '#c0392b', '#8a96a3', '#17703f', '#b26a00'


def weekly_chart():
    W, H, L, B, T = 760, 300, 46, 36, 18
    ws = data['weekly']
    vals = [w['pmjdy'] / w['days'] for w in ws]
    mx = max(vals) * 1.12
    bw = (W - L - 10) / len(ws)
    s = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="PMJDY accounts opened per day, week by week">']
    for i in range(5):
        y = T + (H - T - B) * (1 - i / 4)
        v = mx * i / 4
        s.append(f'<line x1="{L}" x2="{W-6}" y1="{y:.1f}" y2="{y:.1f}" stroke="#e3e8ee"/><text x="{L-6}" y="{y+4:.1f}" font-size="11" text-anchor="end" fill="#566577">{int(v)}</text>')
    xs = {}
    for i, w in enumerate(ws):
        h = (H - T - B) * vals[i] / mx
        x = L + i * bw + 3
        xs[w['a']] = x + (bw - 6) / 2
        col = BLUE if w['a'] < '2026-09-28' else RED
        s.append(f'<rect x="{x:.1f}" y="{H-B-h:.1f}" width="{bw-6:.1f}" height="{h:.1f}" rx="2" fill="{col}"><title>{dlabel(w["a"])} to {dlabel(w["z"])}: {int(vals[i])} a day</title></rect>')
        if i % 2 == 0:
            s.append(f'<text x="{x+(bw-6)/2:.1f}" y="{H-B+14}" font-size="10" text-anchor="middle" fill="#566577">{dlabel(w["a"])}</text>')
    # markers
    marks = [('2026-09-23', 'TARA starts\nmessaging', GREY), ('2026-10-01', 'EASE 9.0\ngrading starts', AMBER)]
    for d, lab, c in marks:
        # find the week containing d
        for i, w in enumerate(ws):
            if w['a'] <= d <= w['z']:
                x = L + i * bw + bw * ((int(d[8:10]) - int(w['a'][8:10])) / 7 if d[:7] == w['a'][:7] else 0.2)
                s.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{T}" y2="{H-B}" stroke="{c}" stroke-dasharray="4 3"/>')
    s.append(f'<text x="{L+4}" y="{T+10}" font-size="10" fill="{GREY}">dashed: 23 Sep TARA starts messaging, 1 Oct SBI EASE 9.0 grading starts</text>')
    s.append('</svg>')
    return ''.join(s)


def index_chart():
    keys = [('2026-07', 'Jul'), ('2026-08', 'Aug'), ('2026-09', 'Sep'), ('2026-10', 'Oct'), ('2026-11', 'Nov')]
    series = {'PMJDY (accounts)': ('pmjdy', RED), 'APY': ('apy', BLUE), 'PMJJBY': ('pmjjby', GREEN), 'PMSBY': ('pmsby', AMBER)}
    W, H, L, B, T = 760, 280, 46, 34, 18
    s = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Each scheme per day, September = 100">']
    for v in (0, 50, 100, 150):
        y = T + (H - T - B) * (1 - v / 150)
        s.append(f'<line x1="{L}" x2="{W-6}" y1="{y:.1f}" y2="{y:.1f}" stroke="{"#9aa5b1" if v == 100 else "#e3e8ee"}" {"stroke-dasharray=\"3 3\"" if v == 100 else ""}/><text x="{L-6}" y="{y+4:.1f}" font-size="11" text-anchor="end" fill="#566577">{v}</text>')
    step = (W - L - 120) / (len(keys) - 1)
    for i, (k, lab) in enumerate(keys):
        s.append(f'<text x="{L+i*step:.1f}" y="{H-B+16}" font-size="11" text-anchor="middle" fill="#566577">{lab}</text>')
    for name, (field, col) in series.items():
        base = m['2026-09'][field] / m['2026-09']['days']
        pts = []
        for i, (k, lab) in enumerate(keys):
            v = m[k][field] / m[k]['days'] / base * 100
            x = L + i * step
            y = T + (H - T - B) * (1 - min(v, 150) / 150)
            pts.append((x, y, v))
        s.append(f'<polyline fill="none" stroke="{col}" stroke-width="{3 if field == "pmjdy" else 2}" points="{" ".join(f"{x:.1f},{y:.1f}" for x, y, _ in pts)}"/>')
        for x, y, v in pts:
            s.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.5" fill="{col}"><title>{name}: {int(v)}</title></circle>')
        s.append(f'<text x="{pts[-1][0]+8:.1f}" y="{pts[-1][1]+4:.1f}" font-size="11" fill="{col}" font-weight="700">{name} {int(pts[-1][2])}</text>')
    s.append('</svg>')
    return ''.join(s)


def csps_chart():
    ws = data['weekly']
    W, H, L, B, T = 760, 240, 46, 34, 16
    vals = [w['csps_opening'] for w in ws]
    mx = max(vals) * 1.12
    bw = (W - L - 10) / len(ws)
    s = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="How many CSPs opened at least one account, week by week">']
    for i in range(5):
        y = T + (H - T - B) * (1 - i / 4)
        s.append(f'<line x1="{L}" x2="{W-6}" y1="{y:.1f}" y2="{y:.1f}" stroke="#e3e8ee"/><text x="{L-6}" y="{y+4:.1f}" font-size="11" text-anchor="end" fill="#566577">{int(mx*i/4)}</text>')
    for i, w in enumerate(ws):
        h = (H - T - B) * vals[i] / mx
        x = L + i * bw + 3
        s.append(f'<rect x="{x:.1f}" y="{H-B-h:.1f}" width="{bw-6:.1f}" height="{h:.1f}" rx="2" fill="{GREEN if w["a"] < "2026-09-28" else AMBER}"><title>{dlabel(w["a"])}: {vals[i]} CSPs</title></rect>')
        if i % 2 == 0:
            s.append(f'<text x="{x+(bw-6)/2:.1f}" y="{H-B+14}" font-size="10" text-anchor="middle" fill="#566577">{dlabel(w["a"])}</text>')
    s.append('</svg>')
    return ''.join(s)


# ---------- derived numbers ----------
oct_drop = pct(octo['pmjdy'], sep['pmjdy'])
nov_drop = pct(nov_pace, sep['pmjdy'])
vs_target = round(nov_pace / target * 100)
c = data['cohort']
first_wk = [w for w in data['weekly'] if w['a'] < '2026-09-28']
late_wk = [w for w in data['weekly'] if w['a'] >= '2026-10-05']
avg_open_before = sum(w['csps_opening'] for w in first_wk[-4:]) / 4
avg_open_after = sum(w['csps_opening'] for w in late_wk[-6:]) / 6

# slabs
slab_names = {
    'ACC OPEN WITH EKYC AND INIT DEP BELOW 100': 'First deposit below ₹100',
    'ACC OPEN WITH EKYC AND INIT DEP BTWN 100 AND 499': '₹100 to ₹499',
    'ACC OPEN WITH EKYC AND INIT DEP BTWN 500 AND 999': '₹500 to ₹999',
    'ACC OPEN WITH EKYC AND INIT DEP 1000 OR ABOVE': '₹1,000 or more',
}
rate = {'ACC OPEN WITH EKYC AND INIT DEP BELOW 100': 20, 'ACC OPEN WITH EKYC AND INIT DEP BTWN 100 AND 499': 30, 'ACC OPEN WITH EKYC AND INIT DEP BTWN 500 AND 999': 40, 'ACC OPEN WITH EKYC AND INIT DEP 1000 OR ABOVE': 50}
sl = {}
for r in data['slabs']:
    sl.setdefault(r['product'], {})[r['month']] = r['t']
for r in data['oct_sheet']:
    sl.setdefault(r['product'], {})['Oct-26'] = round(r['c'] / rate[r['product']])
slab_rows = ''
for k, label in slab_names.items():
    a, b, c2 = sl[k].get('Aug-26', 0), sl[k].get('Sep-26', 0), sl[k].get('Oct-26', 0)
    slab_rows += f'<tr><td>{label}</td><td>{n0(a)}</td><td>{n0(b)}</td><td>{n0(c2)}</td><td class="{"bad" if pct(c2, b) is not None and pct(c2, b) < 0 else ""}">{sgn(pct(c2, b))}</td></tr>'
tot_a = sum(sl[k].get('Aug-26', 0) for k in slab_names)
tot_b = sum(sl[k].get('Sep-26', 0) for k in slab_names)
tot_c = sum(sl[k].get('Oct-26', 0) for k in slab_names)
slab_rows += f'<tr class="tot"><td>All account openings</td><td>{n0(tot_a)}</td><td>{n0(tot_b)}</td><td>{n0(tot_c)}</td><td class="bad">{sgn(pct(tot_c, tot_b))}</td></tr>'

# months table
mrows = ''
for k in ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']:
    r = m[k]
    lab = f'{MON[int(k[5:7])-1]}' + (' (1 to 23 Nov)' if k == '2026-11' else '')
    vs = pct(r['pmjdy'] / r['days'], per_day['2026-09'])
    mrows += f'<tr><td>{lab}</td><td>{n0(r["pmjdy"])}</td><td>{n0(r["pmjdy"]/r["days"])}</td><td>{r["csps_opening"]}</td><td class="{"bad" if vs and vs < -5 else ""}">{sgn(vs) if k != "2026-09" else "base"}</td></tr>'

crow = ''
for r in data['circle']:
    if r['sep'] < 10:
        continue
    o = pct(r['oct'], r['sep'])
    n = pct(r['nov'] / 23 * 30, r['sep'])
    crow += f'<tr><td>{escape(r["circle"])}</td><td>{r["csps"]}</td><td>{n0(r["sep"])}</td><td>{n0(r["oct"])}</td><td class="bad">{sgn(o)}</td><td>{n0(r["nov"])}</td><td class="bad">{sgn(n)}</td></tr>'

drow = ''
for r in data['decliners'][:12]:
    drow += f'<tr><td>{r["code"]}</td><td>{escape(r["name"])}</td><td>{escape(r["circle"])}</td><td>{escape(r["rm"])}</td><td>{r["sep"]}</td><td>{r["oct"]}</td><td>{r["nov"]}</td></tr>'

html = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Why PMJDY account opening has fallen</title>
<style>
@page {{ size: A4; margin: 16mm 14mm; }}
* {{ box-sizing: border-box; }}
body {{ font-family: 'Segoe UI', Arial, sans-serif; color: #1c2733; font-size: 11.5pt; line-height: 1.5; margin: 0; }}
h1 {{ font-size: 24pt; margin: 0 0 4px; }} h2 {{ font-size: 15pt; margin: 22px 0 6px; border-bottom: 2px solid #1a73e8; padding-bottom: 3px; }} h3 {{ font-size: 12pt; margin: 14px 0 4px; }}
.sub {{ color: #566577; margin: 0 0 14px; }}
.kpis {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 12px 0; }}
.kpi {{ border: 1px solid #d9dfe6; border-radius: 10px; padding: 10px 12px; }} .kpi b {{ display: block; font-size: 20pt; }} .kpi span {{ color: #566577; font-size: 9.5pt; }}
.kpi.bad b {{ color: #c0392b; }}
table {{ border-collapse: collapse; width: 100%; margin: 8px 0 12px; font-size: 10.5pt; }} th, td {{ border: 1px solid #d9dfe6; padding: 5px 8px; text-align: right; }} th:first-child, td:first-child {{ text-align: left; }} th {{ background: #f1f4f8; }}
table.left th, table.left td {{ text-align: left; }}
td.bad {{ color: #c0392b; font-weight: 700; }} tr.tot td {{ font-weight: 700; background: #f7f8fa; }}
.box {{ border-left: 4px solid #1a73e8; background: #eef4fb; padding: 8px 12px; border-radius: 6px; margin: 10px 0; }}
.warn {{ border-left-color: #b26a00; background: #fff4d6; }}
svg {{ width: 100%; height: auto; margin: 4px 0; }}
.cap {{ color: #566577; font-size: 9.5pt; margin: 0 0 8px; }}
.pb {{ page-break-before: always; }}
table, svg, .box, .kpis, tr {{ break-inside: avoid; }}
h2, h3 {{ break-after: avoid; }}
ul {{ margin: 6px 0 6px 18px; padding: 0; }} li {{ margin: 3px 0; }}
.tag {{ display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 9pt; font-weight: 700; }}
.for {{ background: #dff3e6; color: #17703f; }} .against {{ background: #fde6e3; color: #b3282d; }} .unk {{ background: #eceff3; color: #566577; }}
.foot {{ color: #566577; font-size: 9pt; margin-top: 18px; }}
</style></head><body>

<h1>Why PMJDY account opening has fallen</h1>
<p class="sub">SBI Kiosk network, all circles. Written {dlabel(data['generated'])} 2026 from the bank's daily data through {dlabel(data['data_through'])}. Plain words, with the evidence for and against each reason.</p>

<div class="kpis">
 <div class="kpi"><b>{n0(sep['pmjdy'])}</b><span>accounts opened in September (good month)</span></div>
 <div class="kpi bad"><b>{n0(octo['pmjdy'])}</b><span>in October, {sgn(oct_drop)} on September ({sgn(pct(per_day['2026-10'], per_day['2026-09']))} per day)</span></div>
 <div class="kpi bad"><b>{n0(nov_pace)}</b><span>November at its pace so far, {sgn(nov_drop)} on September</span></div>
 <div class="kpi bad"><b>{vs_target}%</b><span>of the monthly target of {n0(target)} that November is heading for</span></div>
</div>

<div class="box"><b>The short answer.</b> Far fewer accounts are being opened, in every circle and by almost every CSP that used to open them. The fall began in the last week of September and has kept sliding since. It is mostly account opening: per day, PMJDY fell to {idx('pmjdy','2026-10')} in October and {idx('pmjdy','2026-11')} in November (September = 100), while PMJJBY and PMSBY barely moved ({JJ_O} and {SB_O} in October) and APY fell much less ({APY_O} and {APY_N}). It is not accounts being turned down, and it is not a cut in commission. The data can show where and when it fell, but it cannot show why, and the likeliest reasons are things that changed around 1 October outside TARA's numbers. They have to be checked with the field and with SBI (page 4).</div>

<h2>1. The numbers</h2>
<table><tr><th>Month</th><th>Accounts opened</th><th>Per day</th><th>CSPs that opened at least one</th><th>Per day against September</th></tr>{mrows}</table>
<p class="cap">Source: the bank's daily transaction reports, as copied into TARA. November counts 1 to 23 Nov only. The monthly target for PMJDY is {n0(target)}.</p>
<h3>Week by week, accounts opened per day</h3>
{weekly_chart()}
<p class="cap">Blue bars are the weeks before the fall, red bars from the week of 28 Sep. The spike in the week of 7 Sep is the best week of the year and is part of why September looks strong.</p>

<h2>2. How wide the fall is</h2>
<h3>Every circle fell</h3>
<table><tr><th>Circle</th><th>CSPs</th><th>Sep</th><th>Oct</th><th>Oct vs Sep</th><th>Nov (1 to 23)</th><th>Nov pace vs Sep</th></tr>{crow}</table>
<p class="cap">Mumbai Metro, Jaipur and the one Delhi CSP are too small to read and are left out.</p>
<h3>The same CSPs did half as much</h3>
<p>{c['n']} CSPs opened 20 or more accounts in September. Together they opened {n0(c['aug'])} in August, {n0(c['sep'])} in September, <b>{n0(c['oct'])} in October</b> and {n0(c['nov'])} in the first 23 days of November (about {n0(c['nov']/23*30)} at that pace). So this is not a few CSPs dropping out: the CSPs that did the most became less active, and the whole network moved with them.</p>
<h3>Fewer CSPs are opening any account at all</h3>
{csps_chart()}
<p class="cap">CSPs that opened at least one PMJDY account in the week: about {int(avg_open_before)} in the four weeks before the fall, about {int(avg_open_after)} in the last six weeks. In a month: {data['concentration']['csps_opening_any_sep']} CSPs in September, {data['concentration']['csps_opening_any_oct']} in October, {data['concentration']['csps_opening_any_nov']} in November.</p>

<h2>3. It is mostly account opening</h2>
{index_chart()}
<p class="cap">Each line is the scheme's average per day, with September set to 100. PMJDY accounts dropped to about {int(per_day['2026-10']/per_day['2026-09']*100)} in October and {int(per_day['2026-11']/per_day['2026-09']*100)} in November. In October PMJJBY was {JJ_O} and PMSBY {SB_O} and APY {APY_O}; in November (23 days) PMJJBY {JJ_N}, PMSBY {SB_N} and APY {APY_N}. So the other schemes softened a little, APY the most, but nothing like account opening.</p>
<h3>By size of the first deposit</h3>
<table><tr><th>First deposit</th><th>Aug</th><th>Sep</th><th>Oct</th><th>Oct vs Sep</th></tr>{slab_rows}</table>
<p class="cap">Source: the bank's commission reports (accounts paid for, per deposit band). October is from the sheet uploaded for October, with accounts worked out from the amount paid at ₹20, ₹30, ₹40 and ₹50 an account. Every band fell, and the smallest accounts fell most.</p>

<h2>4. What is behind it: evidence for and against</h2>
<p>These are the possible reasons, each with what the data says. A reason is only "likely" where the data points to it and the timing fits.</p>
<table class="left">
<tr><th style="width:24%">Possible reason</th><th style="width:14%">Verdict</th><th>What the data says</th></tr>
<tr><td style="text-align:left"><b>A cut in commission per account</b></td><td><span class="tag against">Ruled out</span></td><td style="text-align:left">Commission per account is the same as before: ₹20, ₹30, ₹40 and ₹50 by first deposit, month after month.</td></tr>
<tr><td style="text-align:left"><b>Accounts being rejected or failing</b></td><td><span class="tag against">Ruled out</span></td><td style="text-align:left">The bank's daily customer report shows 3 rejected customers in total across July to November. Customers enrolled with a deposit fell from 6,017 in September to 3,125 in October and 1,751 in 23 days of November. So the missing accounts are not being refused: fewer customers are coming, or being taken on.</td></tr>
<tr><td style="text-align:left"><b>A few CSPs dropped out</b></td><td><span class="tag against">Ruled out</span></td><td style="text-align:left">The top 30 CSPs were only 29% of September's accounts. The fall is spread across the whole network and across every circle.</td></tr>
<tr><td style="text-align:left"><b>A data or reporting fault</b></td><td><span class="tag against">Unlikely</span></td><td style="text-align:left">Three sources agree: the daily transaction report, the bank's customer report and the commission sheets all show the same drop.</td></tr>
<tr><td style="text-align:left"><b>SBI's new grading (EASE 9.0) moved effort to other schemes</b></td><td><span class="tag for">Possible</span></td><td style="text-align:left">The grading took effect on 1 October, the same week the fall began. It gives PMJDY about 5 marks against 9 to 11 for APY, PMJJBY and PMSBY, and those three fell far less (APY somewhat, the other two hardly). This fits, but nothing in the data proves it.</td></tr>
<tr><td style="text-align:left"><b>A change in the rules or checks for opening accounts</b></td><td><span class="tag unk">Not known</span></td><td style="text-align:left">A fall this size, in every circle at once and mostly in small accounts, is typical of a new check or a stricter rule (for example on identity checks or minimum deposit). TARA has no record of one. This is the first thing to ask SBI and the RMs.</td></tr>
<tr><td style="text-align:left"><b>September was unusually high</b></td><td><span class="tag for">Part of it</span></td><td style="text-align:left">September had a spike in the week of 7 September. But October and November are also below July and August (about 171 and 150 a day against about 93 and 76), so the fall is real, not just a return to normal.</td></tr>
<tr><td style="text-align:left"><b>Festival season</b></td><td><span class="tag for">Possible, small</span></td><td style="text-align:left">Navratri, Dussehra and Diwali fell in October and early November and slow some days. The other three schemes slowed far less, which limits this as an explanation.</td></tr>
<tr><td style="text-align:left"><b>TARA's own messages</b></td><td><span class="tag unk">Weak link</span></td><td style="text-align:left">TARA's weekly digest to CSPs failed to send from 29 September (a template problem with WhatsApp), close to when the fall began. But PMJJBY and PMSBY, which the same digest pushes, barely fell, and APY fell much less than account opening. TARA's later shift to push APY first (26 October) came after the fall began, so it did not start it.</td></tr>
</table>

<div class="box warn"><b>What this means.</b> Nothing in TARA's own data explains a drop this wide and this sudden in account opening, which fell much more than the other schemes. The most probable explanation is a change on the bank or field side around 1 October. It should be confirmed before any target or message is changed, because pushing harder on a closed door does nothing.</div>

<h2>5. What to do</h2>
<ul>
<li><b>This week, ask the field.</b> Ask Shiwani, Vandana and Amuda, and two or three of the CSPs listed below, what changed for account opening in the last days of September: a new check, a stricter deposit or ID rule, longer approval, or the CSPs' own choice to do other schemes.</li>
<li><b>Ask SBI</b> whether a rule, circular or system change for account opening took effect around 1 October, and how EASE 9.0 weights it.</li>
<li><b>Call the biggest fallers first.</b> The table below lists the CSPs that lost the most. Their RM should ask them directly.</li>
<li><b>Do not raise the target or message volume yet.</b> If a rule changed, a higher ask only frustrates CSPs.</li>
<li><b>Fix the weekly digest.</b> It has not reached CSPs since 29 September. This is TARA's own problem and is being dealt with, although it is unlikely to be the main cause here.</li>
<li><b>Check again in two weeks.</b> If account opening stays near 75 a day, treat it as the new level and reset the target with SBI.</li>
</ul>
<h3>CSPs that lost the most (September against November's pace)</h3>
<table><tr><th>CSP</th><th>Name</th><th>Circle</th><th>RM</th><th>Sep</th><th>Oct</th><th>Nov 1 to 23</th></tr>{drow}</table>

<h2>6. How this was worked out, and its limits</h2>
<ul>
<li>Accounts opened are the daily PMJDY counts in the bank's daily transaction reports, copied into TARA every morning. November is partial, and the "pace" scales 23 days to 30.</li>
<li>Deposit bands and rates come from the bank's commission sheets; October's from the sheet uploaded on 17 November.</li>
<li>Rejections come from the "customers rejected" column of the bank's daily customer status report.</li>
<li>Timing is exact, but timing is not proof: two things happening in the same week can still be unrelated. The causes marked "possible" or "not known" need confirming with people.</li>
<li>No change was made to TARA, the targets or any CSP's messages because of this report.</li>
</ul>
<p class="foot">Prepared with the live TARA database. Generated by tools/reports/build_pmjdy_report.py from the numbers as of {dlabel(data['generated'])} 2026.</p>
</body></html>"""
open(out_path, 'w', encoding='utf-8', newline='\n').write(html)
print('wrote', out_path, len(html))
