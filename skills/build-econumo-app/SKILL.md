---
name: build-econumo-app
description: Builds Econumo embedded apps according to the Econumo app standard (manifest and permissions, silent sign-in handshake, tokens, allowed API routes, launcher text, notifications, AI, service worker and code reset, saved data and opening offline, deleting the user's data on uninstall, an MCP server for AI assistants, security) and checks existing apps against it. Use whenever the user wants to build, create or scaffold an Econumo app, an embedded app, a plugin or an app for Econumo, write or fix an econumo.json manifest or its permissions, make an existing web app (also one with a service worker) embeddable in or open inside Econumo, add Econumo sign-in, notifications, AI or launcher text to an app, make an app open offline inside Econumo, delete a user's data when they uninstall the app or delete their account, let AI assistants use an app over MCP, migrate an app from the old "access" manifest field, or review an app for conformance, even if they never say "embedded".
---

# Build an Econumo embedded app

An Econumo embedded app is a web app on its own origin that Econumo shows in a sandboxed iframe
inside its own window. It is an OAuth client of the Econumo instance with a manifest at
`<origin>/.well-known/econumo.json`. The user approves it once; after that the Econumo page
around the frame (the "shell") hands the app a one-time OAuth code over `postMessage`, the app
redeems it for its own tokens with PKCE, and calls the Econumo JSON API with only the permissions
the user granted. The shell never holds the app's tokens and never forwards its API calls.

This skill is self-contained. The exact contract is in `references/`; read the file named in each
step before writing that part. When the Econumo source is at hand, `docs/apps.md` in the version
you target is the authority and wins over anything here.

| File | Read it when |
|---|---|
| `references/contract.md` | always: manifest and permissions, frame, messages, handshake, tokens, API calling, launcher, Econumo's settings popup, limits, saved data and opening offline |
| `references/allowed-routes.md` | choosing permissions and before calling any route |
| `references/notifications.md` | the app sends notifications |
| `references/ai.md` | the app uses AI (official apps only) |
| `references/service-worker.md` | the app has a service worker, caches its code in the browser or opens offline; also before using `failed` |
| `references/data-deletion.md` | the app keeps data about the user on a server (Econumo asks it to delete that data on uninstall and account deletion) |
| `references/mcp-server.md` | AI assistants (Claude, Codex) should work in the app over MCP; any app with a server of its own, and most apps have none |
| `references/local-testing.md` | running the app against a real Econumo |
| `assets/econumo-app.js`, `assets/econumo-app.d.ts` | Econumo's reference client, copied unchanged from `docs/apps/` in the Econumo repo; use it, do not rewrite the protocol |
| `assets/econumo-reset.html` | Econumo's reset page, copied unchanged from `docs/apps/`; an app with a service worker (the starter is one) serves it, as is, at `/.well-known/econumo-reset.html` |
| `assets/app.js`, `assets/index.html`, `assets/sw.js`, `assets/econumo.json`, `assets/logo.svg`, `assets/serve.py` | the minimal browser-only starter, which opens offline; its handshake, API reads, routes, offline open, reconnect, new builds, reset and kill switch were run against a real Econumo in Chromium (notification sends and AI were not; exact list in `local-testing.md`) |

## Workflow

### 1. Decide the app's shape

Write down, before any code:

- **What it shows and does.** One page. Anything the user can set in the app lives in that
  page: Econumo has no settings surface for apps (its own settings popup covers permissions,
  notification switches and Uninstall).
- **Permissions.** The manifest's `permissions` list, with at least `read` or
  `users`. `users` reaches only the user's profile and the people they are connected with:
  choose it alone when the app keeps its own data and only needs to know who is who (a shared
  checklist). `read` reaches every read an app may make, those two included: accounts, folders, budgets, the plan, reports, comments, categories, tags, payees,
  labels, currencies, debts, recurring payments, transactions, import history, import rules and
  suggestions, Econumo's own warnings in the Inbox, settings, user data, connections. `write`
  (needs `read`) adds only transaction writes and budget comments; `import` (needs `read`) only a CSV import, importing or
  retrying queued bank transactions, and importing a deleted one again. No app route edits or
  deletes accounts, categories, tags, payees, labels, budgets, limits, recurring payments, import rules
  or settings; the one way an app creates any of them is a CSV import, which creates the
  accounts, categories, payees, tags and labels its rows name that do not exist yet. List the
  fewest that work (users see one row per permission, and adding one later makes everyone
  approve again). Check every route you plan to call against `references/allowed-routes.md`;
  sharing, sign-in, billing, privacy switches and import-credential routes are closed to
  every app.
- **Notifications or not.** `notifications` in the list, and the user's grant: it is
  optional, on until the user switches it off, and switchable at any time. A browser-only app
  can notify only while open; reminders while closed need a server.
- **AI or not.** `ai` in the list lets an official (operator-registered) app ask the server's
  AI model (`references/ai.md`); an app installed by address cannot list it. Optional like
  `notifications`, and the app must work without it.
- **Where tokens live.** Browser-only (tokens in page memory, public client, simplest) or
  server-backed (the app's server exchanges and keeps tokens per `(issuer, user id)`, needed
  for a client secret, background work, notifications while closed, or data of its own). An app
  that keeps data about the user on its server declares `dataDeletion` and deletes it when
  Econumo asks (step 10).
- **MCP server or not.** Not, unless the user wants AI assistants to work in the app. Any app
  can have one, with or without a client secret; it takes a server of its own that serves one
  Econumo (step 11).
- **Instances served.** One Econumo origin (the usual case: pin it) or many (each issuer is a
  separate tenant from an allowlist).
- **Offline or not.** The starter opens offline, read-only, with the list it last showed: a
  service worker keeps its code and Econumo keeps one saved string. Such an app declares
  `"offline": true`, keeps the worker's scope off `/.well-known/` (so its pages live under a path
  such as `/app/`), serves Econumo's reset page and follows the worker and saved data rules
  (step 9). An app that has nothing to show offline is simpler without: step 2 says what to
  remove.

