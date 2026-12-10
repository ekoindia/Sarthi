"""December 2026 day-by-day plan for Rs 1 crore: every date, every product.

Writes docs/generated/DECEMBER_DAILY_PLAN.xlsx and docs/generated/DECEMBER_DAILY_PLAN.html (printed to PDF by Chrome).
All inputs are the figures TARA held on 1 Dec 2026 (see DECEMBER_1_CRORE_PLAN.pdf for where they come from).
"""
import datetime as dt
import html
import json
import os

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'docs', 'generated')
# November as it happened (bank daily reports); 'earned' is TARA's own running count of commission
NOV = {int(r['date'][8:]): r for r in json.load(open(os.path.join(os.path.dirname(__file__), '..', 'data', 'nov_actual.json'), encoding='utf-8'))}

# ---- the month's targets (stretch: Rs 1 crore) ---------------------------------------------------------------------------------
TOTAL_TXNS = 380_000        # base 350,400 (89.6 L at Rs 13.72) + 30,250 from win-back, reactivation and a base at the high side
TARGETS = {                 # monthly count per product; Oct actual alongside (bank's product report / daily report)
    'txns': 380_000, 'aeps_w': 224_000, 'mt': 79_000, 'ministmt': 111_500,
    'pmjdy': 3_300, 'apy': 1_250, 'pmjjby': 3_800, 'pmsby': 5_900,
}
STABLE_L = 46.74            # steady part: 40.68 now + 4.5 balance slab + 1.5 focus-product slab + 0.06 rural
TXN_L = 52.22               # transaction commission: 48.07 base + 2.5 win-back + 0.35 reactivation + 1.3 base at the high side
ENROL_L = 1.10              # PMJJBY / PMSBY / APY enrolment commission

# ---- the calendar and the shape of a month ---------------------------------------------------------------------------------------
DAYS = [dt.date(2026, 12, d) for d in range(1, 32)]
HOLIDAY = {dt.date(2026, 12, 25): 'Christmas'}
SECOND_FOURTH_SAT = {dt.date(2026, 12, 12), dt.date(2026, 12, 26)}


def kind(d):
    if d.weekday() == 6:
        return 'Off', 'Sunday'
    if d in HOLIDAY:
        return 'Off', HOLIDAY[d]
    if d in SECOND_FOURTH_SAT:
        return 'Quiet', ('2nd Saturday' if d.day < 20 else '4th Saturday')
    if d.weekday() == 5:
        return 'Working', 'Saturday'
    return 'Working', ''


