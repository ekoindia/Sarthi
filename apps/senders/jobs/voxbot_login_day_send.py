#!/usr/bin/env python3
"""TARA -> Voxbot Login Day calls. Runs on the rack, from cron — the voice-AI twin of daily_whatsapp_send.py / daily_email_send.py.

An operator tells TARA "circle X has its login day on D". On the call date TARA plans a call for every CSP of that circle who has a
usable mobile. This script hands those contacts to the Voxbot voice-AI platform (campaign "Eko Bharat Login Day Drive"), which phones
them, and reports to TARA what happened. TARA never calls anyone and never holds the Voxbot credentials — they live only in this
script's environment (the same .env as the other senders).

Flow
  1. (calling hours only: nothing is claimed or placed outside VOXBOT_CALL_HOURS, default 09:00-19:00 IST)
  2. sign in to TARA as the operator and GET /login-day/pending   -> TARA plans the due login days once and CLAIMS the calls
  3. Bearer token: reused while it is still valid (it lives 5 minutes). It is remembered between runs in login_day_state/token.json
     (owner-only file) and a new one is requested ONLY when it has expired, is about to, or Voxbot rejects it.
  4. POST {VOXBOT_BASE_URL}/EKOBHARAT/login-day/bulk-place-calls   -> in batches; Voxbot starts dialling at once
  5. POST /login-day/report                                        -> queued (with Voxbot's batch_id) / failed / released

Safety (a phone call cannot be recalled)
  - Only "nothing reached Voxbot" outcomes (could not connect, token refused) release the calls for the next run.
  - A timeout, a 5xx, or "accepted fewer than sent" is reported FAILED with the reason and is NEVER retried: the call may have gone.
  - One exception: HTTP 401 on the call itself means Voxbot rejected the token before doing anything, so it is retried once with a new token.
  - Every call_id is written to login_day_state/<date>.json BEFORE a batch is sent; a leftover 'attempting' after a crash is failed.
  - --preview only looks (nothing claimed, no Voxbot call). --limit N hands over at most N. --test-call "Name,98xxxxxxxx" places ONE real
    call to that number without touching TARA's queue.
  - Tokens and the client secret are never logged.

Letting the voice AI answer the CSP's questions (OFF by default — Voxbot's documented contact fields are only name, mobile, call_id,
csp_code, branch_name, scheme_name; an unknown field could be rejected, so these are switched on only once Voxbot confirms):
  VOXBOT_SEND_LOOKUP=1    each contact also carries `lookup_url`: a link (with a secret for THAT call only) the AI can call during the
                          call to ask TARA about that one CSP. TARA answers from stored data and logs every question.
  VOXBOT_SEND_BRIEFING=1  each contact also carries `briefing`: a plain-text picture of the CSP prepared by TARA before the call.
  VOXBOT_LOOKUP_BASE_URL  public address TARA is reachable at (default https://indev.eko.in/orchestrator)

Environment: TARA_OPERATOR_EMAIL, TARA_OPERATOR_PASSWORD, VOXBOT_CLIENT_ID, VOXBOT_CLIENT_SECRET
Optional: TARA_BASE_URL, VOXBOT_BASE_URL, VOXBOT_BULK_PATH, VOXBOT_BATCH, VOXBOT_CALL_SOURCE, VOXBOT_CALL_HOURS ("09:00-19:00"),
          VOXBOT_SEND_LOOKUP, VOXBOT_SEND_BRIEFING, VOXBOT_LOOKUP_BASE_URL
"""
import argparse
import json
import logging
import os
import sys
import time
from datetime import datetime, timedelta, timezone

import requests

log = logging.getLogger("voxbot_login_day")
HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "login_day_state")

TARA_TIMEOUT = 20
TOKEN_TIMEOUT = 30
CALL_TIMEOUT = 120
DEFAULT_BASE = "https://voxbot20.voxomos.ai/external/v1"
DEFAULT_BULK_PATH = "EKOBHARAT/login-day/bulk-place-calls"


def env(name, default=None, required=False):
    value = os.environ.get(name, default)
    if required and not value:
        log.error("%s is not set — no call will be placed. Add it to this folder's .env.", name)
        sys.exit(0)  # exit 0: an unconfigured sender is not a cron failure; the calls simply stay planned
    return value


