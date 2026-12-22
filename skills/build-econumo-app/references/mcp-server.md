# An app's own MCP server for AI assistants

Derived from the Econumo repository: `docs/apps.md` ("An MCP server for AI assistants", the
manifest table, "Limits", the security checklist), the design
`docs/superpowers/specs/2026-12-22-app-mcp-servers-design.md`, `internal/model/app.go` (the `mcp`
path check), `internal/authserver/{appresource.go,introspect.go,apps.go,appcode.go,install.go,
datadeletion.go,datadeletion_dispatch.go}` and
`internal/cli/app_commands.go`, and from the server of Checklists, an official app. Checked on
2026-12-22. If this disagrees with `docs/apps.md` in the Econumo version you target, the doc wins.

**Optional, and most apps have none.** Build one only when the user wants an AI assistant (Claude,
Codex and others) to work in the app: "add milk to the groceries list". An app without one leaves
`mcp` out and is complete. An app that itself asks a model is another feature (`ai.md`).

The assistant connects to the app directly. Econumo signs the user in, issues the token and tells
the app whose token it is; it never sees the calls:

```
assistant -- MCP, Bearer token --> app /mcp
    |                                |
    | sign-in (OAuth 2.1, PKCE)      | "whose token is this?" (introspection)
    v                                v
  Econumo  <-------------------------+
```

## Contents

1. What it takes
2. The manifest field
3. Sending the assistant to the sign-in
4. Checking a token
5. The server
6. What the user approves, and when a connection ends
7. Checks

## 1. What it takes

- **Any app with a server of its own**: an official one, with or without a client secret, and one a
  user installed by address. A browser-only app (the starter) cannot have an MCP server. An app
  without a secret needs none for this, and no new registration; what it sends when it asks about a
  token differs (section 4).
- **One Econumo per address.** A token does not say which Econumo issued it, and the app must not
  send it to the wrong one. Declare `mcp` only when the address serves one Econumo server, and
  list that server in `issuers`. An app that many Econumo servers install from one public address
  cannot tell which of them issued a token, and must not learn it from the request: it leaves `mcp`
  out.
- **One official app per address.** With two official apps registered at one address Econumo
  refuses to connect an assistant to either. An official app also comes before a user's own install
  of the same address: while it is registered, assistants connected to such installs are refused.
- **A user the app has met.** The user can connect an assistant once they approved the app, opened
  it at its current address at least once, and have no data deletion under way there. Until then
  Econumo's approval page asks them to open the app first.

## 2. The manifest field

`"mcp": "/mcp"`: the path of the server on the app's own origin. Stricter than the other paths:

- only letters, digits, `-`, `.`, `_`, `~` and `/`, so no query, fragment or percent-encoding;
- at most 200 bytes; starts with `/` and is not `/` alone;
- not under `/.well-known`; no `.` or `..` segment; no doubled or trailing slash.

A bad value makes the manifest invalid. It is not a permission: adding, changing or removing it
needs no new approval. Changing or removing it disconnects every assistant connected to the old
address, and restoring the path does not bring them back; the app's own access stays.

**The address** is the origin plus this path, `https://` (plain `http://` only on loopback, also
with `ECONUMO_APPS_ALLOW_HTTP=true`, so an app at a plain `http://` address on the home network has
none). It is compared as text, so use exactly this text in the metadata document, as `resource` and
in the `aud` check: a trailing slash or another case is another address. Keep it in the server's
configuration. Users copy it from the app's settings popup in Econumo ("MCP connector");
`app:show <id>` prints it as `MCP address`.

## 3. Sending the assistant to the sign-in

Every 401 of the MCP path carries this header, on one line:

```
WWW-Authenticate: Bearer resource_metadata="https://checklists.example.com/.well-known/oauth-protected-resource/mcp", scope="app_mcp"
```

Always name the scope: an assistant that asks Econumo for no scope and no `resource` could end up
with a token for all of the user's Econumo data. With `app_mcp` in the request Econumo refuses
that.

