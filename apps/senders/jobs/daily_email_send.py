#!/usr/bin/env python3
"""TARA daily email send — the email twin of daily_whatsapp_send.py. Runs on the rack, from cron.

Every day it takes the emails TARA planned for CSPs, puts them in an Excel sheet (Name, Email, Subject, Message), sends each
one through the EKO email platform's MCP tool `send_email`, writes each result back into the sheet, and reports the run to TARA.
(Replaces an earlier draft that sent whole batches with send_bulk_emails and could not tell WHICH email failed.)

Flow
  1. sign in to TARA as the operator (TARA_OPERATOR_EMAIL / TARA_OPERATOR_PASSWORD — same as the WhatsApp sender)
  2. GET /agent/email-export  -> TARA CLAIMS today's planned email nudges (one per CSP, valid addresses only) and returns the sheet.
  3. send each row over ONE MCP session (greeting and sign-off are added by the platform; our text has neither)
  4. email_sheets/email-nudges-<date>.xlsx gets Status + Detail columns; the run is reported to TARA (/agent/send-report, "email")

Safety (an email cannot be recalled)
  - email_state/<date>.json records every email BEFORE it is attempted. A row that is 'attempting' at the start of a run
    (a crash mid-send) is treated as failed — it may have gone — and is never resent. 'sent' and 'failed' are never retried.
  - Only emails the platform provably never received (the session could not open) stay 'pending' and are tried on the next run today.
  - Only the platform's "Sent to <address> (message id: …)" answer counts as sent.
  - --preview builds today's sheet WITHOUT claiming anything and sends nothing. --limit N sends at most N (a small first batch).
  - --sheet FILE.xlsx sends the rows of THAT sheet (same columns as the export) and does not touch TARA's queue at all — for tests
    and one-off sends. It uses the same state file, so a second run of the same sheet never sends twice.
  - The key is read from EKO_MAIL_API_KEY and is never logged.

Environment: TARA_OPERATOR_EMAIL, TARA_OPERATOR_PASSWORD, TARA_BUSINESS_ID, EKO_MAIL_API_KEY; optional TARA_BASE_URL, EKO_MAIL_MCP_URL.
"""
import argparse
import asyncio
import io
import json
import logging
import os
import sys
from datetime import datetime, timedelta, timezone

from openpyxl import Workbook, load_workbook

import email_sender
from email_sender import SessionFailure, env, is_quota_rejection, send_all

HERE = os.path.dirname(os.path.abspath(__file__))
SHEETS = os.path.join(HERE, "email_sheets")
STATE = os.path.join(HERE, "email_state")
log = logging.getLogger("daily_email_send")


# Obvious mistypes of gmail.com: such an address can never be delivered, so it is not sent (and not counted as a send problem).
GMAIL_TYPOS = {"gmail.co": "gmail.com", "gamil.com": "gmail.com", "gmal.com": "gmail.com", "gmial.com": "gmail.com", "gmail.con": "gmail.com", "gnail.com": "gmail.com", "gmaill.com": "gmail.com", "gmail.cm": "gmail.com"}


def looks_mistyped(email):
    domain = email.rsplit("@", 1)[-1].lower()
    fix = GMAIL_TYPOS.get(domain)
    return f"the address looks mistyped (…@{domain} — did they mean …@{fix}?) so it was not sent" if fix else None


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def today_ist():
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%d")


def first_name(full):
    parts = str(full or "").strip().split()
    return parts[0] if parts else "Partner"