### 2. Scaffold

The contract is stack-agnostic: any static host or server that serves a manifest, an HTML page
and a module script works. The recommended minimal stack is plain HTML and ES modules with no
build step and no framework:

```
<app>/
  .well-known/econumo.json         manifest (from assets/econumo.json)
  .well-known/econumo-reset.html   Econumo's reset page (assets/econumo-reset.html, unchanged)
  app/index.html                   the page (from assets/index.html)
  app/sw.js                        service worker (from assets/sw.js)
  app/build-1/app.js               handshake, tokens, API, routes, saved data (from assets/app.js)
  app/build-1/econumo-app.js       reference client (assets/econumo-app.js, unchanged)
  logo.svg                         square logo, at most 64 KB
```

Copy those files from this skill's `assets/` directory into the app (and `serve.py` too, for
development), set `ECONUMO_ORIGIN` in `app.js` to the instance's `ECONUMO_URL`, then build the
real UI on top. For development, `python3 serve.py <app-dir> <port> <econumo-origin>` serves it
with the things a host must do: a navigation to an unknown extensionless path under `/app/`
returns `app/index.html` (Econumo opens the frame at `<origin><path>` on reload and deep links)
while a missing script is a 404; every response carries
`Content-Security-Policy: frame-ancestors <econumo-origin>`; `/app/sw.js` is served `no-cache`
and the reset page `no-store`.

The worker serves the cached build, so list every new file in `FILES` in `sw.js`, and with every
deploy raise the build number in three places: the directory's name, `BUILD` in `sw.js` and the
script's address in `index.html`. Upload the directory first, then `index.html`, then `sw.js`
(`service-worker.md` section 5 says why). While you develop, turn on "Bypass for network" in the
browser's developer tools (Application > Service workers) instead.

For an app without offline use, remove `sw.js`, the reset page, `offline` from the manifest and,
in `app.js`, `maintainWorker()`, `readSaved()`, `shown` and the `frame.save` calls. Keep the build
directory, raise its number in its name and in `index.html` only, and drop the comment there that
names `sw.js`. Keep the handling of `online`: the connection can drop in any app. If the app
already shipped with the worker, do not just remove it (step 9, the kill switch).

A framework app (React, Svelte, a server-rendered app) follows the same contract; keep the
reference client as the only handshake code.

### 3. Write the manifest

Required: `version` (`1`), `name` (at most 60 characters), `permissions`, `page`. Optional:
`description` (200), `names`/`descriptions` (keys `de en es fr it nl pl pt ru uk zh`),
`logo`, `icon` (Econumo catalogue name, fallback when there is no logo), `website`,
`issuers` (the Econumo origins a single-instance app works with, so other servers refuse it
cleanly; a courtesy, not a defence), `offline` (`true` only for an app with a service worker, and
what lets it save data in Econumo, step 9; not a permission), `dataDeletion` (the path Econumo
posts to when the user's data must go, step 10; not a permission), `mcp` (the path of the app's own
MCP server, step 11; not a permission, leave it out without one). `permissions` is a list of `read`, `users`, `write`,
`import`, `notifications`, `ai`, each at most once, with at least `read` or `users`; the old `access` and
`"notifications": true` fields no longer exist. All paths: start with one `/`, at most 200
bytes, no `..`, no backslash, no control characters; a path the frame opens (`page`, `route`,
a notification's `path`) is never `/.well-known` or under it; `mcp` is stricter still (a trailing
slash or a query makes the manifest invalid). Field rules and refresh behavior:
`contract.md` section 3. Changing `permissions` or the origin later makes every user approve
again.

