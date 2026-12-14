#!/usr/bin/env python3
"""Starter Econumo import bridge (Python standard library only, one file).

usage: BRIDGE_TOKEN=<token> python3 bridge.py
       make a token with: openssl rand -hex 32

Settings, all from the environment:
  BRIDGE_TOKEN  required. At least 32 characters from A-Z a-z 0-9 . _ ~ -
                The secret each user pastes into Econumo.
  PORT          default 8192.
  HOST          default 127.0.0.1. Set 0.0.0.0 in a container, or when Econumo
                runs on another machine (then use https, see the skill).

The file has two parts. THE BANK (below) is the only part that knows about a
bank: replace its functions. THE PROTOCOL (further down) is everything
Econumo sends and expects, and needs no change for a new bank.
"""
import base64
import datetime
import hashlib
import hmac
import http.server
import json
import os
import re
import sys
import time
import urllib.parse

UTC = datetime.timezone.utc


# ---------------------------------------------------------------------------
# THE BANK: replace these functions.
#
# Read the bank's own settings (an API key, say) from os.environ. Raise any
# exception when the bank cannot be reached: the protocol part answers 502,
# which Econumo shows as "could not be reached", and logs only the exception's
# type. Each request must be answered within 60 seconds in total.
#
# When only one account's rows or holds cannot be read while the rest is good,
# raise Partial("a short text for the user") from list_transactions or
# list_pending instead: the account is answered without that part and the text
# goes to "errors". The text is shown to the user: no secrets, no bank reply.
#
# The demo below is a made-up bank: Checking gets one row a day and Savings
# one a month, each booked at 12:00 UTC. Before noon, today's row is a hold.
# ---------------------------------------------------------------------------

class Partial(Exception):
    """One account's rows or holds are unavailable; the rest of the answer is good."""


def check_settings():
    """Called once at start. Exit with a message naming a missing bank setting
    (never its value), e.g. sys.exit("BANK_API_KEY is not set")."""


def list_accounts():
    """The accounts the bank shows. Called first on every request; then, for a
    transaction request, list_transactions and list_pending once per account.

    id        the bank's stable id. Never changes. No leading, trailing or
              repeated spaces. Unique ignoring case.
    name      as the user knows the account.
    currency  ISO 4217 code. Rows carry no currency of their own.
    balance   decimal string.
    org       the bank's name.
    """
    return [
        {"id": "checking", "name": "Checking", "currency": "USD", "balance": "1520.37", "org": "Example Bank"},
        {"id": "savings", "name": "Savings", "currency": "USD", "balance": "8200.00", "org": "Example Bank"},
    ]


