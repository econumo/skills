# What Econumo does with a bridge and its data

Derived on 2026-12-13 from the Econumo repository (https://github.com/econumo/econumo, branch
`main`): `docs/import-bridges.md`, `docs/internals/imports.md`,
`docs/internals/configuration.md`, `docs/full.env.example`, `internal/imports/sync.go`,
`ingest.go`, `matcher.go`, `pending.go`, `accountlink.go`, `provider.go`,
`internal/imports/simplefin/client.go` and `event.go`,
`web/src/features/imports/syncWindow.ts` and `sidebarSync.ts`, and the specs
`docs/superpowers/specs/2026-12-08-import-bridges-design.md` and
`2026-12-09-pending-bank-transactions-design.md`. If this disagrees with
`docs/import-bridges.md` of the Econumo version you target, the doc wins.

## Contents

- 1. Which Econumo
- 2. The setting: `ECONUMO_IMPORT_BRIDGES`
- 3. What Econumo enforces on the network
- 4. Connecting
- 5. Mapping accounts
- 6. Syncing: when, and which dates
- 7. What happens to a booked row
- 8. Matching against existing transactions
- 9. Currency
- 10. Pending rows
- 11. Warnings and run status
- 12. Names, renames, removal, disconnect
- 13. What this means for a bridge author

## 1. Which Econumo

Bridges need an Econumo that reads `ECONUMO_IMPORT_BRIDGES`. In the repository as checked, the
first release tag that contains bridges, pending rows and the 30-day default window is `v1.9.0`,
and the published image `ghcr.io/econumo/econumo:latest` was that version and listed a
configured bridge. The example bridge's README still says no published release has the setting.
For another version, check its release notes or its `docs/import-bridges.md`. An Econumo without the setting shows no bridge row in Settings.
Bridges are not available in the desktop app.

## 2. The setting: `ECONUMO_IMPORT_BRIDGES`

Comma-separated `Name=URL` entries in Econumo's environment (its `.env`), empty by default:

```ini
ECONUMO_IMPORT_BRIDGES=My Bank=http://bridge:8192,City Bank=https://bridge.example.com
```

This is `.env` content. In a shell, quote the whole value and export it: unquoted, the space in
a name splits the assignment.

- At most 10 entries. Spaces around a name or URL are ignored. An empty entry (a doubled or
  trailing comma) stops the server at boot.
- Name: 1 to 32 characters, ASCII letters, digits, spaces and dashes, starting with a letter or
  digit. Users see it as written: the Settings row, the page title, the source name on imported
  transactions.
- Id: the name lowercased with spaces turned into dashes (`City Bank` becomes `city-bank`). Two
  entries may not share an id. Econumo stores each connection under the provider
  `bridge:<id>`, and the id is in the page address (`/settings/bridges/city-bank`).
- URL: an origin only: `http` or `https`, a host name or IP address, an optional port. No path
  other than `/`, no user, password, query or fragment. Host names may not contain underscores,
  so a Compose service named `city_bridge` cannot be used. Two entries may not share an origin.
- Any mistake stops the server at boot with a message such as
  `ECONUMO_IMPORT_BRIDGES: entry 2: has an invalid address`. It names the entry's position and
  never repeats its URL.
- Econumo reads the setting at start: restart it after a change.

Bridges work with SimpleFIN on or off (`ECONUMO_IMPORT_SIMPLEFIN=false` hides only SimpleFIN).

## 3. What Econumo enforces on the network

For an operator bridge, Econumo:

- sends the token the user pastes, and the access URL, only to the configured origin. A claim
  URL or access URL on any other origin is refused before any request is sent;
- always connects to the configured host and port, whatever spelling of the origin a URL used;
- never follows a redirect;
- uses no proxy from its environment;
- allows plain `http://` and private or LAN addresses, with no SSRF check, because the operator
  chose the address. `ECONUMO_IMPORT_ALLOW_PRIVATE_HOSTS` is a SimpleFIN setting and changes
  nothing for bridges;
- verifies TLS certificates normally for `https://`;
- waits at most 60 seconds per request and reads at most 16 MiB.

What it does not do: encrypt anything on plain `http://`. The token (in the claim path) and the
access password (in every accounts request) cross the network in clear text. That is acceptable
on one machine or a private container network; across a LAN or the internet use `https://`.

The access URL is a credential. In Econumo the user's browser encrypts it with a key wrapped by
the user's passphrase; the server stores only the ciphertext and receives the plain URL in the
body of each request that needs it, never keeping or logging it. Treat it the same way in the
bridge, in tests and in bug reports.