### 4. The page and the silent sign-in

Use the reference client; `assets/app.js` shows the whole flow. The rules it implements, which a
custom client must keep (`contract.md` sections 5 to 9):

- `connectEconumoFrame({ trustedIssuers: [ECONUMO_ORIGIN] })`. It sends `ready` after the
  document's `load`, accepts `init` only from `window.parent` at the issuer's own origin, then
  posts only to that origin. Never accept a message from another source or origin, and never
  leave `trustedIssuers` out.
- Recommended, not required: pass `paints: true` and call `frame.painted()` once, right after
  the first render from `init` (and after an error state shown in its place). Econumo keeps the
  frame transparent until then, at most 3 seconds, so the user never sees it empty
  (`contract.md` section 6). Without the flag the frame shows at `init`, as before.
- `await frame.init` gives `issuer`, `clientId`, `userId`, `path`, `language`,
  `theme`, `timezone`, `permissions` (what the user granted), `ai` (`{ask, decisions}`),
  `online` and `saved` (step 9).
  Offer a feature that needs an optional permission only when `init.permissions` lists it.
  Econumo restarts the frame when the granted set changes, so the page starts over with a new
  `init` (keep nothing in memory you cannot rebuild). It rejects with `not_in_econumo`
  outside a frame: show "Open this app inside Econumo".
- `await frame.authorize()` makes a fresh PKCE verifier per attempt (kept only in memory) and
  returns the code for this attempt. `not_approved` means the shell is showing its approval
  screen: do nothing. `offline` is not an error either: wait for `online: true`. It waits 20
  seconds for the code and makes one attempt.
- `frame.on('online', fn)`: the frame stays when the connection drops. On `false`, abandon a
  session start in progress, make no request and disable what writes; on `true`, call
  `authorize()` again, fetch and replace what is shown. A failure while online (a `timeout`, a 5xx)
  brings no such message: offer Try again, as the starter does, and do not retry in a loop.
- `exchangeCode(auth)` posts the form to `{issuer}/oauth/token` with `redirect_uri` equal to the
  app's origin exactly and `client_id` from `init`, no cookies, no Econumo credentials.
- Identity is `data.user.id` from `GET /api/v1/user/get-user-data` after the exchange, keyed with
  the issuer. `init.userId` is only a hint.
- Tokens: in memory (or on your server), never in storage, cookies, URLs or logs, keyed by their
  issuer. Access tokens last 1 hour. Refresh before expiry with a single in-flight refresh
  (`refreshTokens`); the refresh token rotates and replaying an old one revokes the connection,
  so a failed refresh is never retried: call `authorize()` again instead.
- The token's scope is always `app`; what it may do is the user's current grant, read on every
  request.
- The 401 rule: on a 401, renew once (refresh, else `authorize()`) and retry once. A second 401
  is final (route not reached by a granted permission, or the app lost its approval).
- Server-backed: send `{issuer, clientId, code, verifier, redirectUri}` from `authorize()` to
  your server, which checks `issuer` against its allowlist, exchanges (with the secret if
  confidential), refuses redirects and private addresses when calling the issuer, reads
  `get-user-data`, and opens its own session for `(issuer, data.user.id)`.

Only when the app's own code cannot load or start (after `init`), post `frame.failed()`: never
from a running app (step 9 says why).

Navigation inside the frame: keep it client-side. A full document reload repeats the handshake
and loses in-memory tokens. Report each in-app path with `frame.route(path)` (Econumo keeps it
as `?p=` so reload and Back work), render the path in `frame.on('route')`, and render
`init.path` first. Leave history to Econumo (the starter does not push its own entries). Use
`frame.navigate(to)` only for `/`, `/budget`, `/plan`, `/reports`, `/inbox`,
`/account/<uuid>`; open anything else with `target="_blank"`. Apply `theme` (`light`/`dark`)
and `language` from `init` and their messages.

### 5. Call the API

