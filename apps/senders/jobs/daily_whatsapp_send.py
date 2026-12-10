#!/usr/bin/env python3
"""
Daily WhatsApp send — pulls today's real, acknowledged WhatsApp nudges from
TARA (via its existing, tested /agent/whatsapp-export endpoint, the same
data an operator would otherwise download as a calling sheet) and hands the
name/phone/message rows straight to the whatsapp-bulk-sender MCP server's
smart_send_from_messages tool, which derives/matches an approved Meta
template and sends automatically.

Deliberately lives OUTSIDE TARA's own codebase/console (per explicit user
request 2026-09-25: WhatsApp sending happens only through that platform,
never through TARA's own console) — this is a standalone script, run daily
by cron, with no dependency on TARA's server process being the one to call
the send API.

Real incidents 2026-09-24/25 this script's design avoids repeating:
  - A request that times out or errors is NOT retried automatically here —
    it's logged and left for a human to check get_send_history() before
    anything is re-tried. No blind retry loop.
  - The MCP server's own smart_send_from_messages / send_template_message
    now have a real 15-minute duplicate-send guard (checked live
    2026-09-28) as a second line of defense.
  - TARA's own /agent/whatsapp-export endpoint CLAIMS each nudge
    (status -> 'included_in_export') as it's read, so a second run today
    naturally gets zero rows back — no separate dedup logic needed here.
"""
import argparse
import asyncio
import io
import json
import logging
import os
import sys
import time
from datetime import datetime, timezone

import requests
from openpyxl import load_workbook

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    handlers=[
        logging.FileHandler(os.path.join(os.path.dirname(__file__), "daily_send.log")),
        logging.StreamHandler(sys.stdout),
    ],
)
log = logging.getLogger("daily_whatsapp_send")

