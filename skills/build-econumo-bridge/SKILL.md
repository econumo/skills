---
name: build-econumo-bridge
description: Builds Econumo import bridges (small self-hosted services that speak the SimpleFIN protocol so Econumo can pull transactions from a bank it does not support) and checks existing ones for conformance - token claim, access URL, accounts endpoint, date ranges, pending holds, stable ids, errors, security, ECONUMO_IMPORT_BRIDGES setup, local testing. Use whenever the user wants to build, create or scaffold an Econumo bridge, an import bridge, a bank connector or bank adapter for Econumo, a SimpleFIN-compatible service for Econumo, connect a bank or card Econumo or SimpleFIN does not cover, sync bank transactions into a self-hosted Econumo, or debug or review a bridge (failed checker rules, "could not be reached", duplicate or missing imported transactions), even if they never say "bridge".
---

# Build an Econumo import bridge

Econumo (a self-hosted personal finance app) imports bank transactions from SimpleFIN. A bridge
is a small HTTP service the operator runs next to Econumo that speaks the same protocol for
another bank, so Econumo treats it as one more import provider: the user pastes the bridge's
token in Settings, maps the bank's accounts to Econumo accounts, and syncs. Econumo ships no
bank connectors; each bridge is its own small program.

A bridge answers two requests and keeps no state:

1. `POST /claim/<token>` answers the access URL (`http://user:password@host:port`) as plain
   text.
2. `GET /accounts` with that URL's Basic credentials answers JSON: accounts, and for a date
   range their booked transactions, plus the bank's current holds when asked with `pending=1`.

Everything else in a bridge is reading the bank. One instance serves one person's bank feed.