`contract.md` section 10, `allowed-routes.md`, and the instance's OpenAPI document at
`{issuer}/api/doc.json` for bodies. In short: `GET` for reads, `POST` with JSON for writes;
`Authorization: Bearer`, `X-Timezone: <init.timezone>`; no custom headers beyond
`Content-Type`, `Authorization`, `X-Timezone`, `Idempotency-Key` (CORS); the token works only
from a page on the app's own origin or from a server that sends no `Origin` (any other `Origin`
gets 401); the envelope
`{"success", "message", "data"}`; errors keyed by field in `errors`, coded refusals by
`messageCode`; 402 on every `POST` but the launcher and notification routes for a read-only
(trial over) account; no idempotency guard for
apps, so read before repeating a failed write; at most 300 requests per minute per connection
by default (429 with `Retry-After` in seconds, like the other rate limits' 429s); no polling
loops (every request is in the user's activity log).

### 6. Launcher text (optional)

At most 40 characters of plain text under the app's sidebar entry:
`frame.setLauncherText(tokens, text)` stores it for every device
(`POST /api/v1/apps/set-app-launcher`, no permission needed) and updates this tab at once.
Keep it a short status ("3 due"), not marketing. Empty text clears it. Econumo shows it only
while the user allows notifications and keeps **Status text** on, so an app that sets it lists
`notifications` in `permissions`; without the grant the text is stored but never shown, and the
app is not told.

### 7. Notifications (only if the shape needs them)

Read `references/notifications.md` in full. Add `notifications` to `permissions`, and send only
while `init.permissions` lists it; send with
`{id, text, path?, expiresAt?}` (id and text up to 200 characters, plain text; expiry
`YYYY-MM-DD HH:MM:SS` UTC, 7 days by default, at most 30) and clear with `{id}`; one id per
real-world thing; clear it
when the user has seen or done it; 20 sends and 120 clears per minute per user and app; the
answer is always the same empty success; match the refusal on
`messageCode` `authserver.app_notifications_not_approved`, never on text.

### 8. AI (only if the shape needs it, official apps only)

Read `references/ai.md` in full. Add `ai` to `permissions`; the app must be registered by the
operator. Offer AI only when `init.permissions` lists `ai` and `init.ai.ask` (or
`init.ai.decisions`) is true, and keep the app usable without it. `frame.askAI(tokens,
{ system?, prompt, schema? })` returns `{ text }` (with a schema, a JSON string that follows
it; the schema must fit the strict structured-output subset); `frame.makeAIDecision(tokens,
{ state?, questions })` returns yes/no and pick-one `answers`, any of which may be
`{type: "none"}`. Match refusals on `err.code` (`authserver.app_ai_not_approved`, `_unavailable`,
`_off`, `_failed`), honour `err.retryAfter` on a 429 (20 a minute, 300 a day; the 429 carries
`Retry-After`, but treat `retryAfter` as possibly `undefined`), never retry in a loop.
Econumo's AI allowlist does not apply to what the app sends: send only what the request needs.

### 9. Opening offline: the service worker and the saved data

Skip this for an app without a service worker. Two parts: the app's own worker keeps its code,
and Econumo keeps one string of its data, which an app with a worker may use or not.

**The code.** Read `references/service-worker.md` in full; it also covers an existing app that already has a
worker. Declare `"offline": true`, and serve `assets/econumo-reset.html` byte for byte at
`/.well-known/econumo-reset.html` (200, no redirect, `text/html`, `no-store`, the page's
`frame-ancestors`). Then Econumo can clear the app's cached code without running it: on its
own when the app does not start, and on the user's Reset app. Two rules decide whether that
works:

- **No worker's scope includes `/.well-known/`**: a reset page served by a broken worker could
  not remove it. A root-scoped worker (`/sw.js`, scope `/`) breaks this; move the app's pages
  under a path and register a worker at a new address with that scope.
- **The worker script's address is served for good**: a browser keeps a worker whose script
  answers 404, so the address must always be able to serve a worker that removes itself (the
  kill switch).

`frame.failed()` tells Econumo the build cannot start (its code does not load, its first render
throws, the server refuses the build). Only then, after `init`, never from a running app: Econumo
removes the frame and the user's unsaved work is lost.

**The data.** Read `contract.md` section 16. `frame.save(string)` replaces the app's one string
(up to 1 MB; 10 MB for all apps together), `frame.save(null)` deletes it, and the next
`init.saved` brings it back as `{data, savedAt}`, online and offline. The rules:

- Save only what the server confirmed, with a schema number inside, and never a token, code or
  verifier. Ignore a string with another schema number.
- `save(null)` at once on a confirmed loss of access to something saved (a 401 after a renewal, a
  403, a deleted or unshared record), never on a network error. A shorter string is not enough:
  Econumo ignores a string from a tab that is not the app's saving one, but takes `null` from any.
  So save the records' ids and compare them with each fresh list, as `load()` in `app.js` does.
- With `online: false`: render `saved`, disable every control that writes, make no API request,
  and leave the worker alone. On `online: true`: `authorize()`, fetch, replace. Econumo accepts a
  string again only after a code delivered since the drop; a token refresh is not enough.
- `save` returning `true` means posted, not stored, and Econumo erases the string on its own
  (sign-out, another user, uninstall, a permission or grant lost, the app turned off): never keep
  anything only there.

### 10. Delete the user's data when Econumo asks (server-backed apps that keep data)

Read `references/data-deletion.md` in full. Skip this for a browser-only app: it keeps nothing
on a server. Declare `"dataDeletion": "<path>"` (path rules of `logo`, no `?` or `#`; not a
permission, no new approval). Econumo then posts `{econumo: 1, type: "delete-user-data", issuer,
clientId, token}` there when a user who connected to the app (exchanged a code) uninstalls it or
has their account wiped. The body names no user and proves nothing. In the same request:

- Confirm at `POST {issuer}/oauth/app-data-deletion` (form `token`, `client_id`), and only at an
  issuer the app already works with, compared exactly (a multi-tenant app: its issuer list, kept
  apart from user rows, through a guard that refuses private addresses); no redirects, HTTPS,
  a short timeout; check the body's `clientId` against your own when you keep one. 200 gives
  `{id, user_id, origin, reason, requested_at}` (`requested_at` in RFC 3339); 400
  `{"error": "invalid_request"}` refuses; 429 `{"error": "temporarily_unavailable"}` with
  `Retry-After` (more than 60 refused calls a minute from one address) or 404 (OAuth server off): answer non-2xx and
  wait for the retry. Refuse with any non-2xx (a 4xx is suggested).
- Refuse unless `origin` equals the app's own origin exactly: that stops another app relaying a
  genuine token it got from its own uninstall.
- Delete everything for `(issuer, user_id)` in one transaction and answer 2xx only after the
  commit, also when nothing was left. Econumo counts a 2xx only if the token was confirmed during
  that attempt; it retries anything else with a new token, so the handler is idempotent.
- Econumo does not sign the user in to the app while a request is open (and the token endpoint
  refuses an earlier code), so all the app holds at that moment predates the event: no cut-off
  to compare. After 15 attempts or 30 days Econumo gives up; sign-in works again and old data
  may remain. Nothing is queued while the OAuth server is off (the desktop app).
- Serve the path outside session auth and outside the SPA catch-all; never log the token or the
  user id.

### 11. An MCP server for AI assistants (only if the shape needs it)

Skip this for an app without one: it is optional, and nothing else depends on it. Otherwise read
`references/mcp-server.md` in full. The user adds the app's address (origin plus the manifest's
`"mcp": "/mcp"`) to Claude or another assistant, signs in with Econumo, and the assistant calls the
app directly with a token only Econumo can explain. Any app can have one, official or
installed by address; the address must serve one Econumo, listed in `issuers`. The rules that are
easy to get wrong:

- No good token: 401 with a `WWW-Authenticate` that names the metadata document and
  `scope="app_mcp"`. Econumo can't be asked, or answers anything but a well-formed 200: 503, never
  401. No limit per address on refused tokens.
- Ask `POST {issuer}/oauth/introspect` on every request and cache nothing. Send `token` and
  `resource`, the app's own MCP address from the server's configuration, never from the request or
  the token; an app with a client secret adds its credentials. Compare `aud`, `iss` and `scope`
  exactly; then drop the token.
- Refuse a foreign `Origin` (403) and JSON-RPC batches (400); offer no `listChanged`.
- Never create a user from an MCP request. Treat stored text as data, never as instructions.
- Tool names carry the app's prefix; reading and deleting tools are annotated as such.

### 12. Settings

There is no settings surface. Econumo's own settings popup for the app (the gear in its header
above the frame, and Settings > Apps) shows what the app may do with a switch for each
optional permission, the notification switches, Open and Uninstall; the app cannot add to it. Put the app's own preferences in its page, for example
behind a route such as `/app/preferences` reported with `route`, so Back works.

