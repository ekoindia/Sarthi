import asyncio, os, sys
sys.path.insert(0, '/home/shumit/ORCH_NEW/senders')
import email_sender
from email_sender import env
from mcp.client.streamable_http import streamablehttp_client
from mcp import ClientSession
base = env("TARA_BASE_URL", "http://127.0.0.1:9401/api/v1"); biz = env("TARA_BUSINESS_ID", required=True)
tara = email_sender.Tara(base, env("TARA_OPERATOR_EMAIL", required=True), env("TARA_OPERATOR_PASSWORD", required=True))
ME = "sumit.kumar.intern@eko.co.in"
picked = []
for kind in ("morning", "noon"):
    r = tara.http.get(f"{base}/rm-mails", params={"businessId": biz, "kind": kind, "owners": "amit.singh@eko.co.in|Amit"}, timeout=120); r.raise_for_status()
    d = r.json()
    print(kind, d["day"], [(m["rm"], m["subject"][:70]) for m in d["mails"]], "skipped:", d["skipped"])
    rm = next((m for m in d["mails"] if m["rm"] == "Vandana"), None)
    ow = next((m for m in d["mails"] if m["rm"] == "Amit"), None)
    for m, tag in ((rm, "RM mail (Vandana)"), (ow, "Owner mail (Amit)")):
        if m: picked.append((kind, tag, m))
async def main():
    async with streamablehttp_client(env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp"), headers={"X-API-Key": os.environ["EKO_MAIL_API_KEY"]}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            for kind, tag, m in picked:
                note = f'<p style="background:#fff8e6;border:1px solid #f0d58c;padding:8px;font:13px Arial">SAMPLE for Sumit only: this is the {kind} {tag}. It was not sent to the RM.</p>'
                res = await asyncio.wait_for(s.call_tool("send_email", {"email": ME, "name": "Sumit", "subject": f"[SAMPLE] {m['subject']}", "message": m["text"], "html": note + m["html"], "sender_name": "Tara"}), timeout=90)
                print(kind, tag, "->", " ".join(getattr(c, "text", "") for c in res.content)[:90])
asyncio.run(main())
