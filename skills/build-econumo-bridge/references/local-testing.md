# Testing a bridge locally, end to end

Derived on 2026-12-13 from the example bridge repository
(https://github.com/econumo/bridge-example: `README.md`, `PROTOCOL.md`, `compose.example.yml`,
`Dockerfile`, `check/main.go`, `.github/workflows/ci.yml`) and the Econumo repository
(https://github.com/econumo/econumo, branch `main`): `docs/import-bridges.md`,
`docs/full.env.example`, `.env.example`, `docker-compose.yml`,
`internal/imports/api/routes.go`, `internal/model/imports_dto.go`,
`web/src/features/imports/`. The curl and API sequences below were run on that date against the
starter in `assets/bridge.py` and an Econumo built from `main`; the Compose file was started
with the published image (v1.9.0 on that date) and run as far as the claim. If this disagrees with
`docs/import-bridges.md` of the Econumo version you target, the doc wins.

## Contents

- 1. The three levels
- 2. Level 1: curl
- 3. Level 2: the checker
- 4. Level 3: a real Econumo
- 5. What to click
- 6. The same through the API (no browser)
- 7. What to check
- 8. Troubleshooting

## 1. The three levels

1. curl: the bridge answers the two requests at all.
2. The checker from the example repository: the answers follow the protocol.
3. A real Econumo: the user can connect, map, sync and see rows and holds.

Do all three. The first two need nothing but the bridge. Say in your report which levels you
ran.

Use a throwaway token for tests and keep it out of the shell history and the transcript:

```sh
export BRIDGE_TOKEN=$(openssl rand -hex 32)
PORT=8192 python3 bridge.py 2> bridge.log &        # or however your bridge starts
```

A harness that does not keep environment variables between commands can keep the token in a
file readable only by its owner and read it into the variable in each command. Never type the
token itself into a command.

## 2. Level 1: curl

```sh
B=http://localhost:8192

# wrong token: 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/claim/$(printf 'x%.0s' $(seq 40))

# claim: 200 and the access URL (a credential: do not paste it anywhere)
ACCESS=$(curl -s -X POST $B/claim/$BRIDGE_TOKEN)
echo "$ACCESS" | sed 's/:[^:@]*@/:<password>@/'

# no credentials: 403 (or 401)
curl -s -o /dev/null -w '%{http_code}\n' "$B/accounts?balances-only=1"

# account list (curl turns the user and password in the URL into Basic auth)
curl -s "$ACCESS/accounts?balances-only=1"

# a range the way Econumo sends it, with holds
NOW=$(date +%s)
curl -s "$ACCESS/accounts?start-date=$((NOW - 30*86400))&end-date=$((NOW + 86400))&pending=1"

# malformed range: 400
curl -s -o /dev/null -w '%{http_code}\n' "$ACCESS/accounts?start-date=abc&end-date=5"

# as a TLS-terminating proxy would send it: the access URL must start with https://bridge.example.com
curl -s -X POST -H 'X-Forwarded-Proto: https' -H 'Host: bridge.example.com' $B/claim/$BRIDGE_TOKEN \
  | sed 's/:[^:@]*@/:<password>@/'
```

Look at the range answer by eye: ids look stable (not counters), `posted` values are inside the
bounds, amounts are signed strings, no row is in the future, holds carry `"pending": true`, and
no booked amount is zero.

Then look at the bridge's own log: it must not contain the token or the access password.

```sh
grep -c "$BRIDGE_TOKEN" bridge.log                                  # expect 0
grep -c "$(echo "$ACCESS" | sed 's/.*:\([^:@]*\)@.*/\1/')" bridge.log   # the access password: expect 0
```

## 3. Level 2: the checker

It needs Go (any recent version) and nothing else, for a bridge in any language:

```sh
BRIDGE_TOKEN=$BRIDGE_TOKEN go run github.com/econumo/bridge-example/check@latest http://localhost:8192
```

or from a clone of https://github.com/econumo/bridge-example: `go run ./check http://localhost:8192`.

Every line must read PASS and the last line "All rules passed." (exit code 0). A FAIL names the
rule and why. Against a real bank it reads real data, about 400 days of it in one request: run
it against your own feed.

Run it a second time through the public address (the proxy, `https://bridge.example.com`) when
there is one. Only that run can catch a proxy that drops `Host` or `X-Forwarded-Proto`.

What it cannot see is listed in `protocol.md` section 14. No Go at hand: the curl checks above
plus the checklist in `SKILL.md`, and say so.

## 4. Level 3: a real Econumo

You need an Econumo that reads `ECONUMO_IMPORT_BRIDGES` (`econumo-behaviour.md` section 1).

The rule that decides the setup: Econumo's server calls the bridge, the browser never does. The
URL in the setting must be reachable from the Econumo process.

- Econumo as a native process on the same machine: `http://localhost:8192` works.
- Econumo in a container: inside it, `localhost` is the container. Put the bridge in the same
  Compose project and use its service name, and make the bridge listen on all interfaces
  (the starter: `HOST=0.0.0.0`).

A Compose file with both, following the example repository's `compose.example.yml`:

```yaml
services:
  econumo:
    image: ghcr.io/econumo/econumo:latest
    environment:
      DATABASE_URL: sqlite:///app/var/db/db.sqlite
      ECONUMO_ALLOW_REGISTRATION: "true"
      ECONUMO_IMPORT_BRIDGES: My Bank=http://bridge:8192
    ports:
      - "127.0.0.1:8181:80"
    volumes:
      - db:/app/var/db
    depends_on:
      - bridge

  bridge:
    build: .            # the bridge's own Dockerfile
    environment:
      BRIDGE_TOKEN: ${BRIDGE_TOKEN:?set BRIDGE_TOKEN}
      HOST: 0.0.0.0     # the starter listens on loopback unless told otherwise

volumes:
  db:
```

A Dockerfile for the starter:

```dockerfile
FROM python:3-alpine
COPY bridge.py /bridge.py
EXPOSE 8192
USER nobody
ENTRYPOINT ["python3", "/bridge.py"]
```

```sh
export BRIDGE_TOKEN=$(openssl rand -hex 32)
docker compose up -d --build
```

The bridge publishes no port: only the Compose network reaches it. Service names used as host
names may not contain underscores.

If the image does not know the setting (no bridge row in Settings, see Troubleshooting), build
one from Econumo's source and use it as the `image`:

```sh
git clone https://github.com/econumo/econumo
docker build -f econumo/deployment/docker/Dockerfile -t econumo:local econumo
```

Open Econumo at `http://localhost:8181` (the bridge's page needs `https://` or `localhost`) and
create an account.

## 5. What to click

1. Settings. A row with the bridge's name is under SimpleFIN. Open it.
2. Paste the token (the value of `BRIDGE_TOKEN`). Set a passphrase when asked.
3. The bridge's accounts appear with name, bank, currency and balance. Map one to an Econumo
   account in the same currency (create one first if needed). Leave or ignore the others.
4. Sync now. A message reports how many rows were imported and matched, and how many are
   pending at the bank.
5. Open the mapped account: the imported transactions are there, dated in your timezone, and
   holds show as "Pending at bank".
6. Sync now again: nothing new is imported.
7. Import history on the bridge's page lists both runs with their counts and any warnings.

## 6. The same through the API (no browser)

An agent without a browser can drive the same server calls with curl. This is for testing only:
it skips the browser's encryption of the access URL, and the routes are Econumo's internal API,
so read the instance's OpenAPI document at `<econumo>/api/doc.json` if a call is refused.

```sh
E=http://localhost:8181/api/v1
J='Content-Type: application/json'

curl -s -X POST $E/user/register-user -H "$J" \
  -d '{"name":"Test","email":"test@example.test","password":"<a test password>"}'
TOKEN=$(curl -s -X POST $E/user/login-user -H "$J" \
  -d '{"username":"test@example.test","password":"<a test password>"}' \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')
A="Authorization: Bearer $TOKEN"

# the configured bridges: {"items":[{"provider":"bridge:my-bank","name":"My Bank"}]}
curl -s $E/import/get-bridge-list -H "$A"

# claim through Econumo: data.accessUrl
ACCESS=$(curl -s -X POST $E/import/claim-setup-token -H "$A" -H "$J" \
  -d "{\"setupToken\":\"$BRIDGE_TOKEN\",\"provider\":\"bridge:my-bank\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"]["accessUrl"])')

# the connection. The real app stores the access URL encrypted in the browser; the server
# only checks the "v1:" prefix, so a placeholder is enough for a test.
SRC=$(curl -s -X POST $E/import/create-source -H "$A" -H "$J" \
  -d '{"provider":"bridge:my-bank","name":"My Bank","credentialCiphertext":"v1:test"}' \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"]["item"]["id"])')

# the bridge's accounts as Econumo read them
curl -s -X POST $E/import/list-external-accounts -H "$A" -H "$J" \
  -d "{\"sourceId\":\"$SRC\",\"accessUrl\":\"$ACCESS\"}"

# an Econumo account in the bridge account's currency, then the mapping
CUR=$(curl -s $E/currency/get-currency-list -H "$A" | python3 -c \
  'import sys,json; print([c["id"] for c in json.load(sys.stdin)["data"]["items"] if c["code"]=="USD"][0])')
ACC=$(curl -s -X POST $E/account/create-account -H "$A" -H "$J" \
  -d "{\"name\":\"Checking\",\"currencyId\":\"$CUR\",\"balance\":\"0\",\"icon\":\"wallet\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["data"]["item"]["id"])')
curl -s -X POST $E/import/link-account -H "$A" -H "$J" \
  -d "{\"sourceId\":\"$SRC\",\"externalAccountId\":\"checking\",\"accountId\":\"$ACC\",\"externalName\":\"Checking\"}"

# sync the last 30 days; X-Timezone decides the day boundaries Econumo asks the bridge for
curl -s -X POST $E/import/sync-source -H "$A" -H "$J" -H 'X-Timezone: America/New_York' \
  -d "{\"sourceId\":\"$SRC\",\"accessUrl\":\"$ACCESS\",\"startDate\":\"$(python3 -c 'import datetime; print(datetime.date.today() - datetime.timedelta(30))')\"}"

# the holds Econumo stored
curl -s $E/import/get-pending-transaction-list -H "$A"
```

The sync answer's `data.run` has `status` (`completed`, `partial`, `failed`), `importedCount`,
`matchedCount`, `queuedCount`, `skippedCount`, `failedCount` and `errors`; `data.pendingCount`
is the number of holds stored. With the starter's demo bank, one mapped account and a 30-day
range, the first sync answered `completed` with 31 imported, 1 queued (the row of the unmapped
account) and 1 pending; the second answered `completed` with 0 imported.

## 7. What to check

- [ ] A wrong token shows "did not accept this token"; the right one connects.
- [ ] Every bank account is listed once, with the right name, currency and balance.
- [ ] The first sync's run is "completed", with no failed rows and no warnings you did not
      intend.
- [ ] Imported transactions have the right sign (expenses are expenses), amount, day and payee
      text. Check a few against the bank's own app.
- [ ] A second sync of the same range imports nothing and matches nothing new.
- [ ] A sync on the next day imports only the new rows. This is the test of stable ids: run it
      on real data at least once before trusting the bridge.
- [ ] Holds, if the bridge returns them, show as pending, and a hold that the bank has booked
      is gone after the next sync while its booked row is imported once.
- [ ] Stopping the bridge and syncing shows "could not be reached", not "reconnect".
- [ ] The bridge's log and Econumo's log hold no token, access password or bank credential.

## 8. Troubleshooting

| What you see | Cause | Fix |
|---|---|---|
| Econumo stops at boot with `ECONUMO_IMPORT_BRIDGES: entry N: ...` | the entry breaks a rule: a path in the URL, an underscore in the host, a bad name, a duplicate id or origin, a trailing comma | fix the entry (`econumo-behaviour.md` section 2) |
| No bridge row in Settings; `get-bridge-list` is empty or 404 | the setting did not reach the process (not restarted, wrong `.env`), or this Econumo has no bridges, or it is the desktop app | restart with the setting; use a version that has it |
| "did not accept this token" | the bridge answered 403 to the claim: another token than its `BRIDGE_TOKEN`, or pasted with a typo | paste the bridge's current token |
| "could not be reached" on connect | Econumo cannot reach the address (container `localhost`, bridge on loopback only, wrong port); or the claim answered an access URL on another origin (proxy without `Host` or `X-Forwarded-Proto`, or a hard-coded address); or a redirect | from the Econumo host or container, `curl -s -X POST <configured URL>/claim/$BRIDGE_TOKEN \| sed 's/:[^:@]*@/:<password>@/'` (with `BRIDGE_TOKEN` set in that shell, never typed into the command; the password is masked) and compare the answer's origin with the setting |
| "The saved connection is not valid. Reconnect" on sync | the bridge answered 401 or 403 to accounts: `BRIDGE_TOKEN` changed, or the bridge uses these statuses for a bank failure | reconnect; answer bank failures with 502 |
| "could not be reached" on sync only | the bank call failed, the answer took over 60 seconds, the body is not the JSON shape or is over 16 MiB, or the bridge refused the range (a cap of 400 days or less) | read the bridge's log; test the same range with curl |
| Run is "partial" with failed rows | booked rows with a zero amount, `posted` 0 or as a string, `amount` as a number, or a blank id | fix the row shape (`protocol.md` section 6) |
| Run is "partial" with a message | the bridge put an entry in `errors` | keep `errors` empty unless there is a real problem |
| Rows are imported twice on a later sync | transaction ids are not stable (built from a list position or the fetch time), or a row was delivered before it was final and came back under a new id | derive ids from immutable fields; deliver only booked rows |
| Accounts show as unmapped again | account ids changed | use the bank's permanent account id |
| A purchase is missing | filtered by calendar day instead of timestamp, an inclusive end bound, or the row sits on a boundary of the user's local midnight | `start <= posted < end` on the timestamp |
| Holds never disappear | `errors` is never empty, or the bridge keeps returning holds the bank has booked | section 10 of `econumo-behaviour.md` |
| Amounts are converted or rows wait in the queue | the account's `currency` differs from the mapped Econumo account's | report the right code; map to an account in that currency |
| "Too many attempts. Try again later." | more than 10 syncs in 15 minutes while testing | wait, or raise `ECONUMO_RATE_LIMIT_SYNC` on the test instance |
| The bridge's page says it needs a secure connection | Econumo is opened over plain http on a host that is not `localhost` | open it at `http://localhost:<port>` or over https |