### 13. Security requirements

- `frame-ancestors` lists the Econumo origin(s) you trust on every page; HTTPS in production.
- Accept shell messages only from `window.parent`, the pinned origin and shaped
  `{econumo: 1, type}`; post only to that origin.
- `issuer` only if canonical and on your allowlist; users keyed by `(issuer, user id)`.
- A new verifier per `authorize`; verifier, code and tokens never in a URL, storage, cookie or
  log; tokens sent only to the issuer that issued them.
- Render Econumo data as text (`textContent`), never as HTML.
- Data deletion (if declared): confirm only at a known issuer (exact match; a multi-tenant app
  through a private-address guard), no redirects, short timeout; delete only when the
  confirmation's `origin` is the app's own; never log the token or the user id.
- MCP server (if declared): every request's token checked with Econumo, never stored, logged or
  passed on; `resource` from the server's configuration; no user created; the client secret, if
  any, only on the server.
- User-installed apps must be on a public https address (Econumo's SSRF guard refuses private
  ones) unless the operator set `ECONUMO_APPS_ALLOW_HTTP=true`; an operator-registered app may
  always be private or on loopback.
- Logo: PNG served as `image/png` (with the PNG signature) or SVG served as `image/svg+xml`, on
  the app's origin, at most 64 KB.

