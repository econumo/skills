# Testing an app against a local Econumo

Derived from the Econumo repository: `docs/apps.md` ("Installing", "Developing locally",
"Browser limits"), `internal/cli/app_commands.go` (`app:register` flags and output),
`internal/authserver/manifest.go` (registration fetches the manifest), `docs/full.env.example`,
`.env.example`, `docker-compose.yml`, `internal/config/config.go` (`ECONUMO_APPS`, default off;
`ECONUMO_APPS_USER_INSTALL`), `locales/en.json` (the approval screen's wording), and the repo
`CLAUDE.md`.

What was run with this setup, in two runs.

On 2026-12-17, the starter as it is now (Econumo built from commit 59697859f, a throwaway SQLite
database, `serve.py`, headless Chromium with a persistent profile, the app installed with
`app:install <id> --notifications`): the headers and the fallback of `serve.py`, the manifest
stored with `offline: true`; the first open (worker registered, the whole build cached) and the
second one served by the worker; the saved list; the offline pass of section 5 with the app's
server and Econumo both stopped, at a deep path, with no request from the app; the same frame
going back online with one new code and saving again; a connection dropped with the app open, and
in the middle of a session start; the self-check refilling a missing file; a new build, with the
previous one kept and older ones deleted; a build with a missing file never installed; deploys
seen half way, which never stored a mix of two builds; a lost file of the current build fetched
from the server, and a file only the previous build has served from its cache; a self-check answered
with a 203 or a 500, which stored nothing and kept the good files; two tabs asking for the
self-check at once; a failed sign-in
and a failed request, then Try again, and the next `online: true`; a list too large to save; a
saved account deleted, seen on the next open, after a drop, and by a second tab; a launcher call
held over a drop, which did not land; one token refresh on a 401, then `save(null)`
because the 401 stayed (the 401 simulated); a simulated 403 cut off by a drop, which still
withdrew the saved string; the reset pass of section 5, also while a self-check
was downloading with a second tab open, and with the app on `127.0.0.1` and Econumo on `localhost`
(storage partitioning on); a cached build whose first render throws, posting
`failed`, cleared by Econumo and opened again; the kill switch; the page in a tab of its own. Not
run: Safari, Firefox and phones, the 7-day, 30-day and 10 MB limits, the erase on sign-out, user
change, uninstall and a lost grant, Clear the cache and reload.

On 2026-12-14, an earlier starter with no worker, at `/` (an Econumo built from source, a throwaway
SQLite database, `serve.py`, a headless browser; the user was created
with the CLI and signed in, its account and onboarding set up through the API): registering
the app, the approval screen and Allow, the handshake, the code exchange, `get-user-data` and
`get-account-list` from the frame, `init.permissions`, the launcher text in the sidebar, an
in-app route (`?p=`) and a full reload at that deep path signing in again with no prompt;
probes with the app's token (`budget/get-budget-list` and the connection list 200 with `read`
alone, `transaction/create-transaction` 401, `send-app-notification` 400
`authserver.app_notifications_not_approved`, `ask-ai` and `make-ai-decision` 400
`authserver.app_ai_not_approved`); and, with `notifications` added to the manifest and
`app:update --refresh`, the approval screen again with the Optional row, then switching it off
in the settings popup, the frame held while the popup was open and restarted with the new
`init.permissions` after it closed. Not run in either: a refresh before expiry, theme and
language switching, Back, a granted notification send or
clear, old tokens after a refresh, the console and network leak scan, an app with `users` alone, `write` and `import`
routes, and any AI call (no provider configured). If this disagrees with `docs/apps.md`
in the Econumo version you target, the doc wins.

## Contents

- The one rule that decides the setup
- 1. Get an Econumo with embedded apps
- 2. Configure it
- 3. Start the app, then register it
- 4. What to click
- 5. What to check
- Troubleshooting

## The one rule that decides the setup