## 4. Connecting

Every user of the installation sees a row for every configured bridge in Settings, under
SimpleFIN. Only someone who has the bridge's token can connect. The user opens the row, pastes
the token (or a standard setup token, `protocol.md` section 12), and sets or enters a
passphrase. Econumo sends the claim, then stores the encrypted access URL.

The page needs a secure context: Econumo opened over `https://` or on `localhost`, because the
browser does the encryption.

One connection per user per bridge. Reconnecting claims again with the same token.

## 5. Mapping accounts

Econumo lists the bridge's accounts with `balances-only=1` and shows each one's name, bank
name, currency and balance. The user maps each to an Econumo account they can write to, or
ignores it.

- Rows of an account that is not mapped yet wait in a queue and import when it is mapped.
- Rows of an ignored account are skipped.
- The bridge's `balance` is shown for mapping only. Econumo does not adjust its own balances to
  it.
- The account `id` is the key of the mapping, compared ignoring case after collapsing
  whitespace. If it changes, the bridge appears to have a new, unmapped account and the old
  mapping goes quiet.

## 6. Syncing: when, and which dates

There is no schedule on the server: it cannot read the access URL without the user. A sync runs
when the user asks, from the bridge's page ("Sync now") or from the sidebar's sync button, which
syncs each connection at most once per 10 minutes.

Each sync is one accounts request with `start-date`, `end-date` and `pending=1`
(`protocol.md` section 4). The app picks the first day:

- 30 days before today, or 3 days before the last sync that did not fail when that is earlier;
- never more than 399 days back.

The server refuses more than 400 days between the first and last day. The last day defaults to
the user's today, and the request's `end-date` is the midnight after it, in the user's timezone.

So in normal use a bridge is asked for the same recent month again and again, and after a long
pause for everything since. Rows it has already delivered must come back identical each time.

Syncs are rate limited per user: by default 10 per 15 minutes for SimpleFIN and every bridge
together (`ECONUMO_RATE_LIMIT_SYNC`, `ECONUMO_RATE_LIMIT_WINDOW`); over the limit the user gets
"Too many attempts. Try again later."

A failed fetch (error status, timeout, unreadable JSON) changes nothing stored and is recorded
as a failed run in Import history.

## 7. What happens to a booked row

For each account in the answer, in one database transaction per account:

1. A row whose exact JSON was already stored for this connection is skipped without a trace.
2. The row is parsed (`protocol.md` section 6). A row that cannot be parsed is recorded as a
   failed row; the run becomes partial.
3. A row whose `(connection, account id, transaction id)` was seen before is a duplicate and
   does nothing, even if its amount, time or text changed. This also holds after the user
   deleted the imported transaction: it does not come back until the user chooses "Import
   again".
4. Otherwise the row goes to the mapped account: it adopts a matching transaction (section 8)
   or creates a new one.

What the row becomes:

- Type from the sign of `amount`: negative is an expense, positive is income. The stored amount
  is the absolute value.
- Date: `posted` as wall-clock time in the user's timezone, so the day is the user's local day.
- Payee text: `payee`, or `description` when `payee` is empty, cut to 255 characters. A new
  transaction gets this text as its note. The account owner's import rules match on it (a rule
  may match on `description` instead, when the row has one), and AI suggestions, when enabled,
  read it. A clean merchant name here is what makes categories and payees work.
- The bridge's payee, description, amount and posted time are kept with the import details;
  `description` itself is not written onto the transaction.

The run counts imported, matched, queued, skipped and failed rows, shown in Import history.

## 8. Matching against existing transactions

Before creating a transaction, Econumo looks at the transactions already on the mapped account,
entered by hand or imported by another source, and adopts one instead of creating a duplicate:

- Same type and exactly the same amount, dated within 3 days either side of the row
  (`ECONUMO_IMPORT_MATCH_DAYS`); the closest day wins. A transaction this same connection
  already imported is never a candidate.
- Otherwise, an Apple Wallet tap of the same type dated up to 5 days before the row, whose
  amount is within 20 percent and whose merchant name words all appear in the row's payee and
  description (`ECONUMO_IMPORT_TIP_DAYS`, `ECONUMO_IMPORT_TIP_TOLERANCE`,
  `ECONUMO_IMPORT_TOKEN_MIN_LENGTH`). The tap's amount is then corrected to the bank's.

A hand-entered transfer between two accounts matches the bank's debit on one account and its
credit on the other.

