# The Econumo embedded app contract (version 1)

Derived from the Econumo repository: `docs/apps.md` (the developer guide), the reference client
`docs/apps/econumo-app.js` and the reset page `docs/apps/econumo-reset.html` (both copied
unchanged to this skill's `assets/`),
`docs/internals/embedded-apps.md` (permissions, app AI, "Saved data and opening offline"),
`docs/superpowers/specs/2026-11-29-embedded-apps-design.md` (Frontend rules, Hardening rules),
`internal/model/app.go` (`ParseAppManifest`, `ValidAppPath`, limits),
`internal/authserver/manifest_fetch.go` (manifest and logo fetch), `internal/authserver/token.go`
and `usecase.go` (token endpoint, lifetimes), `internal/authserver/oauthhttp/handler.go`,
`internal/web/middleware/{auth.go,middleware.go,appaccess.go}` (scope gate, CORS),
`internal/web/httpx/{envelope.go,errors.go}` (response envelope), and
`web/src/features/apps/{protocol.ts,frameController.ts,AppFrameHost.tsx}` (the shell's side).
Checked on 2026-12-17 (Econumo commit 59697859f), what it says about data deletion on 2026-12-21
and about MCP servers on 2026-12-22. If this disagrees with `docs/apps.md` in the Econumo version you target,
the doc wins.

Notifications are in `notifications.md`, AI in `ai.md`, a service worker and Econumo's reset of
the app's code in `service-worker.md`, deleting the user's data on uninstall in `data-deletion.md`, an app's own MCP server for AI
assistants in `mcp-server.md`; the routes each permission reaches are in
`allowed-routes.md`.

## Contents

1. Prerequisites on the Econumo side
2. Where the app lives
3. The manifest
4. The frame
5. Messages
6. The handshake
7. Where messages come from
8. Identity
9. Tokens
10. Calling the API
11. Launcher text
12. Econumo's settings popup
13. What Econumo records
14. Limits
15. Browser limits
16. Saved data and opening offline

## 1. Prerequisites on the Econumo side

- Apps exist only while the instance's OAuth server is on: `ECONUMO_URL` must be an `https://`
  origin with no path (plain `http://` only on `localhost`, `127.0.0.1` or `[::1]`). That origin
  is the **issuer** the app talks to.
- Embedded apps are off by default: the operator sets `ECONUMO_APPS=true`. While it is off,
  apps are hidden from every user and inert on the server (not listed, opened, refreshed or
  admitted, no CORS answer); nothing is deleted. (`docs/full.env.example`,
  `internal/config/config.go`.)
- Econumo offers apps only in a tab opened at the issuer's origin. A tab opened under another
  address (a LAN IP, say) shows nothing about apps.
- Official ("global") apps are registered by the operator:
  `econumo app:register "<name>" --app-url <origin>` (add `--confidential` for a client secret,
  printed once; an app with an MCP server needs it, `mcp-server.md`). Official apps are opt-in: each user installs one (Getting started's Apps step,
  or Settings > Apps > Available apps) and approves it before first use. The operator's address is
  trusted, so a private or loopback address works. `econumo app:update <id> --refresh` refetches
  the manifest now; `--app-url <origin>` moves the app; `--no-app-url` makes it a plain OAuth
  client again. `econumo app:make-global <id>` makes an app installed by address official.
  `econumo app:install <id> [--notifications] [--ai]` installs and approves an official app,
  once, for the users who exist then and do not have it (in the menu, no approval screen):
  it grants every required permission the manifest lists, and `notifications` and `ai` only
  with their flags (each refused when the manifest does not list it); for those users the
  app's first `authorize()` simply succeeds. Users created later install the app themselves
  and approve it. Each user can still switch `notifications` and `ai` on or off in the app's
  settings popup. A change of the manifest's `permissions` or of the app's origin keeps the
  app installed and makes every user approve it again, so do not rely on a silent first
  `authorize()` across such a change.
- Users install by address (Settings > Apps > Install a custom app) only while
  `ECONUMO_APPS_USER_INSTALL` is on: the address must be `https://` and resolve to a public
  address, unless the operator also set `ECONUMO_APPS_ALLOW_HTTP=true` (then `http://` and
  private, LAN or loopback addresses work too; mixed content still applies in the browser); at
  most 50 installed apps per user. The user approves while installing. An app installed by
  address can never use `ai`.

## 2. Where the app lives

- The app's **origin** is the address the manifest was fetched from. It is not a manifest
  field. It is https, or http only on a loopback host, unless the operator set
  `ECONUMO_APPS_ALLOW_HTTP=true`: then an app a user installs by address may also be on any
  `http://` origin (an operator-registered app keeps the https-or-loopback rule).
- An app on Econumo's own origin is refused. A different port is a different origin.
- Econumo's server fetches the manifest and the logo. For an address a user installs, the fetch
  goes through an SSRF guard: https only, public addresses only, at most 3 redirects and only on
  the same origin, 10-second limit, no proxy. So a user-installed app must be on the public
  internet with a valid certificate, unless the operator set `ECONUMO_APPS_ALLOW_HTTP=true`
  (an instance whose users it trusts). An operator-registered app may always live on a private
  or loopback address.
- The browser must reach the app at the same origin the server fetched (the frame's `src` is
  `<origin><path>`).
- Every in-app path the app can report (see `route`) must load the app's page when requested
  directly: Econumo opens the frame at `<origin><path>` on reload and on deep links. A static
  host needs a fallback to the app's HTML for unknown extensionless paths.
- Recommended: `Content-Security-Policy: frame-ancestors <Econumo origin>` on every page of a
  single-instance app, so no other page can frame it. The app needs no CORS headers and no other
  frame headers for Econumo to frame it or for its calls to Econumo to work.

## 3. The manifest

Serve JSON at `<origin>/.well-known/econumo.json`. Econumo fetches it with
`Accept: application/json` and needs status exactly `200` (its `Content-Type` is not checked;
send `application/json` anyway). The logo, too, must answer `200`.

```json
{
  "version": 1,
  "name": "Savings goals",
  "description": "Goals tracked against your accounts.",
  "permissions": ["read", "notifications"],
  "page": "/",
  "logo": "/logo.svg",
  "icon": "savings",
  "website": "https://goals.example.com/about"
}
```

| Field | Required | Rules |
|---|---|---|
| `version` | yes | `1`; anything else is refused |
| `name` | yes | at most 60 characters after control and format characters are removed; must not end up empty |
| `names` | no | translations of `name`, keyed by language: `de en es fr it nl pl pt ru uk zh`; other keys are dropped; each at most 60 characters |
| `description` | no | at most 200 characters |
| `descriptions` | no | translations of `description`, same keys and limit |
| `permissions` | yes | what the app may do: a list of `read`, `users`, `write`, `import`, `notifications` and `ai`, each at most once, with at least `read` or `users`; see "Permissions" below |
| `page` | yes | path of the app's page |
| `logo` | no | path of a PNG or SVG on the app's origin, at most 64 KB |
| `icon` | no | a name from Econumo's icon catalogue (lowercase, digits, `_`; for example `savings`, `calendar_month`, `restaurant`, `kitchen`, `shopping_cart`, `extension`), shown when there is no logo; an unknown name is dropped silently |
| `website` | no | an `https://` URL (plain `http://` only on loopback), no user info, at most 2048 bytes |
| `issuers` | no | the Econumo origins the app works with: 1 to 10 canonical origins (`https://`, plain `http://` only on loopback; no path, wildcard, user info, query or default port; no duplicates), at most 200 bytes each; absent = any Econumo |
| `offline` | no | `true` or `false` (default `false`; `null` reads as absent, any other value makes the manifest invalid). `true` says the app keeps its code in the browser with a service worker and serves the reset page, so Econumo can clear that code (`service-worker.md`). It is also what lets the app save data and open offline (section 16). Not a permission: changing it needs no new approval. An app without a service worker leaves it out |
| `dataDeletion` | no | a path on the app's origin where Econumo posts data deletion requests when a user who connected to the app uninstalls it or has their account wiped: the path rules of `logo` (it may lie under `/.well-known`) and no `?` or `#`. Not a permission: adding, changing or removing it needs no new approval. Only for an app that keeps user data on a server (`data-deletion.md`) |
| `mcp` | no | path of the app's own MCP server for AI assistants on its origin, for example `/mcp`: only letters, digits, `-`, `.`, `_`, `~` and `/`, at most 200 bytes, not `/` alone, not under `/.well-known`, no `.` or `..` segment, no doubled or trailing slash. Takes effect only for an official app with a client secret; on any other it is stored and does nothing. Not a permission: adding, changing or removing it needs no new approval. An app without such a server leaves it out (`mcp-server.md`) |

- `issuers` makes every Econumo whose own origin is not listed refuse the app cleanly: preview,
  install, approval and `issue-app-code` answer 400 with `messageCode`
  `authserver.app_not_for_server`, and the operator's CLI refuses it too. An instance dropped by
  a refreshed manifest keeps the app listed, but it cannot be opened or approved there; its
  tokens get the frozen 401, the token endpoint refuses its codes and refreshes, its
  notifications are held, and a manifest that lists the instance again restores everything.
  List origins canonically (lower case, no default port, no trailing slash); `init.issuer` is
  already in that form and can be pasted as is.
  It is NOT a security boundary (anyone can copy the manifest; a page can frame the app and
  forge `init`): the enforcement stays `trustedIssuers`, the same issuer check on the app's
  server, and `frame-ancestors`.

- The document is at most 64 KB. Unknown fields are ignored (forward compatible). Control and
  format characters (bidi overrides, zero-width characters) are removed from names and
  descriptions.
- **Path rules** (for `page`, `logo`, `dataDeletion` (which also takes no `?` or `#`), and every path in a `route` message): starts
  with `/`, does not start with `//`, at most 200 bytes, no backslash, no control or format
  character and no line or paragraph separator, no `..` segment, also checked after
  percent-decoding the part before `?` or `#` once and twice. A query string is allowed, except
  in `dataDeletion`.
  A path the frame opens (`page`, `route`, a notification's `path`) may also not be
  `/.well-known` or lie under it, checked the same way; `logo` may. `/.well-known/` belongs to
  Econumo's manifest and reset page, which no frame and no service worker of the app may own.
- **Logo**: Econumo downloads it with the manifest and keeps its own copy; it never loads
  anything from your server to draw its sidebar. An SVG must be served with
  `Content-Type: image/svg+xml`; a PNG with `Content-Type: image/png` AND start with the PNG
  signature. Anything else (or over 64 KB) is ignored and the `icon` is shown. A manifest that
  drops `logo` clears the stored one; a logo that merely failed to download keeps the old copy.
  The logo is shown in an `<img>`, so an SVG's scripts never run; keep it a plain, square image.
- **Refresh**: the manifest is refetched about once a day, on "Check for updates" (user apps)
  and on `app:update --refresh`. A failed or invalid fetch keeps the previous copy. A change of
  name, description, logo, icon or website applies silently. A change of the origin or of
  `permissions` (a name added or removed, an optional one included) revokes the user's
  approval, its codes and every token issued under it at once; the user sees the approval
  screen the next time they open the app. A change of `page` keeps the approval but restarts
  an open frame (section 4). A change of `dataDeletion` applies silently too (`data-deletion.md`). A changed or removed
  `mcp` disconnects the assistants connected to the old address and leaves the app's own access
  alone (`mcp-server.md`). A change of `offline` applies silently; switched off, it also
  makes the app's saved data unusable (section 16).
- **Reset page check**: whenever Econumo fetches a manifest that says `offline: true`, it also
  fetches `<origin>/.well-known/econumo-reset.html`. A definite miss (a status other than 200
  except 408, 429 or 5xx; a redirect; a type other than HTML; no `Econumo app reset` title;
  over 64 KB) stores the manifest as if `offline` were `false`, so Econumo never offers a reset
  that cannot work. No answer, 408, 429 or 5xx keeps the value already held (`false` for a new
  app or a new origin). The rest of the manifest applies either way (`service-worker.md`).

### Permissions

The approval screen shows one row per permission the manifest lists, and the user approves them
in one step.

| Permission | The app may | Required or optional |
|---|---|---|
| `read` | read the user's data: accounts, folders, budgets, the plan, reports, budget comments, categories, tags, payees, labels, currencies and rates, debts, recurring payments, transactions and their CSV export, import history, rules and suggestions, Econumo's own Inbox warnings, settings, user data, the connection list | required when listed |
| `users` | see only the user's profile (`user/get-user-data`) and the people they are connected with (`connection/get-connection-list`, without the shared accounts) | required when listed |
| `write` | add, change, move and delete transactions; add, change and delete budget comments | required when listed |
| `import` | a CSV import, importing or retrying a queued bank transaction, importing a deleted one again | required when listed |
| `notifications` | send the user notifications (`notifications.md`) | optional |
| `ai` | ask the server's AI model with whatever the app sends it (`ai.md`) | optional; official apps only |

- A manifest with an unknown name (`admin`, a typo), a repeated name, neither `read` nor
  `users`, or `write` or `import` without `read` is invalid: Econumo refuses to install it, and a refresh to such a manifest keeps the previous copy. The
  earlier `"access"` and `"notifications": true` fields are gone: they are ignored like any
  unknown field, so a manifest with them and no `permissions` list is invalid.
- Only an official app (one the operator registered or made global) may list `ai`. Preview and
  install by address of a manifest listing it answer "Only official apps can use AI."
  (`authserver.app_ai_not_allowed`), and a refresh of an app installed by address to such a
  manifest is refused the same way.
- A required permission is all or nothing: the user approves every required one the manifest
  lists, or the app does not open.
- An optional permission starts switched on on the approval screen; the user may switch it
  off before allowing. The user can switch it on or off later in the app's settings popup without a new approval: the
  app's tokens keep working and the change applies to their next request. The shell restarts
  the frame whenever the set of granted permissions changes, so a new `init` carries the new
  list (section 4). A permission or grant that is lost takes the saved data with it
  (section 16).
- Ask for the fewest permissions that cover the routes the app calls (`allowed-routes.md`):
  the user sees every row, and a later addition makes every user approve again.

## 4. The frame

- The app opens at `/apps/<id>` in Econumo. `<id>` is the app's client id (the same value as
  `init.clientId`).
- The frame's address is your origin plus a path: the path the app last reported with `route`
  (Econumo keeps it in its own URL as `?p=<path>`, so links, reload and Back work), otherwise
  the manifest's `page`.
- The frame is sandboxed exactly like this:

  ```html
  <iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          referrerpolicy="no-referrer">
  ```

  Scripts, forms, downloads and your origin's storage work. The app cannot navigate the top
  window: a `target="_top"` link fails. Use the `navigate` message for Econumo destinations
  and `target="_blank"` for anything else (the new tab stays sandboxed). No permission-policy
  features (camera, clipboard writes and the like) are delegated.
- Inside the frame your cookies are third-party cookies, which browsers increasingly block or
  partition. Do not depend on them.
- The app must say `ready` within 10 seconds of the frame being created, or the shell replaces
  it with an error and a Try again button. The same 10 seconds start again on every later
  `load` of the frame (your document navigated or reloaded), but the first `ready` is due
  within 20 seconds of the frame being created however often it reloads itself. Online, an app
  with `offline: true` is reset and opened once more before the error shows
  (`service-worker.md`).
- The frame is torn down, and a code in flight dropped, on sign-out, a sign-in change in another
  tab, the app lock, navigating away from the app, a change of the approval, a change of the
  app's origin or `page` path, or a change of the set of granted permissions.
- A lost connection does not tear the frame down: it stays, gets `online: false`, and the same
  document gets `online: true` when Econumo reaches its server again (section 16).
- Permission changes and the settings popup: while the app's settings popup is open the
  granted set is held as it was when the popup opened, whoever changes it; a change counts
  when the popup closes, and only if the set then differs (switched on and back off restarts
  nothing). With the popup closed, a change made in Settings > Apps or on another device or
  tab counts as soon as Econumo sees it. After a permission change a new frame loads at the
  current `?p=` path: what the page held in memory is gone, it gets a new `init` with the new
  `permissions`, and it calls `authorize()` again (its old tokens still work, but the new
  document no longer has them). Otherwise the frame survives changes of `?p=` and the
  settings popup opening and closing over it; Reset app in the popup (apps with
  `offline: true` only) replaces it.
- Econumo draws its own header above the frame (logo, name, a gear that opens Econumo's
  settings popup for the app, see section 12). The
  app sets no title, size or focus; those messages do not exist.

## 5. Messages

Every message is an object `{"econumo": 1, "type": ..., ...}` sent with `postMessage`. The shell
posts only to the app's origin and acts only on messages from the frame's own window with that
origin. A message with an unknown type, a missing field or a bad value is ignored without a
reply. `title`, `resize` and `focus` do not exist.

From the shell to the app:

| Type | Fields | When |
|---|---|---|
| `init` | `issuer`, `clientId`, `userId`, `path`, `language`, `theme` (`"light"` or `"dark"`), `timezone` (IANA name), `permissions` (the names the user granted, as when the frame started), `ai` (`{ask, decisions}`, booleans; see `ai.md`), `online` (boolean, absent reads `true`), `saved` (`{data, savedAt}` or `null`; absent from an older shell; section 16) | after every `ready` |
| `theme` | `theme` | the user switched theme |
| `language` | `language` | the user switched language |
| `route` | `path` | the user moved through Econumo's history (Back/Forward) or opened a link to the app with another path. A `route` the app sent is not echoed back. |
| `code` | `codeChallenge`, `code` | answer to `authorize`; `codeChallenge` echoes the request |
| `code` | `codeChallenge`, `error: "not_approved"` | the user has not approved (or must approve again); the shell then removes the frame and shows its approval screen |
| `code` | `codeChallenge`, `error: "offline"` | `authorize` was posted while `online` is false; answered at once, no code is minted |
| `online` | `online` (boolean) | the shell's connection to the server changed after `init`. On `true`: authorize, fetch and replace what the app shows |

Other refusals (rate limit, a network error) get no `code` reply at all: the app's attempt times
out.

From the app to the shell:

| Type | Fields | Effect |
|---|---|---|
| `ready` | optional `paints: true` | the shell sends `init`. May be posted to `"*"`: it carries nothing secret. With `paints: true` the shell keeps the frame hidden after `init` until `painted` (below). |
| `painted` | none | the app has drawn what `init` gave it: the shell shows the frame. Only after `ready` with `paints: true`; anything else ignores it. |
| `authorize` | `codeChallenge`: base64url (no padding) SHA-256 of a PKCE verifier, exactly 43 characters of `A-Z a-z 0-9 - _` | the shell asks the server for a code and answers with `code` |
| `route` | `path`, optional `replace` (boolean) | Econumo records the app's path in its URL as `?p=`; a new history entry, or a replacement with `replace: true`. The path follows the path rules. |
| `navigate` | `to` | Econumo goes to exactly one of `/`, `/budget`, `/plan`, `/reports`, `/inbox`, `/account/<uuid>` (no query, no fragment, no trailing slash). Anything else is ignored. |
| `launcher` | `text` | the text under the app's sidebar entry, in this tab only, until it reloads. Control and format characters are removed and the text cut to 40 characters; text longer than 1000 characters is ignored; empty text shows none. |
| `save` | `data`: a string of at most 1,048,576 bytes of UTF-8, or `null` | replaces the app's saved data, or deletes it with `null` (section 16). Anything else is ignored. |
| `failed` | none | the app cannot run: its code could not load or start, or its server answered that this build is too old. Only from a build that cannot start, never from an app already running: the shell removes the frame, and whatever the user had not saved is lost (a lazy chunk missing after a deploy is the app's own reload offer). An app with `offline: true` is repaired (`service-worker.md`); any other app gets the error notice with Try again. Only after `init`: before it the app does not know the shell's origin and may not post. |

## 6. The handshake

```
App document                       Econumo shell                     Econumo server
  window "load"
  ready  ───────────────────────►  (posted to "*")
         ◄─────────────────────── init {issuer, clientId, userId, …}
  authorize {codeChallenge} ─────►
                                   issue-app-code (user's session) ─►
                                   ◄──────────────────────────────── code
         ◄─────────────────────── code {codeChallenge, code}
  POST {issuer}/oauth/token  ─────────────────────────────────────────►
         ◄──────────────────────────────────────────────────────────── access_token, refresh_token
  GET {issuer}/api/v1/user/get-user-data  (Bearer access_token) ──────►
```

The shell counts handshake **generations**. A new one starts on a repeated `ready` (a new
document in the same frame) and on every `load` of the frame except the first one when it comes
before any `ready` and with no code request in flight (the normal first page load). Starting a
generation drops any code request in flight and discards its answer. Within a generation at most
one code request is in flight (an `authorize` meanwhile is ignored), each challenge is answered
once, and a duplicate `ready` re-sends `init` without minting a code.

Because a script normally runs before its frame's `load` fires, an app that sends `ready` and
`authorize` at script start loses its first answer. The reference client
(`assets/econumo-app.js`) therefore:

1. sends `ready` only after its window's `load` event (at once when `document.readyState` is
   already `complete`);
2. re-sends `ready` once if no `init` arrived within 2 seconds;
3. sends `authorize` only after it received `init`;
4. waits 20 seconds for the `code` and makes one attempt: the shell ignores a second
   `authorize` while the first request is in flight, so a retry could only cost a code;
5. accepts a `code` whose `codeChallenge` is the call's challenge and resolves with its
   verifier; any other code, and any code after the call settled, is discarded.

A client of your own that sends `ready` before its `load` must send at least one further message
within 10 seconds after the `load`.

**Showing the frame.** The shell shows the frame once it has sent `init`; the app draws that
`init` a frame or a few later, so for a moment the frame is empty (the page's background). To
close that gap, connect with `connectEconumoFrame({ ..., paints: true })` and call
`frame.painted()` once, right after the first render from `init` (the saved data, or a skeleton).
The shell keeps the frame transparent and out of reach of clicks and focus until `painted`, at
most 3 seconds after the first `init`; Econumo's own loader covers a longer wait. Once shown it
stays shown, also across a reload of the document. An Econumo without this support shows the frame
at `init` and ignores `painted`; an app without `paints: true` is shown at `init`.

Reference client API (types in `assets/econumo-app.d.ts`):

- `connectEconumoFrame({ trustedIssuers, shellOrigin?, fetch?, paints? })` returns `frame`.
  `paints: true` adds `paints: true` to `ready`; the app then calls `frame.painted()`.
- `frame.init`: resolves with the `init` fields (`permissions` is `[]` and `ai` is
  `{ask: false, decisions: false}` when the shell sent none; `online` is `true` when an older
  shell sent none, while `saved` then stays absent). Rejects with `not_in_econumo` at once when the
  page is not in a frame, and after 10 seconds without an acceptable `init`; show "Open this app
  inside Econumo" then.
- `frame.authorize({ timeoutMs? })`: resolves with `{issuer, clientId, code, verifier,
  redirectUri}`. Rejects with `not_approved` (the shell shows its approval screen), `timeout`
  (no answer within 20 seconds), `offline` (the shell answered that it is offline, or
  `online: false` arrived while the call waited: the shell forgets a code request in flight when
  the connection drops, so call again after `online: true`),
  `pkce_unavailable` (no `crypto.subtle`: the page is not a secure context, for example Econumo
  framing the app over plain http on a non-loopback host), or `init`'s error. Concurrent calls
  share one promise; calling again later is safe; each request that reaches the server costs one
  code from the rate limit.
- `frame.route(path, { replace })`, `frame.navigate(to)`, `frame.launcher(text)`,
  `frame.failed()`: post the messages above. `failed()` called before `init` arrived is dropped,
  so load the app's code after `await frame.init`, or report the failure once `init` resolved.
- `frame.painted()`: posts `painted` after the next animation frame (or after 100 ms when the
  browser runs none), once per document. A call before `init` is dropped. Call it after the first
  render from `init`, also when the app shows its own error state instead.
- `frame.save(data)`: posts `save` and returns whether it did. `false`, with nothing posted: the
  shell sent no `saved` in `init` (it takes no `save`), or `data` is neither `null` nor a string
  within 1,048,576 bytes of UTF-8. `true` means validated and posted, never stored (section 16).
- `frame.setLauncherText(tokens, text)`: see section 11.
- `frame.askAI(tokens, { system?, prompt, schema? })` and
  `frame.makeAIDecision(tokens, { state?, questions })`: see `ai.md`.
- `setLauncherText`, `askAI` and `makeAIDecision` post with the app's own token to the issuer
  the tokens came from, and reject with `Error('issuer_mismatch')` (nothing sent) when the
  instance framing the app now is not that issuer. A non-2xx answer rejects with an
  `EconumoCallError`: `message` `http_<status>`, `.description` (the envelope's message),
  `.code` (its `messageCode`, `""` when there is none), `.errors` (field errors, `{}` when
  none) and `.retryAfter` (seconds of a 429's `Retry-After` header, else `undefined`; it is
  read only on a 429). A body that is not JSON counts as no body; a network error while
  reading the body rejects with that error, as a failed `fetch` does. None of them
  renews tokens: route them through the app's 401 handling.
- `frame.on('route' | 'theme' | 'language' | 'online', fn)`: returns an unsubscribe function;
  `online` passes a boolean.
- `exchangeCode(auth, { clientSecret?, fetch? })` and `refreshTokens(tokens, { clientId,
  clientSecret?, fetch? })`: section 9. Both return the token answer plus `issuer`, and reject
  with the OAuth `error` code (or `http_<status>`) as the message and `error_description` as
  `err.description`.
- `isCanonicalIssuer(issuer)`.

## 7. Where messages come from

Any page can put your app in a frame and post an `init` to it. The reference client accepts
messages only from `window.parent`, only shaped `{econumo: 1, type}`, and pins the shell's origin
from the first acceptable `init`:

- the `issuer` must be a canonical origin (https, or http on loopback; no path, user info, query
  or default port), and one of `trustedIssuers` when you pass a list. Pass
  `trustedIssuers: ["<your Econumo origin>"]` for one instance, or `trustedIssuers: "any"` for an
  app that really serves many instances. Leaving it out accepts any canonical issuer and logs a
  console warning;
- the `init` must come from the issuer's own origin, or from the one extra origin passed as
  `shellOrigin` (for development setups that frame the app from elsewhere, such as Econumo's own
  frontend dev server).

Every later message must come from `window.parent` with that origin, and the client posts only
to it.

A page can forge `init`, so a server-backed app must treat `issuer` as untrusted input: accept
only a canonical https origin on its allowlist or tenant table, refuse redirects and private
addresses when it calls the issuer, and tie issuer, client id, verifier and the returned code to
one authorization attempt. An app serving many instances keys users by `(issuer, user id)`,
never by user id alone.

## 8. Identity

When the user opens the app, the code is the only proof of who they are. `init.userId` is a hint for showing something
early; anyone framing the app can put any value there. After the exchange, call
`GET {issuer}/api/v1/user/get-user-data` with the access token and use `data.user.id` from the
answer (with `data.user.name`), keyed together with the issuer. The answer also carries the
user's email and options: keep only what the app needs.

The other proof is the confirmation of a data deletion request: its `user_id`, keyed with the
issuer you confirmed at, names the user whose data to delete (`data-deletion.md`). The request
itself names no user.

For a request to the app's own MCP server the proof is `sub` in Econumo's answer about the
token, the same user id (`mcp-server.md`).

## 9. Tokens

Exchange the code at the issuer's token endpoint:

```
POST {issuer}/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code=…&redirect_uri=<your origin>&client_id=<init.clientId>&code_verifier=…
```

- `redirect_uri` is your app's origin exactly (`https://goals.example.com`, no trailing slash,
  no path). `client_id` is `init.clientId` (it differs per Econumo instance). Do not send
  `resource`.
- Send it from your own page or your own server, never with Econumo's session or cookies (the
  reference client uses `credentials: "omit"`, `redirect: "error"` and no `Authorization`
  header). A user-installed app, and an operator app registered without `--confidential`, is a
  public client: no secret. A confidential app adds `client_secret` (form field or HTTP Basic)
  and must therefore exchange on its server, where the secret stays.
- Fields are read from the form body only, never the query string. `/oauth/token` answers
  `Access-Control-Allow-Origin: *`, so a browser page can call it directly.
- Success (200, `Cache-Control: no-store`):
  `{"access_token", "token_type": "Bearer", "expires_in": 3600, "refresh_token", "scope"}`,
  where `scope` is always `app`. What the token may do is the user's current grant of the
  app's permissions, read on every request, not the scope: switching an optional permission
  applies to the tokens the app already holds.
- Errors are RFC 6749 JSON `{"error": "...", "error_description": "..."}`, not Econumo's
  envelope: `invalid_grant` (400: code unknown, used, expired, for another client, wrong
  `redirect_uri` or verifier, approval no longer current, refresh token dead, apps turned off
  on the server; also a code while a data deletion request for the user at your origin is
  open, `data-deletion.md`),
  `invalid_request` (400: a missing field such as `code`, `redirect_uri`, `code_verifier`,
  `refresh_token`, or a form body malformed or over 64 KB; or 404 `not available` while the OAuth server is off), `invalid_client`
  (401: missing or unknown `client_id`, wrong secret), `unsupported_grant_type` (400; also a body
  that is not a form, JSON for example, since no field of it is read),
  `invalid_target` (400: a `resource` other than the server's own, or more than one; an app's
  own exchange never sends it).
- A code lives 2 minutes and works once; a failed exchange burns it (except a refusal while a
  data deletion request is open). Get a new one with `authorize()`.
- Access tokens last 1 hour. Refresh with
  `grant_type=refresh_token&refresh_token=…&client_id=…` (plus the secret for a confidential
  app). The refresh token rotates: keep the new one. Sending an old one again revokes the whole
  connection (only the most recent one, replayed within 60 seconds, is merely refused). So:
  never run two refreshes with the same refresh token (single-flight), and after a refresh that
  failed for an unknown reason (a network error), do not retry it: sign in again with
  `authorize()`.
- A connection unused for 90 days expires.
- Each code exchange is its own connection: every sign-in, so every time the app is opened (in a
  browser-only app), adds one. A user keeps at most 10 per app; the least recently used one
  beyond that is revoked. Connected apps shows an embedded app as one card whatever the number.
  Prefer refreshing over a new `authorize()` while the document lives, except after a lost
  connection: an app that saves data needs a new code then (section 16).
- Keep tokens in memory, or on your server keyed by your own session. Never put tokens, the
  code or the verifier in the frame's URL, `localStorage`, `sessionStorage` or cookies, and never
  log them.
- Store tokens keyed by the issuer that issued them and send them only to that issuer. Another
  instance may frame the app later, and the issuer in its `init` is not the one your stored
  tokens belong to. `exchangeCode` and `refreshTokens` return `issuer` with the tokens, and
  `refreshTokens` refreshes at the issuer the tokens carry.
- A token belongs to the approval it was issued under. Approving the app again (after a
  manifest change, or a reinstall) revokes the earlier tokens; switching an optional
  permission keeps the approval and the tokens.
- **The 401 rule.** An API call answers 401 when the access token expired, when the route is
  not reached by any permission the user granted (`allowed-routes.md`), when the `Origin` is
  wrong, or when the user uninstalled the app, revoked it under Connected apps, reset their
  password, was deactivated, must approve a changed manifest, approved the app again, or the
  operator turned apps off. Handle it once: refresh (or,
  if that fails, `authorize()` again) and retry the call one time. A second 401 is final for
  that call: report it, do not loop. `authorize()` gets a code only while the app is approved;
  otherwise it rejects with `not_approved` and the shell shows the approval screen.

## 10. Calling the API

- Base: `{issuer}/api/v1/<module>/<action>-<subject>`, kebab-case, verb first, lists end in
  `-list`. `GET` for reads, `POST` with a JSON body for every write, deletes included. Request
  and response bodies: the instance's OpenAPI document at `{issuer}/api/doc.json` (public).
- Headers: `Authorization: Bearer <access_token>`; `Content-Type: application/json` on `POST`;
  `X-Timezone: <init.timezone>` for day-boundary math (an app token never changes the user's
  stored timezone). Cross-origin requests may carry only `Content-Type`, `Authorization`,
  `X-Timezone` and `Idempotency-Key` beyond the CORS-safelisted headers (`Accept-Language` is
  safelisted and picks the language of error messages); any other custom header fails the
  preflight. Responses expose `Retry-After` and the request id header.
- CORS: `/api/v1/` answers the origin of every embeddable app while the OAuth server is on.
  Installing or uninstalling in Econumo applies at once; an app registered or changed with the
  CLI may wait up to a minute.
- An app token sent with an `Origin` header other than the app's origin is refused with the
  401. Calls from your server send no `Origin` and are fine.
- An app token's `Idempotency-Key` is ignored: Econumo's replay guard covers only its own
  sessions and full personal tokens. A write retried after a network error may be applied
  twice, so the app must dedupe its own retries: read before you repeat one.
- Writes from an app are ordinary writes: they show on the user's other devices. For a
  read-only (trial over) account every `POST` from an app token answers 402, `ask-ai` and
  `make-ai-decision` included; reads, `set-app-launcher` and the two notification routes still
  work.
- Envelope (frozen):
  - 200: `{"success": true, "message": "", "data": <payload>}`. Lists are usually
    `data.items`.
  - 400 validation: `{"success": false, "message": "Form validation error", "code": 400,
    "errors": {"<field>": ["<message>"]}}`; a refusal with no field has its own `message` and
    `"errors": {}`. Only the routes that add it carry a stable `messageCode` (the two
    notification routes and the two AI routes do; `set-app-launcher` does not). Never match
    translated messages; match a validation error on the `errors` keys.
  - 401: `{"success": false, "message": "Invalid access token", "code": 0, "errors": {}}`
    (`"Access token not found"` when the header is missing or malformed).
  - 402: the account is read-only. 403: `errors` is an empty array `[]`.
  - 429: `"Too many attempts. Try again later."`, with `Retry-After` (seconds): the
    per-connection limit, the launcher, notification and AI limits all send it.
  - 500: `{"success": false, "message", "code": 0, "exceptionType"}`, no `errors`.
- Wire formats: datetimes `"YYYY-MM-DD HH:MM:SS"` with no zone; money amounts are decimal
  strings (`"2450.1"`); ids are UUID strings; flags such as `isArchived` are `0`/`1`.

## 11. Launcher text

Text under the app's sidebar entry, at most 40 characters of plain text. It shows only while
the user has granted `notifications` and keeps **Status text** on under Allow notifications in
the app's settings popup; list `notifications` in the manifest to show it at all. Hidden text
is still stored and accepted, and nothing tells the app it is hidden: it shows again when the
user turns Status text or notifications back on.

- `POST {issuer}/api/v1/apps/set-app-launcher` with `{"text": "3 due"}` and the app's own
  token (no permission needed): stored for this user and app and shown on every device. Control
  and format characters are removed; text over 40 characters is refused with a validation error
  (`errors.text`). Empty text clears it. A token whose approval is gone gets the frozen 401; an
  approval taken away while the request runs can instead answer HTTP 400 "This app needs your
  approval before it can open." with no `messageCode` and an empty `errors`. Handle the 401
  like any other 401 (an expired token answers 401 too): refresh once, then `authorize()`
  (section 9's 401 rule). Only the 400 from this route with an empty `errors` goes straight
  to `authorize()`. Rate limited to 120 per user and app per rate-limit window, and counted
  against the connection's request limit.
- The `launcher` message: this tab only, gone on reload.
- Stored text reaches an already open tab on the shell's next list refresh (up to a minute) or
  on reload; send the `launcher` message as well to change the current tab at once.
  `frame.setLauncherText(tokens, text)` does both (the message only once the server stored the
  text), and sends nothing (rejecting with `issuer_mismatch`) when the instance framing the app
  now is not the tokens' issuer. It uses the `fetch` given to `connectEconumoFrame`: give it one
  that aborts when the connection drops, as the starter does, or a call from before the drop can
  put its old text over a newer one.
- Time-based text ("Dinner tonight") is the app's job to refresh; a server-backed app can push
  it from its server with its stored token.

## 12. Econumo's settings popup

- Apps have no settings surface; a manifest's `settings` key is ignored like any unknown field.
- Econumo's own settings for an app are a popup, opened from the gear in its header above the
  frame (`?settings=1`, the frame stays as it is underneath) and from Settings > Apps: the
  app's name, "Official" or its address, description, an Access list with one row per
  permission the manifest lists except `notifications` (a switch for `ai`), and, when the
  manifest lists `notifications`, a Notifications section: Allow notifications (the
  permission) and, while it is on, Alerts, Badge and Status text. Every switch saves at once.
  Switching a permission there restarts the frame when the popup closes (section 4).
  For an app with `offline: true` the popup also has Reset app (online only), which clears the
  app's code in this browser through its reset page and, over the app, opens it again once the
  popup is closed (`service-worker.md`).
  For an app with an MCP server (`mcp-server.md`) it has an AI assistants section with the
  server's address and a copy button.
  Uninstall and, for a user-installed app, Check for updates are in the app's row menu in
  Settings > Apps. Uninstalling an app the user connected to whose manifest has `dataDeletion`
  also asks the app's server to delete the user's data (`data-deletion.md`). The app cannot read or change any of it.
- Put the app's own preferences in its page (a route of its own, reported with `route`).

## 13. What Econumo records

Every request made with the app's token is logged for the user (Settings > Profile > Security > Activity):
time, app name, action ("Transaction: added"), outcome (done, refused
or failed) and the id of the thing changed where known. Refused requests are recorded too; reads
are summarized per kind and day. No bodies, amounts or names. `set-app-launcher`, the token
exchange, token introspection, data deletion requests and their confirmations are not recorded,
nor are an assistant's calls to the app's own MCP server, which Econumo never sees. Notification sends and clears appear as "Notification: sent" and
"Notification: removed", AI calls as "AI: asked" and "AI: decided", never with their content. Entries are kept 90 days. Design consequence: do not poll, and do not
probe routes you are not allowed; users see it.

## 14. Limits

| What | Limit |
|---|---|
| Manifest | 64 KB; fetch 10 s; 3 same-origin redirects |
| Logo | PNG or SVG, 64 KB |
| Name / description | 60 / 200 characters |
| Paths | 200 bytes |
| Launcher text | 40 characters (`launcher` messages over 1000 characters are ignored) |
| `ready` after the frame is created or reloaded | 10 s; the first `ready` 20 s after the frame is created, however often it reloads |
| `painted` after the first `init` (only with `paints: true`) | 3 s, then the frame is shown anyway |
| Reset page | 64 KB; answers within 10 s |
| Saved data | 1 MB per app (UTF-8), 10 MB in all; one string a second per app |
| Codes (each `authorize` that reaches the server) | 120 per user per rate-limit window |
| `set-app-launcher` | 120 per user and app per window |
| `send-app-notification` / `clear-app-notification` | 20 / 120 per user and app per minute |
| `ask-ai` and `make-ai-decision` together | 20 per minute and 300 per day per user and app |
| `ask-ai` | body 128 KB; `system` 8 KB; `prompt` 64 KB; `schema` 16 KB; reply 4096 tokens; 60 s |
| `make-ai-decision` | body 256 KB; 25 questions; 2 to 50 options; `state` 16 KB; texts 2 KB; 30 s |
| Active notifications | 20 per user and app; the oldest is dropped |
| Notification expiry | 7 days by default, at most 30 |
| Preview, install, update by address | 20 per user per window |
| Installed apps | 50 per user |
| Connections (sign-ins) per user and app | 10; the least recently used is revoked |
| Requests per connection | `ECONUMO_RATE_LIMIT_APP` per minute (300 by default, operator may change or turn off) |
| Data deletion request (Econumo to the app) | answer within 30 s; answer read up to 64 KB; no redirects; 15 attempts or 30 days |
| Token introspection (`mcp-server.md`) | not limited with the right secret; 60 calls with failed credentials per minute per caller address; form body 64 KB |
| Data deletion confirmation | 60 refused calls (400) per minute per caller address, successful confirmations not counted; form body 64 KB; the token lives while its attempt is in flight |

The rate-limit window is `ECONUMO_RATE_LIMIT_WINDOW`, 15 minutes by default. Over a limit the
API answers 429. The per-connection limit counts every request made with that connection's
tokens in one minute, refused ones and `set-app-launcher` included; it survives token refreshes,
and each code exchange starts a new connection with its own allowance.

## 15. Browser limits

Chromium's Local Network Access checks can block a page served from a public address from
calling an Econumo instance on a private or loopback address: the token exchange and API calls
fail with a permission error and the user is not asked (the frame has no delegated
permission). An app on a public address works with instances on public addresses. For an
instance on a LAN, on a VPN or on localhost, serve the app from the same kind of network.

## 16. Saved data and opening offline

An app with `"offline": true` may ask Econumo to keep one string for it, so the app opens without
a connection with what it last showed. Its code comes from its own service worker
(`service-worker.md`), its data from that string. Econumo stores the string as it is and never
reads inside it. It lives in the user's browser, one string per app.

**Reading it**

- `init.saved` is `{data, savedAt}` (`savedAt` RFC 3339 UTC) when a usable string exists and the
  app is `offline: true`, else `null`. It is absent when the shell is older and takes no `save`:
  `frame.save` then returns `false` and posts nothing.
- `null` does not say why: usually nothing is stored yet. Start from the server's data.
- `init.online` is `false` when the shell could not reach its server before opening the app. The
  browser can have a network while Econumo's server does not answer, so follow `init.online` and
  the `online` message, not `navigator.onLine`.
- A document that reloads inside its frame gets `init` again, with its saved string.

**Saving it**

- `frame.save(string)` replaces the whole string. The shell accepts one only from the app's one
  saving frame (the first that may write; another tab's frame of the same app is ignored), only
  while online, and only with a code delivered after the latest connection drop, so an app never
  overwrites while it cannot have fresh data. At most one string a second per app; the last wins.
- A token refresh delivers no code: after `online: true` call `authorize()` even when the old
  tokens still work, or nothing is saved again.
- `frame.save(null)` deletes it. It is accepted from any frame that got a code, at once
  and never coalesced.
- `false` for a string that is too large leaves the previous string in place: save less, or
  `null`, rather than keep an outdated one.

**When Econumo erases it.** The app deletes it with `save(null)`; Econumo also erases it on its
own: sign-out, another user, uninstall, a permission or grant lost, the app turned off. The saved
strings of all apps together are kept up to 10 MB; the least recently saved goes first. So treat
it as a copy that can be gone at any open, never as the only place something is stored.

**Opening offline** needs the app confirmed by the server in the last 7 days and the data saved
in the last 30; otherwise the app does not open until Econumo reaches its server again.

**Current shell, not contract.** Seen in Econumo at commit 59697859f (its internals, not
`docs/apps.md`), useful for understanding a test, and free to change: an app must work without
any of it.

- What counts as offline: no answer, HTTP 502, 503 or 504, or a 2xx that is not the app list.
- Above a frame opened offline Econumo shows a line that says so and when the data was saved.
- Reset app and the user's Clear the cache and reload also delete the saved string. After a build
  that broke (no `ready` in time, `failed`) the string is withheld until a newer save.
- A frame whose stored string was withheld from it never saves one, and neither does a frame that
  sent `save(null)`: saving starts again when the app is next opened. Nothing tells the app.
- `save(null)` is accepted offline too, from a frame that got a code earlier.

**Rules**

- Save only what the server confirmed, never an optimistic edit. Send `save(null)` at once on any
  confirmed loss of access to something saved: a 401 after a renewal, a 403, a deleted or
  unshared record. A network error confirms nothing. For a record, send `null` before the new
  string: a string from a frame that is not the saving one is ignored and the old one would stay.
  A denial counts also when the connection drops right after it, but not once a newer connection
  has started: that one gets its own answer.
- Never save a token, code or verifier.
- Put a schema number inside the string and ignore a string with another number.
- Parts fetched at different times carry their own time; drop a part older than 30 days. Saving
  again renews the whole string.
- With `online: false`: render `saved`, disable every control that writes, make no API request
  and no worker maintenance (no `register()`, `update()` or self-check; a missing asset may still
  be fetched), and abandon a session start in progress. Queued writes wait for `online: true`.
- On `online: true`: authorize, fetch, replace.
- The page comes from the worker's cache first, so the app's own API must accept the previous
  build, and the app sends an API version when it starts its session (`service-worker.md`
  section 5).

**Dials**

| What | Value |
|---|---|
| A saved string | 1,048,576 bytes of UTF-8 (`save` refuses a larger one) |
| Strings per second per app | 1 (last wins); `null` never coalesced |
| All apps' strings together | 10 MB; the least recently saved goes first |
| An offline open needs | the app confirmed by the server in the last 7 days and the data saved in the last 30 |
| Wait for the server before opening offline | 4 s; each attempt 15 s; retries at 5, 10, 20, then every 60 s |
| `authorize` wait for a code | 20 s, one attempt |