Econumo's SERVER fetches the manifest and logo, and the user's BROWSER loads the frame and makes
the API calls. Both must reach the app at the same origin, and Econumo accepts plain http only on
loopback (`localhost`, `127.0.0.1`, `[::1]`). So for plain-http development, the Econumo process
and the app must share one loopback: run Econumo as a native process on the same machine (or a
container with host networking), never in a container with port mapping (inside it, `localhost`
is the container; `host.docker.internal` is not loopback and plain http to it is refused).
Otherwise serve the app over https.

The browser must open Econumo at exactly `ECONUMO_URL` (not `127.0.0.1` when it says
`localhost`, not a LAN name): apps are offered only in a tab at the issuer's origin, and the app
pins that origin.

## 1. Get an Econumo with embedded apps

Embedded apps are recent. First check that the version you run has them: its `docs/apps.md`
exists and Settings has an Apps page. If no published release has them yet, build from the
source branch that does. Any of these, in order of preference:

- **Release binary** (linux): download `econumo-linux-amd64` (or `-arm64`) from the release, put
  a `.env` next to where you run it, run `./econumo-linux-amd64 serve`. The server reads `.env`
  from the working directory.
- **From source** (needs Go and pnpm): in an Econumo checkout,
  `make web-install && make web-bundle && make go-build`, then `./econumo serve` (the `make`
  recipe itself is untested here; the equivalent `pnpm install && pnpm build` in `web/` followed
  by `go build -o econumo ./cmd/econumo` was run). Without the web build the binary serves the
  API only, with no Econumo pages to open the app in.
- **Docker with host networking** (linux only; untested here): `docker run --network host
  --env-file .env -v econumo-dev:/app/var/db ghcr.io/econumo/econumo:<tag>`, and run CLI
  commands with `docker exec <container> /app/econumo ...`.

## 2. Configure it

A minimal `.env` for local app development:

```
DATABASE_URL=sqlite:///absolute/path/to/econumo-dev.sqlite
PORT=8181
ECONUMO_URL=http://localhost:8181
ECONUMO_APPS=true
```

- `ECONUMO_URL` must be an `https://` origin with no path, or plain `http://` on loopback. It is
  the issuer: the `trustedIssuers` and `frame-ancestors` value in your app.
- `ECONUMO_APPS=true` turns embedded apps on (off by default).
- `ECONUMO_APPS_USER_INSTALL` decides whether users may install an app by its address (it
  matters only while `ECONUMO_APPS` is on; check `docs/full.env.example` of your version for its
  default). Not needed for local development (you register the app as the operator), and an
  address install needs a public https address anyway, unless the operator also set
  `ECONUMO_APPS_ALLOW_HTTP=true` (then `http://` and private, LAN or loopback addresses work too;
  only on an instance whose users you trust).
- Every command (`serve` and the CLI ones) loads `.env` from the working directory; real
  environment variables win over it.
- Start `./econumo serve` once before any other command: it creates the database (migrations
  run on boot); the CLI commands on an empty database fail with "no such table".
- Create a user: `./econumo user:create "Test User" user@example.test <password>` (CLI users get
  no trial). Sign in at `http://localhost:8181`; if Getting started shows, finish or leave it
  (in the run above onboarding was completed through the API first, so whether Getting started
  hides the apps in the sidebar is untested). `http://localhost:8181/apps/<id>` opens the app directly.
- AI (`ai.md`) needs an AI provider configured with `ECONUMO_AI_DSN` (see
  `docs/full.env.example`) and the user's own AI switch on. Without one, an app granted `ai`
  gets `init.ai.ask` and `init.ai.decisions` both false (`init.ai` is always an object) and
  `authserver.app_ai_unavailable` from both AI routes. AI calls were
  not run here.

## 3. Start the app, then register it

Registration fetches the manifest at once, so the app must already be serving
`/.well-known/econumo.json`:

```
python3 serve.py <app-dir> 5173 http://localhost:8181    # serve.py from the skill's assets/, or your own dev server
./econumo app:register "My app" --app-url http://localhost:5173
```

It prints `client_id: <uuid>` (the app id, also `init.clientId`) and
`client_secret: none (public client, PKCE only)`. With `--confidential` it prints a secret once;
keep it on the app's server only. Other commands: `app:list`, `app:show <id>`,
`app:update <id> --refresh` (refetch the manifest now, for example after changing
`permissions`; it prints that approvals and connections were revoked when the list changed),
`app:update <id> --app-url <origin>` (move), `app:install <id> [--notifications] [--ai]`
(install and approve for the users who exist now), `app:delete <id>`.