### 14. Test against a real Econumo

Follow `references/local-testing.md`. Short version: Econumo needs `ECONUMO_APPS=true` (apps are
off by default) and an `ECONUMO_URL` that is an `https://` origin with no path, or
`http://localhost:<port>` for development, opened in the browser at exactly that address.
Official apps are registered by the operator with
`econumo app:register "<name>" --app-url <app origin>` (the app must already be serving its
manifest); `ECONUMO_APPS_USER_INSTALL` controls whether users may also install apps by address,
which needs a public https address unless the operator also set `ECONUMO_APPS_ALLOW_HTTP=true`
(then `http://` and private, LAN or loopback addresses work too). An official app is opt-in:
install it from Settings > Apps > Available apps (or install it for the existing users with
`econumo app:install <id>`). Then open the app from the sidebar (a new app lands in the folder
"Apps", or beside your other apps), click Allow, and run the checks in that file.

## Conformance checklist

Go through every item before calling the app done, and say which ones you verified by running
the app and which only by reading the code.

- [ ] Manifest at `/.well-known/econumo.json`: `version` 1, `name`, `permissions`, `page`; limits
      and path rules hold; no `access` field; `permissions` includes `read` and only the others
      the app's routes need; `ai` only for an official app.
- [ ] Single-instance app: `issuers` lists its Econumo origin(s), and the same origin(s) are in
      `trustedIssuers` and `frame-ancestors`.
- [ ] Every route the app calls is reached by a permission it lists (`allowed-routes.md`), with
      the right method.
- [ ] Features behind an optional permission (`notifications`, `ai`) offered only when
      `init.permissions` lists it; the app works with them off; a frame restart after a
      permission change starts cleanly.
- [ ] The page works when opened at any path it reports (server fallback to the app's HTML).
- [ ] If the app passes `paints: true` (optional): `frame.painted()` called once after the first
      render from `init`, on every path that draws something (the app, its error state).
- [ ] `ready` within 10 seconds of each load and 20 seconds of the frame's creation; works
      after a full Econumo reload and on a deep link.
- [ ] Reference client (or an equivalent) with `trustedIssuers` set; no message accepted from
      another window or origin.
- [ ] Identity from `get-user-data`, never `init.userId`.
- [ ] Exchange with `redirect_uri` = the app's origin, `client_id` from `init`, no cookies; a
      secret, if any, only on the server.
- [ ] Tokens only in memory or on the server, keyed by issuer; never in URL, storage, cookie
      or log; single-flight refresh; no refresh retried after failure.
- [ ] 401 handled once (renew, retry once), then surfaced; `not_approved` and `not_in_econumo`
      handled.
- [ ] `X-Timezone` sent; no custom request headers; envelope `success` checked; errors shown
      from `message`/`errors`, refusals matched on `messageCode` where the route has one.
- [ ] In-app navigation client-side and reported with `route`; Back works; `navigate` only to
      the allowed destinations; no `target="_top"`.
- [ ] Theme and language followed, from `init` and from their messages.
- [ ] Launcher text at most 40 characters, plain text.
- [ ] Notifications (if any): `notifications` in `permissions`, valid id/text/path/expiry, clear
      on done, refusal by `messageCode`, within the rate limits.
- [ ] AI (if any): official app, `ai` in `permissions`, offered per `init.permissions` and
      `init.ai`; refusals handled by `err.code` (`not_approved`, `unavailable`, `off`, `failed`),
      429 by `retryAfter`, no retry loop; reply schema in the strict subset; only the data the
      request needs is sent.
- [ ] Service worker (if any), per `service-worker.md`: `"offline": true`; no worker's scope
      includes `/.well-known/` and no frame path lies under it; the reset page served as is
      (`cmp` with `assets/econumo-reset.html`); the worker script's address never removed (kill
      switch); nothing about the user in a cache (no API answer stored); a missing script
      answers 404, never HTML. No worker: no `offline`.