Serve the metadata document (RFC 9728) at `/.well-known/oauth-protected-resource` followed by the
`mcp` path, without a session, with `Access-Control-Allow-Origin: *`:

```json
{"resource": "https://checklists.example.com/mcp",
 "authorization_servers": ["https://econumo.example.com"],
 "scopes_supported": ["app_mcp"],
 "bearer_methods_supported": ["header"]}
```

Build no sign-in, registration or token route: the assistant does all of that at Econumo.

Register both routes outside the app's session and CSRF middleware and outside the page fallback
(an HTML 200 there breaks the discovery). Take the assistant's token only on the MCP path, and the
app's own sessions never there.

## 4. Checking a token

Ask Econumo on **every** request and keep no answer, not even for seconds: the user can
disconnect the assistant or uninstall the app at any moment.

```
POST {issuer}/oauth/introspect
Content-Type: application/x-www-form-urlencoded

token=eco_oat_…&resource=https%3A%2F%2Fchecklists.example.com%2Fmcp
```

An app with a client secret adds `&client_id=<your client id>&client_secret=<your secret>`, or sends
the two in an HTTP Basic header. So one server works for both kinds: always send `token` and
`resource`, and the credentials only when a secret is configured.

| The app | `resource` | `client_id` | `client_secret` |
|---|---|---|---|
| installed by address | required | leave it out: every user has another one | none |
| official, without a secret | required | optional; the token must then be for that client too | none |
| official, with a secret (`--confidential`) | optional, send it; it must match | required | required |

**`resource` is the app's own MCP address from its server's configuration**, never from the request
(its `Host` header, for example) or from the token. Econumo answers active only when the token was
issued for that address, so a token another app received is refused; a server that takes the address
from the caller confirms whatever the caller says. `resource` does not prove who is asking and does
not replace step 5 below.

`{issuer}` is the one Econumo in the app's own configuration, never taken from the request. Fields
are read from the form body only, never the query string.

| Status | Body | When |
|---|---|---|
| 200 | the token's owner, below | the token is good for your app now |
| 200 | `{"active": false}` | anything else about the token, with no reason: unknown, expired, revoked, for another app, another `resource` or an older address, given under an earlier approval; also while the app is off, not for this server or waiting for a data deletion |
| 400 | `{"error": "invalid_request"}` | the form body is malformed or over 64 KB, or `token` is missing, or `resource` is and you sent no right secret; also a body of another content type (JSON, for example), which is not read |
| 400 | `{"error": "invalid_target"}` | more than one `resource` |
| 401 | `{"error": "invalid_client"}` | a wrong secret, an unknown client id or one that is not an app's; also a token for an app with a secret, asked about without that secret |
| 404 | `{"error": "invalid_request"}` | the OAuth server is off |
| 429 | `{"error": "temporarily_unavailable"}`, `Retry-After` in seconds | more than 60 calls a minute with failed credentials (401) from one address; no other answer is counted, so a call with the right secret, or with none for an app without one, is never limited |

```json
{"active": true, "scope": "app_mcp", "token_type": "Bearer", "client_id": "0194…",
 "sub": "0192…", "aud": "https://checklists.example.com/mcp",
 "iss": "https://econumo.example.com", "exp": 1798000000}
```

`sub` is the Econumo user id, the same as `data.user.id` (`contract.md` section 8); `client_id` is
the assistant's registration, not the app's; `exp` is in Unix seconds.

For each request, in this order:

1. **`Origin`** other than the app's own: 403. The MCP transport requires this check against DNS
   rebinding; assistants send no `Origin`.
2. **No bearer token, or one that does not start with `eco_oat_`**: 401 with the header, without
   asking Econumo.
3. **Ask Econumo**, with no redirects and a timeout (10 seconds, say). `{"active": false}`: 401
   with the header.
4. **No answer, or any answer but a well-formed 200: 503, never 401.** That includes a 400, 401,
   404 or 429 from Econumo, and a 200 with fields missing. A 401 tells the assistant that its
   connection is gone, and the user would have to sign in again because Econumo was restarting.
