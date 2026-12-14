# The bridge protocol, as Econumo's client exercises it

Derived on 2026-12-13 from the example bridge repository
(https://github.com/econumo/bridge-example: `PROTOCOL.md`, `README.md`, `AGENTS.md`, `main.go`,
`connector.go`, `check/main.go`) and from the Econumo repository
(https://github.com/econumo/econumo, branch `main`): `docs/import-bridges.md`,
`internal/imports/simplefin/client.go` and `event.go` (the client and the row parser Econumo
uses for SimpleFIN and for every bridge), `internal/imports/sync.go`, and the spec
`docs/superpowers/specs/2026-12-08-import-bridges-design.md`. If this disagrees with
`docs/import-bridges.md` or `PROTOCOL.md` of the Econumo version you target, those win.

## Contents

- 1. Shape
- 2. Settings and the token
- 3. Claim
- 4. Accounts: the request
- 5. Accounts: the answer
- 6. Booked rows
- 7. Pending rows (holds)
- 8. Status codes and what the user reads
- 9. Limits and timeouts
- 10. Rules
- 11. Behind a proxy
- 12. What the user pastes
- 13. How this differs from full SimpleFIN
- 14. The checker

## 1. Shape

A bridge is an HTTP server that answers two requests. They are all Econumo ever sends:

1. `POST /claim/<token>` trades the bridge's token for an access URL.
2. `GET <access URL>/accounts` with Basic credentials returns accounts, and transactions when a
   date range is given.

One bridge instance serves one person's bank feed. It needs no database: the access password is
derived from the token, and the bank is read on each request.

## 2. Settings and the token

- `BRIDGE_TOKEN`: the secret the operator sets and each user pastes into Econumo. At least 32
  characters, all from `A-Z a-z 0-9 . _ ~ -`. Refuse to start with any other value. These
  characters never need escaping in a URL, so the token is one path segment and arrives
  unchanged. `openssl rand -hex 32` makes one.
- A port (the example uses `PORT`, default 8192).
- Whatever the bank needs (an API key, a client certificate path), from environment variables.

## 3. Claim

```
POST /claim/<token>
Content-Length: 0
```

The body is empty. Econumo trims what the user pasted and path-escapes it once, so compare the
unescaped path segment. Compare in constant time.

Success: status 200 with the access URL as plain text and nothing else:

```
http://bridge:5f2c...e1@bridge.example.com:8192
```

Econumo accepts any 2xx, reads at most 16 MiB, trims the text, and then requires all of:

- an absolute URL with a user and a password;
- on the same origin as the address the operator put in `ECONUMO_IMPORT_BRIDGES`. Origin means
  scheme, lowercased host and effective port (80 for `http`, 443 for `https` when absent);
- no query and no fragment (not even a bare `?` or `#`).

A path is allowed: Econumo drops a trailing `/` from it and appends `/accounts`. The example and
the starter use no path.

Building the access URL:

- Host and port: the request's `Host` header, not a configured address. Econumo always sends
  the request to the configured host and port, so `Host` is the configured authority.
- Scheme: `https` when the request came over TLS or the first value of `X-Forwarded-Proto` is
  `https` (a chain of proxies sends a comma-separated list), otherwise `http`.
- User: any fixed non-empty name (the example uses `bridge`).
- Password: not the token. Derive it from the token, for example hex of
  HMAC-SHA256 keyed by the token over a fixed string (`bridge-access-v1` in the example). Then
  nothing is stored, the claim can be repeated and always gives the same URL, and the access URL
  Econumo keeps cannot be used to claim again. Use only characters that need no escaping in the
  userinfo part of a URL (hex is fine).

The claim must be repeatable: a user who reconnects pastes the same token again.

Failure:

- Wrong token: 403. Only 403 means "token rejected"; a 401 here reads as "unavailable".
- Anything else that is not 2xx, a network error, or a 2xx whose body Econumo cannot use (for
  example an access URL on another origin): "could not be reached". Nothing is ever sent to an
  off-origin address.

## 4. Accounts: the request

```
GET <access URL path>/accounts?balances-only=1
GET <access URL path>/accounts?end-date=1772427600&pending=1&start-date=1772341200
Authorization: Basic <base64 of user:password from the access URL>
Accept: application/json
```

Econumo moves the user and password out of the URL into the `Authorization` header. Check both
in constant time. This request needs the access password, never the token.

Query parameters (order is not fixed; parse them by name):

| Parameter | Meaning |
|---|---|
| `balances-only=1` | Answer the account list with no transactions. Sent alone: no dates, no `pending`. Econumo uses it to list accounts for mapping. |
| `start-date`, `end-date` | Unix seconds. Sent together on every transaction fetch. Return every booked row with `start-date <= posted < end-date` and no other booked row. The end is exclusive. |
| `pending=1` | Sent on every transaction fetch to a bridge. A bridge must accept it. One that can see the bank's holds adds them to `transactions` with `"pending": true`; one that cannot ignores the parameter. |

About the range:

- Both bounds are the user's local midnights: the start of the first day and the start of the
  day after the last day. They rarely fall on UTC midnight. Example: 1 March 2026 in New York is
  `start-date=1772341200` (05:00 UTC) and `end-date=1772427600`.
- Filter by the timestamp, never by the calendar day.
- The last day is normally the user's today, so `end-date` is usually in the future (tomorrow's
  local midnight). Never return a row that has not happened.