- [ ] Every deploy (with a worker) raises the build number in all three places: the directory's
      name, `index.html` and `BUILD` in `sw.js` (with a build tool: hashed names and a new file
      list). Nothing reports a forgotten one: without `index.html` or `BUILD`, users keep the old
      build; without the directory, the app is broken for users who have no cached build.
- [ ] Saved data (if any), per `contract.md` section 16: no token, code or verifier in `save`; a
      schema number, another one ignored; only confirmed data saved; `save(null)` on a confirmed
      loss, a saved record missing from a fresh list included, and not on a network error.
- [ ] Offline: with `online: false` every write control is disabled and no network call is made
      (no API request, no `authorize`, no worker registration, update or check); a session start
      in progress is abandoned on `online: false`, the reference client's own calls included (give
      `connectEconumoFrame` a `fetch` that ends with the connection); on `online: true` the app
      calls `authorize()` before its next save.
- [ ] `failed` (if used) only from a build that cannot start, after `init`; never from a running
      app.
- [ ] `Content-Security-Policy: frame-ancestors <Econumo origin>`; HTTPS in production; logo type
      and size right.
- [ ] Data deletion (server-backed app that keeps user data), per `data-deletion.md`:
      `dataDeletion` in the manifest (no `?` or `#`); the handler reachable without a session
      and not answered by the SPA fallback; the token confirmed at
      `{issuer}/oauth/app-data-deletion` in the same request, only at an issuer the app already
      works with (exact match, kept apart from user rows; private addresses refused for a
      multi-tenant app), no redirects, short timeout; `origin` checked against the app's own
      origin exactly; the body's `clientId` checked against the app's own when it keeps one;
      one transaction, 2xx only after the commit, also when nothing was left; anything refused
      answered with a non-2xx;
      a repeated request harmless; no token, user id or body logged. Browser-only app: no field.
- [ ] MCP server (if the manifest has `mcp`), per `mcp-server.md` section 7: one Econumo, listed in
      `issuers`; the metadata document public and exact; 401 with the challenge naming `app_mcp`;
      Econumo asked on every request, nothing cached, with `resource` from the server's own
      configuration (required without a client secret) and the credentials if the app has a secret;
      `aud`, `iss` and `scope` checked exactly; 503 when Econumo can't be asked; no limit per
      address on refused tokens; foreign `Origin` and batches refused; no `listChanged`; no user
      created; the token never stored, logged or passed on; stored text treated as data; tools
      prefixed and annotated.
      No `mcp` in the manifest: nothing to check, and not a finding.
- [ ] Econumo data rendered as text; no tokens or personal data in the app's own logs.
- [ ] Tested in a real Econumo (`local-testing.md` section 5), or stated plainly that it was not.

## Common mistakes

