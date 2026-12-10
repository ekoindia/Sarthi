"""
One-time approval for TARA to read its inbox (tara@eko.co.in). The server has no browser, so it is done in two steps:

  1)  ./venv/bin/python authorize_read.py url
      prints a Google link. Open it, sign in AS tara@eko.co.in, and allow "Read" (and "Send") for Gmail.
      Google then sends the browser to http://localhost/?code=... : that page will not load, which is expected.
      Copy the whole address from the browser's address bar.

  2)  ./venv/bin/python authorize_read.py finish "<the whole http://localhost/?... address>"
      saves token_read.json. Reading works from then on; token.json (sending) is not touched.

To take the permission back: delete token_read.json, and remove the app's access at https://myaccount.google.com/permissions (as tara@eko.co.in).
"""
import json
import os
import sys

from google_auth_oauthlib.flow import Flow

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CREDENTIALS_FILE = os.path.join(BASE_DIR, "credentials.json")
READ_TOKEN_FILE = os.path.join(BASE_DIR, "token_read.json")
PENDING = os.path.join(BASE_DIR, ".authorize_read_pending.json")
SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"]
REDIRECT = "http://localhost"


def flow(state=None, verifier=None):
    f = Flow.from_client_secrets_file(CREDENTIALS_FILE, scopes=SCOPES, redirect_uri=REDIRECT, state=state)
    if verifier:
        f.code_verifier = verifier
    return f


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "url":
        f = flow()
        f.autogenerate_code_verifier = True
        url, state = f.authorization_url(access_type="offline", prompt="consent", login_hint="tara@eko.co.in")
        with open(PENDING, "w") as fh:
            json.dump({"state": state, "verifier": f.code_verifier}, fh)
        os.chmod(PENDING, 0o600)
        print(url)
        return
    if len(sys.argv) >= 3 and sys.argv[1] == "finish":
        with open(PENDING) as fh:
            p = json.load(fh)
        f = flow(p["state"], p["verifier"])
        os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")  # the redirect is http://localhost by Google's design for desktop clients
        f.fetch_token(authorization_response=sys.argv[2])
        granted = set(f.credentials.scopes or [])
        if "https://www.googleapis.com/auth/gmail.readonly" not in granted:
            sys.exit("Reading was not allowed on the Google page. Run 'url' again and tick the Gmail read permission.")
        with open(READ_TOKEN_FILE, "w") as fh:
            fh.write(f.credentials.to_json())
        os.chmod(READ_TOKEN_FILE, 0o600)
        os.remove(PENDING)
        print("Saved token_read.json. TARA can read its inbox now.")
        return
    print(__doc__)


if __name__ == "__main__":
    main()