class TaraClient(email_sender.Tara):
    def export(self, business_id, date, preview):
        params = {"businessId": business_id, "date": date}
        if preview:
            params["preview"] = "1"
        r = self.http.get(f"{self.base}/agent/email-export", params=params, timeout=120)
        r.raise_for_status()
        if "spreadsheetml" not in r.headers.get("Content-Type", ""):
            info = r.json()
            log.info("TARA: %s", info.get("message") or info)
            return None, int(info.get("skipped") or 0)
        return r.content, int(r.headers.get("X-Skipped-Count") or 0)

    def already_exported(self, business_id, date):
        r = self.http.get(f"{self.base}/agent/email-export/already-exported", params={"businessId": business_id, "date": date}, timeout=120)
        r.raise_for_status()
        return r.content if "spreadsheetml" in r.headers.get("Content-Type", "") else None

    def run_report(self, business_id, date, status, claimed=None, sent=None, failed=None, detail=None, run_id=None):
        body = {"businessId": business_id, "channel": "email", "run_date": date, "status": status, "claimed": claimed, "sent": sent, "failed": failed}
        if detail:
            body["detail"] = detail
        if run_id:
            body["run_id"] = run_id
        try:
            r = self.http.post(f"{self.base}/agent/send-report", json=body, timeout=email_sender.TARA_TIMEOUT)
            r.raise_for_status()
            return r.json().get("run_id", run_id)
        except Exception as e:  # noqa: BLE001
            log.warning("could not report the run to TARA (%s) — sending is unaffected", e)
            return run_id


def read_sheet(content):
    """-> (headers, rows as dicts). Columns are found by header name, so extra columns are fine."""
    wb = load_workbook(io.BytesIO(content), data_only=True)
    ws = wb.active
    it = ws.iter_rows(values_only=True)
    headers = [str(h or "").strip() for h in next(it, [])]
    rows = []
    for values in it:
        row = {headers[i]: ("" if v is None else v) for i, v in enumerate(values) if i < len(headers)}
        if str(row.get("Email", "")).strip():
            rows.append(row)
    return headers, rows