An app registered or changed with the CLI may take up to a minute before Econumo answers CORS for
its origin (the server reloads the set at most once a minute). If the first API call from the
frame fails with a CORS error right after registering, wait a minute.

## 4. What to click

1. Reload Econumo. An official app is opt-in, so a registered app is not in the sidebar yet:
   install it from Settings > Apps > Available apps (or run `./econumo app:install <id>` for
   the users who exist now). The sidebar then shows your app (its logo or icon,
   its name) in the folder "Apps", or beside your other apps.
2. Click it. Until approved it shows "Action required" in the sidebar. The first time, Econumo
   shows its approval screen ("Open an app in Econumo") instead of the frame: name, "Official",
   the description, then under "Access" one row per permission the manifest lists ("Read your
   data" with what it covers, "Add and change transactions", "Import data", and "Send you
   notifications" / "Use AI with your data" marked Optional, each with a switch that starts
   on). Switch off the optional ones you do not want to test and click Allow.
3. The frame loads your page; it must say `ready` within 10 seconds (20 seconds in all before
   the first `ready`, however often the page reloads) or Econumo shows an error with Try again
   (an app with `offline: true` is first reset and opened once more).
4. The gear in Econumo's header opens Econumo's settings popup for the app over the frame
   (`?settings=1`): the same permission rows with switches for the optional ones, and the two
   notification switches while `notifications` is granted. Closing it (X, Escape or Back)
   leaves your page exactly as it was, with no new handshake, unless the granted set changed:
   then a new frame loads at the current path and gets a new `init`.

## 5. What to check

- The page shows data from `get-user-data` (the real user's name), so the handshake, the
  exchange and an API call all worked.
- Reloading the whole Econumo tab signs the app in again with no prompt.
- An in-app link updates Econumo's URL (`?p=`), Back returns to the previous in-app page, and
  opening that URL fresh loads the frame directly at the deep path.
- Switching Econumo's theme (and language) updates the app without a reload.
- Launcher text appears under the app's sidebar entry (with notifications allowed and Status
  text on in the app's settings popup).
- `init.permissions` lists what you granted. Switch an optional permission in the settings
  popup and close it: the frame restarts, signs in again with no prompt, and the new
  `init.permissions` shows the change.
- A route the granted permissions do not reach answers the frozen 401 (for example
  `transaction/create-transaction` without `write`), and a read route answers 200 (for example
  `budget/get-budget-list` with `read` alone).
- Opening the app's page directly in its own tab shows "Open this app inside Econumo" (no
  crash, no request to Econumo).
- After `app:update <id> --refresh` with a changed `permissions` list, the next open shows the
  approval screen again and old tokens answer 401.
- Notifications (if used): a send appears in the Inbox's Apps section and lights the dot; a
  clear removes it. With `notifications` not granted, the send answers 400 with `messageCode`
  `authserver.app_notifications_not_approved`.
- AI (if used): with `ai` not granted, both AI routes answer 400 with `messageCode`
  `authserver.app_ai_not_approved`; with no AI provider on the server, an app granted `ai` sees
  `init.ai.ask` and `init.ai.decisions` both false and gets `authserver.app_ai_unavailable`, and
  must stay usable.