def ist_now():
    return datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)


def within_calling_hours(window, now=None):
    start, end = (x.strip() for x in window.split("-"))
    now = now or ist_now()
    cur = now.strftime("%H:%M")
    return start <= cur < end


def is_connect_failure(exc):
    """True only when the request provably never left this machine (so nothing was placed)."""
    if not isinstance(exc, requests.exceptions.ConnectionError):
        return False
    text = str(exc)
    return not isinstance(exc, requests.exceptions.ReadTimeout) and all(w not in text for w in ("Read timed out", "RemoteDisconnected", "Connection aborted"))


class Tara:
    def __init__(self, base, email, password):
        self.base = base.rstrip("/")
        self.http = requests.Session()
        r = self.http.post(f"{self.base}/login", json={"email": email, "password": password}, timeout=TARA_TIMEOUT)
        r.raise_for_status()

    def pending(self, peek, date=None, briefing=False):
        params = {}
        if peek:
            params["peek"] = "1"
        if briefing:
            params["briefing"] = "1"
        if date:
            params["date"] = date
        r = self.http.get(f"{self.base}/login-day/pending", params=params, timeout=TARA_TIMEOUT)
        r.raise_for_status()
        return r.json().get("data", [])

    def report(self, ids, status, batch_id=None, detail=None):
        # Reporting is retried: a single dropped connection (found 22 Oct, 16:15) left 100 accepted calls looking unplaced in TARA.
        last = None
        for attempt in range(1, 6):
            try:
                r = self.http.post(f"{self.base}/login-day/report", json={"ids": ids, "status": status, "batch_id": batch_id, "detail": detail}, timeout=TARA_TIMEOUT)
                r.raise_for_status()
                return
            except Exception as e:  # noqa: BLE001
                last = e
                time.sleep(3 * attempt)
        # The calls were already handled; TARA marks a stuck claim failed after 30 minutes. Never place them again because of this.
        log.error("could not report %d call(s) as %s to TARA (%s) — they will NOT be placed again", len(ids), status, last)


