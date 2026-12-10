#!/usr/bin/env python3
"""TARA email sender — runs on the rack, like the WhatsApp sender, and talks to the EKO email platform over MCP.

TARA never sends email itself. It queues emails (right now: Workspace invitations) and this script, run every few minutes
by cron, picks them up, sends each one with the platform's MCP tool `send_email` (https://indev.eko.in/gmail/mcp) and
reports every result back to TARA. The platform's API key lives ONLY in this script's environment (the same .env the
WhatsApp sender uses).

Flow
  1. sign in to TARA as the operator (same TARA_OPERATOR_EMAIL / TARA_OPERATOR_PASSWORD the WhatsApp sender uses)
  2. GET  /workspace/mail/pending   -> TARA CLAIMS the queued emails (so two runs can never send the same one)
  3. open ONE MCP session to the email platform and call send_email once per email (name, subject, message, button)
  4. POST /workspace/mail/report    -> sent / failed / pending for each email

Safety rules (an email cannot be recalled)
  - Only "could not connect / start the session" (nothing left this machine) puts emails back to pending to try again.
  - A timeout or an error AFTER a send was attempted is NEVER retried: the email may have gone. It is reported failed.
  - Only the platform's own "Sent to <address> (message id: …)" answer counts as sent. Anything else is a failure.
  - --dry-run only PEEKS at the queue (nothing is claimed) and sends nothing.
  - The key is read from EKO_MAIL_API_KEY, goes only in the X-API-Key header, and is never logged.

Environment: TARA_OPERATOR_EMAIL, TARA_OPERATOR_PASSWORD, EKO_MAIL_API_KEY; optional TARA_BASE_URL, EKO_MAIL_MCP_URL.
"""
import argparse
import asyncio
import logging
import os
import re
import sys

import requests

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("email_sender")

TARA_TIMEOUT = 20
INIT_TIMEOUT = 60
SEND_TIMEOUT = 90


def env(name, default=None, required=False):
    value = os.environ.get(name, default)
    if required and not value:
        log.error("%s is not set — nothing will be sent. Add it to this folder's .env.", name)
        sys.exit(0)  # exit 0: an unconfigured sender is not a cron failure; the emails simply stay queued
    return value


class Tara:
    def __init__(self, base_url, email, password):
        self.base = base_url.rstrip("/")
        self.http = requests.Session()
        r = self.http.post(f"{self.base}/login", json={"email": email, "password": password}, timeout=TARA_TIMEOUT)
        r.raise_for_status()

    def pending(self, peek):
        r = self.http.get(f"{self.base}/workspace/mail/pending", params={"peek": "1"} if peek else {}, timeout=TARA_TIMEOUT)
        r.raise_for_status()
        return r.json().get("data", [])

    def report(self, mail_id, status, detail=None):
        try:
            r = self.http.post(f"{self.base}/workspace/mail/report", json={"id": mail_id, "status": status, "detail": detail}, timeout=TARA_TIMEOUT)
            r.raise_for_status()
        except Exception as e:  # noqa: BLE001
            # The email was already handled; TARA marks a stuck claim failed after 30 minutes. Never resend because of this.
            log.error("could not report %s=%s to TARA (%s) — it will NOT be resent", mail_id, status, e)


def judge(mail, result):
    """-> ('sent'|'failed', detail) from the platform's answer to send_email."""
    text = " ".join(getattr(c, "text", "") or "" for c in (result.content or [])).strip()
    if result.isError:
        return "failed", (text or "the email platform reported an error")[:250]
    m = re.match(r"^Sent to\s+(\S+)\s*\(message id:\s*([^)]+)\)", text)
    if m and m.group(1).lower() == mail["email"].lower():
        return "sent", m.group(2).strip()
    return "failed", (f"unexpected answer from the email platform: {text}" if text else "no answer from the email platform")[:250]


PACE_SECONDS = float(os.environ.get("EMAIL_SEND_PACE_SECONDS", "2"))      # a short pause between emails keeps Gmail's per-minute quota happy
QUOTA_WAITS = [20, 45, 90]                                                  # seconds to wait before each retry after a quota rejection


def is_quota_rejection(detail):
    """True only for Gmail's 'Quota exceeded ... per minute' refusal. Gmail refuses these BEFORE sending anything, so asking again is safe."""
    d = (detail or "").lower()
    return "quota exceeded" in d and ("per minute" in d or "ratelimit" in d)