- Service worker (if the app has one, `service-worker.md`; the starter has):
  - `curl -i <app origin>/.well-known/econumo-reset.html` answers 200 with no `Location`,
    `text/html`, `Cache-Control: no-store` and the `frame-ancestors` header, and
    `curl -s <app origin>/.well-known/econumo-reset.html | cmp - <skill>/assets/econumo-reset.html`
    is silent.
  - In the browser's developer tools (Application > Service workers), the worker's scope does
    not include `/.well-known/`.
  - After `app:update <id> --refresh`, the app's settings popup shows Reset app. Press it over
    the app: the frame goes away, Econumo says the app was reset, and after closing the popup
    the app opens again; the developer tools show no worker and no Cache Storage for the app's
    origin until the app registers its worker again.
  - Offline pass:
    1. Open the app twice. The first open registers the worker and stores the build; from the
       second on the worker serves the page. Check in the developer tools that the worker is
       activated and Cache Storage holds every file of the build.
    2. Go offline: stop the app's server and Econumo, or use the browser's offline switch (the
       tools' own switch may not cover requests a service worker makes, so stopping the servers
       is the stronger check). Reload Econumo. After about 4 seconds it opens the app at
       the same `?p=` path (the current version says above it when the data was saved).
    3. The app shows what it last saved, everything that writes is disabled, and the network panel
       has no request from the app to Econumo.
    4. Start the servers again. Within a minute the same frame goes on without a reload, shows
       fresh data and saves it.
    5. `curl -i -H 'Accept: text/html' <app origin>/app/missing.js` answers 404, while
       `<app origin>/app/details` with the same header answers the page.
  - Reset pass:
    1. Close the app: leave it for another Econumo page, and close other tabs that show it.
    2. Settings > Apps, open the app's settings, press Reset app.
    3. Before opening the app again, check in the browser's application panel that no service
       worker and no Cache Storage remain for the app's origin. The check must come first:
       reopening the app registers the worker anew. The reset page is a page on that origin that
       registers nothing, so look from there. Where to open it depends on the sites, because
       browsers keep a frame's workers and caches apart for each top-level site:
       - App and Econumo on the same site (both on `localhost`, whatever the ports): open
         `<app origin>/.well-known/econumo-reset.html` in a tab of its own.
       - Different sites (`localhost` and `127.0.0.1` are two, as are two domains): a tab of its
         own shows other storage, empty before the reset too, and proves nothing. Look from the
         Econumo tab, which holds the storage under Econumo's site. In its console run
         `const f = document.createElement('iframe'); f.src = '<app origin>/.well-known/econumo-reset.html'; document.body.append(f)`,
         choose that frame in the console's context list, and run `await caches.keys()` and
         `await navigator.serviceWorker.getRegistrations()`: both must be empty. Do it once before
         the reset as well, to see that they are not.
    4. Open the app: it loads from its server and stores the build again.
  - Make the first render throw (or serve a broken build): the app posts `failed`, Econumo
    resets it and opens it once more; a second failure shows the error with Try again.
- Data deletion (if the manifest has `dataDeletion`, `data-deletion.md` section 8): after
  `app:update <id> --refresh`, open the app once (so it connects), create some data in it, then
  uninstall it in Settings > Apps. The app's server logs one confirmed request and the data is
  gone. To see the sign-in block: install and approve the app again, open it (so it connects)
  and create data; make the deletion handler answer 503 (the manifest and page still served);
  uninstall, install and approve again, and open it: it shows "This app is still deleting your
  earlier data". Restore the handler; after the next retry (1 minute, then 5) the data is gone
  and the app opens. `curl -i -X POST -H 'Content-Type: application/json' <app origin><dataDeletion>`
  with an otherwise valid body (`"econumo":1`, `"type":"delete-user-data"`, the app's
  `clientId`, a 43-character dummy `token`) whose `issuer` is not one the app trusts answers
  non-2xx and makes no outgoing request. Not run against the starter
  (a browser-only app has no `dataDeletion`).
- MCP server (only if the manifest has `mcp`, `mcp-server.md` section 7), with or without a client
  secret: check that `app:show <id>` prints `MCP address:`. Open the app once, copy the
  address from the MCP connector section of its settings popup, run the outside checks, then connect
  an assistant and sign in: the page is headed "Connect an assistant to <app>". Call a tool, stop
  Econumo (503), start it, revoke the assistant under Connected apps (the next call fails). Plain
  `http://` works on loopback only. Not run against the starter (a browser-only app has no MCP
  server).
- The browser console has no CSP, CORS or `postMessage` errors, and nothing in the console,
  the URL or the network log of your own server contains a token, code or verifier.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `app:register` fails to fetch | app not running yet, manifest invalid (see `contract.md` field rules), or Econumo cannot reach the address (container networking) |