class Voxbot:
    def __init__(self, base, client_id, client_secret, bulk_path, call_source, extra_fields=()):
        self.extra_fields = tuple(extra_fields)
        self.base = base.rstrip("/")
        self.client_id = client_id
        self.client_secret = client_secret
        self.bulk_url = f"{self.base}/{bulk_path.strip('/')}"
        self.call_source = call_source
        self._token = None
        self._expires = 0.0

    # ---- remembered between runs: a token that is still valid is reused instead of asking Voxbot for another --------------------------
    def _cache_path(self):
        return os.path.join(STATE, "token.json")

    def _load_cached(self):
        try:
            with open(self._cache_path(), encoding="utf-8") as f:
                c = json.load(f)
            # only for the same credentials and the same Voxbot, and only while it still has more than 30 seconds to live
            if c.get("client_id") == self.client_id and c.get("base") == self.base and float(c.get("expires_at", 0)) - 30 > time.time() and c.get("access_token"):
                self._token, self._expires = c["access_token"], float(c["expires_at"])
                return True
        except (OSError, ValueError, TypeError):
            pass
        return False

    def _save_cached(self):
        try:
            os.makedirs(STATE, exist_ok=True)
            tmp = self._cache_path() + ".tmp"
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # owner-only: it is a (short-lived) credential
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"client_id": self.client_id, "base": self.base, "access_token": self._token, "expires_at": self._expires}, f)
            os.replace(tmp, self._cache_path())
        except OSError:
            pass  # not being able to remember it only costs one extra token request

    def _forget_cached(self):
        self._token, self._expires = None, 0.0
        try:
            os.remove(self._cache_path())
        except OSError:
            pass

    def token(self, force=False):
        if not force:
            if self._token and time.time() < self._expires - 30:
                return self._token
            if self._load_cached():
                return self._token
        r = requests.post(
            f"{self.base}/oauth/token",
            data={"grant_type": "client_credentials", "client_id": self.client_id, "client_secret": self.client_secret},
            timeout=TOKEN_TIMEOUT,
        )
        if r.status_code != 200:
            self._forget_cached()
            raise TokenRefused(f"HTTP {r.status_code}")
        body = r.json()
        self._token = body["access_token"]
        self._expires = time.time() + float(body.get("expires_in", 300))
        self._save_cached()
        return self._token

    def place(self, contacts):
        """-> ('queued'|'failed'|'planned', batch_id, detail). 'planned' = nothing reached Voxbot, safe to try again later."""
        keys = ("name", "mobile", "call_id", "csp_code", "branch_name", "scheme_name")
        # the documented fields always; the optional ones (lookup_url / briefing) only when switched on AND present for that CSP
        payload = {"call_source": self.call_source, "contacts": [{**{k: c[k] for k in keys}, **{k: c[k] for k in self.extra_fields if c.get(k)}} for c in contacts]}
        for attempt in (1, 2):
            try:
                token = self.token(force=(attempt == 2))
            except TokenRefused as e:
                return "planned", None, f"Voxbot refused the credentials ({e}) — nothing was placed"
            except Exception as e:  # noqa: BLE001
                return "planned", None, f"could not get a Voxbot token ({type(e).__name__}) — nothing was placed"
            try:
                r = requests.post(self.bulk_url, json=payload, headers={"Authorization": f"Bearer {token}"}, timeout=CALL_TIMEOUT)
            except Exception as e:  # noqa: BLE001
                if is_connect_failure(e):
                    return "planned", None, f"could not reach Voxbot ({type(e).__name__}) — nothing was placed"
                return "failed", None, f"no answer from Voxbot ({type(e).__name__}) — the calls may or may not have been placed, so they were NOT retried"
            if r.status_code == 401 and attempt == 1:
                continue  # rejected before doing anything: one retry with a brand-new token is safe
            if r.status_code == 201:
                try:
                    body = r.json()
                except ValueError:
                    return "failed", None, "Voxbot answered 201 but not with JSON — the calls may have been placed, so they were NOT retried"
                accepted = body.get("contacts_count")
                if accepted == len(contacts) and body.get("batch_id"):
                    return "queued", str(body["batch_id"]), None
                return "failed", body.get("batch_id"), f"Voxbot accepted {accepted} of {len(contacts)} contacts (batch {body.get('batch_id')}) — check which were dialled"
            text = (r.text or "")[:200].replace("\n", " ")
            if r.status_code in (400, 401, 403, 404, 422):
                return "failed", None, f"Voxbot rejected the request (HTTP {r.status_code}): {text}"
            return "failed", None, f"Voxbot answered HTTP {r.status_code} — the calls may or may not have been placed, so they were NOT retried: {text}"
        return "planned", None, "Voxbot kept rejecting the token — nothing was placed"


