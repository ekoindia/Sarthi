#!/usr/bin/env python3
"""TARA reads its own inbox (tara@eko.co.in) and answers. Runs on the rack from cron, every two hours from 09:00 to 21:00 IST.

  1. Reads the last 3 days of the inbox through the mail server (MCP: search_emails, read_email). Mails it has handled are remembered in
     inbox_state/seen.json, so each is read once.
  2. Hands every new mail to TARA (POST /inbox/ingest), which stores it in its database (inbox_mail) and answers with what to do:
       ack         a leader (or someone at Eko through kiosk@) wrote, the AI writer is off: a reply to everyone on the mail, in the same
                   thread, with TARA's latest figures, each first checked by the Watchdog recount (none sent if the check fails).
       answer      the AI writer is on: TARA's full answer, written from checked figures, to everyone on the mail, in the same thread.
       tell_sumit  anyone who is not a leader: never answered by itself, only shown to Sumit.
     Delivery failures, security alerts and no-reply mail are stored and never answered.
  3. Tells TARA what was sent (POST /inbox/result), and mails Sumit a digest: each mail (suspicious ones first), what TARA sent, and the
     checked figures he can use to answer while the AI writer is off.

Safety: a reply is recorded as 'attempting' in inbox_state/replies.json BEFORE it is sent and never sent twice. --preview reads and asks TARA
but sends nothing and records nothing in TARA (ingest only stores). The key is read from EKO_MAIL_API_KEY and never logged.

Environment: TARA_OPERATOR_EMAIL, TARA_OPERATOR_PASSWORD, TARA_BUSINESS_ID, EKO_MAIL_API_KEY; optional TARA_BASE_URL, EKO_MAIL_MCP_URL, INBOX_DIGEST_TO.
"""
import argparse
import asyncio
import json
import logging
import os
import sys
from datetime import datetime, timedelta, timezone
from html import escape

import email_sender
from email_sender import env

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "inbox_state")
log = logging.getLogger("inbox_watch")