| No apps in the sidebar | `ECONUMO_APPS` not on, `ECONUMO_URL` not a valid issuer, or the tab is not at exactly `ECONUMO_URL` |
| App listed under Settings > Apps > Available apps but not in the sidebar | official apps are opt-in: click Install there, or run `app:install <id>` |
| Frame shows Econumo's error after 10 s | the page never sent `ready` (script error, `ready` before `load` without a later message), or `frame-ancestors` does not list the Econumo origin |
| Frame shows Econumo's error after 20 s, before 10 s passed since the last load | the page reloads itself again and again before its first `ready`; the first `ready` is due 20 s after the frame was created, however often it reloads |
| No Reset app in the settings popup | the manifest has no `offline: true`, or Econumo's check of `/.well-known/econumo-reset.html` failed (not 200, a redirect, not HTML, no `Econumo app reset` title, over 64 KB) and the app was stored without it; fix the page and run `app:update <id> --refresh` |
| "Could not reset the app" | the connection dropped, or the reset page did not answer `ok: true` within 10 s: not framable (`frame-ancestors`), its inline script blocked by the app's `Content-Security-Policy`, changed by a build step, controlled by a worker whose scope includes `/.well-known/`, or a worker registered again meanwhile |
| A change to the app does not show | the worker serves the cached build: raise the build number in the directory's name, `index.html` and `sw.js`, or turn on "Bypass for network" in the developer tools |
| A new build is cached but the worker stays "waiting" | seen now and then in automated runs of Chromium; open the app once more |
| The worker never installs | a file of `FILES` is not answered with a direct 200, or `index.html` does not load the directory of `BUILD` in `sw.js` |
| Offline, Econumo shows its own notice instead of the app | nothing saved yet (the app must have been opened online and have called `save` after a code), the manifest stored without `offline: true`, the app not confirmed for 7 days or the data not saved for 30, or, in the current version, the last open broke |
| `init.saved` stays `null` after `save` returned `true` | `true` means posted, not stored: no code since the last connection drop (call `authorize()`), another tab's frame of the app is the one that may save, or, in the current version, this frame was refused the stored string or has sent `save(null)` |
| `init` never resolves | `trustedIssuers` does not equal `ECONUMO_URL` exactly (scheme, host, port) |
| `authorize` times out | the shell got no answer (rate limit, network) or the app sent `authorize` before `init` |
| Token exchange `invalid_grant` | `redirect_uri` is not exactly the app origin, wrong verifier, code reused or older than 2 minutes |
| API call 401 right after exchange | route not reached by a permission the user granted (`allowed-routes.md`), or an `Origin` other than the app's |
| `app:register` or install refuses the manifest | `permissions` missing (as in an old manifest with only the `access` field, which is ignored like any unknown field) or with neither `read` nor `users`, `write` or `import` without `read`, an unknown or repeated name; `ai` in a manifest installed by address (`authserver.app_ai_not_allowed`) |
| No MCP connector section in the settings popup, no `MCP address` in `app:show` | the user has not approved the app (popup only), the app's address is plain `http://` and not on loopback, the manifest was not refreshed (`app:update <id> --refresh`), or `issuers` leaves this Econumo out |
| The assistant's sign-in says "Open <app> in Econumo first" | the user has not opened the app at its current address, must approve it again, a data deletion is under way, `ECONUMO_APPS` is off, or `issuers` leaves this Econumo out |
| The MCP server always answers 503 | Econumo refuses to answer the app: no `resource` from an app without a secret, no credentials from an app that has a secret, a wrong client id or secret (`app:rotate-secret <id>` prints a new secret) or a JSON body instead of a form, or the app's server cannot reach the issuer |
| The MCP server answers 401 right after a good sign-in | the app sends as `resource`, or compares `aud` or `iss` with, another text than the address in `app:show` and `ECONUMO_URL` |
| `init.permissions` lacks an optional permission | the user switched it off (approval screen or settings popup) |
| CORS error on `/api/v1/...` | CLI registration not picked up yet (wait a minute), or a custom request header outside the allowed list |
| Logo missing | wrong `Content-Type`, PNG without its signature, over 64 KB, or not on the app's origin |