class TokenRefused(Exception):
    pass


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=None, help="YYYY-MM-DD (IST); defaults to today")
    ap.add_argument("--preview", action="store_true", help="look at what would be placed; claim nothing, call nothing")
    ap.add_argument("--limit", type=int, default=0, help="hand over at most this many contacts this run")
    ap.add_argument("--force", action="store_true", help="ignore the calling-hours window")
    ap.add_argument("--test-call", default=None, metavar='"Name,98xxxxxxxx"', help="place ONE real call to this number; TARA's queue is not touched")
    args = ap.parse_args()

    base_tara = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1")
    hours = env("VOXBOT_CALL_HOURS", "09:00-19:00")
    batch_size = int(env("VOXBOT_BATCH", "100"))
    date = args.date or ist_now().strftime("%Y-%m-%d")

    if not args.preview and not args.force and not within_calling_hours(hours):
        log.info("outside calling hours (%s IST) — nothing claimed, nothing placed", hours)
        return

    send_lookup = env("VOXBOT_SEND_LOOKUP", "0") == "1"
    send_briefing = env("VOXBOT_SEND_BRIEFING", "0") == "1"
    lookup_base = env("VOXBOT_LOOKUP_BASE_URL", "https://indev.eko.in/orchestrator").rstrip("/")
    extra_fields = [f for f, on in (("lookup_url", send_lookup), ("briefing", send_briefing)) if on]

    vox = None
    if not args.preview:
        vox = Voxbot(
            env("VOXBOT_BASE_URL", DEFAULT_BASE),
            env("VOXBOT_CLIENT_ID", required=True),
            env("VOXBOT_CLIENT_SECRET", required=True),
            env("VOXBOT_BULK_PATH", DEFAULT_BULK_PATH),
            env("VOXBOT_CALL_SOURCE", "PRODUCTION"),
            extra_fields,
        )

    if args.test_call:
        name, _, mobile = args.test_call.partition(",")
        mobile = "".join(ch for ch in mobile if ch.isdigit())[-10:]
        if not name.strip() or len(mobile) != 10:
            sys.exit('--test-call needs "Name,10-digit mobile"')
        stamp = ist_now().strftime("%Y%m%d%H%M%S")
        contact = {"name": name.strip(), "mobile": mobile, "call_id": f"TEST-{stamp}", "csp_code": "TEST", "branch_name": "Test Branch", "scheme_name": "PMJJBY aur PMSBY"}
        state = load_state(date)
        state[contact["call_id"]] = {"status": "attempting"}
        save_state(date, state)
        status, batch_id, detail = vox.place([contact])
        state[contact["call_id"]] = {"status": status, "batch_id": batch_id, "detail": detail}
        save_state(date, state)
        log.info("test call to %s*******%s -> %s%s", mobile[:2], mobile[-2:], status, f" (batch {batch_id})" if batch_id else f" ({detail})")
        return

    tara = Tara(base_tara, env("TARA_OPERATOR_EMAIL", required=True), env("TARA_OPERATOR_PASSWORD", required=True))
    contacts = tara.pending(peek=args.preview, date=date, briefing=send_briefing and not args.preview)
    for c in contacts:
        if send_lookup and c.get("lookup_token"):
            c["lookup_url"] = f"{lookup_base}/api/v1/voxbot/lookup?token={c['lookup_token']}"
    if not contacts:
        log.info("no login-day calls are due for %s", date)
        return
    log.info("%d call(s) due for %s%s", len(contacts), date, " (PREVIEW: nothing claimed, nothing placed)" if args.preview else "")
    if args.preview:
        for c in contacts[:10]:
            log.info("  would call %s (%s) %s — %s | %s", c["name"], c["csp_code"], f"{c['mobile'][:2]}xxxxxx{c['mobile'][-2:]}", c["branch_name"], c["scheme_name"])
        return

    state = load_state(date)
    leftover = [cid for cid, st in state.items() if st.get("status") == "attempting"]
    if leftover:  # a crash mid-batch: those calls may have gone, so they are failed and never placed again
        for cid in leftover:
            state[cid] = {"status": "failed", "detail": "the sender stopped while handing this over — it may have been placed, so it was NOT retried"}
        save_state(date, state)
    if args.limit > 0:
        extra = contacts[args.limit:]
        contacts = contacts[: args.limit]
        if extra:  # claimed by TARA but not handed over this run: give them back for the next run
            tara.report([c["id"] for c in extra], "planned", detail="held back by --limit; will be offered again")

    sent = failed = released = 0
    for i in range(0, len(contacts), batch_size):
        batch = contacts[i:i + batch_size]
        ids = [c["id"] for c in batch]
        # skip anything this day's state already shows as handled (guards a re-run after a lost report)
        fresh = [c for c in batch if state.get(c["call_id"], {}).get("status") not in ("queued", "failed")]
        if not fresh:
            continue
        for c in fresh:
            state[c["call_id"]] = {"status": "attempting"}
        save_state(date, state)
        status, batch_id, detail = vox.place(fresh)
        for c in fresh:
            state[c["call_id"]] = {"status": status if status != "planned" else "released", "batch_id": batch_id, "detail": detail}
        save_state(date, state)
        tara.report([c["id"] for c in fresh], status, batch_id=batch_id, detail=detail)
        log.info("batch of %d -> %s%s", len(fresh), status, f" (Voxbot batch {batch_id})" if batch_id else f" ({detail})")
        if status == "queued":
            sent += len(fresh)
        elif status == "failed":
            failed += len(fresh)
        else:
            released += len(fresh)
            # Voxbot cannot be reached / refuses us: stop, give back everything not yet tried
            rest = [c["id"] for c in contacts[i + batch_size:]]
            if rest:
                tara.report(rest, "planned", detail=detail)
                released += len(rest)
            break
    log.info("done: %d handed to Voxbot, %d failed, %d released for the next run", sent, failed, released)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", handlers=[logging.StreamHandler(sys.stdout)])
    main()