async def send_all(url, api_key, queued, report):
    """Opens one MCP session and sends each email. Calls report(mail, status, detail) as each result is known."""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client

    log.info("connecting to the email platform %s ...", url)
    try:
        async with streamablehttp_client(url, headers={"X-API-Key": api_key}) as (read, write, _):
            async with ClientSession(read, write) as session:
                await asyncio.wait_for(session.initialize(), timeout=INIT_TIMEOUT)
                for mail in queued:
                    args = {"email": mail["email"], "name": mail.get("name") or mail["email"].split("@")[0], "subject": mail["subject"], "message": mail["message"]}
                    if mail.get("cta_url"):
                        args["cta_url"] = mail["cta_url"]
                        args["cta_text"] = mail.get("cta_text") or "Open"
                    try:
                        result = await asyncio.wait_for(session.call_tool("send_email", args), timeout=SEND_TIMEOUT)
                    except Exception as e:  # noqa: BLE001
                        # A send was attempted, so it may have gone: never retried.
                        report(mail, "failed", f"no answer after the send was attempted ({type(e).__name__}) — it may or may not have been sent, so it was NOT retried")
                        continue
                    status, detail = judge(mail, result)
                    # Gmail's per-minute quota: nothing was sent, so wait and ask again (a few times at most). Any other failure is final.
                    for wait in QUOTA_WAITS:
                        if status != "failed" or not is_quota_rejection(detail):
                            break
                        log.info("Gmail per-minute limit reached; waiting %ds before trying %s again", wait, mail["email"])
                        await asyncio.sleep(wait)
                        try:
                            result = await asyncio.wait_for(session.call_tool("send_email", args), timeout=SEND_TIMEOUT)
                        except Exception as e:  # noqa: BLE001
                            status, detail = "failed", f"no answer after the send was attempted ({type(e).__name__}) — it may or may not have been sent, so it was NOT retried"
                            break
                        status, detail = judge(mail, result)
                    report(mail, status, detail)
                    if PACE_SECONDS > 0:
                        await asyncio.sleep(PACE_SECONDS)
    except BaseException as e:  # noqa: BLE001
        # Anything that is not handled above happened before/around the session: report what is still unreported as pending
        # ONLY if nothing was attempted for it. Emails already reported stay as reported.
        raise SessionFailure(e) from e


class SessionFailure(Exception):
    pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="peek at the queue; claim and send nothing")
    args = ap.parse_args()

    tara_email = env("TARA_OPERATOR_EMAIL", required=True)
    tara_password = env("TARA_OPERATOR_PASSWORD", required=True)
    api_key = env("EKO_MAIL_API_KEY", required=not args.dry_run)
    base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")

    tara = Tara(base, tara_email, tara_password)
    queued = tara.pending(peek=args.dry_run)
    if not queued:
        return
    log.info("%d queued email(s)%s", len(queued), " (dry run: nothing claimed or sent)" if args.dry_run else "")
    if args.dry_run:
        for m in queued:
            log.info("  would send to %s — %s", m["email"], m["subject"])
        return

    done = {"sent": 0, "failed": 0, "pending": 0}
    reported = set()

    def report(mail, status, detail):
        reported.add(mail["id"])
        tara.report(mail["id"], status, detail)
        done[status] += 1
        log.info("%s -> %s%s", mail["email"], status, f" ({detail})" if status != "sent" and detail else "")

    try:
        asyncio.run(send_all(url, api_key, queued, report))
    except SessionFailure as e:
        cause = e.__cause__
        while getattr(cause, "exceptions", None):  # unwrap an ExceptionGroup to the real error
            cause = cause.exceptions[0]
        why = "the email platform rejected the API key" if ("401" in str(cause) or "403" in str(cause)) else f"could not reach the email platform ({type(cause).__name__})"
        for mail in queued:
            if mail["id"] not in reported:
                # no send was attempted for these (the session never opened, or died before reaching them)
                report(mail, "pending", f"{why} — nothing sent, will try again")
    log.info("done: %d sent, %d failed, %d put back for the next run", done["sent"], done["failed"], done["pending"])


if __name__ == "__main__":
    main()
