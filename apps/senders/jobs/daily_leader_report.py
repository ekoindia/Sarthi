#!/usr/bin/env python3
"""TARA daily leadership report: the day we planned against what happened. Runs on the rack, from cron, at 12:00 IST.

It signs in to TARA as the operator, fetches the ready-made report (GET /leader-report: read-only, TARA builds it from its own data and the month's plan),
and sends it to each leader through the EKO email platform over MCP (send_email), the same way the other senders do.

Safety (an email cannot be recalled)
  - leader_state/<date>.json records each recipient BEFORE sending. One that is 'attempting' at the start of a run (a crash mid-send) is treated as failed
    and never resent; 'sent' is never resent. So a second run on the same day sends nothing twice.
  - Only the platform's "Sent to <address>" answer counts as sent.
  - Recipients are listed in leader_report_to.txt next to this script, one per line: "email, Name". Add or remove a leader by editing that file.
  - --preview prints what would be sent and sends nothing. --to ADDRESS sends only to that address (for a test), and does not use the day's state.
  - The key is read from EKO_MAIL_API_KEY and never logged.
  - The Watchdog checks the report's figures first (7 Dec 2026). If TARA answers held: true, NO leader gets it: Sumit (REPORT_HOLD_TO, default
    sumit.kumar@eko.co.in) gets the report with the reasons on top, once a day. The 12:30 run checks again and sends to the leaders if it now passes.

Environment: TARA_OPERATOR_EMAIL, TARA_OPERATOR_PASSWORD, TARA_BUSINESS_ID, EKO_MAIL_API_KEY; optional TARA_BASE_URL, EKO_MAIL_MCP_URL.
"""
import argparse
import asyncio
import json
import logging
import os
import sys
from datetime import datetime, timedelta, timezone

import email_sender
from email_sender import env

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "leader_state")
RECIPIENTS = os.path.join(HERE, "leader_report_to.txt")
log = logging.getLogger("daily_leader_report")


def today_ist():
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%d")


def read_recipients(path):
    out = []
    for line in open(path, encoding="utf-8"):
        line = line.split("#")[0].strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split(",", 1)]
        out.append((parts[0], parts[1] if len(parts) > 1 and parts[1] else parts[0].split("@")[0].replace(".", " ").title()))
    return out


def load_state(day):
    try:
        return json.load(open(os.path.join(STATE, f"{day}.json"), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def save_state(day, state):
    os.makedirs(STATE, exist_ok=True)
    json.dump(state, open(os.path.join(STATE, f"{day}.json"), "w", encoding="utf-8"), indent=1)


async def send_all(url, key, subject, html, plain, todo, state, day):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client
    async with streamablehttp_client(url, headers={"X-API-Key": key}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            for addr, name in todo:
                state[addr] = {"status": "attempting", "at": datetime.now(timezone.utc).isoformat()}
                save_state(day, state)  # recorded BEFORE the send: a crash after this line never leads to a second mail
                try:
                    res = await asyncio.wait_for(s.call_tool("send_email", {
                        "email": addr, "name": name, "subject": subject, "message": plain,
                        "html": html.replace("Dear team,", f"Dear {name.split()[0]},", 1), "sender_name": "Tara"}), timeout=90)
                    text = " ".join(getattr(c, "text", "") for c in res.content)
                    ok = (not res.isError) and text.startswith("Sent to")
                    state[addr] = {"status": "sent" if ok else "failed", "detail": text[:200]}
                except Exception as e:  # noqa: BLE001
                    state[addr] = {"status": "failed", "detail": f"{type(e).__name__}: {e}"[:200]}
                save_state(day, state)
                log.info("%s -> %s", addr, state[addr]["status"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--to", help="send only to this address (a test); ignores the day's state")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    biz = env("TARA_BUSINESS_ID", required=True)
    key = env("EKO_MAIL_API_KEY", required=not args.preview)
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")
    day = today_ist()

    tara = email_sender.Tara(base, env("TARA_OPERATOR_EMAIL", required=True), env("TARA_OPERATOR_PASSWORD", required=True))
    r = tara.http.get(f"{base}/leader-report", params={"businessId": biz, **({"check": "dry"} if args.preview else {})}, timeout=120)
    r.raise_for_status()
    rep = r.json()
    log.info("report for %s: %s", rep["day"], rep["subject"])
    held = bool(rep.get("held"))
    reasons = (rep.get("check") or {}).get("reasons") or []
    if held:
        log.warning("HELD by the Watchdog check: %s", " | ".join(reasons))

    people = read_recipients(RECIPIENTS)
    if args.to:
        people = [(a, n) for a, n in people if a.lower() == args.to.lower()] or [(args.to, args.to.split("@")[0].title())]
        state = {}
    else:
        state = load_state(day)
    todo = [(a, n) for a, n in people if state.get(a, {}).get("status") not in ("sent", "failed", "attempting")]
    if args.preview:
        log.info("PREVIEW: %s; would send to %s", "HELD (would tell Sumit only)" if held else "passed the check", [a for a, _ in todo])
        return
    if held and todo:
        hold_to = env("REPORT_HOLD_TO", "sumit.kumar@eko.co.in")
        if not args.to and load_state(f"{day}-held").get(hold_to, {}).get("status") in ("sent", "attempting", "failed"):
            log.info("held, and Sumit has already been told today")
            return
        from html import escape
        top = ('<div style="font-family:Arial,sans-serif;background:#fef2f2;border-left:4px solid #b91c1c;padding:10px 14px;margin-bottom:14px">'
               '<b>This report was held: it was NOT sent to the leaders.</b><br>The Watchdog recalculated its figures from the Calling Sheet and the '
               'dashboard database and they did not match:<ul>' + "".join(f"<li>{escape(r)}</li>" for r in reasons) + '</ul>'
               'Fix the cause (or wait for the data); the 12:30 run checks again and sends it to the leaders if it passes.</div>')
        hstate = {}  # its own state file (<day>-held.json), so the leaders' day state is never touched
        asyncio.run(send_all(url, key, f"[Held, not sent to leaders] {rep['subject']}", top + rep["html"],
                             "HELD, not sent to the leaders: " + " ".join(reasons), [(hold_to, "Sumit Kumar")], hstate, f"{day}-held" if not args.to else f"{day}-test"))
        log.error("report held; leaders not sent: %s", reasons)
        sys.exit(2)
    if not todo:
        log.info("nothing to send: every leader has been dealt with today")
        return
    asyncio.run(send_all(url, key, rep["subject"], rep["html"], rep["text"], todo, state, day if not args.to else f"{day}-test"))
    bad = [a for a, _ in todo if state.get(a, {}).get("status") != "sent"]
    if bad:
        log.error("not sent to: %s", bad)
        sys.exit(1)


if __name__ == "__main__":
    main()
