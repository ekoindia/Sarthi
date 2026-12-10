"""One-off correction to the leadership mail of 7 Dec 2026: the inactive-CSP share was wrong.

Usage: --to ADDRESS [--name NAME]   sends to that one address only. --preview prints the mail and sends nothing.
"""
import argparse
import asyncio

from email_sender import env

SUBJECT = "Correction and apology: inactive CSPs are 6.4%, not 11.25%"
PLAIN = """Dear {first},

I am sorry. The TARA leadership mail told you that 11.25% of our CSPs had no transaction for over 30 days. That number was wrong, and the mistake was mine.

The right number is 6.37%: 33 of 518 CSPs (SBI daily data up to 6 Dec 2026).

What went wrong:
- 20 CSPs that are closed (deleted, surrendered, in the deletion queue or under penalty, as the Calling Sheet shows) were still counted. They are now removed from TARA.
- 5 CSPs that are not on the Calling Sheet and have never transacted were counted. They are now removed too.
- 17 CSPs that joined in the last 30 days were treated as inactive for 30 days. New CSPs are no longer counted as inactive.

TARA now counts 535 CSPs: every CSP on the Calling Sheet, plus any CSP that is transacting.

What it means: we are at 6.37% against SBI's limit of 5%. We are still above the limit, but much closer than the mail said. 49 CSPs have had no transaction for over 7 days, and they come first on the RM call lists.

From now on I check every figure against the Calling Sheet before it goes to you.

Sorry again for the confusion.

Tara"""


def html_of(text):
    parts = []
    for block in text.strip().split("\n\n"):
        lines = block.split("\n")
        items = [l for l in lines if l.startswith("- ")]
        head = [l for l in lines if not l.startswith("- ")]
        if head:
            parts.append("<p>" + "<br>".join(head) + "</p>")
        if items:
            parts.append("<ul>" + "".join("<li>" + l[2:] + "</li>" for l in items) + "</ul>")
    return '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">' + "".join(parts) + "</div>"


async def send(to, name):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client
    plain = PLAIN.format(first=name.split()[0])
    url = env("EKO_MAIL_MCP_URL", "https://indev.eko.in/gmail/mcp")
    async with streamablehttp_client(url, headers={"X-API-Key": env("EKO_MAIL_API_KEY", required=True)}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            res = await asyncio.wait_for(s.call_tool("send_email", {"email": to, "name": name, "subject": SUBJECT, "message": plain, "html": html_of(plain), "sender_name": "Tara"}), timeout=90)
            text = " ".join(getattr(c, "text", "") or "" for c in res.content)
            print(("FAILED: " if res.isError or not text.startswith("Sent to") else "") + text[:200])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--to", required=True)
    ap.add_argument("--name", default="Sumit")
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    if a.preview:
        print(SUBJECT, "\n\n", PLAIN.format(first=a.name.split()[0]))
        return
    asyncio.run(send(a.to, a.name))


if __name__ == "__main__":
    main()