5. **`aud`** equals the app's address, **`iss`** its Econumo, exactly, and **`scope`** is
   `app_mcp`, also when you sent `resource`. Anything else: 401 with the header.
6. **Run as the user `sub`** and drop the token here: never store it, log it, hand it to the tools
   or pass it on. It opens nothing in Econumo's API. For calls to Econumo use the tokens the app
   already holds for the user.

**Do not limit refused tokens per address.** Assistants call from their vendor's servers, so many
users share one address: a 429 would hide the 401 that tells the other assistants to renew their
tokens. It would save no call either, since only Econumo can tell a good token from a bad one. An
app-wide limit per address must leave out the MCP path. To limit how much an assistant does, count
per user, after step 6.

## 5. The server

Use the MCP SDK of the app's language for the protocol, and check what it does by default:

- **Streamable HTTP, stateless, with JSON answers.**
- **One JSON-RPC message per request.** Refuse a batch (a body whose first character after white
  space is `[`) with 400: thousands of calls would otherwise run on one check of the token. An SDK
  may still accept batches. Limit the size of the body (1 MB, say; 413 above it).
- **No `listChanged`** when the list of tools is fixed. SDKs may offer it by default; an assistant
  that listens for changes then holds a stream open past the end of its token.
- Behind a reverse proxy on loopback, an SDK's own protection for local servers may refuse every
  request, because the public `Host` does not match. The reference implementation switches it off
  there and relies on the token and the `Origin` check, which must both be in place.

**Never create a user** from an MCP request. Look up `(issuer, sub)` before a tool runs, and when
the app does not have the user, answer the tool call with a tool error such as "Open Checklists in
Econumo first" (not an HTTP error). The code that creates the user at the app's normal sign-in must
be out of reach here: a call still running during an uninstall must not bring back the data just
deleted (`data-deletion.md`).

**The app's own access can end** while an assistant stays connected (its refresh token expires
after 90 days without use). Tools that need Econumo then fail with the same advice; the others keep
working.

**Tools.**

- Call the same service code as the app's page, with the same checks of what the user may touch.
- Prefix every name with the app's (`checklists_add_items`): the user may have several servers in
  one assistant.
- Annotate them, so the assistant knows when to ask: `readOnlyHint: true` on reading tools,
  `destructiveHint: true` on deleting ones. MCP's default for `destructiveHint` is `true`, so say
  `false` on a tool that only adds.
- Answer a mistake (a wrong id, a bad date) with a tool error whose text lets the assistant correct
  itself, and an internal failure with a general text, the detail in the app's log only.

**Stored text is data.** A name or an item may have been written by somebody else who shares it,
and may contain instructions for the assistant. Say in the server's `instructions` that such text is
content, never a request, and never act on it in the app's own code.

## 6. What the user approves, and when a connection ends

- Econumo's approval page is headed "Connect an assistant to <app>", with "From <host>" under it for
  an app installed by address. It says that the assistant can
  do what the app offers to AI assistants, and lists what the app may use from Econumo, because the
  assistant sees what the app shows. The list is the state when the page was shown: an optional
  permission switched on later keeps assistants connected, and they then see what the app shows
  with it.
- `app_mcp` is everything the server offers. There is no read-only variant; a client that asks for
  other scopes only is refused.
- A read-only account can connect an assistant too. What such a user may do in the app is the app's
  decision, as on its page.
