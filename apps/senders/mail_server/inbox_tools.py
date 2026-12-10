"""
Reading TARA's own inbox (tara@eko.co.in), added 7 Dec 2026, so TARA can read the replies people send to its mails and answer them in the same thread.

Tools (registered on the same MCP server as send_email):
    search_emails(query, max_results)  Gmail search syntax, e.g. 'from:ganesh newer_than:7d'. Returns id, thread, from, to, cc, subject, date, snippet.
    read_email(message_id)             headers and the plain-text body of one mail.
    reply_all(message_id, message, html, send, to_sender_only)
                                       answers everyone on that mail (sender + To + Cc, without TARA itself) in the same Gmail thread.
                                       send=False (the default) only shows who it would go to and the subject; send=True sends it.

Reading uses its OWN login (token_read.json, scopes gmail.readonly + gmail.send), approved once by the owner of tara@eko.co.in with authorize_read.py.
Sending through send_email keeps using token.json exactly as before, so nothing that sends today can be affected. Until token_read.json exists,
the reading tools answer "not authorized yet" and change nothing.
"""

import base64
import os
import re
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import getaddresses, formataddr
from html import escape
from typing import Optional

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

from mcp_server import mcp, log_send

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
READ_TOKEN_FILE = os.path.join(BASE_DIR, "token_read.json")
READ_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"]
SELF = os.environ.get("TARA_MAILBOX", "tara@eko.co.in").lower()
_read_service = None


def _service():
    global _read_service
    if _read_service is not None:
        return _read_service
    if not os.path.exists(READ_TOKEN_FILE):
        raise RuntimeError("Reading the inbox is not authorized yet: run authorize_read.py once and sign in as tara@eko.co.in.")
    creds = Credentials.from_authorized_user_file(READ_TOKEN_FILE, READ_SCOPES)
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
        with open(READ_TOKEN_FILE, "w") as f:
            f.write(creds.to_json())
    _read_service = build("gmail", "v1", credentials=creds, cache_discovery=False)
    return _read_service


def _headers(msg):
    return {h["name"].lower(): h["value"] for h in msg.get("payload", {}).get("headers", [])}


def _text_of(payload):
    """the plain-text body; falls back to the HTML part with tags removed"""
    plain, html = [], []

    def walk(p):
        mt = p.get("mimeType", "")
        data = p.get("body", {}).get("data")
        if data:
            txt = base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace")
            if mt == "text/plain":
                plain.append(txt)
            elif mt == "text/html":
                html.append(txt)
        for c in p.get("parts", []) or []:
            walk(c)

    walk(payload)
    if plain:
        return "\n".join(plain)
    if html:
        t = re.sub(r"(?is)<(script|style).*?</\1>", "", "\n".join(html))
        t = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>", "\n", t)
        t = re.sub(r"<[^>]+>", "", t)
        return re.sub(r"\n{3,}", "\n\n", t).strip()
    return ""


@mcp.tool()
def search_emails(query: str = "in:inbox newer_than:7d", max_results: int = 10) -> list:
    """Search TARA's inbox (tara@eko.co.in) with Gmail search syntax, newest first.

    Args:
        query: Gmail search, e.g. 'from:ganesh newer_than:7d', 'subject:kiosk', 'in:inbox is:unread'.
        max_results: at most this many mails (1 to 50).
    """
    svc = _service()
    res = svc.users().messages().list(userId="me", q=query, maxResults=max(1, min(int(max_results), 50))).execute()
    out = []
    for m in res.get("messages", []):
        full = svc.users().messages().get(userId="me", id=m["id"], format="metadata", metadataHeaders=["From", "To", "Cc", "Subject", "Date"]).execute()
        h = _headers(full)
        out.append({"id": m["id"], "thread_id": full.get("threadId"), "from": h.get("from", ""), "to": h.get("to", ""), "cc": h.get("cc", ""),
                    "subject": h.get("subject", ""), "date": h.get("date", ""), "snippet": full.get("snippet", "")})
    return out


@mcp.tool()
def read_email(message_id: str) -> dict:
    """Read one mail of TARA's inbox: its headers and plain-text body (max 20,000 characters)."""
    msg = _service().users().messages().get(userId="me", id=message_id, format="full").execute()
    h = _headers(msg)
    return {"id": message_id, "thread_id": msg.get("threadId"), "from": h.get("from", ""), "to": h.get("to", ""), "cc": h.get("cc", ""),
            "subject": h.get("subject", ""), "date": h.get("date", ""), "body": _text_of(msg.get("payload", {}))[:20000]}


def _reply_people(h):
    """everyone on the mail except TARA itself: the sender (or Reply-To) goes in To with the other To addresses, the Cc stays Cc"""
    sender = getaddresses([h.get("reply-to") or h.get("from", "")])
    to = getaddresses([h.get("to", "")])
    cc = getaddresses([h.get("cc", "")])
    seen = {SELF}
    def keep(pairs):
        kept = []
        for name, addr in pairs:
            a = addr.strip().lower()
            if a and a not in seen:
                seen.add(a)
                kept.append(formataddr((name, addr.strip())) if name else addr.strip())
        return kept
    return keep(sender + to), keep(cc)


@mcp.tool()
def reply_all(message_id: str, message: str, html: Optional[str] = None, send: bool = False, to_sender_only: bool = False) -> dict:
    """Reply to everyone on one mail (sender, To and Cc, without TARA itself), in the same Gmail thread.

    Args:
        message_id: the id from search_emails / read_email.
        message: the reply as plain text (line breaks kept).
        html: optional HTML version of the reply; built from `message` when not given.
        send: False (default) only returns who it would go to and the subject; True sends it.
        to_sender_only: True answers only the sender (or Reply-To), still in the same thread: used for a short acknowledgement.
    """
    svc = _service()
    orig = svc.users().messages().get(userId="me", id=message_id, format="metadata",
                                      metadataHeaders=["From", "To", "Cc", "Reply-To", "Subject", "Message-ID", "References"]).execute()
    h = _headers(orig)
    to, cc = _reply_people(h)
    if to_sender_only:
        to, cc = to[:1], []
    subject = h.get("subject", "")
    if not re.match(r"(?i)^re:", subject):
        subject = f"Re: {subject}"
    preview = {"to": to, "cc": cc, "subject": subject, "thread_id": orig.get("threadId"), "sent": False}
    if not send:
        return preview
    if not to:
        raise RuntimeError("Nobody to reply to on this mail.")
    msg = MIMEMultipart("alternative")
    msg["To"] = ", ".join(to)
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg["Subject"] = subject
    if h.get("message-id"):
        msg["In-Reply-To"] = h["message-id"]
        msg["References"] = (h.get("references", "") + " " + h["message-id"]).strip()
    body_html = html or ('<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">'
                         + "".join(f"<p>{escape(p).replace(chr(10), '<br>')}</p>" for p in message.strip().split("\n\n")) + "</div>")
    msg.attach(MIMEText(message, "plain"))
    msg.attach(MIMEText(body_html, "html"))
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    res = svc.users().messages().send(userId="me", body={"raw": raw, "threadId": orig.get("threadId")}).execute()
    log_send(", ".join(to + cc), "reply-all", subject, "sent", f"message id: {res.get('id')}", source="reply_sender" if to_sender_only else "reply_all")
    return {**preview, "sent": True, "message_id": res.get("id")}