def load_state(date):
    path = os.path.join(STATE, f"{date}.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_state(date, state):
    os.makedirs(STATE, exist_ok=True)
    path = os.path.join(STATE, f"{date}.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def write_results_sheet(date, headers, rows, state, preview):
    os.makedirs(SHEETS, exist_ok=True)
    wb = Workbook()
    ws = wb.active
    ws.title = "Email Nudges"
    ws.append(list(headers) + ([] if preview else ["Status", "Detail"]))
    for row in rows:
        st = state.get(str(row["Email"]).strip().lower(), {})
        ws.append([row.get(h, "") for h in headers] + ([] if preview else [st.get("status", "not attempted"), st.get("detail", "")]))
    for letter, width in zip("ABCD", (26, 34, 44, 90)):
        ws.column_dimensions[letter].width = width
    path = os.path.join(SHEETS, f"email-nudges-{date}{'-preview' if preview else ''}.xlsx")
    wb.save(path)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=None, help="YYYY-MM-DD (IST), defaults to today")
    ap.add_argument("--preview", action="store_true", help="build today's sheet without claiming anything; send nothing")
    ap.add_argument("--limit", type=int, default=0, help="send at most this many emails this run (a small first batch)")
    ap.add_argument("--sheet", default=None, help="send the rows of this .xlsx instead of TARA's export (TARA's queue is not touched)")
    args = ap.parse_args()

    from_sheet = bool(args.sheet)
    tara_email = env("TARA_OPERATOR_EMAIL", required=not from_sheet)
    tara_password = env("TARA_OPERATOR_PASSWORD", required=not from_sheet)
    business_id = env("TARA_BUSINESS_ID", required=not from_sheet)
    api_key = env("EKO_MAIL_API_KEY", required=not args.preview)
    base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")
    date = args.date or (f"sheet-{today_ist()}" if from_sheet else today_ist())

    tara = None if from_sheet else TaraClient(base, tara_email, tara_password)
    log.info("=== daily email send for %s (preview=%s%s) ===", date, args.preview, f", sheet={args.sheet}" if from_sheet else "")

    if from_sheet:
        with open(args.sheet, "rb") as f:
            headers, rows = read_sheet(f.read())
        skipped = 0
        content = None
    else:
        content, skipped = tara.export(business_id, date, args.preview)
        headers, rows = read_sheet(content) if content else ([], [])
    if not args.preview and not from_sheet:
        # a crash after the claim but before sending: the same rows come back through the already-exported path
        extra = tara.already_exported(business_id, date)
        if extra:
            h2, r2 = read_sheet(extra)
            have = {str(r["Email"]).strip().lower() for r in rows}
            rows += [r for r in r2 if str(r["Email"]).strip().lower() not in have]
            headers = headers or h2
    log.info("%d email(s) in today's list (%d planned email(s) left out by TARA: one per partner per day, valid address only)", len(rows), skipped)
    if not rows:
        # "nothing to send" is a healthy, recorded run — otherwise the watchdog could not tell it from "the job never ran"
        if tara and not args.preview:
            tara.run_report(business_id, date, "completed", claimed=0, sent=0, failed=0, detail="nothing to send")
        return

    if args.preview:
        path = write_results_sheet(date, headers, rows, {}, preview=True)
        log.info("PREVIEW sheet written: %s — nothing was claimed or sent", path)
        for r in rows[:5]:
            log.info("  e.g. %s <%s> | %s", r.get("Name"), r.get("Email"), r.get("Subject"))
        return

    state = load_state(date)
    for st in state.values():
        if st.get("status") == "attempting":  # a crash mid-send: it may have gone, so it is never resent
            st.update(status="failed", detail="the sender stopped while sending this one — it may or may not have been sent, so it was NOT resent")
    save_state(date, state)

    todo = []
    for r in rows:
        key = str(r["Email"]).strip().lower()
        prev = state.get(key, {})
        if prev.get("status") == "sent":
            continue
        if prev.get("status") == "failed" and not is_quota_rejection(prev.get("detail")):
            continue  # failed for any other reason: final. Only Gmail's per-minute refusal (nothing was sent) is asked again.
        typo = looks_mistyped(key)
        if typo:
            state[key] = {"status": "failed", "detail": typo, "at": now_iso()}
            continue
        todo.append({"id": key, "email": str(r["Email"]).strip(), "name": first_name(r.get("Name")), "subject": str(r.get("Subject", "")), "message": str(r.get("Message", ""))})
    handled_earlier = len(rows) - len(todo)
    if args.limit > 0:
        todo = todo[: args.limit]
    log.info("%d to send now (%d already handled earlier today)", len(todo), handled_earlier)
    if not todo:
        return
    run_id = tara.run_report(business_id, date, "running", claimed=len(rows)) if tara else None

    def report(mail, status, detail):
        state[mail["id"]] = {"status": status, "detail": detail or "", "at": now_iso()}
        save_state(date, state)
        log.info("%s -> %s%s", mail["email"], status, f" ({detail})" if status != "sent" and detail else "")

    # Every email is written down as 'attempting' BEFORE the session starts, so a crash can never lead to a second send.
    for m in todo:
        state[m["id"]] = {"status": "attempting", "detail": "", "at": now_iso()}
    save_state(date, state)
    try:
        asyncio.run(send_all(url, api_key, todo, report))
    except SessionFailure as e:
        cause = e.__cause__
        while getattr(cause, "exceptions", None):
            cause = cause.exceptions[0]
        why = "the email platform rejected the API key" if ("401" in str(cause) or "403" in str(cause)) else f"could not reach the email platform ({type(cause).__name__})"
        for m in todo:
            if state.get(m["id"], {}).get("status") == "attempting":
                state[m["id"]] = {"status": "pending", "detail": f"{why} — nothing sent; will be tried again on the next run", "at": now_iso()}
        save_state(date, state)
        log.error("%s", why)

    sent = sum(1 for v in state.values() if v.get("status") == "sent")
    failed = sum(1 for v in state.values() if v.get("status") == "failed")
    pending = sum(1 for v in state.values() if v.get("status") in ("pending", "attempting"))
    path = write_results_sheet(date, headers, rows, state, preview=False)
    if tara:
        tara.run_report(business_id, date, "completed" if pending == 0 else "aborted", claimed=len(rows), sent=sent, failed=failed,
                        detail=(f"{pending} not sent yet — will retry" if pending else None), run_id=run_id)
    log.info("done: %d sent, %d failed, %d still pending — sheet: %s", sent, failed, pending, path)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", handlers=[logging.StreamHandler(sys.stdout)])
    main()
