#!/usr/bin/env python3
"""TARA daily mails to each RM and to the product owner (passbook printer and MATM). Runs on the rack, from cron:
   --kind morning  11:00 IST (after the 10:50 RM plan is built): what today asks of you
   --kind noon     12:00 IST: what happened on your plan yesterday, and a request for the reasons, with a 'Reply to TARA' button

It signs in to TARA as the operator, fetches the day's ready-made mails (GET /rm-mails: read-only, TARA builds them from its own data and the RM plan),
and sends each one, to that one person, through the EKO email platform over MCP (send_email), the same way the other senders do.

Safety (an email cannot be recalled)
  - rm_mail_state/<date>-<kind>.json records each recipient BEFORE sending. One that is 'attempting' at the start of a run (a crash mid-send) is treated as failed
    and never resent; 'sent' and 'failed' are never retried. So a second run on the same day sends nothing twice.
  - Only the platform's "Sent to <address>" answer counts as sent.
  - The RMs' addresses come from TARA (the hierarchy contacts). The product owner(s) are listed in rm_mail_owners.txt next to this script, one per line: "email, Name".
  - --preview prints who would get what and sends nothing. --to ADDRESS sends only to that address (a test) and does not use the day's state.
    --to RM_ADDRESS --copy-to OTHER sends a copy of that RM's mail to OTHER only (the RM gets nothing).
  - The key is read from EKO_MAIL_API_KEY and never logged.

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
STATE = os.path.join(HERE, "rm_mail_state")
OWNERS = os.path.join(HERE, "rm_mail_owners.txt")
log = logging.getLogger("daily_rm_mails")


def today_ist():
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%d")


def read_owners(path):
    out = []
    if not os.path.exists(path):
        return out
    for line in open(path, encoding="utf-8"):
        line = line.split("#")[0].strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split(",", 1)]
        out.append((parts[0], parts[1] if len(parts) > 1 and parts[1] else parts[0].split("@")[0].title()))
    return out


def state_path(day, kind, test):
    return os.path.join(STATE, f"{day}-{kind}{'-test' if test else ''}.json")


def load_state(day, kind, test):
    try:
        return json.load(open(state_path(day, kind, test), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def save_state(day, kind, test, state):
    os.makedirs(STATE, exist_ok=True)
    json.dump(state, open(state_path(day, kind, test), "w", encoding="utf-8"), indent=1)


async def send_all(url, key, todo, state, day, kind, test):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client
    async with streamablehttp_client(url, headers={"X-API-Key": key}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            for m in todo:
                addr = m["email"]
                state[addr] = {"status": "attempting", "at": datetime.now(timezone.utc).isoformat()}
                save_state(day, kind, test, state)  # recorded BEFORE the send: a crash after this line never leads to a second mail
                try:
                    res = await asyncio.wait_for(s.call_tool("send_email", {
                        "email": addr, "name": m["rm"], "subject": m["subject"], "message": m["text"], "html": m["html"], "sender_name": "Tara"}), timeout=90)
                    text = " ".join(getattr(c, "text", "") for c in res.content)
                    ok = (not res.isError) and text.startswith("Sent to")
                    state[addr] = {"status": "sent" if ok else "failed", "detail": text[:200]}
                except Exception as e:  # noqa: BLE001
                    state[addr] = {"status": "failed", "detail": f"{type(e).__name__}: {e}"[:200]}
                save_state(day, kind, test, state)
                log.info("%s -> %s", addr, state[addr]["status"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", choices=["morning", "noon"], required=True)
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--to", help="send only to this address (a test); ignores the day's state")
    ap.add_argument("--copy-to", help="with --to: send a COPY of the mail built for --to to this address instead (subject marked 'Copy of'); the RM gets nothing")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    biz = env("TARA_BUSINESS_ID", required=True)
    key = env("EKO_MAIL_API_KEY", required=not args.preview)
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")
    day = today_ist()

    tara = email_sender.Tara(base, env("TARA_OPERATOR_EMAIL", required=True), env("TARA_OPERATOR_PASSWORD", required=True))
    owners = ";".join(f"{a}|{n}" for a, n in read_owners(OWNERS))
    r = tara.http.get(f"{base}/rm-mails", params={"businessId": biz, "kind": args.kind, "owners": owners}, timeout=120)
    r.raise_for_status()
    data = r.json()
    for sk in data.get("skipped", []):
        log.warning("skipped %s: %s", sk.get("rm"), sk.get("why"))
    mails = data["mails"]
    test = bool(args.to)
    if test:
        mails = [m for m in mails if m["email"].lower() == args.to.lower()]
        if args.copy_to:
            mails = [dict(m, email=args.copy_to, subject=f"Copy of the mail to {m['rm']} <{m['email']}>: {m['subject']}") for m in mails]
        state = {}
    else:
        state = load_state(day, args.kind, False)
    todo = [m for m in mails if state.get(m["email"], {}).get("status") not in ("sent", "failed", "attempting")]
    log.info("%s mails for %s: %d built, %d to send", args.kind, data["day"], len(mails), len(todo))
    if args.preview:
        for m in todo:
            log.info("PREVIEW: %s <%s>: %s", m["rm"], m["email"], m["subject"])
        return
    if not todo:
        log.info("nothing to send")
        return
    asyncio.run(send_all(url, key, todo, state, day, args.kind, test))
    bad = [m["email"] for m in todo if state.get(m["email"], {}).get("status") != "sent"]
    if bad:
        log.error("not sent to: %s", bad)
        sys.exit(1)


if __name__ == "__main__":
    main()