This skill is self-contained. The exact contract is in `references/`; read the file named in
each step before writing that part. Where the skill disagrees with the docs of the Econumo
version you target (`docs/import-bridges.md` in https://github.com/econumo/econumo, and
`PROTOCOL.md` in https://github.com/econumo/bridge-example), the docs win.

| File | Read it when |
|---|---|
| `references/protocol.md` | always: claim, access URL, accounts request and answer, booked rows, holds, status codes, limits, rules, proxy, the checker |
| `references/econumo-behaviour.md` | deciding ids, booked versus pending, currency, `errors`; configuring `ECONUMO_IMPORT_BRIDGES`; explaining what a user will see |
| `references/local-testing.md` | running the bridge: curl, the checker, a real Econumo (browser or API), troubleshooting |
| `assets/bridge.py` | the starter: one Python file, standard library only, the whole protocol plus a made-up bank behind four functions. Run on 2026-12-13 against the example repository's checker (all rules pass) and against an Econumo built from `main` through its API (claim, account list, mapping, two syncs, holds); in Compose with the published v1.9.0 image only the bridge list and the claim were run. The browser flow and a real bank were not run |

## Workflow

### 1. Find out how the bank can be read

Before any code, write down:

- The source: an official API, a personal API token, an Open Banking aggregator, a statement
  export. A bridge runs unattended on each sync, so a source that needs a person each time (an
  SMS code, a captcha) does not fit; say so instead of working around it.
- The bank's credential and how it reaches the bridge: an environment variable, never the code
  or the repository.
- Account id: which field is permanent (not the display name, not a masked number that can
  change).
- Transaction id: whether the bank gives a permanent one. If not, which immutable fields make
  one (booking date, amount, the bank's reference). Never a list position or the fetch time.
  One fetch cannot show that an id is permanent: compare the same rows in two fetches taken at
  different times, and distrust an id that follows the row's age or position.
- Booked versus pending: how the bank marks a row as final. Only final rows are transactions.
  A purchase that is authorized but not booked is a hold; declined, reversed and cancelled rows
  and rows of unknown status are left out.
- Time: the timestamp of a booked row, in which timezone, and how to turn it into Unix seconds.
- Sign: which way the bank's amounts point. Econumo wants negative for money out.
- Limits: the bank API's rate limit and how far back it reaches. Econumo asks for 30 days on a
  normal sync and up to 400 days, and waits 60 seconds.

Ask the user for anything on this list you cannot find in the bank's documentation. Do not
guess a bank API.

### 2. Scaffold

The protocol is language-agnostic. Two ready starting points:

- Python, no dependencies: copy `assets/bridge.py`. Its lower half (THE PROTOCOL) is complete;
  replace the functions in its upper half (THE BANK): `check_settings`, `list_accounts`,
  `list_transactions`, `list_pending`.
- Go: copy https://github.com/econumo/bridge-example, keep `main.go` and replace
  `connector.go` (`ListAccounts`, `ListTransactions`, `ListPending`).

In any other language, implement `references/protocol.md` and use the starter as the reference
for the claim, the derived password and the fixed error answers.

Keep it small: one process, no database, no CLI, settings from environment variables only
(`BRIDGE_TOKEN`, `PORT`, the bank's own; refuse to start when a required one is missing).

### 3. The claim

`protocol.md` sections 2 and 3. The starter already does all of it:

- Refuse to start unless `BRIDGE_TOKEN` is at least 32 characters from `A-Z a-z 0-9 . _ ~ -`.
- `POST /claim/<token>`: compare in constant time; wrong token answers 403; right token answers
  200 with the access URL as plain text.
- Build the access URL from the request: scheme from TLS or the first `X-Forwarded-Proto`
  value, host and port from the `Host` header. Never from a configured address: Econumo refuses
  an access URL that is not on the origin its operator configured.
- The password is derived from the token (HMAC), is not the token, and is the same on every
  claim.

### 4. The accounts endpoint

`protocol.md` sections 4 to 7.

- Basic credentials checked in constant time; missing or wrong answers 403.
- `balances-only=1`: every account, empty `transactions`.
- `start-date` and `end-date` (Unix seconds): every booked row with
  `start-date <= posted < end-date`, by timestamp, end exclusive. The bounds are the user's
  local midnights, so they are rarely UTC midnights, and the end is usually tomorrow.
- `pending=1` arrives on every transaction request. Always accept it. Add holds only then, as
  `"pending": true` rows, not cut to the range.
- Accept ranges of at least 402 days (Econumo allows 400 days and adds one for the exclusive
  end; the example caps at 500); answer 400 only to a malformed or longer one.
- `amount` is a signed decimal string, `posted` a whole JSON number, ids are strings.

### 5. Connect the bank

Replace the starter's demo data with the bank calls from step 1.

- Map the bank's fields to the row shape. Put the merchant's name in `payee` and the bank's
  free text in `description`: Econumo's rules and suggestions classify by the payee text.
- Convert amounts and balances to strings without float arithmetic: split the absolute value,
  then put the sign back (`-99` minor units is `"-0.99"`, `1234` is `"12.34"`), with the
  currency's own number of decimals.
- Send ids in one fixed form. If the bank writes the same id in several ways (case, spaces),
  pick one canonical form once and never change it. Row order in the answer does not matter.
- Leave out rows with a zero amount (Econumo records them as failed rows) and rows that are not
  final.
- When the bank fails, raise or return an error so the bridge answers 502 with a fixed text.
  Never answer 401 or 403 for a bank failure: Econumo would tell the user to reconnect.
- Use `errors` only for a problem the user should read while the rest of the answer is good
  (one account or one row that could not be read: leave it out and say so). Any entry marks
  the sync as partial and stops Econumo from clearing holds. In the starter, raise
  `Partial("text for the user")` from `list_transactions` or `list_pending`. Holds that could
  not be read must be reported this way, not answered as an empty list: an empty list with no
  entry tells Econumo the holds are gone. A source that reaches back less far than the
  requested range answers what it has, with no entry.
- A whole request must finish within 60 seconds, for a 30-day range on every sync and for up
  to 400 days after a pause. Page the bank API accordingly.
- Log statuses and error types, never request paths, headers, bank replies or credentials.

`econumo-behaviour.md` explains why each of these matters (sections 7 to 11).

### 6. Security requirements

- The token, the access URL and the bank's credential are secrets. They appear in no log line,
  error body, commit, test fixture or message to the user. The claim path is the token, so
  nothing may log request paths (the starter overrides the HTTP library's request log for this
  reason). Check a reverse proxy's access log too.
- Error bodies are fixed texts with nothing from the request or the bank.
- Plain `http://` only on one machine or a private container network. Across a LAN or the
  internet put the bridge behind HTTPS; the proxy must pass `Host` and send
  `X-Forwarded-Proto: https`.
- The bridge has its own origin (scheme, host, port) with nothing else on it, and publishes no
  port beyond what Econumo needs to reach.
- One instance, one person's feed, one token. Whoever has the token reads that feed. Changing
  the token disconnects every user until they paste the new one.
- What Econumo enforces for an operator bridge (pinned origin, no redirects, no proxy, 60
  seconds, 16 MiB) is in `econumo-behaviour.md` section 3. It does not encrypt plain http.

### 7. Check the protocol

Run the bridge, then the checker from the example repository until every rule passes
(`local-testing.md` sections 2 and 3):

```sh
BRIDGE_TOKEN=<token> go run github.com/econumo/bridge-example/check@latest http://localhost:8192
```

It needs only Go and works for a bridge in any language. It cannot see id stability over days,
zero amounts, log contents or the 60 second limit; check those yourself.

### 8. Configure Econumo and test end to end

`econumo-behaviour.md` section 2 and `local-testing.md` sections 4 to 8. Short version: the
operator adds the bridge to Econumo's environment and restarts it:

```ini
ECONUMO_IMPORT_BRIDGES=My Bank=http://bridge:8192
```

This is a line of Econumo's `.env` file. In a shell, quote the value and export it
(`export ECONUMO_IMPORT_BRIDGES="My Bank=http://bridge:8192"`): unquoted, the space splits it.

`Name=URL`, up to 10 entries separated by commas; the URL is an origin with no path and must be
reachable from the Econumo process (inside a container, `localhost` is the container). The user
then opens Settings, the row with the bridge's name, pastes the token, maps accounts and
syncs. Sync twice: the second sync must import nothing. Sync again a day later on real data
before trusting the ids.

## Conformance checklist

Go through every item before calling the bridge done, and say which ones you verified by
running the bridge and which only by reading the code.

- [ ] Refuses to start with a missing, short or oddly charactered `BRIDGE_TOKEN`.
- [ ] Claim: 403 for a wrong token; 200 with one plain-text URL for the right one; constant-time
      comparison; repeatable with the same answer.
- [ ] Access URL: user and password, no query or fragment, built from `Host` and
      `X-Forwarded-Proto`; the password is derived from the token and is not the token.
- [ ] Accounts: 403 (or 401) without or with wrong Basic credentials, and only then.
- [ ] `balances-only=1` lists every account with id, name, ISO currency and a decimal-string
      balance.
- [ ] Account ids are the bank's permanent ids: no leading, trailing or repeated spaces, unique
      ignoring case.
- [ ] Transaction ids are permanent, unique within the account, with no surrounding spaces, and
      do not depend on list position or request time.
- [ ] Booked rows: `start-date <= posted < end-date` by timestamp; identical on a repeated
      request; a range split in two gives the same rows; none from the future; none with a zero
      amount; only rows that are final.
- [ ] `posted` is a whole JSON number above 0; `amount` is a signed decimal string, negative for
      money out, made without float arithmetic.
- [ ] `pending=1` is accepted. Holds, if any, are sent only with it, carry `"pending": true`,
      are the bank's current list whatever the range, and never share an id with a booked row in
      the same answer.
- [ ] A range of 402 days is answered; a malformed range gets 400.
- [ ] Bank failures answer a non-2xx other than 401 and 403 (502), with a fixed text.
- [ ] `errors` is empty unless there is a problem the user should read.
- [ ] Answers arrive within 60 seconds for a 30-day and a 400-day range, and stay under 16 MiB.
- [ ] No token, access password, access URL or bank credential in any log, error body, commit or
      fixture; request paths are not logged.
- [ ] HTTPS in front of the bridge unless it is on the same machine or private network as
      Econumo; behind a proxy, the checker passes through the public address.
- [ ] The checker passes every rule, or it is stated plainly that it was not run.
- [ ] Tested in a real Econumo (`local-testing.md` section 7): connect, map, sync, a second
      sync that imports nothing; or stated plainly that it was not.

## Common mistakes

| Mistake | What happens | Do instead |
|---|---|---|
| Transaction id from a list index, a counter or the fetch time | every sync imports the same purchases again | the bank's id, or one built from immutable fields |
| Returning a row before it is final (authorized, not booked) | Econumo keeps the first version forever; a changed id imports it twice | booked rows only; unbooked ones as holds with `pending=1`, or left out |
| Filtering by calendar day, or an inclusive end | rows missing or doubled at the user's local midnight | `start <= posted < end` on the Unix timestamp |
| Access URL from a configured or hard-coded address | "could not be reached" on connect: wrong origin | build it from `Host` and `X-Forwarded-Proto` |
| Proxy terminates TLS without `X-Forwarded-Proto` or with a rewritten `Host` | the access URL says `http://` or an internal host; Econumo refuses it | pass `Host`, send `X-Forwarded-Proto: https` |
| The token itself as the access password | a leaked access URL can claim again | derive the password (HMAC of a fixed string, keyed by the token) |
| Rejecting or failing on `pending=1` | every sync fails: Econumo always sends it | accept it; ignore it if the bank has no holds |
| Holds sent as booked rows | amounts that later change are frozen; duplicates when the id changes | `"pending": true`, only when asked |
| Holds cut to the date range, or kept after the bank booked them | holds vanish early, or the purchase shows twice | the bank's current holds, whatever the range |
| 401 or 403 when the bank is down | the user is told to reconnect | 502 with a fixed text |
| Routine notes in `errors` | every sync is "partial"; holds never clear | empty unless something is wrong |
| `amount` as a JSON number, `posted` as a string, or a zero amount | failed rows, partial run | decimal string, whole number, skip zero rows |
| Amounts through floating point | `-4.4999999` style amounts, mismatched duplicates | string or integer math |
| Range capped at 400 days or less | long syncs fail: Econumo adds a day for the exclusive end | cap at 500 days like the example, or not at all |
| Default request logging left on | the token (the claim path) lands in the log | log method, route name and status only |
| Bank error text passed into the response | bank details or secrets leak | fixed texts; details to the bridge's own log, without credentials |
| A path in the `ECONUMO_IMPORT_BRIDGES` URL, or an underscore in the host | Econumo stops at boot | an origin only; rename the Compose service with a dash |
| `http://localhost:8192` in the setting while Econumo runs in a container | "could not be reached" | the bridge's service name on a shared network; the bridge listens on all interfaces |
| One bridge for two people's banks | whoever has the token reads both feeds | one instance, token and entry per person |
| Renaming the bridge in the setting | connections hidden until the old name returns | `econumo bridge:rename`, see `econumo-behaviour.md` section 12 |