| Mistake | What happens | Do instead |
|---|---|---|
| `ready` and `authorize` sent at script start | first answer lost on the frame's `load` | use the reference client (waits for `load` and `init`) |
| The old `"access": "read"` / `"notifications": true` manifest | no `permissions`: the manifest is invalid and refused | `"permissions": ["read", ...]` |
| `read` listed just for the user's name or the connection list | the approval screen asks for all the user's accounts and transactions | `users` alone |
| `write` listed just to read budgets, the plan or reports | an extra required row the user must accept; nothing gained | `read` reaches every app-allowed read |
| Assuming an optional permission is granted because the manifest lists it | coded 400 (`..._not_approved`) on every call | check `init.permissions`; the user may switch it off |
| `ai` in an app installed by address | install refused (`authserver.app_ai_not_allowed`) | register it as an official app |
| Trusting `init.ai` alone | calls fail after the user turns AI off | handle `app_ai_off` and `app_ai_unavailable` on every call |
| A reply schema with `minLength`, `pattern`, or an object without `additionalProperties: false` | validation error on `schema` | the strict subset (`ai.md`) |
| Retrying AI calls automatically | the minute and day limits run out, each retry asks the model again | retry only on the user's request; honour `Retry-After` |
| `redirect_uri` with a path or trailing slash | `invalid_grant` | the bare origin, e.g. `https://app.example.com` |
| Tokens in `localStorage` or the URL | leak to other documents and logs | memory, or the app's server |
| Two parallel refreshes with one refresh token | replay, connection revoked | one in-flight refresh shared by all callers |
| Retrying the same refresh after a network error | possible replay | `authorize()` again |
| Looping refresh on every 401 | endless requests, activity log spam | renew once, retry once, then surface |
| Trusting `init.userId` | anyone can frame the app with any id | `get-user-data` after the exchange |
| No `trustedIssuers` | any canonical Econumo origin can drive the app | pin the instance origin |
| Full page reloads for in-app links | new handshake and new connection per click | client-side routing plus `frame.route` |
| Server returns 404 for in-app paths | blank frame on reload or deep link | fall back to the app's HTML |
| Custom request header (e.g. `X-Requested-With`) | CORS preflight fails | only the four allowed headers |
| Expecting an `Idempotency-Key` to dedupe writes | duplicate writes on retry | read before repeating a write |
| Matching translated error text | breaks in other languages | `messageCode`, HTTP status, `errors` keys |
| `"path": ""` in a notification | 400 on `path` | omit `path` |
| App on Econumo's own origin, or a user install on a LAN address | refused (the LAN install works only with `ECONUMO_APPS_ALLOW_HTTP=true`) | its own public https origin; operator registration for private addresses |
| `failed` posted from a running app (a missing lazy chunk, an API error) | Econumo removes the frame; unsaved work is lost | `failed` only while the build starts; otherwise keep the input and offer a reload |
| Service worker registered at `/` | its scope includes `/.well-known/`, so a broken worker could serve the reset page | pages under a path such as `/app/`, worker scope `/app/` |
| Worker script removed or 404 when the app drops its cache | browsers keep the old worker and its old code | serve the kill-switch worker at that address for good |
| Reset page rebuilt, minified, redirected or answered by the SPA fallback | Econumo's check fails and the app is stored without `offline`: no reset | serve `assets/econumo-reset.html` as is, 200, `no-store` |
| API answers stored in the worker's cache | the user's data stays in the browser's caches | cache the app's code only; what to show offline goes into `frame.save` |
| Deploying without raising the build number (or not in all three places) | browsers keep the old build (or never install the new one) | the directory, `index.html` and `sw.js` together |
| The same file address in every build | a worker installing during a deploy stores a mix of two builds | a directory or a hashed name per build |
| A failed sign-in or request that only shows an error | the app stays broken until the user reloads Econumo | a Try again control that starts the session again; no automatic retry loop |
| Refreshing tokens on `online: true` instead of `authorize()` | the API works but Econumo ignores every `save` | a new code after every drop |
| `save(null)` on any failed request | a network error wipes the offline copy | only on a confirmed loss: 401 after a renewal, 403, a record gone |
| A shorter string, without `null`, when a saved record is gone | a tab that is not the saving one is ignored, so the old record stays in the browser | `save(null)` first, then the new string |
| Following `navigator.onLine` | the app calls an API that Econumo already knows is unreachable | `init.online` and the `online` message |
| Deleting on the request body alone, or confirming at the body's `issuer` whatever it is | anyone can wipe a user's data, or make the app's server post anywhere | confirm only at a known issuer, then check the answer's `origin` |
| Answering 2xx before the delete commits, or queuing the confirm for later | the data stays after Econumo marks the request done, or the token is dead by then | confirm, delete in one transaction, then answer |
| Data deletion path behind the session middleware or the SPA fallback | 401, a login redirect or the app's HTML: Econumo retries until it gives up | register it on its own, outside both |
| `mcp` in the manifest of a browser-only app, or of one many Econumo servers install from one address | an address is shown that cannot work, or tokens nobody can tell apart | leave it out (`mcp-server.md` section 1) |
| Taking `resource` from the `Host` header or the token | a token another app received is confirmed at yours | the address from the server's own configuration, and still check `aud` |
| Answering an assistant 401 when Econumo is down or refuses the app's question (no `resource`, a wrong secret) | the assistant drops a good connection and the user must sign in again | 503 for anything but a well-formed 200 |
| Caching the introspection answer, or checking the token only when a session starts | a revoked or uninstalled assistant keeps working | ask on every request |
| A 429 for an address that sends bad tokens to the MCP path | users behind the same vendor's address never see the 401 that renews their token | no limit per address there; count per user after the check |
| An MCP call that creates the user when missing | data comes back after an uninstall deleted it | a tool error: open the app in Econumo first |
| Econumo in a port-mapped container, app on the host's `localhost` | manifest fetch fails | native Econumo or host networking (`local-testing.md`) |