- Econumo's server allows a user at most 400 days between the first and last day, and then adds
  one day for the exclusive end. A bridge may answer 400 to a malformed range or a much longer
  one; the example refuses spans over 500 days, an end before the start, and a negative start.
  Do not cap at exactly 400 days.

## 5. Accounts: the answer

Status 200, JSON, under 16 MiB:

```json
{
  "errors": [],
  "accounts": [
    {
      "org": { "name": "Example Bank" },
      "id": "checking",
      "name": "Checking",
      "currency": "USD",
      "balance": "1520.37",
      "transactions": [
        {
          "id": "checking-20260301",
          "posted": 1772366400,
          "amount": "-4.50",
          "description": "Card payment",
          "payee": "Corner Coffee",
          "pending": false
        }
      ]
    }
  ]
}
```

Econumo reads these fields and ignores everything else.

| Field | Type | Meaning |
|---|---|---|
| `errors` | array of strings | Warnings for the user, listed with the sync's run in Import history. Empty when all is well. Any entry has consequences, see below. |
| `accounts` | array | Always present, also when empty. Return every account on every request: an account missing from an answer is simply not touched by that sync. |
| `org.name` | string | The bank's name. |
| account `id` | string | The bank's stable id for the account. See Rules. |
| `name` | string | The account's name as the user knows it. |
| `currency` | string | ISO 4217 code. Transactions carry no currency of their own; the account's is used. |
| `balance` | string | Decimal, for example `"1520.37"`. Shown when the user maps accounts. |
| `transactions` | array | Always present; empty for `balances-only=1`. |

`errors` is not a place for routine notes. Any entry makes Econumo:

- record the sync as "partial" (or as "failed" when the answer has no accounts at all);
- stop removing holds the bridge no longer returns (section 7).

Use it for a problem the user should see, such as "Card 1234 is temporarily unavailable", while
still returning what could be read. When nothing could be read, answer an error status instead
(section 8).

## 6. Booked rows

| Field | Type | Rule |
|---|---|---|
| `id` | string | Required, not blank. The bank's stable id for the transaction. |
| `posted` | number | Unix seconds, a whole JSON number above 0. Not a string. |
| `amount` | string | Signed decimal matching `-?[0-9]+(\.[0-9]+)?`, not zero. Negative is money out (an expense), positive is income. A JSON number is not accepted. |
| `payee` | string | Free text. May be empty: Econumo then uses the description as the payee text. Cut to 255 characters. |
| `description` | string | Free text. May be empty. |
| `pending` | boolean | `false` or absent for a booked row. |

A booked row that breaks a rule above (blank id, `posted` missing or 0, an amount that is zero
or not a decimal string, a wrong JSON type) is recorded as a failed row in the run and the sync
is marked partial. The other rows still import. The checker does not catch a zero amount.

Return a row as booked only when it will no longer change. Econumo imports a row once and
recognizes it by `(account id, transaction id)` afterwards: a later change to its amount, time or
text is never picked up, and a changed id imports the purchase a second time.

## 7. Pending rows (holds)

Optional. A hold is a purchase the bank shows but has not booked. Econumo shows holds read-only
on the mapped account as "Pending at bank", counts them nowhere, and imports the purchase when
the bank books it.

```json
{ "id": "hold-8841", "posted": 0, "transacted_at": 1772352000, "amount": "-4.50",
  "description": "Card payment", "payee": "Corner Coffee", "pending": true }
```

- Return holds only when the request has `pending=1`, in the same `transactions` array as the
  booked rows. Never with `balances-only=1`.
- Return the holds the bank shows now, whatever the date range. Econumo treats an answer with
  empty `errors` whose range reaches the present as the full list: a hold you stop returning
  disappears from Econumo.
- `id`: required string, not blank, at most 255 bytes. It may differ from the id the booked row
  gets, and the amount may change. Econumo does not pair a hold with its booked row.
- Never return the same id as both pending and booked in one answer.
- `amount`: signed decimal string, at most 8 digits after the point. Zero is accepted for a
  hold (not for a booked row).
- Time: `transacted_at` (Unix seconds, when the purchase was made) if it is a JSON number of at
  least 1, otherwise `posted` under the same rule, otherwise the hold has no time. So `posted`
  may be 0 or absent.
- `payee`, `description`: free text, cut to 255 characters.
- A hold Econumo cannot read (no id, bad amount) is dropped silently. It never becomes a failed
  row.
- Econumo keeps at most 200 holds per mapped account: the newest by time, holds without a time first.

A booked row with `"pending": true` by mistake is treated as a hold and never imported.

## 8. Status codes and what the user reads

`<name>` is the bridge's name in `ECONUMO_IMPORT_BRIDGES`.