def load(name, default):
    try:
        return json.load(open(os.path.join(STATE, name), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def save(name, data):
    os.makedirs(STATE, exist_ok=True)
    tmp = os.path.join(STATE, name + ".tmp")
    json.dump(data, open(tmp, "w", encoding="utf-8"), indent=1)
    os.replace(tmp, os.path.join(STATE, name))


async def call(s, tool, args, timeout=90):
    """a tool's answer: the server sends a list as one content item per element, and a dict or text as one item"""
    res = await asyncio.wait_for(s.call_tool(tool, args), timeout=timeout)
    texts = [getattr(c, "text", "") for c in res.content]
    if res.isError:
        raise RuntimeError(" ".join(texts)[:300])
    sc = getattr(res, "structuredContent", None)
    if isinstance(sc, dict) and "result" in sc:
        return sc["result"]
    parsed = []
    for t in texts:
        try:
            parsed.append(json.loads(t))
        except Exception:  # noqa: BLE001
            parsed.append(t)
    if tool == "search_emails":
        return [p for p in parsed if isinstance(p, dict)]
    return parsed[0] if len(parsed) == 1 else (" ".join(texts) if not parsed else parsed)


def para(text):
    return "".join(f"<p>{escape(p).replace(chr(10), '<br>')}</p>" for p in str(text).strip().split("\n\n"))


def digest_html(done, facts, ai):
    rows = []
    for d in sorted(done, key=lambda x: (not x.get("flagged"), x.get("subject") or "")):
        flag = '<span style="color:#b91c1c;font-weight:bold">Suspicious / says something is wrong. </span>' if d.get("flagged") else ""
        what = {"ack": "TARA replied to everyone on the mail with its checked figures (AI writer off, so no full answer yet)." if d.get("checked") is not False
                else "The figures did NOT pass the Watchdog check, so TARA replied without any figure, saying they are being rechecked. Why: "
                + escape(" ".join(d.get("check_reasons") or [])),
                "answer": "TARA answered everyone on the mail.",
                "tell_sumit": "Not from a leader: TARA did not answer. Please look."}.get(d["action"], d["action"])
        if d.get("error"):
            what = f"Sending failed: {escape(d['error'])}"
        rows.append(f'<div style="border:1px solid #e5e7eb;border-radius:6px;padding:10px 12px;margin:10px 0">'
                    f'<b>{escape(d.get("from") or "")}</b>: {escape(d.get("subject") or "")}<br>{flag}{what}'
                    f'<div style="color:#374151;background:#f9fafb;padding:6px 10px;margin-top:6px">{para((d.get("body") or "")[:1500])}</div>'
                    + (f'<div style="margin-top:6px"><i>TARA\'s reply:</i>{para(d.get("reply"))}</div>' if d.get("reply") and d["action"] != "tell_sumit" else "")
                    + "</div>")
    f = facts or {}
    inact = f.get("inactivity") or {}
    fc = f.get("month_forecast") or {}
    figs = [f"CSPs counted: {f.get('csps_counted')} (Calling Sheet rows: {f.get('calling_sheet_rows')})"]
    if inact:
        figs.append(f"Inactive over 30 days: {inact.get('inactive_over_30_days')} of {inact.get('of')} ({inact.get('pct')}%), over 7 days: {inact.get('over_7_days')}, "
                    f"new CSPs not counted: {inact.get('new_csps_not_counted')}, data up to {inact.get('data_through')}")
    if fc:
        figs.append(f"Month forecast: Rs {round((fc.get('projected_inr') or 0) / 1e5, 1)} lakh (as of {fc.get('as_of')}), earned so far Rs {round((fc.get('earned_so_far_inr') or 0) / 1e5, 1)} lakh")
    note = ("" if ai else "<p>TARA's AI writer is off, so only an acknowledgement went out. Suggested answer: use the checked figures below "
            "(from the Calling Sheet and the dashboard database), or turn the AI writer on and TARA will answer in full on its next run.</p>")
    return ('<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5"><p>Hi Sumit,</p>'
            f"<p>TARA read its inbox. {len(done)} mail(s) needed something:</p>{''.join(rows)}{note}"
            f"<p><b>Checked figures</b> (Calling Sheet and dashboard database, as TARA holds them):</p><ul>{''.join(f'<li>{escape(str(x))}</li>' for x in figs)}</ul>"
            "<p>Regards,<br>TARA</p></div>")


async def mark_seen(url, key):
    """first install: everything already in the inbox counts as handled (it was answered by hand), so nobody gets a late acknowledgement"""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client
    seen = load("seen.json", {})
    async with streamablehttp_client(url, headers={"X-API-Key": key}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            found = await call(s, "search_emails", {"query": "in:inbox newer_than:3d -from:me", "max_results": 50})
    for m in found if isinstance(found, list) else []:
        seen.setdefault(m["id"], datetime.now(timezone.utc).isoformat())
    save("seen.json", seen)
    log.info("marked %d mail(s) as already handled", len(seen))


async def run(url, key, tara, base, biz, preview, digest_to):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client
    seen = load("seen.json", {})
    replies = load("replies.json", {})
    async with streamablehttp_client(url, headers={"X-API-Key": key}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            found = await call(s, "search_emails", {"query": "in:inbox newer_than:3d -from:me", "max_results": 50})
            found = found if isinstance(found, list) else []
            fresh = [m for m in found if m.get("id") not in seen]
            mails = []
            for m in fresh:
                full = await call(s, "read_email", {"message_id": m["id"]})
                if isinstance(full, dict):
                    mails.append(full)
            log.info("inbox: %d in the last 3 days, %d new", len(found), len(mails))
            # always ask TARA, even with no new mail: a mail acknowledged earlier gets its full answer once the AI writer is on
            res = tara.http.post(f"{base}/inbox/ingest", params={"businessId": biz}, json={"mails": mails}, timeout=600)
            res.raise_for_status()
            out = res.json()
            body_of = {m["id"]: m.get("body", "") for m in mails}
            if not preview:
                for m in mails:
                    seen[m["id"]] = datetime.now(timezone.utc).isoformat()
                save("seen.json", dict(sorted(seen.items(), key=lambda kv: kv[1])[-2000:]))
            done = []
            for t in out.get("todo", []):
                d = {**t, "body": body_of.get(t["id"], "")}
                key_ = f"{t['id']}:{t['action']}"
                if preview:
                    log.info("PREVIEW %s -> %s (%s)", t["action"], t.get("from"), t.get("subject"))
                    done.append(d)
                    continue
                if t["action"] == "tell_sumit":
                    tara.http.post(f"{base}/inbox/result", params={"businessId": biz}, json={"id": t["id"], "status": "ignored", "detail": "not a leader: shown to Sumit"}, timeout=60)
                    done.append(d)
                    continue
                if replies.get(key_, {}).get("status") in ("sent", "attempting"):
                    continue  # never twice
                replies[key_] = {"status": "attempting", "at": datetime.now(timezone.utc).isoformat()}
                save("replies.json", replies)
                try:
                    sent = await call(s, "reply_all", {"message_id": t["id"], "message": t["reply"], "send": True, "to_sender_only": bool(t.get("to_sender_only"))})
                    ok = isinstance(sent, dict) and sent.get("sent")
                    replies[key_] = {"status": "sent" if ok else "failed", "detail": str(sent)[:200]}
                    status = ("acknowledged" if t["action"] == "ack" else "answered") if ok else "failed"
                    tara.http.post(f"{base}/inbox/result", params={"businessId": biz}, json={"id": t["id"], "status": status, "reply": t["reply"] if t["action"] == "answer" else None, "detail": str(sent)[:300]}, timeout=60)
                except Exception as e:  # noqa: BLE001
                    replies[key_] = {"status": "failed", "detail": f"{type(e).__name__}: {e}"[:200]}
                    d["error"] = replies[key_]["detail"]
                save("replies.json", replies)
                log.info("%s %s -> %s", t["action"], t.get("from"), replies[key_]["status"])
                done.append(d)
            if done and not preview:
                html = digest_html(done, out.get("facts"), out.get("ai"))
                flagged = sum(1 for d in done if d.get("flagged"))
                subject = f"TARA inbox: {len(done)} mail(s){f', {flagged} suspicious' if flagged else ''}"
                r2 = await call(s, "send_email", {"email": digest_to, "name": "Sumit", "subject": subject, "message": f"{len(done)} mail(s) in TARA's inbox needed something. Open in HTML.",
                                                  "html": html, "sender_name": "Tara"})
                log.info("digest to Sumit: %s", str(r2)[:120])
            elif done:
                log.info("PREVIEW digest would list %d mail(s)", len(done))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--send-from", help="YYYY-MM-DD (IST): before this day only read and store in TARA, send nothing (the user, 7 Dec: start replying from 8 Dec)")
    ap.add_argument("--mark-seen", action="store_true", help="first install: treat every mail now in the inbox as handled, send nothing")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    biz = env("TARA_BUSINESS_ID", required=True)
    key = env("EKO_MAIL_API_KEY", required=True)
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")
    if args.mark_seen:
        asyncio.run(mark_seen(url, key))
        return
    tara = email_sender.Tara(base, env("TARA_OPERATOR_EMAIL", required=True), env("TARA_OPERATOR_PASSWORD", required=True))
    try:
        today = (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%d")
        preview = args.preview or bool(args.send_from and today < args.send_from)
        if preview and not args.preview:
            log.info("before %s: reading and storing only, nothing is sent (mails stay unanswered and are replied to from %s)", args.send_from, args.send_from)
        asyncio.run(run(url, key, tara, base, biz, preview, env("INBOX_DIGEST_TO", "sumit.kumar@eko.co.in")))
    except Exception as e:  # noqa: BLE001
        log.error("inbox watch failed: %s: %s", type(e).__name__, e)
        sys.exit(1)


if __name__ == "__main__":
    main()