def list_transactions(account_id, start, end):
    """One account's BOOKED rows with start <= posted < end (Unix seconds).

    Filter on the timestamp, not on the calendar day, and keep the end
    exclusive. Return a row only once it will no longer change: its id, time
    and amount are final. Never return a row from the future, and never one
    with a zero amount (Econumo records it as a failed row).

    id           the bank's stable id, unique within the account, no
                 surrounding spaces. If the bank has none, build one from
                 fields that never change, never from a list position or the
                 time of the request.
    posted       Unix seconds, a whole number above 0.
    amount       signed decimal string, negative = money out.
    payee, description   free text, either may be empty.
    """
    now = int(time.time())
    rows = []
    day = datetime.datetime.fromtimestamp(start, UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    while day.timestamp() < end:
        posted = int(day.timestamp()) + 12 * 3600
        if posted > now:
            break
        row = _demo_row(account_id, day)
        if row and start <= posted < end:
            rows.append({**row, "posted": posted})
        day += datetime.timedelta(days=1)
    return rows


def list_pending(account_id):
    """The holds the bank shows NOW: purchases shown but not booked yet.

    Not cut to any date range. Return [] if the bank has no such data.
    Econumo treats the answer as the whole current list: a hold that is no
    longer returned disappears there.

    id             required, at most 255 bytes. May differ from the id the
                   booked row will get, but must not equal the id of a booked
                   row in the same answer.
    transacted_at  Unix seconds of the purchase, or None when unknown.
    amount         signed decimal string, at most 8 digits after the point.
    payee, description   free text.
    """
    now = datetime.datetime.now(UTC)
    day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    row = _demo_row(account_id, day)
    if not row or now.hour >= 12:
        return []
    return [{**row, "id": "hold-" + row["id"], "transacted_at": int(day.timestamp())}]


_DEMO_CHECKING = [
    ("-4.50", "Corner Coffee", "Card payment"),
    ("-62.18", "Green Grocer", "Card payment"),
    ("-35.00", "City Transit", "Monthly pass top-up"),
    ("-12.99", "Streamly", "Subscription"),
    ("2450.00", "Acme Corp", "Salary"),
]


def _demo_row(account_id, day):
    stamp = day.strftime("%Y%m%d")
    if account_id == "checking":
        amount, payee, description = _DEMO_CHECKING[day.timetuple().tm_yday % len(_DEMO_CHECKING)]
        return {"id": "checking-" + stamp, "amount": amount, "payee": payee, "description": description}
    if account_id == "savings" and day.day == 1:
        return {"id": "savings-" + stamp, "amount": "100.00", "payee": "Transfer", "description": "Monthly saving"}
    return None


# ---------------------------------------------------------------------------
# THE PROTOCOL: the two requests Econumo sends. Nothing here knows a bank.
# ---------------------------------------------------------------------------

TOKEN_RULE = re.compile(r"[A-Za-z0-9._~-]{32,}")
ACCESS_USER = "bridge"
# Econumo asks for at most 400 days plus one. The cap only stops a request
# that would page through years of the bank's history.
MAX_RANGE_SECONDS = 500 * 24 * 60 * 60
DIGITS = re.compile(r"[0-9]{1,18}")
MAX_TIME = 253402300799  # 9999-12-31 23:59:59 UTC


def access_password(token):
    """Derived from the token, not stored and not the token itself: the claim
    can be repeated, and the access URL Econumo keeps cannot claim again."""
    return hmac.new(token.encode(), b"bridge-access-v1", hashlib.sha256).hexdigest()


def same(a, b):
    """Constant-time comparison."""
    return hmac.compare_digest(hashlib.sha256(a.encode()).digest(), hashlib.sha256(b.encode()).digest())


def accounts_document(query):
    """The JSON answer of GET /accounts, or None for a malformed range."""
    balances_only = query.get("balances-only") == "1"
    start = end = 0
    if not balances_only:
        raw_start, raw_end = query.get("start-date", ""), query.get("end-date", "")
        if not DIGITS.fullmatch(raw_start) or not DIGITS.fullmatch(raw_end):
            return None
        start, end = int(raw_start), int(raw_end)
        if end < start or end - start > MAX_RANGE_SECONDS or end > MAX_TIME:
            return None
    accounts = []
    errors = []
    for a in list_accounts():
        rows = []
        if not balances_only:
            try:
                for t in list_transactions(a["id"], start, end):
                    rows.append({
                        "id": t["id"], "posted": int(t["posted"]), "amount": t["amount"],
                        "description": t.get("description", ""), "payee": t.get("payee", ""), "pending": False,
                    })
            except Partial as e:
                errors.append(str(e))
            # Holds go out only when asked for, and are not cut to the range.
            if query.get("pending") == "1":
                try:
                    for t in list_pending(a["id"]):
                        hold = {
                            "id": t["id"], "posted": 0, "amount": t["amount"],
                            "description": t.get("description", ""), "payee": t.get("payee", ""), "pending": True,
                        }
                        if t.get("transacted_at"):
                            hold["transacted_at"] = int(t["transacted_at"])
                        rows.append(hold)
                except Partial as e:
                    errors.append(str(e))
        accounts.append({
            "org": {"name": a["org"]}, "id": a["id"], "name": a["name"],
            "currency": a["currency"], "balance": a["balance"], "transactions": rows,
        })
    # "errors" holds warnings for the user (the texts of Partial). It stays
    # empty when all is well: any entry marks the sync as partial and stops
    # Econumo from removing holds that are gone.
    return {"errors": errors, "accounts": accounts}


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "bridge"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    token = ""
    password = ""

    def log_message(self, format, *args):
        # The default log line has the request path, and the claim path is
        # the token. Requests are logged by reply() without it.
        pass

    def reply(self, status, body, content_type="text/plain; charset=utf-8"):
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if getattr(self, "command", None) != "HEAD":
            self.wfile.write(data)
        path = getattr(self, "path", "")
        route = "/claim" if path.startswith("/claim/") else "/accounts" if path.startswith("/accounts") else "other"
        print(f"{self.command or '-'} {route} {status}", file=sys.stderr, flush=True)

    def send_error(self, code, message=None, explain=None):
        # The library's own error page repeats parts of the request.
        self.close_connection = True
        self.reply(code, "error")

    # Error bodies are fixed texts: nothing from the request, the token or
    # the bank's reply ever reaches one.
    def do_POST(self):
        length = self.headers.get("Content-Length", "0")
        if length.isdigit() and 0 < int(length) <= 65536:
            self.rfile.read(int(length))
        elif length != "0":
            self.close_connection = True
        path = urllib.parse.urlsplit(self.path).path
        parts = path.split("/")
        if len(parts) != 3 or parts[1] != "claim" or not parts[2]:
            return self.reply(404, "not found")
        if not same(urllib.parse.unquote(parts[2]), self.token):
            return self.reply(403, "forbidden")
        # The access URL must be on the origin Econumo was configured with,
        # so it is built from the request, not from a setting. Behind a
        # TLS-terminating proxy the scheme comes from X-Forwarded-Proto
        # (first value) and the proxy must pass the original Host.
        proto = self.headers.get("X-Forwarded-Proto", "").split(",")[0].strip().lower()
        scheme = "https" if proto == "https" else "http"
        host = self.headers.get("Host", "")
        if not re.fullmatch(r"[A-Za-z0-9.\-\[\]:]+", host):
            return self.reply(400, "bad request")
        self.reply(200, f"{scheme}://{ACCESS_USER}:{self.password}@{host}")

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path != "/accounts":
            return self.reply(404, "not found")
        if not self.authorized():
            return self.reply(403, "forbidden")
        query = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        try:
            document = accounts_document(query)
        except Exception as err:  # the bank failed: Econumo reads "try again later"
            print(f"bank error: {type(err).__name__}", file=sys.stderr, flush=True)
            return self.reply(502, "bad gateway")
        if document is None:
            return self.reply(400, "bad request")
        self.reply(200, json.dumps(document), "application/json")

    def authorized(self):
        kind, _, value = self.headers.get("Authorization", "").partition(" ")
        if kind.lower() != "basic":
            return False
        try:
            user, _, password = base64.b64decode(value.strip(), validate=True).decode().partition(":")
        except (ValueError, UnicodeDecodeError):
            return False
        return same(user, ACCESS_USER) & same(password, self.password)

    def refuse(self):
        self.close_connection = True
        self.reply(405, "method not allowed")

    do_HEAD = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse


def main():
    token = os.environ.get("BRIDGE_TOKEN", "")
    if not TOKEN_RULE.fullmatch(token):
        sys.exit("BRIDGE_TOKEN must be at least 32 characters from A-Z a-z 0-9 . _ ~ - (try: openssl rand -hex 32)")
    host, port = os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8192"))
    check_settings()
    Handler.token, Handler.password = token, access_password(token)
    Handler.timeout = 30
    server = http.server.ThreadingHTTPServer((host, port), Handler)
    print(f"bridge listening on {host}:{port}", file=sys.stderr, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