The same applies across feeds: two bridges, or a bridge and SimpleFIN or Apple Wallet, mapped to
one Econumo account do not import the same purchase twice when amounts and days agree.

Consequence for ids: because a connection's own rows are never candidates, a transaction whose
id changed between two syncs is imported twice. Nothing repairs that afterwards.

## 9. Currency

Transactions have no currency field. Each row takes its account's `currency`.

- Same currency as the mapped Econumo account: the amount is used as is.
- Different currency: the amount is converted with Econumo's exchange rate for that date. With
  no rate available the row waits in the queue.
- Once rows of an external account were seen in one currency, mapping it to an Econumo account
  in another currency is refused ("The currency of this imported account does not match the
  selected account.").

Report the account's real ISO 4217 code and amounts in that currency. For a card purchase
abroad, send the amount the bank booked in the account's currency, not the merchant's.

## 10. Pending rows

Only bridges are asked for holds (`pending=1`); plain SimpleFIN never is.

- Holds are a snapshot of the bank's current list, not transactions: they are shown read-only on
  the mapped account as "Pending at bank", cannot be edited or categorized, and count in no
  balance, budget, report or warning.
- Stored only for an account that is mapped (not ignored, not unmapped) to a live Econumo
  account.
- Each reported hold is inserted or updated by `(mapping, hold id)`: amount, texts and time are
  replaced.
- Removal of holds the bridge no longer returns happens only on a complete view: the answer's
  `errors` is empty and the request's `end-date` is not in the past. Then every stored hold that
  was not returned is deleted, whatever its date.
- Any other answer (an `errors` entry, a historical range) only adds and updates. A hold not
  returned for 14 days is dropped regardless.
- At most 200 holds per mapping.
- Econumo never pairs a hold with its booked row. When the bank books the purchase, the bridge
  stops returning the hold and starts returning the booked row; the hold disappears and the
  booked row imports like any other.
- Each connection's page has a "Show pending transactions" switch, on by default. Off only
  hides that connection's holds; syncs still ask for and store them.
- An account missing from an answer, or a failed fetch, leaves its stored holds alone.

A bridge that keeps returning a hold after the purchase was booked makes the user see the
purchase twice (once counted, once pending). A bridge that returns unbooked purchases as booked
rows freezes amounts that later change. Split the two on the bank's own booked or pending
status.

## 11. Warnings and run status

- `errors` empty, all rows readable: the run is "completed".
- Any `errors` entry, any failed row, or a failed account: "partial". The strings are listed
  with the run. Entries are strings (an object with a `message` key is read too); when none of
  them is readable the run shows "The bridge reported a problem with this sync".
- `errors` present and no accounts in the answer: "failed".
- An error status or no usable answer: "failed", and the user reads the message in
  `protocol.md` section 8.

## 12. Names, renames, removal, disconnect

- Econumo keeps each user's connection, mappings, import history and seen-transaction list
  under the bridge's id. Changing a name so that its id changes hides the old connections until
  the old name returns. The operator renames without loss with the CLI command
  `econumo bridge:rename <old name> <new name>` and deletes every user's connection with
  `econumo bridge:delete <name> [--force]`, both with the server stopped; `econumo bridge:list`
  shows configured and stored bridges. Order and details are in the operator guide,
  https://github.com/econumo/econumo/blob/main/docs/import-bridges.md.
- A different bank needs a name with a different id, or a reconnect would reuse the old bank's
  mappings and seen list.
- A user's Disconnect deletes that user's connection, mappings, waiting rows, holds and import
  history. Imported transactions stay. Nothing is revoked at the bridge: to cut access, change
  `BRIDGE_TOKEN` (every user then pastes the new one) or the bank's own credential.
- Changing `BRIDGE_TOKEN` changes the derived access password, so every stored access URL
  starts answering 403 and every user is asked to reconnect.

## 13. What this means for a bridge author

- Stable ids matter more than anything else: an unstable transaction id duplicates
  transactions, an unstable account id drops the mapping.
- Deliver a row as booked only when final. Changes after the first delivery are ignored.
- Expect the same 30-day range on every sync, and up to 400 days after a pause. Answer within
  60 seconds.
- Keep `errors` for real problems; keep it empty otherwise, or holds stop clearing.
- Put the merchant's name in `payee`, the bank's free text in `description`.
- Never send a zero amount as a booked row.
- One instance per person. A second person's bank is a second instance with its own token and
  its own entry in the setting.