TARA_BASE_URL = os.environ.get("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
TARA_EMAIL = os.environ["TARA_OPERATOR_EMAIL"]
TARA_PASSWORD = os.environ["TARA_OPERATOR_PASSWORD"]
BUSINESS_ID = os.environ["TARA_BUSINESS_ID"]
MCP_URL = os.environ.get("WABS_MCP_URL", "https://indev.eko.in/whatsapp/mcp")


def today_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


# Structured columns added by db/migrations/0047_nudge_export_meta.sql +
# agent/whatsappExport.js's META_COLUMNS — real numbers TARA already computed
# before turning them into prose, carried alongside Name/Phone Number/Message.
# Column header -> the key this script uses internally.
STRUCTURED_COLUMNS = {
    "Shape": "shape",
    "Product": "product",
    "Gap": "gap",
    "Progress Value": "progress_value",
    "Target Value": "target_value",
    "Period": "period",
    "Days Left": "days_left",
    "Days Inactive": "days_inactive",
    "Checkpoint Days": "checkpoint_days",
    "Login Days Done": "login_days_done",
    "Login Days Target": "login_days_target",
    "Txn Done": "txn_done",
    "Txn Target": "txn_target",
    "Commission Eligible": "commission_eligible",
    "Slab": "slab",
    "Slab Incentive": "slab_incentive",
    "Slab Avg Balance Pct": "slab_abm_pct",
    "Slab Needs": "slab_needs",
    "CSP Name": "csp_name",
    "CSP Code": "csp_code",
    "Audience": "audience",
    "Camp Day": "camp_day",
    "Camp Place": "camp_place",
    "Camp Bank": "camp_bank",
    "Camp Push": "camp_push",
    "Camp RM": "camp_rm",
}


def _rows_from_xlsx_response(resp):
    if resp.headers.get("Content-Type", "").startswith("application/json"):
        # No rows -> TARA returns a small JSON message, not a workbook.
        log.info("TARA response: %s", resp.json())
        return []
    wb = load_workbook(io.BytesIO(resp.content))
    sheet = wb.active
    rows = []
    header = [c.value for c in next(sheet.iter_rows(min_row=1, max_row=1))]
    idx = {name: i for i, name in enumerate(header)}
    for row in sheet.iter_rows(min_row=2, values_only=True):
        if row[idx["Name"]] is None:
            continue
        phone = str(row[idx["Phone Number"]]).strip().lstrip("+")
        out = {"name": row[idx["Name"]], "phone": phone, "message": row[idx["Message"]]}
        # Tolerate an export from before migration 0047 shipped (no structured
        # columns at all) — those rows just get shape=None and fall through
        # to 'other', same as any other row this classifier can't place.
        for header_name, key in STRUCTURED_COLUMNS.items():
            out[key] = row[idx[header_name]] if header_name in idx else None
        rows.append(out)
    return rows


def _login(session):
    login = session.post(
        f"{TARA_BASE_URL}/login",
        json={"email": TARA_EMAIL, "password": TARA_PASSWORD},
        timeout=20,
    )
    login.raise_for_status()


def fetch_todays_rows(date_str, claim=True):
    """Real incident 2026-09-28: an earlier version of this script called
    the CLAIMING export endpoint even in --dry-run mode (the claim happens
    on every read, dry-run or not — same as an operator's own manual
    download), which silently claimed a real day's nudges with nothing
    ever actually sent. Fixed by ALWAYS checking the read-only
    already-exported endpoint first (agent/whatsappExport.js#listAlreadyExportedRows
    — safe to call any number of times, never claims anything) so a
    previously-claimed-but-never-sent batch is recovered automatically
    instead of silently lost; only falls through to the real claiming
    endpoint if there's nothing already claimed, and only when `claim` is
    true (--dry-run passes claim=False, so it can NEVER mutate real state).
    Returns [{name, phone, message}, ...]."""
    session = requests.Session()
    _login(session)

    already = session.get(
        f"{TARA_BASE_URL}/agent/whatsapp-export/already-exported",
        params={"businessId": BUSINESS_ID, "date": date_str},
        timeout=60,
    )
    already.raise_for_status()
    rows = _rows_from_xlsx_response(already)
    if rows:
        log.info("recovered %d already-claimed-but-unsent row(s) for %s (no new claim needed)", len(rows), date_str)
        return rows
    if not claim:
        log.info("dry-run: nothing already claimed for %s, and dry-run never calls the claiming endpoint", date_str)
        return []

    resp = session.get(
        f"{TARA_BASE_URL}/agent/whatsapp-export",
        params={"businessId": BUSINESS_ID, "date": date_str},
        timeout=60,
    )
    resp.raise_for_status()
    return _rows_from_xlsx_response(resp)


def sanitize(s):
    """Same rule Meta enforces (and focusDigest/runner.js#sanitizeVar already
    applies on TARA's side for its own send path): a template variable can't
    contain a raw newline. This script's own message reconstruction below
    re-introduces newlines (for readability before this point), so it must
    strip them again right before anything is sent."""
    return " ".join(str(s).split())


# Real classification learned live 2026-09-28..10-01 debugging real production
# data: this used to regex-parse the flattened "message" column's free-text
# prose to figure out which of 4 shapes a row was and recover its real
# numbers. That broke every time TARA's own composer legitimately produced a
# different phrasing — and it turned out TWO DIFFERENT code paths on TARA's
# side could produce the SAME Nudge's content in two different LANGUAGES
# depending on whether this was the first read (claim path: fresh Hindi via
# buildEmailContentForNudge) or a later read (recovery path: the English text
# stored on the Nudge at plan time) — a regex built from one path's language
# could never match the other's. That's the real root cause of "everything
# lands in other" on this script's very first read of the day, every day.
#
# The real fix (db/migrations/0047_nudge_export_meta.sql +
# agent/whatsappExport.js): TARA now exports the REAL STRUCTURED NUMBERS a
# message was built from directly — a `shape` column plus whichever of
# product/gap/progress/target/period/days-left/days-inactive/login-txn
# fields that shape actually has — computed once, persisted on the Nudge row,
# and read back identically regardless of path or language. Nothing here
# parses prose anymore; the Message column stays only for a human to
# eyeball, never something this script reads for its own numbers.
SARA_MARKER = "ग्राहकों को आज इस स्कीम की जानकारी दें"  # still used only to recognize an
# old, pre-migration already-exported row that has no Shape column at all
# (graceful degradation — see the shape-less fallback branch below).


def _int(v, default=0):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


HINDI_MONTHS = ["जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"]


def pretty_period(period):
    """TARA stores the period as 2026-10; a partner should read the month: अक्टूबर 2026."""
    import re as _re
    m = _re.match(r"^(\d{4})-(\d{2})$", period or "")
    if m and 1 <= int(m.group(2)) <= 12:
        return f"{HINDI_MONTHS[int(m.group(2)) - 1]} {m.group(1)}"
    return period


def classify_and_shape(rows):
    groups = {"sara_digest": [], "target_gap_short": [], "eyes_inactive": [], "commission": [], "slab_push": [], "feed": [], "eyes_escalation": [], "camp_invite": [], "other": []}
    # Every ordinary (non-SARA/EYES/commission) shape buildEmailContent can
    # produce shares the same real fields (product/gap/target/period/days
    # left) and the same target-gap WhatsApp template — including
    # 'achieved' (goal already hit: gap is correctly 0, so the explicit
    # template would just say "0 more X needed," which is accurate, if a
    # little understated; there's no dedicated congratulatory WhatsApp
    # template yet, so this is the same honest-but-plain treatment the old
    # classifier gave an achieved row).
    TARGET_GAP_SHAPES = {"onetime_progress", "monthly_progress", "compliance_deadline", "slab_incentive", "achieved"}

    for r in rows:
        shape = (r.get("shape") or "").strip()
        name = sanitize(r["name"])

        if shape == "sara_digest":
            msg = r["message"]
            summary = sanitize(msg)
            full = sanitize(
                f"नमस्ते {name} जी, आपके लिए इस हफ्ते की खास अपडेट नीचे दी गई है, कृपया इसे ध्यान से पढ़ें: "
                f"{msg} धन्यवाद, एको भारत वेंचर्स।"
            )
            groups["sara_digest"].append({"name": name, "phone": r["phone"], "summary": summary, "message": full})

        elif shape in TARGET_GAP_SHAPES:
            gap = _int(r.get("gap"))
            target = _int(r.get("target_value"))
            days_left = _int(r.get("days_left"))
            product = str(r.get("product") or "your").strip()
            period = str(r.get("period") or "monthly").strip()
            period = pretty_period(period)
            rebuilt = (
                f"You have {gap} more {product} to complete for this {period} {target} target, "
                f"with {days_left} day(s) left. Complete them today to hit the target."
            )
            groups["target_gap_short"].append(
                {
                    "name": name,
                    "phone": r["phone"],
                    "gap": str(gap),
                    "period": period,
                    "target": str(target),
                    "product": product,
                    "days_left": str(days_left),
                    "message": sanitize(rebuilt),
                }
            )

        elif shape == "feed":
            # Operator-fed message (TARA "Feed agent" page): one free-text body, same wording for every CSP.
            text = sanitize(r.get("message") or "")
            if not text:
                groups["other"].append(r)
                continue
            groups["feed"].append({"name": name, "phone": r["phone"], "text": text, "message": text})

        elif shape == "slab_push":
            # Focus-products message (PMJDY/PMJJBY/PMSBY/APY slab). TARA only produces this shape when
            # SLAB_PUSH_MESSAGES=on, which is switched on only after Meta approves tara_slab_push_v1.
            slab = str(r.get("slab") or "").strip()
            needs = str(r.get("slab_needs") or "").strip()
            incentive = str(r.get("slab_incentive") or "").strip()
            abm = str(r.get("slab_abm_pct") or "").strip()
            days_left = _int(r.get("days_left"))
            if not (slab and needs and incentive and abm) or days_left < 1:
                # never send a template with a blank slot
                groups["other"].append(r)
                continue
            rebuilt = (
                f"नमस्ते {name} जी, इस महीने {slab} पाने के लिए बस {needs} बाकी हैं। इससे ₹{incentive} एक्स्ट्रा इंसेंटिव "
                f"और बैलेंस कमीशन {abm}% मिलेगा। {days_left} दिन बचे हैं, आज ही करें।"
            )
            groups["slab_push"].append(
                {
                    "name": name,
                    "phone": r["phone"],
                    "slab": sanitize(slab),
                    "needs": sanitize(needs),
                    "incentive": sanitize(incentive),
                    "abm_pct": abm,
                    "days_left": str(days_left),
                    "message": sanitize(rebuilt),
                }
            )

        elif shape == "eyes_inactivity":
            days = _int(r.get("days_inactive"))
            # Real incident 2026-09-28: Meta refuses a template whose first
            # {{1}} is the very first token in the body — needs literal text
            # before it (same "नमस्ते ..." greeting SARA's template uses).
            rebuilt = (
                f"नमस्ते {name} जी, आपका outlet {days} दिन से inactive है। बस एक छोटी शुरुआत — आज कोई भी transaction करें "
                f"और अपने ग्राहकों को याद दिलाएं कि आप उनकी सेवा में हैं। आज ही कोई transaction करें।"
            )
            groups["eyes_inactive"].append({"name": name, "phone": r["phone"], "days": str(days), "message": sanitize(rebuilt)})

        elif shape == "rural_commission":
            login_target = _int(r.get("login_days_target"))
            login_done = _int(r.get("login_days_done"))
            txn_target = _int(r.get("txn_target"))
            txn_done = _int(r.get("txn_done"))
            # Real incident 2026-10-01: this used to be parsed out of a
            # "अभी भी X login days और Y transactions बाकी है" sentence — but
            # TARA's own composer drops whichever metric is already met from
            # that sentence entirely, which silently broke this for anyone
            # ahead on one metric but not the other. Computed directly from
            # target minus done-so-far instead — language-independent,
            # phase-independent, and correct for every real combination.
            login_days_left = max(0, login_target - login_done)
            transactions_left = max(0, txn_target - txn_done)
            if login_days_left == 0 and transactions_left == 0:
                # Genuinely nothing left to ask for (already achieved both) —
                # same as the old classifier's behavior, this has no real
                # gap-reminder content to send and no congratulatory
                # template exists yet, so it's left unsent rather than
                # forced into a template that would say "0 and 0 left."
                groups["other"].append(r)
                continue
            rebuilt = (
                f"{name} जी, ₹2,000 ग्रामीण कमीशन पाने के लिए अभी भी {login_days_left} login days और "
                f"{transactions_left} transactions बाकी है (अभी तक {login_done}/{login_target} login days, "
                f"{txn_done}/{txn_target} transactions)। बचे हुए दिनों में यह पूरा कर लें ताकि यह "
                f"कमीशन हाथ से न निकले। आज ही पूरा करें।"
            )
            groups["commission"].append(
                {
                    "name": name,
                    "phone": r["phone"],
                    "login_days_left": str(login_days_left),
                    "transactions_left": str(transactions_left),
                    "login_days_done": str(login_done),
                    "login_days_total": str(login_target),
                    "transactions_done": str(txn_done),
                    "transactions_total": str(txn_target),
                    "message": sanitize(rebuilt),
                }
            )

        elif shape == "eyes_escalation":
            # E.Y.E.S: tell the District Coordinator / RM that a CSP has had no transaction for several days (queued by TARA, one row per person).
            csp_name = sanitize(r.get("csp_name") or "")
            csp_code = sanitize(r.get("csp_code") or "")
            days = _int(r.get("days_inactive"))
            if not csp_name or not csp_code or days <= 0:
                groups["other"].append(r)  # never send a template with a blank slot
            else:
                rebuilt = (
                    f"नमस्ते {name} जी, {csp_name} जी (CSP कोड {csp_code}) का outlet पिछले {days} दिनों से inactive है, "
                    f"अभी तक कोई transaction नहीं हुआ। कृपया उनसे संपर्क करके स्थिति समझें और ज़रूरी सहायता करें। धन्यवाद, एको भारत वेंचर्स।"
                )
                groups["eyes_escalation"].append({"name": name, "phone": r["phone"], "csp_name": csp_name, "csp_code": csp_code, "days": str(days), "message": sanitize(rebuilt)})

        elif shape == "camp_invite":
            # Catchment: the day before its camp near another bank's CSP point, the CSP gets the place and what to offer (planned by TARA).
            v = {k: sanitize(r.get(k) or "") for k in ("camp_day", "camp_place", "camp_bank", "camp_push", "camp_rm")}
            if not all(v.values()):
                groups["other"].append(r)  # never send a template with a blank slot
            else:
                rebuilt = (
                    f"नमस्ते {name} जी, {v['camp_day']} को {v['camp_place']} के पास कैंप लगाइए। वहाँ {v['camp_bank']} का CSP पॉइंट है, "
                    f"वहाँ के लोगों को अपने पास लाना है। कैंप में बताइए: {v['camp_push']}। साथ ले जाएँ: चार्ज किया हुआ डिवाइस, कैश, फॉर्म और बैनर। "
                    f"सुबह 10 से दोपहर 2 बजे तक रहें। शाम को {v['camp_rm']} जी को बताइए कितने खाते और बीमा हुए। धन्यवाद, एको भारत वेंचर्स।"
                )
                groups["camp_invite"].append({"name": name, "phone": r["phone"], "day": v["camp_day"], "place": v["camp_place"], "bank": v["camp_bank"], "push": v["camp_push"], "rm": v["camp_rm"], "message": sanitize(rebuilt)})

        else:
            # No recognized Shape — either a genuinely new shape this script
            # doesn't know how to send yet, or an old pre-migration
            # already-exported row with no structured columns at all. Either
            # way: never guess, never force a blank-fields send. Left in
            # 'other' for a human to look at.
            groups["other"].append(r)
    return groups


TOOL_CALL_TIMEOUT_SECONDS = 20 * 60  # real incident 2026-09-28: a batch call hung for
# over an hour with zero server-side progress recorded (not the "backend keeps
# working after the client times out" pattern seen before — this one was a genuine
# dead connection). smart_send_from_messages has no timeout of its own, so this
# script never again waits unbounded on one.


# Meta holds the SARA digest template as MARKETING: sending it as UTILITY was refused on every batch from 29 Sep to 23 Nov 2026 ("The category UTILITY doesn't match the one
# that's already associated with this template, MARKETING"). Each shape passes the category its template really has; the others stay UTILITY as before.
SMART_SEND_CATEGORY = {"sara_digest": "MARKETING"}


async def smart_send_batch(session, contacts, message_column, phone_column, source_name, category="UTILITY"):
    import asyncio

    return await asyncio.wait_for(
        session.call_tool(
            "smart_send_from_messages",
            {
                "contacts": contacts,
                "message_column": message_column,
                "phone_column": phone_column,
                "category": category,
                "language": "hi",
                "source_name": source_name,
            },
        ),
        timeout=TOOL_CALL_TIMEOUT_SECONDS,
    )


# Real incident 2026-09-28: target_gap_short and commission have several
# small-integer columns (gap/days_left/target, or the login/transaction
# counts) that can coincidentally hold the SAME literal value as each other
# within one real person's row (e.g. gap == days_left == "3"). smart_send's
# own value-scanning can't tell which occurrence belongs to which column
# when that happens, so it derives a DIFFERENT position ordering per row and
# never converges on one consistent skeleton across a real batch. Explicit,
# hand-written templates with an EXPLICIT mapping sidestep the problem
# entirely -- nothing is guessed from raw text, so a coincidental value
# collision can't confuse anything.
EXPLICIT_TEMPLATES = {
    "target_gap_short": {
        "name": "tara_target_gap_v2",
        "category": "MARKETING",  # Meta already holds this name as MARKETING (2026-10-22: UTILITY was refused every day)
        "body": (
            "नमस्ते {{1}} जी, आपके {{2}} स्कीम के {{4}} के टारगेट में अभी {{3}} और चाहिए (टारगेट {{5}}), "
            "आखिरी तारीख में {{6}} दिन बचे हैं। आज ही पूरा करें, धन्यवाद।"
        ),
        "var_order": ["name", "product", "gap", "period", "target", "days_left"],
    },
    "commission": {
        "name": "tara_commission_v1",
        "body": (
            "नमस्ते {{1}} जी, ₹2,000 ग्रामीण कमीशन पाने के लिए अभी भी {{2}} login days और {{3}} transactions बाकी है "
            "(अभी तक {{4}}/{{5}} login days, {{6}}/{{7}} transactions)। बचे हुए दिनों में यह पूरा कर लें ताकि यह "
            "कमीशन हाथ से न निकले। आज ही पूरा करें।"
        ),
        "var_order": ["name", "login_days_left", "transactions_left", "login_days_done", "login_days_total", "transactions_done", "transactions_total"],
    },
    "eyes_escalation": {
        "name": "tara_eyes_escalation_v1",
        "category": "UTILITY",
        "body": (
            "नमस्ते {{1}} जी, {{2}} जी (CSP कोड {{3}}) का outlet पिछले {{4}} दिनों से inactive है, अभी तक कोई transaction नहीं हुआ। "
            "कृपया उनसे संपर्क करके स्थिति समझें और ज़रूरी सहायता करें। धन्यवाद, एको भारत वेंचर्स।"
        ),
        "var_order": ["name", "csp_name", "csp_code", "days"],
    },
    "camp_invite": {
        "name": "tara_camp_invite_v1",
        "category": "UTILITY",
        "body": (
            "नमस्ते {{1}} जी, {{2}} को {{3}} के पास कैंप लगाइए। वहाँ {{4}} का CSP पॉइंट है, वहाँ के लोगों को अपने पास लाना है। "
            "कैंप में बताइए: {{5}}। साथ ले जाएँ: चार्ज किया हुआ डिवाइस, कैश, फॉर्म और बैनर। सुबह 10 से दोपहर 2 बजे तक रहें। "
            "शाम को {{6}} जी को बताइए कितने खाते और बीमा हुए। धन्यवाद, एको भारत वेंचर्स।"
        ),
        "var_order": ["name", "day", "place", "bank", "push", "rm"],
    },
    "feed": {
        "name": "tara_feed_v1",
        "body": "नमस्ते {{1}} जी, {{2}} धन्यवाद।",
        "var_order": ["name", "text"],
    },
    "slab_push": {
        "name": "tara_slab_push_v1",
        "body": (
            "नमस्ते {{1}} जी, इस महीने {{2}} पाने के लिए बस {{3}} बाकी हैं। इससे ₹{{4}} एक्स्ट्रा इंसेंटिव "
            "और बैलेंस कमीशन {{5}}% मिलेगा। {{6}} दिन बचे हैं, आज ही करें।"
        ),
        "var_order": ["name", "slab", "needs", "incentive", "abm_pct", "days_left"],
    },
}


async def ensure_explicit_template(session, spec):
    """Returns 'approved' | 'pending' | 'created' | 'rejected'. Never calls
    create_meta_template for a name that already exists (matches the same
    check-first convention TARA's own whatsappBulkSend.js used)."""
    listing = await asyncio.wait_for(session.call_tool("list_meta_templates", {}), timeout=60)
    existing_texts = [c.text for c in listing.content if hasattr(c, "text")]
    for t in existing_texts:
        try:
            obj = json.loads(t)
        except json.JSONDecodeError:
            continue
        if obj.get("name") == spec["name"]:
            status = obj.get("status")
            if status == "APPROVED":
                return "approved"
            if status == "REJECTED":
                return "rejected"
            return "pending"

    created = await asyncio.wait_for(
        session.call_tool(
            "create_meta_template",
            {"name": spec["name"], "body": spec["body"], "category": spec.get("category", "UTILITY"), "language": "hi"},
        ),
        timeout=60,
    )
    log.info("submitted new template %s: %s", spec["name"], [c.text for c in created.content if hasattr(c, "text")])
    return "created"


# ---- connection failures that happen BEFORE anything is sent are safe to retry -----------------------------------
# Real incident 2026-10-03/04: the server briefly could not resolve the WhatsApp platform's name ("Temporary failure
# in name resolution"), the run died, and 15 and 1,452 claimed messages were never sent. A name-resolution or
# connection-refused error means the request never left this machine, so nothing was sent and trying again is safe.
# A timeout or a half-finished response is NOT in this class: the message may have gone, so that is never retried here.
SEND_STATE = {"started": False}  # becomes True the moment the first batch is handed to the platform
CONNECT_RETRIES = 6  # whole-run attempts, only while nothing has been sent yet
CONNECT_RETRY_DELAY_SECONDS = 120
BATCH_CONNECT_RETRIES = 3  # per-batch attempts after a connection error
BATCH_CONNECT_RETRY_DELAY_SECONDS = 45


def is_connect_failure(exc, _depth=0):
    """True only for errors where the request provably never left this machine."""
    if exc is None or _depth > 8:
        return False
    import socket
    name = type(exc).__name__
    msg = str(exc).lower()
    if isinstance(exc, socket.gaierror) or "name resolution" in msg or "name or service not known" in msg or "nodename nor servname" in msg:
        return True
    if name in ("ConnectError", "ConnectionRefusedError") and "timeout" not in msg:
        return True
    subs = list(getattr(exc, "exceptions", []) or [])
    if exc.__cause__ is not None:
        subs.append(exc.__cause__)
    if exc.__context__ is not None and exc.__context__ is not exc.__cause__:
        subs.append(exc.__context__)
    return bool(subs) and all(is_connect_failure(e, _depth + 1) for e in subs)


async def with_connect_retry(label, make_call):
    """Run one batch; retry only when the failure was a pure connection failure (nothing was sent)."""
    for attempt in range(1, BATCH_CONNECT_RETRIES + 1):
        try:
            SEND_STATE["started"] = True
            return await make_call()
        except Exception as e:  # noqa: BLE001
            if is_connect_failure(e) and attempt < BATCH_CONNECT_RETRIES:
                log.warning("%s: connection failed before anything was sent (%s) — retry %d/%d in %ds", label, type(e).__name__, attempt, BATCH_CONNECT_RETRIES, BATCH_CONNECT_RETRY_DELAY_SECONDS)
                await asyncio.sleep(BATCH_CONNECT_RETRY_DELAY_SECONDS)
                continue
            raise


async def explicit_send_batch(session, contacts, spec, source_name):
    upload = await asyncio.wait_for(
        session.call_tool("upload_contacts", {"contacts": contacts, "source_name": source_name}), timeout=120
    )
    upload_data = json.loads([c.text for c in upload.content if hasattr(c, "text")][0])
    job_id = upload_data["job_id"]
    mapping = {str(i + 1): {"type": "column", "value": col} for i, col in enumerate(spec["var_order"])}
    return await asyncio.wait_for(
        session.call_tool(
            "send_template_message",
            {"job_id": job_id, "template_name": spec["name"], "phone_column": "phone", "mapping": mapping, "language": "hi"},
        ),
        timeout=TOOL_CALL_TIMEOUT_SECONDS,
    )


async def run_all_groups(groups, date_str, exclude_phones, progress=None):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client

    BATCH = 100
    results = {}
    # Real incident 2026-10-03/04: both days' runs logged their classification
    # and then simply ended — no MCP connection line, no error, no "run
    # complete" — 15 rows (Oct 3) and 1,452 rows (Oct 4) were claimed from TARA
    # and never sent. Nothing in the log said why, because nothing between
    # classification and the first MCP request logged anything, and
    # session.initialize() had no timeout of its own. These explicit log lines
    # and a bounded initialize() make a stall here visible and finite instead
    # of silent.
    log.info("connecting to MCP server %s ...", MCP_URL)
    async with streamablehttp_client(MCP_URL) as (read, write, _):
        async with ClientSession(read, write) as session:
            await asyncio.wait_for(session.initialize(), timeout=120)
            log.info("MCP session initialized — starting sends")
            for shape, contacts in groups.items():
                if shape == "other" or not contacts:
                    continue
                contacts = [c for c in contacts if c["phone"] not in exclude_phones]
                if not contacts:
                    log.info("%s: nothing left after excluding already-sent phones", shape)
                    continue

                if shape in EXPLICIT_TEMPLATES:
                    spec = EXPLICIT_TEMPLATES[shape]
                    try:
                        status = await ensure_explicit_template(session, spec)
                    except Exception as e:
                        log.exception("%s: template check/creation FAILED: %s", shape, e)
                        results[shape] = [{"error": str(e)}]
                        continue
                    if status != "approved":
                        log.info("%s: template %s is %s — not sending yet, re-run once Meta approves it", shape, spec["name"], status)
                        results[shape] = [{"template_status": status}]
                        continue
                    shape_results = []
                    for i in range(0, len(contacts), BATCH):
                        chunk = contacts[i : i + BATCH]
                        source_name = f"whatsapp-nudges-{date_str}-{shape}-batch{i // BATCH}.xlsx"
                        try:
                            r = await with_connect_retry(f"{shape} batch {i // BATCH}", lambda: explicit_send_batch(session, chunk, spec, source_name))
                            text = [c.text for c in r.content if hasattr(c, "text")]
                            log.info("%s batch %d (%d contacts): %s", shape, i // BATCH, len(chunk), text)
                            shape_results.append(text)
                            if progress: progress(text, None)
                        except Exception as e:
                            log.exception(
                                "%s batch %d FAILED — DO NOT retry blindly, check get_send_history() first: %s",
                                shape,
                                i // BATCH,
                                e,
                            )
                            shape_results.append({"error": str(e)})
                            if progress: progress(None, e)
                    results[shape] = shape_results
                    continue

                shape_results = []
                for i in range(0, len(contacts), BATCH):
                    chunk = contacts[i : i + BATCH]
                    source_name = f"whatsapp-nudges-{date_str}-{shape}-batch{i // BATCH}.xlsx"
                    try:
                        r = await with_connect_retry(f"{shape} batch {i // BATCH}", lambda: smart_send_batch(session, chunk, "message", "phone", source_name, SMART_SEND_CATEGORY.get(shape, "UTILITY")))
                        text = [c.text for c in r.content if hasattr(c, "text")]
                        log.info("%s batch %d (%d contacts): %s", shape, i // BATCH, len(chunk), text)
                        shape_results.append(text)
                        if progress: progress(text, None)
                    except Exception as e:
                        log.exception(
                            "%s batch %d FAILED — DO NOT retry blindly, check get_send_history() first: %s",
                            shape,
                            i // BATCH,
                            e,
                        )
                        shape_results.append({"error": str(e)})
                        if progress: progress(None, e)
                results[shape] = shape_results
    return results



class TaraRunReporter:
    """Reports this run's start / progress / result to TARA's Ops Watchdog
    (POST /agent/send-report -> external_send_run). Until this existed TARA
    only knew a nudge was CLAIMED for export, never whether it was actually
    SENT — a run that died after claiming (2026-10-03/04: 15 and 1,452 rows)
    looked identical to a clean one on TARA's dashboard. Reporting is
    best-effort: a failure to report is logged and NEVER affects sending."""

    def __init__(self, date_str, claimed, unclassified):
        self.date_str, self.claimed, self.unclassified = date_str, claimed, unclassified
        self.sent = self.failed = 0
        self.run_id = None
        self.http = None

    def _post(self, status, detail=None):
        try:
            if self.http is None:
                self.http = requests.Session()
                _login(self.http)
            body = {
                "businessId": BUSINESS_ID, "channel": "whatsapp", "run_date": self.date_str, "status": status,
                "claimed": self.claimed, "sent": self.sent, "failed": self.failed, "unclassified": self.unclassified,
            }
            if detail:
                body["detail"] = detail
            if self.run_id:
                body["run_id"] = self.run_id
            r = self.http.post(f"{TARA_BASE_URL}/agent/send-report", json=body, timeout=20)
            r.raise_for_status()
            self.run_id = r.json().get("run_id", self.run_id)
        except Exception as e:  # noqa: BLE001
            log.warning("could not report run status to TARA (%s) — sending is unaffected", e)

    def start(self):
        self._post("running")

    def batch(self, text, error):
        if error is not None:
            self.failed += 0  # an errored batch's outcome is UNKNOWN, not counted either way
            self._post("running", detail=f"batch error (outcome unknown, verify delivery): {type(error).__name__}")
            return
        try:
            obj = json.loads(text[0]) if text else {}
            self.sent += int(obj.get("sent", 0) or 0)
            self.failed += int(obj.get("failed", 0) or 0)
        except Exception:  # noqa: BLE001
            pass
        self._post("running")

    def finish(self, results):
        had_error = any(isinstance(b, dict) and "error" in b for batches in results.values() for b in batches)
        self._post("completed", detail="a batch errored — outcome unknown, check get_send_history" if had_error else None)

    def abort(self, why):
        self._post("aborted", detail=why)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--date", default=None, help="YYYY-MM-DD, defaults to today (UTC)")
    parser.add_argument("--dry-run", action="store_true", help="fetch and log rows, never call the MCP send tool")
    parser.add_argument(
        "--exclude-phones",
        default="",
        help="comma-separated phone numbers to skip (already confirmed sent this run by another means)",
    )
    parser.add_argument(
        "--shapes",
        default="",
        help="comma-separated shape names to actually send (e.g. target_gap_short,eyes_inactive,commission) "
        "-- any shape NOT listed is classified/logged but never sent. Safety net for resuming a partial day "
        "without risking a shape that's already fully done.",
    )
    args = parser.parse_args()

    date_str = args.date or today_iso()
    log.info("=== daily WhatsApp send run for %s (dry_run=%s) ===", date_str, args.dry_run)

    rows = fetch_todays_rows(date_str, claim=not args.dry_run)
    log.info("fetched %d real row(s) from TARA's export for %s", len(rows), date_str)
    if not rows:
        log.info("nothing to send today — exiting cleanly")
        return

    groups = classify_and_shape(rows)

    # Real, repeated incident 2026-09-29/30/10-01: the cron's FIRST read of the
    # day, right at 11:30 IST, sometimes gets a large chunk of today's rows'
    # message text in a state that matches none of the known shapes, while a
    # re-read a few minutes later — same rows, via the same safe already-
    # exported recovery path, no re-claim — classifies correctly. That points
    # to a real race on TARA's own side (nudge content not fully settled the
    # instant this cron fires), not bad data. Originally this only retried when
    # literally EVERYTHING landed in 'other' (2026-09-29/30's actual shape) —
    # tightened too narrowly: 2026-10-01 only 7 of 625 rows classified at
    # 11:30 (the other 618 were the race), so the old 100%-only check never
    # fired and that day's backlog sat unsent until manually re-run. Now
    # retries whenever a LARGE majority (>=20% of today's rows) is still
    # unclassified, not only when it's literally all of them — generous
    # enough to catch a partial race, but still leaves a day with only a
    # handful of genuinely-unknown message shapes alone (no retry storm over
    # real new content this classifier just doesn't recognize yet). This
    # retry is READ-ONLY (fetch_todays_rows(claim=False) never claims/mutates
    # anything — see its own docstring). This is a different thing from the
    # "never blindly retry a send" rule in this file's header above — no send
    # has happened yet at this point.
    RECLASSIFY_RETRY_ATTEMPTS = 4
    RECLASSIFY_RETRY_DELAY_SECONDS = 90
    RECLASSIFY_OTHER_FRACTION_THRESHOLD = 0.2
    attempt = 0
    while (
        not args.dry_run
        and rows
        and len(groups.get("other", [])) / len(rows) >= RECLASSIFY_OTHER_FRACTION_THRESHOLD
        and attempt < RECLASSIFY_RETRY_ATTEMPTS
    ):
        attempt += 1
        log.info(
            "%d/%d row(s) landed in 'other' — likely TARA-side content not yet settled; "
            "retry %d/%d in %ds (read-only re-fetch, no re-claim)",
            len(groups["other"]), len(rows), attempt, RECLASSIFY_RETRY_ATTEMPTS, RECLASSIFY_RETRY_DELAY_SECONDS,
        )
        time.sleep(RECLASSIFY_RETRY_DELAY_SECONDS)
        rows = fetch_todays_rows(date_str, claim=False)
        groups = classify_and_shape(rows)

    for shape, contacts in groups.items():
        log.info("shape '%s': %d row(s)", shape, len(contacts))

    if args.dry_run:
        for shape, contacts in groups.items():
            for r in contacts[:2]:
                log.info("dry-run sample [%s]: %s", shape, {**r, "message": r["message"][:60] + "..."})
        log.info("dry-run: NOT calling the MCP send tool")
        return

    exclude = {p.strip() for p in args.exclude_phones.split(",") if p.strip()}
    only_shapes = {s.strip() for s in args.shapes.split(",") if s.strip()}
    if only_shapes:
        skipped = set(groups) - only_shapes - {"other"}
        for s in skipped:
            log.info("shape '%s': SKIPPED this run (not in --shapes), %d row(s) untouched", s, len(groups[s]))
            groups[s] = []
    import asyncio

    pending = sum(len(v) for k, v in groups.items() if k != "other")
    reporter = TaraRunReporter(date_str, claimed=len(rows), unclassified=len(groups.get("other", [])))
    reporter.start()
    try:
        results = None
        for run_attempt in range(1, CONNECT_RETRIES + 1):
            try:
                results = asyncio.run(run_all_groups(groups, date_str, exclude, progress=reporter.batch))
                break
            except BaseException as e:  # noqa: BLE001
                # Only while NOTHING has been handed to the platform and the failure is a pure connection failure.
                if not SEND_STATE["started"] and is_connect_failure(e) and run_attempt < CONNECT_RETRIES:
                    log.warning(
                        "could not reach the WhatsApp platform (%s) — nothing has been sent yet, so retrying: attempt %d/%d in %ds",
                        type(e).__name__, run_attempt, CONNECT_RETRIES, CONNECT_RETRY_DELAY_SECONDS,
                    )
                    time.sleep(CONNECT_RETRY_DELAY_SECONDS)
                    continue
                raise
    except BaseException as e:  # noqa: BLE001 — includes KeyboardInterrupt/SystemExit on purpose
        # These rows are already CLAIMED in TARA (status included_in_export)
        # but not sent — say so loudly instead of dying quietly.
        log.exception(
            "RUN ABORTED before finishing: %d claimed row(s) for %s may be UNSENT (%s). "
            "Re-run `--date %s` to recover them via the already-exported path.",
            pending, date_str, type(e).__name__, date_str,
        )
        reporter.abort(f"{type(e).__name__}: {e}"[:300])
        raise
    reporter.finish(results)
    log.info("=== run complete === %s", json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