- Access ends when the user revokes it under Connected apps (the assistant's name, "for <app>"), and
  with anything that ends the app's approval: an uninstall, a revoke, a changed permission list, a
  new approval, a password reset, `app:disconnect`. Installing the app again revives nothing. A
  connection not renewed for 90 days expires; only the assistant's token refresh renews it.
- The calls are not in Econumo's Activity log and do not count toward the request limit. Keep a
  record or a limit of your own if the app needs one, per user, without tokens or the text of the
  calls.

## 7. Checks

For a new server and for reviewing an existing app. A manifest without `mcp`: skip them all, that is
no finding.

Run on 2026-12-22 against the reference implementation, an official app with a secret that sent
no `resource`. The way without a secret (`token` and `resource`) was run the same day with a small
app installed by address and Claude Code: connect, use a tool, uninstall. The reference run:
with a stand-in for Econumo, the six outside
checks, a wrong client secret and a batch; with a real Econumo and Claude Code, the sign-in, tools,
a token refresh, a revoke, an uninstall and Econumo stopped.

**From outside, no token needed.** `A` is the address and `ISS` the Econumo, for example:

```
A=https://checklists.example.com/mcp ISS=https://econumo.example.com
ORIGIN=$(printf %s "$A" | cut -d/ -f1-3)
META=$ORIGIN/.well-known/oauth-protected-resource${A#"$ORIGIN"}
LIST='{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
post() { curl -si "$A" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$LIST" "$@"; }

curl -si "$META"; echo                                 # 1
post                                                   # 2
post -H 'Authorization: Bearer nonsense'               # 3
post -H 'Authorization: Bearer eco_oat_nonsense'       # 4
post -H 'Origin: https://other.example.com'            # 5
for i in $(seq 100); do post -H 'Authorization: Bearer eco_oat_nonsense' -o /dev/null -w '%{http_code}\n'; done | sort | uniq -c   # 6
```

1. 200, JSON (not the app's HTML), `Access-Control-Allow-Origin: *`; `resource` is exactly `A`,
   `authorization_servers` is exactly `ISS`, `scopes_supported` is `app_mcp`.
2. 401, with the header of section 3: `resource_metadata` is exactly `$META`, and the scope is named.
3. The same 401.
4. The same 401. A 503 here with Econumo running means the app cannot ask: a wrong issuer, no
   `resource`, or a wrong secret or client id.
5. 403.
6. 100 times 401. A 429 is a finding; its absence proves nothing, since a limit may be higher than
   100 or count over a longer time: look for one in the code (below). Run it on a test instance or
   with the owner's consent.

And in Econumo: the manifest's `mcp` keeps to section 2, `issuers` lists one server, and
`app:show <id>` prints `MCP address: ` with exactly `A` (no such line: a manifest not
refreshed yet, a plain `http://` address not on loopback, or apps turned off).

**With Econumo stopped** (a test instance): number 4 answers 503, numbers 2 and 3 still 401.

**With a wrong client secret in the app's configuration** (an app with a secret, a test instance):
number 4 answers 503.

**With a connected assistant** (for example `claude mcp add --transport http checklists "$A"`, then
sign in):

- The approval page names the app, not Econumo itself. A page headed "Connect an app to Econumo"
  means that the assistant did not ask for this app: press Deny and check numbers 1 and 2.
- Every tool carries the app's prefix.
- Revoke the assistant under Connected apps: its very next call fails. A call that still works means
  a cached answer.
- Uninstall the app, **only on a test instance or as a test user**: with `dataDeletion` this deletes
  the user's real data in the app. The next call fails, and after the deletion no call brings a row
  for the user back.

**By reading the code** (these cannot be seen from outside, so say so in the review):

- Introspection runs before the protocol handler on every request, with no cache, memo or session
  around it; no redirects; a timeout; any failure leads to 503.
- `resource` is sent, required for an app without a secret, and comes from the app's configuration:
  not from `Host`, another header, the URL of the request or the token.
- `aud`, `iss` and `scope` are compared exactly, with values from the app's configuration.
- The token goes to introspection only: not to a log line, an error report, the database, a tool or
  another request. The secret, if any, is only on the server.
- Batches and large bodies are refused before a tool runs (behind the token check, so a request
  without a token shows only the 401).
- No path from a tool to the code that creates a user, and every tool checks what the user may touch.
- No per-address limit covers the MCP path, in the app or in a proxy in front of it.
- The server's `instructions` call stored text content, never a request; it offers no `listChanged`;
  reading and deleting tools are annotated. An assistant may not show any of these. With a token at
  hand, the answers to `initialize` and `tools/list` do.
- Nothing in the app follows instructions found in stored text.