| Request | Bridge answers | Econumo tells the user |
|---|---|---|
| claim | 403 | "`<name>` did not accept this token. Check that you copied the current token for `<name>`." |
| claim | any other non-2xx, no answer, unusable body | "`<name>` could not be reached. Try again in a few minutes." |
| accounts | 401 or 403 | "The saved `<name>` connection is not valid. Reconnect `<name>` with a new setup token." |
| accounts | any other non-2xx, no answer, body that is not the JSON above | "`<name>` could not be reached. Try again in a few minutes." |
| accounts | a 3xx redirect | the same "could not be reached": Econumo never follows a redirect |

Choose the status accordingly:

- Wrong token on claim: 403.
- Missing or wrong Basic credentials: 403 (401 works too). This tells the user to reconnect, so
  never use it for a bank outage.
- The bank cannot be reached, or the bank's own credentials expired: an error status such as
  502. Econumo does not retry on its own: a sync runs when the user asks for one, and the next
  one tries again.
- Malformed range: 400.

Error bodies are fixed texts (`forbidden`, `bad gateway`). Econumo does not show them, and they
must hold nothing from the request, the token or the bank's reply.

## 9. Limits and timeouts

- Econumo waits at most 60 seconds for a whole request (10 seconds to connect). A range can be
  30 to 400 days and covers every account in one answer, so a slow bank API needs paging that
  fits, or a short cache inside the bridge.
- Every response is under 16 MiB. A longer claim answer is cut; a longer accounts answer fails
  to parse and reads as "could not be reached".
- Redirects are never followed, and no proxy from Econumo's environment is used.
- The checker allows 2 minutes per request, which is more than Econumo does. Passing the check
  does not prove the 60 second limit is met.

## 10. Rules

- Account ids never change. No leading, trailing or repeated spaces (Econumo collapses runs of
  whitespace), and unique ignoring case.
- Transaction ids never change, have no leading or trailing spaces, and are unique within their
  account. If the bank gives no id, build one from fields that never change (booking date,
  amount, the bank's reference), never from the position in a list or the time of the request.
- A booked transaction keeps its id, time and amount.
- Every booked transaction is inside the requested bounds.
- The same request gives the same booked rows, and a range split in two gives the same rows as
  the whole.
- No response or error text contains a secret. The one exception is the access URL in the claim
  answer.
- No log line contains the token, the access password or the bank's credentials. The claim path
  is the token: a server or proxy that logs request paths logs the token.

## 11. Behind a proxy

If a proxy in front of the bridge terminates TLS, it must send `X-Forwarded-Proto: https` and
pass the original `Host` header. Otherwise the bridge hands out an access URL on another origin
(`http://` instead of `https://`, or an internal host name) and Econumo refuses it as "could not
be reached". The checker's rule "access URL is on the bridge's own origin" catches this when it
is run against the public address.

Give the bridge its own origin. A user can paste a standard setup token whose claim path they
choose, and Econumo will POST to that path on the bridge's origin, so nothing else should live
on that scheme, host and port.

## 12. What the user pastes

Econumo accepts two forms in the bridge's Settings page:

- The bare token (the value of `BRIDGE_TOKEN`). Econumo claims it at `<origin>/claim/<token>`.
  This is the usual form.
- A standard SimpleFIN setup token: the claim URL in Base64, which other SimpleFIN apps expect.
  Econumo uses it only when the URL is on the bridge's configured origin and has no user or
  fragment, and rejects it otherwise without sending anything:

  ```sh
  printf '%s' "https://bridge.example.com/claim/$BRIDGE_TOKEN" | base64
  ```

A pasted value counts as a setup token only when it decodes from Base64 to an absolute URL.
Anything else, including a long hex token that happens to be valid Base64, is a bare token.

## 13. How this differs from full SimpleFIN

- Only the two requests above. Nothing else of the SimpleFIN server specification is used.
- The claim can be repeated. In SimpleFIN a setup token works once.
- `http://` is allowed, because the operator chose the address. SimpleFIN itself must be
  `https://`.
- `pending=1` is sent to bridges only.

## 14. The checker

The example repository ships a checker that sends these requests to a running bridge, in any
language, and prints PASS or FAIL per rule. It needs only Go:

```sh
BRIDGE_TOKEN=<token> go run github.com/econumo/bridge-example/check@latest http://localhost:8192
```

It reads the token from the environment, never prints it, and exits 1 when a rule fails. Its
20 rules: the token's form; claim with a wrong token answers 403; claim with the token answers
200 with one URL that has a user and a password, no query or fragment, the bridge's own origin
and a password that is not the token; the claim can be repeated; accounts without credentials
or with a wrong password answers 403 or 401; `balances-only=1` answers JSON with clean, unique
account ids, names, currencies and decimal balances, and at least one account; a 30-day range
with odd bounds answers valid rows inside its bounds; booked rows are identical between two
requests; the range split in two gives the same rows as the whole; a 400-day range is answered;
a request with `pending=1` is answered; holds have an id and an amount and are not also booked.

It reads real data through the bridge, so run it against your own bank feed. It cannot see that
an id stays the same over weeks, that the bank's amounts are right, that no amount is zero, that
logs are clean, or that answers arrive within 60 seconds. Those stay yours to check.