def weight(d):
    k, _ = kind(d)
    if d.weekday() == 6:
        w = 0.31
    elif d in HOLIDAY:
        w = 0.35
    elif d in SECOND_FOURTH_SAT:
        w = 0.75
    elif d.weekday() == 5:
        w = 0.85
    else:
        w = 1.0
    # a month has a rhythm (Jul to Nov): the 8th to 14th is the busiest week, the last two weeks are quieter
    bucket = min(4, (d.day - 1) // 7)
    return w * [1.01, 1.13, 1.01, 0.91, 0.94][bucket]


W = [weight(d) for d in DAYS]
SW = sum(W)


def spread(total, weights):
    """whole numbers that add up to exactly `total`"""
    s = sum(weights)
    raw = [total * w / s for w in weights]
    base = [int(x) for x in raw]
    rest = total - sum(base)
    order = sorted(range(len(raw)), key=lambda i: raw[i] - base[i], reverse=True)
    for i in order[:rest]:
        base[i] += 1
    return base


PER_DAY = {k: spread(v, W) for k, v in TARGETS.items()}

# cumulative earnings if the month goes to plan: the steady part counts by calendar day, the rest follows the day's weight
cum, run = [], 0.0
for i, d in enumerate(DAYS):
    run += (TXN_L + ENROL_L) * W[i] / SW
    cum.append(STABLE_L * (i + 1) / 31 + run)
SCALE = 100.0 / cum[-1]
cum = [c * SCALE for c in cum]

# ---- the call plan: 150 RM calls a day on working days -------------------------------------------------------------------------------
WORKING = [d for d in DAYS if kind(d)[0] != 'Off']        # 26 days (the two quiet Saturdays count as working days)
IDX = {d: i + 1 for i, d in enumerate(WORKING)}


def calls(d):
    """how an RM team's 150 calls are used on a working day; the rest go to the biggest slipping and top-100 CSPs"""
    i = IDX.get(d)
    if i is None:
        return None
    balance = 23 if i <= 12 else (26 if i == 13 else (12 if i <= 20 else 0))   # first calls to 302 CSPs, then follow-ups
    winback = 22 if 3 <= i <= 12 else 0                                        # 220 CSPs
    slab = 15 if 6 <= i <= 15 else (38 if 22 <= i <= 25 else 0)               # 151 CSPs, reminders then the close
    revive = 3 if i <= 13 else 0                                               # 39 idle terminals
    loans = LOANS_PER_DAY
    top = 150 - balance - winback - slab - revive - loans
    return {'balance': balance, 'winback': winback, 'slab': slab, 'revive': revive, 'loans': loans, 'top': top}


# ---- four more focus lines, added on request. TARA has NO history for these (no counts, no commission in the data it holds), so there are no rupee targets here:
# the plan gives them a daily share of the RM calls and a theme per day, and the targets are set after the first two weeks give a real count. ----
LOANS_PER_DAY = 20
LOAN_FOCUS = [
    ('Loan lead generation', 'ask each CSP for names of customers who need a loan, and pass the lead to the branch'),
    ('Mudra loan', 'find small shop owners who can take a Mudra loan, and help the CSP bring them in'),
    ('DRA recovery', 'call the CSPs who help recover overdue loans in the DRA programme, and ask for this week\'s count'),
    ('Irregular account recovery', 'ask the CSP to bring in customers whose loan account has gone irregular, before it turns into a bad account'),
]


def loan_focus(d):
    i = IDX.get(d)
    return LOAN_FOCUS[(i - 1) % 4] if i is not None else None


# ---- what TARA itself does each day, beside the RMs ---------------------------------------------------------------------------------------
# Every day TARA sends the weekly-focus WhatsApp (about 375: each CSP's own focus scheme, as it really did in November). On top of that each day has a THEME with its own audience,
# taken from the groups TARA already knows: 302 balance CSPs, 220 slipping, 151 near the SBI bonus, 345 behind on PMJJBY, 39 idle, 64 inactive over 30 days, the top 100.
# The sizes are the audience, not a promise of delivery: email only reaches CSPs with an address, WhatsApp only those who have not opted out.
FOCUS_DIGEST = 375
WEEKDAY_THEME = {   # Mon..Sun: (WhatsApp theme, audience, size), (email theme, audience, size)
    0: (('Ask for new accounts (PMJDY): how many each CSP opened this week', 'the 151 CSPs near the SBI bonus', 151), ('Your numbers for the week', 'all CSPs with an email', 340)),
    1: (('Insurance (PMJJBY and PMSBY): the easy sale to existing customers', 'the 345 CSPs behind on PMJJBY', 345), ('How to sell PMJJBY and PMSBY in two minutes', 'the 345 CSPs behind on PMJJBY', 345)),
    2: (('Pension (APY): who to ask and what to say', 'the 151 CSPs near the SBI bonus', 151), ('', '', 0)),
    3: (('Balance: ask customers to keep more money in the account', 'the 302 CSPs who can earn more from balance', 302), ('Balance: what the next level pays you', 'the 302 balance CSPs with an email', 302)),
    4: (('Win back: your earning is below your usual, here is the gap', 'the 220 CSPs whose earning has dropped', 220), ('Your earning against your usual, day by day', 'the 220 slipping CSPs with an email', 220)),
    5: (('SBI bonus: you need N more sales, exact number for each CSP', 'the 151 CSPs near the SBI bonus', 151), ('', '', 0)),
    6: (('Thank you and the week in one line', 'the top 100 CSPs', 100), ('', '', 0)),
}
# AI calls: a different topic for each part of the month, by working-day number
AI_PLAN = [
    (range(1, 4), 'Restart: ask quiet CSPs to open for business today', 'the 64 CSPs with no transaction for over 30 days', 22),
    (range(4, 19), 'PMJJBY: ask each CSP to enrol customers', 'the 345 CSPs behind on PMJJBY', 23),
    (range(19, 22), 'Win back: a reminder before the RM calls', 'the slipping CSPs not yet reached', 25),
    (range(22, 26), 'SBI bonus: the exact number of sales still needed', 'the 151 CSPs near the bonus', 38),
]
# days that differ from the weekly pattern
OVERRIDE = {
    1: {'wa': ('Your December targets: what this month asks of you', 'all CSPs', 559), 'em': ('Your December plan, in numbers', 'all CSPs with an email', 340)},
    25: {'wa': ('Festival greeting, no ask: open on the 26th', 'the top 100 CSPs', 100), 'em': ('', '', 0)},
    28: {'wa': ('SBI bonus: final push, the exact number each CSP needs', 'the 151 CSPs near the bonus', 151), 'em': ('', '', 0)},
    29: {'wa': ('SBI bonus: two days left, the exact number each CSP needs', 'the 151 CSPs near the bonus', 151), 'em': ('', '', 0)},
    30: {'wa': ('SBI bonus: last day to move, the exact number each CSP needs', 'the 151 CSPs near the bonus', 151), 'em': ('', '', 0)},
    31: {'wa': ('Thank you for December: your month in one line', 'the top 100 CSPs', 100), 'em': ('Your December numbers', 'all CSPs with an email', 340)},
}
DC_RM_ALERTS = 10   # about 5 to 15 a day in November (CSPs quiet for 5 and 7 days); starts once Meta approves the message


def tara(d):
    wa, em = WEEKDAY_THEME[d.weekday()]
    o = OVERRIDE.get(d.day)
    if o:
        wa, em = o['wa'], o['em']
    i = IDX.get(d)
    ai = None
    if i is not None:
        for span, topic, aud, n in AI_PLAN:
            if i in span:
                ai = (topic, aud, n)
    return {'wa': wa, 'em': em, 'ai': ai, 'wa_total': FOCUS_DIGEST + wa[2], 'em_total': em[2], 'ai_total': ai[2] if ai else 0}


TARA_NOTES = {
    1: 'Rebuilds every plan after the morning data sync and gives each RM today\'s call list.',
    2: 'Alerts to DCs and RMs start (when Meta has approved the message).',
    7: 'Tells you how week 1 went against this plan.',
    14: 'Checks where the month is heading against this plan and tells you.',
    15: 'Lists the CSPs who said yes on balance but have not moved, for the second call.',
    21: 'Checks again: is Rs 1 crore still possible? Tells you.',
    22: 'Lists the 20 biggest CSPs whose earning is still dropping, for the RMs.',
    31: 'Counts the month as the last data arrives (1 to 2 January).',
}

# ---- how this plan differs from November's: the numbers are November's real counts (the bank's daily reports); the "what we ran" rows are what TARA actually did in November ----
def _nsum(k):
    return sum(r[k] for r in NOV.values())


NOV_TXNS, NOV_PMJDY, NOV_APY, NOV_PMJJBY, NOV_PMSBY = _nsum('txns'), _nsum('pmjdy'), _nsum('apy'), _nsum('pmjjby'), _nsum('pmsby')
NOV_EARNED_L = (NOV[30]['earned'] or 0) / 1e5
NUM_ROWS = [  # product, November actual, December target
    ('All transactions', NOV_TXNS, TARGETS['txns']), ('PMJDY (new accounts)', NOV_PMJDY, TARGETS['pmjdy']), ('APY (pension)', NOV_APY, TARGETS['apy']),
    ('PMJJBY (life insurance)', NOV_PMJJBY, TARGETS['pmjjby']), ('PMSBY (accident insurance)', NOV_PMSBY, TARGETS['pmsby']),
]
DIFF_ROWS = [  # what, November, December
    ('Goal', 'Rs 1 crore, split between CSPs and RMs by their earlier results. November ended at about Rs %.1f L.' % NOV_EARNED_L,
     'Rs 1 crore, built up from five measures (transactions and the four schemes) for every single date. It asks about 19% more commission than November delivered.'),
    ('Daily target', 'An even share of what was left of the month, the same for every working day.',
     'Follows the month: the busy week of 8 to 14 December is higher, the 2nd and 4th Saturdays are lower, the last two weeks are lighter. TARA\'s own RM targets use the same shape.'),
    ('Starting point', 'The month\'s goal and the CSPs\' past results.',
     'November\'s real daily numbers: activity slid from about 13,200 transactions a weekday in week 1 to about 10,600 in the last weeks, and account opening averaged about 77 a day. December plans against that slide and asks the team to stop it.'),
    ('RM calls', '150 a day, ranked by the rupees at stake, with SBI\'s 7-day inactivity rule first.',
     '150 a day split by purpose and by phase of the month: balance, win-back, SBI bonus, restart, the four new loan and recovery lines, and the biggest CSPs. The split changes as the month goes on.'),
    ('TARA\'s daily messages', 'About the same each day: a weekly-focus WhatsApp (about 375), target-gap and progress messages, and progress emails.',
     'A different theme every day, each for the group it fits (balance, win-back, SBI bonus, PMJJBY, pension, new accounts), with AI calls that change topic through the month. Wording is approved by you before the first send.'),
    ('New focus lines', 'None.', 'Loan lead generation, Mudra loan, DRA recovery and irregular account recovery: 20 calls a day in rotation. No rupee target until two weeks of real counts.'),
    ('Alerts to DCs and RMs', 'Written to a local outbox and never sent, so none arrived.', 'Queued for real WhatsApp to the DC and the RM (waiting for Meta to approve the message).'),
    ('Deciding', 'Fixed rules. Plans were built by hand.',
     'Product agents for each scheme weigh their options every day, choose one, and give reasons. You approve; an approved decision goes into the WhatsApp queue or onto the RMs\' call lists, and the agent learns from the result a week later.'),
    ('Checking the day', 'The leaders asked TARA what had happened.',
     'Every day at noon the leaders get yesterday\'s plan against what happened, the month so far, and what stands out. TARA checks the month on the 14th and 21st.'),
    ('Asking why', 'Not done.', 'Every RM gets a noon mail with what was not done and is asked for the reason. Answers come back into TARA through a reply page and show in the leaders\' report.'),
]

NOTES = {
    1: 'Month starts. Each RM gets today\'s call list, with the CSPs that matter most (most money) first. Calls about balance begin.',
    2: 'DCs and RMs start getting WhatsApp alerts about CSPs who have done nothing for 5 or 7 days.',
    3: 'Calls begin to CSPs whose earning has dropped, to bring them back to normal.',
    5: 'Week 1 ends. Check: were all the planned calls made?',
    6: 'Sunday: no calls. Read the week\'s numbers.',
    7: 'Reminders begin about SBI\'s bonus: tell each CSP how many more sales it needs.',
    8: 'The busiest week of the month starts. Keep the 100 biggest CSPs working at full speed.',
    11: 'Check: are transactions on target for this week?',
    12: '2nd Saturday: a quiet day. A low number today is normal.',
    13: 'Sunday: no calls.',
    14: 'CHECK TODAY: is the month heading for Rs 93 L or more? If not, look at the 20 biggest CSPs whose earning has dropped.',
    15: 'The first round of balance calls is done. Now call again those who said yes.',
    19: 'Week 3 ends.',
    20: 'Sunday: no calls.',
    21: 'CHECK TODAY: the last chance to change the month. If it is heading for Rs 98 L or more, Rs 1 crore is still possible.',
    24: 'Last working day before Christmas. Remind CSPs to open shop on the 26th.',
    25: 'Christmas: no calls.',
    26: '4th Saturday: a quiet day.',
    27: 'Sunday: no calls.',
    28: 'Final push for SBI\'s bonus: call every CSP that is close, and tell it the exact number of sales it still needs.',
    29: 'The bank\'s data comes late. Today and tomorrow are the last days that can change the month.',
    30: 'The last day RMs can still help a CSP reach the bonus. Final push.',
    31: 'Month ends. Thank the biggest CSPs. No new asks. TARA counts the month when the last data comes (1 to 2 January).',
}

DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
OCT = {'txns': 317_103, 'aeps_w': 186_881, 'mt': 65_752, 'ministmt': 92_976, 'pmjdy': 2_868, 'apy': 1_048, 'pmjjby': 3_346, 'pmsby': 5_316}
SBI_TARGET = {'pmjdy': 4_910, 'apy': 3_830, 'pmjjby': 3_805, 'pmsby': 8_110}
PRODUCTS = [
    ('txns', 'All transactions', 'RMs call the 220 CSPs whose earning has dropped and ask them to get back to normal. Call the 39 CSPs who have stopped and get them working again. Call the biggest CSPs every day. WhatsApp reminders go to everyone.'),
    ('aeps_w', 'AEPS cash withdrawals (on-us)', 'This is our biggest transaction. It earned Rs 23.6 L in October. Same calls as above. Tell CSPs to keep enough cash ready in the busy week (8th to 14th).'),
    ('mt', 'Money transfer', 'Ask every CSP to offer money transfer to each customer who walks in.'),
    ('ministmt', 'Mini statements', 'It grows when more customers come. The same calls above will bring it.'),
    ('pmjdy', 'Account opening (PMJDY)', 'Ask for new accounts in every call. Account opening has fallen a lot (5,113 in September, 2,296 in November). The PMJDY report explains why.'),
    ('apy', 'APY', "Ask in every call. Tell each CSP the exact number it still needs to get the SBI bonus."),
    ('pmjjby', 'PMJJBY', 'AI calls to the 345 CSPs who are behind. Also ask in the RM calls.'),
    ('pmsby', 'PMSBY', 'The easiest one to sell to people who already bank with the CSP. Ask in every call.'),
]


def fmt(n):
    return f'{n:,}'


def build_rows():
    rows = []
    for i, d in enumerate(DAYS):
        k, label = kind(d)
        c = calls(d)
        rows.append({
            'd': d, 'date': f'{d.day} Dec', 'dow': DOW[d.weekday()], 'kind': k, 'label': label,
            **{key: PER_DAY[key][i] for key in TARGETS}, 'earned': cum[i], 'calls': c, 'note': NOTES.get(d.day, ''),
        })
    return rows


ROWS = build_rows()


def weeks():
    spans = [(1, 6), (7, 13), (14, 20), (21, 27), (28, 31)]
    out = []
    for a, b in spans:
        sel = [r for r in ROWS if a <= r['d'].day <= b]
        out.append({'span': f'{a} to {b} Dec', 'txns': sum(r['txns'] for r in sel), 'pmjdy': sum(r['pmjdy'] for r in sel), 'apy': sum(r['apy'] for r in sel),
                    'pmjjby': sum(r['pmjjby'] for r in sel), 'pmsby': sum(r['pmsby'] for r in sel), 'earned': sel[-1]['earned']})
    return out


def write_xlsx():
    wb = openpyxl.Workbook()
    hdr = PatternFill('solid', fgColor='DDE7F3')
    grey = PatternFill('solid', fgColor='F0F0F0')
    ws = wb.active
    ws.title = 'Day by day'
    cols = ['Date', 'Day', 'Type', 'All transactions', 'AEPS cash withdrawals', 'Money transfer', 'Mini statements', 'PMJDY (accounts)', 'APY', 'PMJJBY', 'PMSBY',
            'Earned by end of day (Rs lakh)', 'RM calls: balance slab', 'RM calls: win-back', 'RM calls: bonus slab', 'RM calls: restart idle', 'RM calls: top 100 and slipping', 'What the team does',
            'NOV same date: transactions', 'NOV: PMJDY', 'NOV: APY', 'NOV: PMJJBY', 'NOV: PMSBY',
            'DEC ACTUAL: transactions (fill in)', 'DEC ACTUAL: PMJDY', 'DEC ACTUAL: APY', 'DEC ACTUAL: PMJJBY', 'DEC ACTUAL: PMSBY', 'Transactions: actual minus target',
            'TARA: WhatsApp total', 'TARA: WhatsApp theme and audience', 'TARA: emails total', 'TARA: email theme and audience', 'TARA: AI calls total', 'TARA: AI call topic and audience', 'TARA: other', 'RM calls: loans and recovery (20 a day)']
    ws.append(cols)
    for c in ws[1]:
        c.font = Font(bold=True)
        c.fill = hdr
        c.alignment = Alignment(wrap_text=True, vertical='top')
    for r in ROWS:
        c = r['calls']
        ws.append([r['date'], r['dow'], r['kind'] + (f' ({r["label"]})' if r['label'] else ''), r['txns'], r['aeps_w'], r['mt'], r['ministmt'], r['pmjdy'], r['apy'], r['pmjjby'], r['pmsby'],
                   round(r['earned'], 1)] + ([c['balance'], c['winback'], c['slab'], c['revive'], c['top']] if c else [0, 0, 0, 0, 0]) + [r['note']]
                  + ([NOV[r['d'].day]['txns'], NOV[r['d'].day]['pmjdy'], NOV[r['d'].day]['apy'], NOV[r['d'].day]['pmjjby'], NOV[r['d'].day]['pmsby']] if r['d'].day in NOV else ['', '', '', '', ''])
                  + ['', '', '', '', '', f'=IF(X{ws.max_row + 1}="","",X{ws.max_row + 1}-D{ws.max_row + 1})']
                  + [tara(r['d'])['wa_total'], f"focus digest {FOCUS_DIGEST} + {tara(r['d'])['wa'][2]}: {tara(r['d'])['wa'][0]} ({tara(r['d'])['wa'][1]})",
                     tara(r['d'])['em_total'], (f"{tara(r['d'])['em'][0]} ({tara(r['d'])['em'][1]})" if tara(r['d'])['em'][2] else 'none'),
                     tara(r['d'])['ai_total'], (f"{tara(r['d'])['ai'][0]} ({tara(r['d'])['ai'][1]})" if tara(r['d'])['ai'] else 'none'), TARA_NOTES.get(r['d'].day, ''), (f"{loan_focus(r['d'])[0]}: {LOANS_PER_DAY} calls" if loan_focus(r['d']) else '')])
        if r['kind'] == 'Off':
            for cell in ws[ws.max_row]:
                cell.fill = grey
    ws.append(['Month total', '', ''] + [sum(r[k] for r in ROWS) for k in ('txns', 'aeps_w', 'mt', 'ministmt', 'pmjdy', 'apy', 'pmjjby', 'pmsby')] + [round(cum[-1], 1)])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
    for i, w in enumerate([9, 6, 18, 12, 13, 11, 11, 11, 8, 8, 8, 14, 11, 11, 11, 11, 14, 70, 13, 8, 8, 8, 8, 15, 10, 8, 8, 8, 14, 12, 70, 12, 60, 12, 60, 50, 40], 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[1].height = 48
    ws.freeze_panes = 'D2'

    ws2 = wb.create_sheet('Product targets')
    ws2.append(['Product', 'October actual', 'December target (for Rs 1 crore)', 'Change on October', "SBI's own monthly target", 'How we get there'])
    for c in ws2[1]:
        c.font = Font(bold=True)
        c.fill = hdr
        c.alignment = Alignment(wrap_text=True, vertical='top')
    for key, name, how in PRODUCTS:
        ws2.append([name, OCT[key], TARGETS[key], f'{(TARGETS[key] / OCT[key] - 1) * 100:+.0f}%', SBI_TARGET.get(key, ''), how])
    ws2.append(['Average balance commission (Rs lakh)', 32.2, 36.7, '+14%', '', 'RMs call 302 CSPs and ask them to get customers to keep more money in their accounts. First call, then a second call to those who agreed. The bank tells us this only after the month ends, so we cannot see it day by day.'])
    ws2.append(['Rural commission (Rs lakh)', 6.4, 6.4, '0%', '', 'Keep rural CSPs logging in and doing transactions every day. Help the 4 CSPs who lost this bonus to earn it back.'])
    ws2.append(['Focus-product (DFS) incentive (Rs lakh)', 2.1, 3.6, '+71%', '', "151 CSPs can reach the SBI bonus level with enough sales in 3 of PMJDY, PMJJBY, PMSBY, APY. Decided at the end of the month."])
    for i, w in enumerate([38, 14, 18, 14, 14, 95], 1):
        ws2.column_dimensions[get_column_letter(i)].width = w

    wn = wb.create_sheet('November actual')
    wn.append(['Date', 'Day', 'All transactions', 'Value moved (Rs crore)', 'Active CSPs', 'PMJDY', 'APY', 'PMJJBY', 'PMSBY', 'Commission earned so far (Rs lakh, TARA count)', 'Added that day (Rs lakh)'])
    for c in wn[1]:
        c.font = Font(bold=True)
        c.fill = hdr
        c.alignment = Alignment(wrap_text=True, vertical='top')
    prev = None
    for day in sorted(NOV):
        r = NOV[day]
        dd = dt.date(2026, 11, day)
        e = r['earned'] / 1e5 if r['earned'] else None
        wn.append([f'{day} Nov', DOW[dd.weekday()], r['txns'], r['gtv_cr'], r['active'], r['pmjdy'], r['apy'], r['pmjjby'], r['pmsby'],
                   round(e, 2) if e is not None else '', round(e - prev, 2) if (e is not None and prev is not None) else ''])
        prev = e if e is not None else prev
    wn.append(['November', '', sum(r['txns'] for r in NOV.values()), round(sum(r['gtv_cr'] for r in NOV.values()), 2), '', sum(r['pmjdy'] for r in NOV.values()), sum(r['apy'] for r in NOV.values()),
               sum(r['pmjjby'] for r in NOV.values()), sum(r['pmsby'] for r in NOV.values()), round(prev, 2) if prev else ''])
    for cell in wn[wn.max_row]:
        cell.font = Font(bold=True)
    for i, w in enumerate([9, 6, 13, 13, 9, 8, 8, 8, 8, 20, 14], 1):
        wn.column_dimensions[get_column_letter(i)].width = w
    wn.row_dimensions[1].height = 48
    wn.freeze_panes = 'C2'

    wv = wb.create_sheet('Vs November')
    wv.append(['Measure', 'November actual', 'December target', 'Change'])
    for n_, a_, b_ in NUM_ROWS:
        wv.append([n_, a_, b_, round(b_ / a_ - 1, 3)])
    wv.append(['Commission (Rs lakh)', round(NOV_EARNED_L, 1), 100.0, round(100.0 / NOV_EARNED_L - 1, 3)])
    wv.append([])
    wv.append(['What', "November's plan", "December's plan"])
    for w_, n_, d_ in DIFF_ROWS:
        wv.append([w_, n_, d_])
    for row in wv.iter_rows():
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical='top')
    for c in wv[1] + wv[8]:
        c.font = Font(bold=True)
        c.fill = hdr
    for r in range(2, 8):
        wv.cell(row=r, column=4).number_format = '0%'
    for i, w_ in enumerate([26, 55, 70, 12], 1):
        wv.column_dimensions[get_column_letter(i)].width = w_

    ws3 = wb.create_sheet('Week by week')
    ws3.append(['Week', 'All transactions', 'PMJDY', 'APY', 'PMJJBY', 'PMSBY', 'Earned by the end of the week (Rs lakh)'])
    for c in ws3[1]:
        c.font = Font(bold=True)
        c.fill = hdr
        c.alignment = Alignment(wrap_text=True, vertical='top')
    for w in weeks():
        ws3.append([w['span'], w['txns'], w['pmjdy'], w['apy'], w['pmjjby'], w['pmsby'], round(w['earned'], 1)])
    for i, w in enumerate([16, 16, 10, 10, 10, 10, 24], 1):
        ws3.column_dimensions[get_column_letter(i)].width = w
    path = os.path.join(OUT, 'DECEMBER_DAILY_PLAN.xlsx')
    wb.save(path)
    return path


def write_html():
    e = html.escape
    prod_rows = ''.join(
        f'<tr><td><b>{e(name)}</b></td><td class="n">{fmt(OCT[key])}</td><td class="n"><b>{fmt(TARGETS[key])}</b></td><td class="n">{(TARGETS[key] / OCT[key] - 1) * 100:+.0f}%</td>'
        f'<td class="n">{fmt(SBI_TARGET[key]) if key in SBI_TARGET else ""}</td><td>{e(how)}</td></tr>' for key, name, how in PRODUCTS)
    money_rows = (
        '<tr><td><b>Balance commission</b></td><td class="n">Rs 32.2 L</td><td class="n"><b>Rs 36.7 L</b></td><td class="n">+14%</td><td class="n"></td><td>RMs call 302 CSPs and ask them to get customers to keep more money in their accounts. First call, then a second call to those who agreed. The bank tells us this only after the month ends, so we cannot see it day by day.</td></tr>'
        '<tr><td><b>Rural commission</b></td><td class="n">Rs 6.4 L</td><td class="n"><b>Rs 6.4 L</b></td><td class="n">0%</td><td class="n"></td><td>Keep rural CSPs logging in and doing transactions every day. Help the 4 CSPs who lost this bonus to earn it back.</td></tr>'
        '<tr><td><b>Focus-product (DFS) bonus</b></td><td class="n">Rs 2.1 L</td><td class="n"><b>Rs 3.6 L</b></td><td class="n">+71%</td><td class="n"></td><td>151 CSPs can reach the SBI bonus level with enough sales in 3 of PMJDY, PMJJBY, PMSBY, APY. Decided at the end of the month.</td></tr>')

    def taracell(d):
        t = tara(d)
        out = [f'<b>WhatsApp {t["wa_total"]}:</b> focus digest {FOCUS_DIGEST} + <b>{t["wa"][2]}</b> {e(t["wa"][0])} <span class="mute">({e(t["wa"][1])})</span>']
        if t['em'][2]:
            out.append(f'<b>Email {t["em_total"]}:</b> {e(t["em"][0])} <span class="mute">({e(t["em"][1])})</span>')
        else:
            out.append('<span class="mute">Email: none today</span>')
        if t['ai']:
            out.append(f'<b>AI calls {t["ai"][2]}:</b> {e(t["ai"][0])} <span class="mute">({e(t["ai"][1])})</span>')
        else:
            out.append('<span class="mute">AI calls: none today</span>')
        extra = TARA_NOTES.get(d.day, '')
        if extra:
            out.append(f'<i class="mute">{e(extra)}</i>')
        return '<br>'.join(out)

    def day_row(r):
        c = r['calls']
        cls = {'Off': 'off', 'Quiet': 'quiet'}.get(r['kind'], '')
        parts = [(c['balance'], 'balance'), (c['winback'], 'win back'), (c['slab'], 'SBI bonus'), (c['revive'], 'restart'), (c['loans'], loan_focus(r['d'])[0].lower()), (c['top'], 'biggest CSPs')] if c else []
        callcell = (' · '.join(f'<b>{n}</b> {name}' for n, name in parts if n) if c else '<span class="mute">no calls</span>')
        lab = f' <span class="mute">({e(r["label"])})</span>' if r['label'] else ''
        return (f'<tr class="{cls}"><td><b>{r["date"]}</b> {r["dow"]}{lab}</td><td class="n">{fmt(r["txns"])}</td><td class="n">{fmt(r["aeps_w"])}</td><td class="n">{fmt(r["mt"])}</td>'
                f'<td class="n">{fmt(r["ministmt"])}</td><td class="n">{r["pmjdy"]}</td><td class="n">{r["apy"]}</td><td class="n">{r["pmjjby"]}</td><td class="n">{r["pmsby"]}</td>'
                f'<td class="n mute">{fmt(NOV[r["d"].day]["txns"]) if r["d"].day in NOV else ""}</td><td class="n"><b>{r["earned"]:.1f}</b></td><td class="calls">{callcell}</td><td class="calls tara">{taracell(r["d"])}</td><td>{e(r["note"])}</td></tr>')

    day_rows = ''.join(day_row(r) for r in ROWS)
    tot = {k: sum(r[k] for r in ROWS) for k in TARGETS}
    total_row = (f'<tr class="tot"><td>Month</td><td class="n">{fmt(tot["txns"])}</td><td class="n">{fmt(tot["aeps_w"])}</td><td class="n">{fmt(tot["mt"])}</td><td class="n">{fmt(tot["ministmt"])}</td>'
                 f'<td class="n">{fmt(tot["pmjdy"])}</td><td class="n">{fmt(tot["apy"])}</td><td class="n">{fmt(tot["pmjjby"])}</td><td class="n">{fmt(tot["pmsby"])}</td><td class="n">{fmt(sum(r["txns"] for r in NOV.values()))}</td><td class="n">100.0</td><td></td><td></td><td></td></tr>')
    week_rows = ''.join(f'<tr><td><b>{w["span"]}</b></td><td class="n">{fmt(w["txns"])}</td><td class="n">{w["pmjdy"]}</td><td class="n">{w["apy"]}</td><td class="n">{w["pmjjby"]}</td><td class="n">{w["pmsby"]}</td><td class="n"><b>Rs {w["earned"]:.1f} L</b></td></tr>' for w in weeks())

    nov_rows = ''.join(
        f'<tr class="{"off" if DOW[dt.date(2026, 11, d).weekday()] == "Sun" else ""}"><td><b>{d} Nov</b> {DOW[dt.date(2026, 11, d).weekday()]}</td><td class="n">{fmt(NOV[d]["txns"])}</td><td class="n">{NOV[d]["gtv_cr"]:.2f}</td><td class="n">{NOV[d]["active"]}</td>'
        f'<td class="n">{NOV[d]["pmjdy"]}</td><td class="n">{NOV[d]["apy"]}</td><td class="n">{NOV[d]["pmjjby"]}</td><td class="n">{NOV[d]["pmsby"]}</td><td class="n"><b>{(NOV[d]["earned"] or 0) / 1e5:.1f}</b></td></tr>' for d in sorted(NOV))
    nt = {k: sum(r[k] for r in NOV.values()) for k in ('txns', 'pmjdy', 'apy', 'pmjjby', 'pmsby')}
    nov_total = (f'<tr class="tot"><td>November</td><td class="n">{fmt(nt["txns"])}</td><td class="n">{sum(r["gtv_cr"] for r in NOV.values()):.1f}</td><td class="n"></td><td class="n">{fmt(nt["pmjdy"])}</td><td class="n">{fmt(nt["apy"])}</td>'
                 f'<td class="n">{fmt(nt["pmjjby"])}</td><td class="n">{fmt(nt["pmsby"])}</td><td class="n">{(NOV[30]["earned"] or 0) / 1e5:.1f}</td></tr>')

    num_rows = ''.join(f'<tr><td>{e(n)}</td><td class="n">{fmt(a)}</td><td class="n"><b>{fmt(b)}</b></td><td class="n">+{(b / a - 1) * 100:.0f}%</td><td></td></tr>' for n, a, b in NUM_ROWS)
    diff_rows = ''.join(f'<tr><td><b>{e(w)}</b></td><td>{e(n)}</td><td>{e(d)}</td></tr>' for w, n, d in DIFF_ROWS)
    chg_l = (100.0 / NOV_EARNED_L - 1) * 100
    loan_rows = ''.join(
        f'<tr><td><b>{e(n)}</b></td><td>{e(t)}.</td><td>{LOANS_PER_DAY} calls on its day, one day in four: about 6 or 7 days, about 130 calls in the month. Count recorded by the RM after each call.</td></tr>' for n, t in LOAN_FOCUS)

    return f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>December 2026: day-by-day plan for Rs 1 crore</title>
<style>
@page {{ size: A4 landscape; margin: 10mm 10mm; }}
* {{ box-sizing: border-box; }}
body {{ font-family: 'Segoe UI', Arial, sans-serif; color: #1c2733; font-size: 9.5pt; line-height: 1.38; margin: 0; }}
h1 {{ font-size: 21pt; margin: 0 0 2px; }} h2 {{ font-size: 13pt; margin: 12px 0 5px; color: #17497f; }}
.sub {{ color: #566577; margin: 0 0 8px; }}
table {{ border-collapse: collapse; width: 100%; margin: 5px 0 9px; table-layout: fixed; }}
th, td {{ border: 1px solid #d9dfe6; padding: 3px 5px; text-align: left; vertical-align: top; }} th {{ background: #e8eef6; font-size: 8.5pt; }}
tr {{ page-break-inside: avoid; }} td.n, th.n {{ text-align: right; }} td.n {{ white-space: nowrap; font-size: 8.8pt; }} td.calls {{ text-align: left; font-size: 8.2pt; }} td.tara {{ background: #f3f8ff; }}
tr.off td {{ background: #f1f1f1; color: #666; }} tr.quiet td {{ background: #fff8e8; }} tr.tot td {{ font-weight: 700; background: #e8eef6; font-size: 8.3pt; white-space: nowrap; }}
.box {{ border-left: 5px solid #1a73e8; background: #eef4fb; padding: 6px 10px; margin: 8px 0; }}
.box.amber {{ border-color: #b86e00; background: #fdf4e6; }}
.mute {{ color: #7a8794; }} .small {{ font-size: 8.5pt; color: #566577; }}
.pb {{ page-break-before: always; margin-top: 0; }}
</style></head><body>
<h1>December 2026: day by day, product by product</h1>
<p class="sub">The plan to reach Rs 1 crore. Every date from 1 to 31 December, with a target for each product and what the team does that day. Made 1 December 2026 from TARA's numbers.</p>

<div class="box"><b>How to read this.</b> Each day shows what we need that day for the month to end at <b>Rs 1 crore</b>. If we are on these numbers, we get there. The last column of the second table, <b>"Earned by end of day"</b>, is the running total of commission if the month goes to plan. These are <b>stretch</b> numbers: the likely outcome with the RMs working as planned is Rs 93 to 94 L (see the plan).</div>

<h2>1. The month's target for each product</h2>
<table>
<colgroup><col style="width:19%"><col style="width:9%"><col style="width:9%"><col style="width:6%"><col style="width:9%"><col style="width:48%"></colgroup>
<tr><th>Product</th><th class="n">October actual</th><th class="n">December target</th><th class="n">Change</th><th class="n">SBI's own monthly target</th><th>How we get there</th></tr>
{prod_rows}{money_rows}
</table>
<p class="small">How these were set: all transactions 380,000 = the 350,400 the base estimate already counts, plus about 30,000 from win-back calls, restarting idle terminals and a base at the high side of its range. The product lines are October's counts scaled by the same 1.20, from the bank's product report (its counts differ from the daily report's, so the lines do not add to the total). The scheme counts are about 10 to 20% above October, my choice: the aim is the highest level a CSP can reach in a month, and still far below SBI's own targets (for PMJDY, 4,910).</p>

<h2>1a. How this plan is different from November's</h2>
<table>
<colgroup><col style="width:26%"><col style="width:20%"><col style="width:20%"><col style="width:12%"><col style="width:22%"></colgroup>
<tr><th>What November delivered, what December asks</th><th class="n">November actual</th><th class="n">December target</th><th class="n">Change</th><th></th></tr>
{num_rows}
<tr class="tot"><td>Commission</td><td class="n">Rs {NOV_EARNED_L:.1f} L</td><td class="n">Rs 100.0 L</td><td class="n">+{chg_l:.0f}%</td><td></td></tr>
</table>
<p class="small">November's counts are the bank's daily reports for 1 to 30 November; commission is TARA's own count (the bank's confirmed figure is due by 10 December). December asks for more of everything than November delivered, so the plan is not "the same month again": it changes how the work is done.</p>
<table>
<colgroup><col style="width:15%"><col style="width:38%"><col style="width:47%"></colgroup>
<tr><th></th><th>November's plan</th><th>December's plan</th></tr>
{diff_rows}
</table>
<p class="small">The November column describes what TARA actually ran in November, and the December column is this plan. Not yet in place: the AI writer (its login has expired), an AI-call campaign, and approved wording for the themed messages.</p>

<h2>1b. Four more focus lines: loans and recovery</h2>
<table>
<colgroup><col style="width:20%"><col style="width:46%"><col style="width:34%"></colgroup>
<tr><th>Focus line</th><th>What the RM asks the CSP to do</th><th>Plan for December</th></tr>
{loan_rows}</table>
<p class="small"><b>No rupee target is set for these four yet.</b> TARA does not hold any count or commission for loan leads, Mudra, DRA recovery or irregular accounts (it has two loan-lead products only as product names), so a number would be invented. Instead each working day's 20 loan-and-recovery calls go to one line, in turn (about 6 or 7 days each, about 130 calls a line), and the RMs record the count from every call. After two weeks there is a real count, and the target is set from it. Please tell me what each of these earns the CSP or the bank, or where the monthly count is reported, and I will put it in the plan and in TARA.</p>

<h2>2. TARA and the RMs: who does what</h2>
<table>
<colgroup><col style="width:18%"><col style="width:41%"><col style="width:41%"></colgroup>
<tr><th></th><th>TARA (automatic, every day)</th><th>The 3 RMs (personal calls)</th></tr>
<tr><td><b>Reaches</b></td><td>All 559 CSPs, every day, including Sundays and Christmas</td><td>About 150 CSPs a day: the ones that matter most</td></tr>
<tr><td><b>What it does</b></td><td>Every day: the weekly-focus WhatsApp (about 375) plus a <b>different themed message each day</b> (account opening, insurance, pension, balance, win back, SBI bonus) to the group it fits, a themed email on some days, and AI calls on a different topic through the month. WhatsApp alerts to DCs and RMs when a CSP goes quiet.</td><td>Balance calls, win-back calls, SBI-bonus calls, restart calls, 20 calls a day on loans and recovery, and calls to the biggest CSPs (see the daily table)</td></tr>
<tr><td><b>Plans and checks</b></td><td>After the morning data sync: builds every RM's call list, tracks the month against this plan, tells you on the 14th and 21st if the month is off track</td><td>Follow the list TARA gives, mark each call, and note what the CSP promised</td></tr>
<tr><td><b>Best at</b></td><td>Reminders, exact numbers per CSP ("you need 3 more"), not forgetting anyone, catching a CSP that has gone quiet</td><td>Convincing a CSP to change how it works (more balance, more account opening, back to normal)</td></tr>
</table>
<p class="small">The weekly-focus WhatsApp (about 375 a day) is what TARA really sent in the last two weeks of November. The themed messages go to groups TARA already knows (302 balance CSPs, 220 slipping, 151 near the SBI bonus, 345 behind on PMJJBY, 64 inactive, the top 100); the sizes are the audience, not a promise of delivery, and email reaches only CSPs with an address on file. I would write the wording of each theme and you approve it before the first send. The AI calls need a December campaign to be created and switched on first (the Delhi campaign ran the same way in November). The DC and RM alerts start going out once Meta approves the new message. TARA cannot do the persuading: that is the RMs' job, and TARA's job is to make sure each RM calls the right CSP with the right number in hand.</p>

<h2 class="pb">3. Every day: what we need, and what TARA and the RMs do</h2>
<p class="small"><b>RM calls (150 a day), by kind:</b> <b>balance</b> = ask 302 CSPs to get customers to keep more money in their accounts · <b>win back</b> = call 220 CSPs whose earning has dropped · <b>SBI bonus</b> = help 151 CSPs reach the SBI bonus · <b>restart</b> = get 39 stopped CSPs working again · <b>loans and recovery</b> = 20 calls a day that rotate through loan lead generation, Mudra loan, DRA recovery and irregular account recovery · <b>biggest CSPs</b> = the biggest CSPs and those slipping most. Full explanation at the end.</p>
<table>
<colgroup><col style="width:6.4%"><col style="width:4.4%"><col style="width:4.4%"><col style="width:4.2%"><col style="width:4%"><col style="width:4.3%"><col style="width:3.5%"><col style="width:4.6%"><col style="width:4.4%"><col style="width:4.4%"><col style="width:3.8%"><col style="width:13%"><col style="width:26.5%"><col style="width:12.1%"></colgroup>
<tr><th>Date</th><th class="n">All txns</th><th class="n">AEPS cash</th><th class="n">Money transfer</th><th class="n">Mini stmt</th><th class="n">PMJDY</th><th class="n">APY</th><th class="n">PMJJBY</th><th class="n">PMSBY</th><th class="n">Nov same date</th><th class="n">Earned by end of day (Rs L)</th><th class="n">RMs: calls today (150 in all)</th><th>TARA today (messages, email, AI calls)</th><th>What the team does</th></tr>
{day_rows}{total_row}
</table>
<p class="small">The grey "Nov same date" column is the same calendar date last month, not the same weekday (1 Nov was a Sunday), so read it as a rough guide. Grey rows = off day (Sunday, Christmas): small numbers only, no RM calls. Yellow = quiet Saturday (2nd and 4th). The daily numbers follow the shape of a normal month: the 8th to 14th is the busiest week and the last two weeks are the quietest (true in every month from July to November). "Earned" counts the steady part (balance, rural, focus products) by calendar day and the rest by the day's activity.</p>

<h2 class="pb">4. Week by week</h2>
<table>
<tr><th>Week</th><th class="n">All transactions</th><th class="n">PMJDY</th><th class="n">APY</th><th class="n">PMJJBY</th><th class="n">PMSBY</th><th class="n">Earned by the end of the week</th></tr>
{week_rows}
</table>

<div class="box amber"><b>What the RM calls mean.</b> 150 calls a day (50 each for Vandana, Shiwani, Amuda). <b>Balance.</b> Ask the 302 CSPs who can earn more to get customers to keep more money in their accounts (23 calls a day for the first 13 working days), then call again those who said yes. <b>Win back.</b> Call the 220 CSPs whose earning has dropped (22 a day, working days 3 to 12). <b>SBI bonus.</b> Help the 151 CSPs who are close to SBI's bonus: reminders on working days 6 to 15, then a final push in the last four working days. <b>Restart.</b> Call 39 CSPs who have stopped working (3 a day). <b>Biggest CSPs.</b> The biggest CSPs and those whose earning has dropped most, with the most money first. PMJJBY is handled by AI calls (23 a day to 345 CSPs), not by the RMs.</div>

<h2 class="pb">5. November, day by day (what actually happened)</h2>
<p class="small">The bank's daily reports for 1 to 30 November. "Earned so far" is TARA's own running count of commission. November ended at <b>Rs 84.3 L</b> (TARA's count; the bank's real figure comes about a month later). December's targets are set against this: the same products, the same shape of month.</p>
<table>
<colgroup><col style="width:12%"><col style="width:12%"><col style="width:12%"><col style="width:11%"><col style="width:10%"><col style="width:10%"><col style="width:10%"><col style="width:10%"><col style="width:13%"></colgroup>
<tr><th>Date</th><th class="n">All transactions</th><th class="n">Value moved (Rs Cr)</th><th class="n">Active CSPs</th><th class="n">PMJDY</th><th class="n">APY</th><th class="n">PMJJBY</th><th class="n">PMSBY</th><th class="n">Earned so far (Rs L)</th></tr>
{nov_rows}{nov_total}
</table>
<div class="box"><b>What November tells us for December.</b> Transactions ran at about 13,500 a weekday in the first week, about 12,900 in the second, about 11,100 in the third and about 10,300 in the fourth: a slide through the month that earlier months also showed. Account opening averaged only 77 a day. December's targets ask for about 14,200 a weekday at the start, which is above anything but November's best days.</div>

<p class="small"><b>Counted and assumed.</b> The base (Rs 89.6 L) and the lever yields are TARA's estimates. Balance, rural and focus-product commission are last month's level carried forward. TARA has run 0.6 to 0.7% low in the last two months. Data for each day reaches TARA 1 to 3 days late, so "today's" numbers are checked against these targets two days later.</p>
</body></html>'''


def write_json():
    """the plan as data, so TARA can compare each day's result with it (apps/server/src/reports/plans/2026-12.json)"""
    out = {'month': '2026-12', 'goal_lakh': 100.0, 'days': []}
    for r in ROWS:
        c = r['calls']
        out['days'].append({
            'date': r['d'].isoformat(), 'kind': r['kind'], 'label': r['label'] or '', 'txns': r['txns'], 'pmjdy': r['pmjdy'], 'apy': r['apy'], 'pmjjby': r['pmjjby'], 'pmsby': r['pmsby'],
            'earned_cum_lakh': round(r['earned'], 2), 'calls': ({**c, 'loan_line': loan_focus(r['d'])[0]} if c else None), 'note': r['note']})
    path = os.path.join(os.path.dirname(__file__), '..', '..', 'apps', 'server', 'src', 'reports', 'plans', '2026-12.json')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    json.dump(out, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return path


if __name__ == '__main__':
    print(write_json())
    x = write_xlsx()
    h = os.path.join(OUT, 'DECEMBER_DAILY_PLAN.html')
    open(h, 'w', encoding='utf-8').write(write_html())
    print(x)
    print(h)
    print('txns', sum(PER_DAY['txns']), 'earned end', round(cum[-1], 1), 'sum weights', round(SW, 2))
    print('calls sample', calls(dt.date(2026, 12, 1)), calls(dt.date(2026, 12, 30)))
