# A service worker and Econumo's reset of the app's code

Derived from the Econumo repository: `docs/apps.md` ("Keeping the app's code in the browser",
"The manifest", "The frame", "Messages", "Limits", "Security checklist"), the reset page
`docs/apps/econumo-reset.html` (copied unchanged to this skill's `assets/`), the reference client
`docs/apps/econumo-app.js` (`frame.failed()`), and `docs/internals/embedded-apps.md`
("Code reset"). Checked on 2026-12-17 (Econumo commit 59697859f). If this disagrees with
`docs/apps.md` in the Econumo version you target, the doc wins. `local-testing.md` lists what was
run against a real Econumo.

The starter's `assets/sw.js` (the worker), `assets/app.js` (`maintainWorker()`, `failed`) and
`assets/serve.py` (the headers and the fallback) implement this file. What the app shows offline,
the data, is not the worker's: `contract.md` section 16.

## Contents

1. When this applies
2. What a reset does
3. The worker's scope
4. The reset page
5. Rules for the worker
6. `failed`: only from a build that cannot start
7. When Econumo clears the code
8. The kill switch
9. Checklist

## 1. When this applies

An app may keep its page, scripts, styles and fonts in the browser with a service worker, so it
opens faster. A cached build can also break: a bad deploy, a file gone missing, a build too old
for the app's server. Econumo can then clear that code without running any of it, through a
small static page the app serves.

- An app with a service worker (any worker that caches the app's code) declares
  `"offline": true` in its manifest and follows this whole file: the scope rule, the reset page,
  the worker rules, `failed`, the kill switch.
- An app without a service worker leaves `offline` out and needs none of it. It may still post
  `failed` (section 6); Econumo then shows its error notice with Try again.
- `offline` is not a permission: adding or removing it needs no new approval.
- Econumo checks the reset page whenever it fetches a manifest with `offline: true` (the install
  dialog's preview, install, Check for updates, the daily refresh, `app:register --app-url`,
  `app:update --app-url`, `app:update --refresh`). If the page is definitely
  missing or wrong, Econumo stores the app as if `offline` were `false`: no Reset app, no
  automatic repair (`contract.md` section 3, "Reset page check").

## 2. What a reset does

Econumo puts the app's reset page in a hidden frame and posts it
`{econumo: 1, type: "reset", id}`. The page unregisters every service worker of the app's
origin, deletes every Cache Storage cache of the origin, checks that none is left and answers
`{econumo: 1, type: "reset", id, ok}`. An API the browser does not offer there counts as empty.

- Every worker and every cache of the origin goes, not only the app's build. Keep nothing in
  Cache Storage that must survive a reset.
- The app's cookies, `localStorage` and IndexedDB are not touched. Do not count on
  the string the app saved in Econumo surviving a reset (`contract.md` section 16).
- A reset never runs the app's code and never waits for it: that code may be what is broken.
- The answer counts only from that frame, that origin and that id, within 10 seconds.

## 3. The worker's scope

No service worker's scope may include `/.well-known/`. The reason: the reset page must run
outside any worker, because a page that a broken worker controls could be served by that worker
and could not be trusted to remove it.

- A worker registered at the root (`/sw.js` with the default scope `/`) includes
  `/.well-known/` and breaks this rule. This is the usual setup of an existing single-page app,
  so check it first.
- A scope cannot leave out a sub-path. So the app's pages live under a path of their own (for
  example `/app/`), the worker is registered with that scope (`scope: '/app/'`), and the
  manifest's `page` and every path the app reports are under it.
- A scope matches by prefix. The manifest's `page` is `/app/` with the trailing slash: `/app` is
  not in the scope `/app/`, so the first page would load past the worker. An app that wants
  `/app` itself registers with the scope `/app`, which then also covers siblings such as
  `/apple`, and serves that worker's script outside `/app/` (`/app-sw.js`, say): a script at
  `/app/sw.js` may not take a scope above `/app/` without a `Service-Worker-Allowed` header.
- For the same reason no path the frame opens (`page`, `route`, a notification's `path`) may be
  `/.well-known` or lie under it; `logo` may (`contract.md` section 3).
- An app that already shipped a root-scoped worker (say `/sw.js`) gives the new worker a new
  script address (say `/app/sw.js`, registered with scope `/app/`), and serves the kill-switch
  worker of section 8 at the old address for good. Both cannot share one address: browsers that
  registered the old worker keep its scope `/` and would update it to whatever the address
  serves, so the real worker there would still cover `/.well-known/`, and a kill switch there
  would also remove the new registration. The old worker's removal deletes every cache of the
  origin once, the new worker's too; the new worker refills it on its next self-check
  (section 5). An app that never had a worker at `/` picks any script address and keeps it.
- During that move, a browser whose old root worker has not fetched the kill switch yet still
  has a worker over `/.well-known/`: the first open after the move can come from the old build,
  and the first reset there can fail once. That is expected. Let the new page ask the old
  registration to update at once, so the kill switch arrives sooner:

  ```js
  const root = await navigator.serviceWorker.getRegistration('/')
  if (root && root.scope === location.origin + '/') root.update().catch(() => {})
  ```

  Old in-app addresses outside the new path (from `?p=` links and notifications users still
  have) redirect into it, `/budget` to `/app/budget` say. Only the reset page may not redirect.

## 4. The reset page

Serve `assets/econumo-reset.html` (Econumo's `docs/apps/econumo-reset.html`) at
`<origin>/.well-known/econumo-reset.html`:

- Static and as is: byte for byte, no build step, no bundler, minifier or template, nothing
  injected. Copy the file; do not rewrite it. If your `Content-Security-Policy` allows scripts
  by hash, allow its one inline script by the hash of the text between `<script>` and
  `</script>`.
- HTTP 200 directly, no redirect; `Content-Type: text/html`; `Cache-Control: no-store`.
- The same `Content-Security-Policy: frame-ancestors <Econumo origin>` as the app's page, so
  Econumo can frame it.
- Its title stays `Econumo app reset`: Econumo looks for it, because many single-page apps answer
  every address with their own page. Make sure your server's fallback to the app's HTML does not
  answer this address instead of the file.
- At most 64 KB.
- Outside every worker's scope (section 3).

The skill's `serve.py` serves it this way once the file is at `<app-dir>/.well-known/`.

Check it with `curl -i <origin>/.well-known/econumo-reset.html`: status 200 with no
`Location`, `text/html`, `no-store`, the `frame-ancestors` header, and a body equal to the asset
(`curl -s ... | cmp - assets/econumo-reset.html`).

## 5. Rules for the worker

- **Complete builds.** Precache every file of a build, downloaded past the browser's HTTP cache
  (`cache: 'reload'`), then switch. Call `skipWaiting()` on install. Keep the current and the
  previous build's cache, so a frame still open can load its lazy chunks, and delete older ones.
  Fonts may be cached on first use instead, into the current build's cache and only if that cache
  exists.
- **Name the build.** The worker needs its build's number or hash, its complete file list, and a
  way to see which build the server answers with. A build tool or the server can fill them in. The
  starter has no build step: `BUILD` and `FILES` stand at the top of `sw.js`.
- **Give each build's files their own addresses**, by a hash in the name (what build tools do) or a
  directory per build. The starter uses `/app/build-1/`, `/app/build-2/` and so on. With one address
  for all builds, a worker that installs in the middle of a deploy can store the new script under
  the old build's name. With its own addresses it gets this build's file or a 404, which stops the
  install. The page's address stays the same, so the worker checks that the page loads its own
  build's directory.
- **Deploy in the starter's layout:** upload the new `build-N/` directory first, then
  `index.html`, then `sw.js`. No order can mix two builds, but this one keeps the app working
  throughout: a page uploaded before its directory asks for scripts that are not there yet, and a
  worker script uploaded before the rest fails to install until the next check. Leave the previous
  directory on the server for frames still open, and never change a file in a deployed directory.
- **The number only goes up.** A rollback is a new deploy: the old files under a new, higher
  number, never a lower or reused one. The worker takes the highest number below its own for the
  previous build, so a lower number makes it keep the wrong cache and delete the one open frames
  use, and nothing reports it.
- **The page is a file that answers directly.** The worker precaches the page with a real request
  (`/app/index.html` in the starter) and answers every navigation from that entry. A host that
  redirects that address (`/app/index.html` to `/app/`) breaks it, because a browser refuses a
  redirected answer for a navigation: precache the address that answers 200.
- **Store only a 200.** Another 2xx (a 203 from a proxy, say) is not certain to be the file.
- **Read every answer.** A worker that fetches the whole list before it stores anything reads each
  body to the end first. In Chromium, three answers left unread were enough to stall the install for
  good.
- **A missing file is a 404.** The server's fallback to the app's HTML answers navigations only
  (`Accept: text/html`, no file extension). HTML in place of a missing script would be cached as
  that script.
- **Read caches by name.** Take the page from the current build's cache by name, never from a
  search over all caches. Every navigation in the worker's scope gets the cached page, whatever
  its path. Read with `caches.match(request, { cacheName })`, never through `caches.open()`,
  which creates the cache again, empty, right after a reset.
- **Open the cache before the downloads.** The install and the self-check open the build's
  cache first and store the files through that one object. A reset that deletes the cache while
  they download then wins: the files go into the deleted cache. Opened after the downloads, the
  cache would come back. Opening first can leave an empty or partial cache, so:
  - a failed install deletes the cache it created; a failed self-check deletes nothing, since the
    good files are still of use and another tab's check may hold the same cache;
  - several tabs can ask for the check at once, so run one at a time: the next one finds the
    cache whole, or tries again after a failure;
  - the page is stored last, and only a cache that holds the page counts as the previous build. A
    browser closed in the middle of an install cleans up nothing.
- **Leave the rest alone.** The worker does not answer requests for the app's own API
  (`/app/api/`, say) or for anything outside its path, Econumo's API and token endpoint included.
- **No cache, use the network.** A worker whose cache is gone answers from the network. After a
  reset a worker that survives in a frame still running therefore cannot bring the broken build
  back. What it fetches on a miss it does not store: only the install and the self-check write,
  and only the build's own list.
- **The previous build's cache is for its own files only.** A file of the current build that is
  missing from its cache comes from the network, never from another build's cache.
- **Updates.** Register with `updateViaCache: 'none'` and call `update()` on every online open.
  Serve the worker script with `Cache-Control: no-cache`. In automated runs of
  Chromium a new worker, installed and cached, sometimes stayed "waiting" until the app was next
  opened although it called `skipWaiting()` (the cause is not known); the old build and its caches
  stay until then, so do not count on the switch happening while the app is open.
- **Self-check on every online open.** After `register()` resolves, the page posts a message of its own
  to the registration's active worker, if there is one (this message is between your page and
  your worker, not part of Econumo's protocol). A worker whose current build is missing from its
  cache, or incomplete there, downloads that build again. It refills only its own build and
  never stores another build's page under its name: check which build the server answers with,
  since the server may have moved on. The reason: after a reset, Chromium hands a reopened app
  its old worker back while another tab still uses it, and with the same script nothing is
  installed again, so without this check the app would stay uncached.
- **No maintenance offline.** With `online: false` the page neither registers, updates nor checks
  the worker; it does so on `online: true`. The worker may still fetch a missing asset, and
  the browser itself asks for the worker script after a navigation; that is not the app's. Take
  `online` from Econumo (`init.online` and the `online` message), not from `navigator.onLine`.
- **One build behind.** The page is served from the cache first, so the app can run one build
  behind its server: the app's API must accept the previous build. A device back after months
  runs a much older one, so the app sends an API version number when it starts its session; a
  server that no longer accepts it refuses, and the app posts `failed`.
- **Nothing about the user in a cache.** Never store an API answer, or anything else that depends
  on who is signed in: the caches hold the app's code, nothing else.

**Generated workers** (Workbox, vite-plugin-pwa and the like, the usual case in an existing
app): check what the tool generates against each rule above, above all the scope and the base
path it registers (never `/`), that it caches no API answer at run time, how it reads its
precache (by name, the previous build kept) and whether it serves navigations from that
precache. Look each setting up in the tool's own documentation for the version you use.

The registration, as in the starter (the scope and file names are yours). Call it when
`init.online` is true and on every `online: true`:

```js
if ('serviceWorker' in navigator) {
  const reg = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/', updateViaCache: 'none' })
  if (online) { // the last value Econumo sent: the connection can drop while register() runs
    reg.active?.postMessage({ type: 'check-build' })
    reg.update().catch(() => {})
  }
}
```

## 6. `failed`: only from a build that cannot start

Post `failed` (`frame.failed()`) when the app's code does not load, its first render throws, or
its server answers that this build is too old. Never from an app that is already running.

The reason: on `failed` Econumo removes the frame at once, and whatever the user typed and had
not saved is lost. A frame left open over a deploy and a reset can miss a lazy chunk it had not
loaded yet, as after any deploy; the app handles that as it would without Econumo: it keeps what
the user typed and offers a reload. A network or API error later on is shown in the app, not
reported with `failed`.

`failed` is accepted from every app. With `offline: true` (and online) Econumo repairs the app
(section 7); without it, Econumo shows its error notice with Try again.

A `failed` sent before `init` is dropped (the app does not know the shell's origin yet), so load
the app's own code only after `await frame.init`. The starter is one script: when it does not load
there is no `ready`, which Econumo repairs the same way, and it posts `failed` when its first
render throws. An app with more code than that uses a small boot module. One that holds only the
reference client does that. The `catch` around the app's code covers only loading it and its
first render: sign-in (`authorize()`, the code exchange) and API calls come after, in the app's
own code, and their errors (`not_approved`, a network error, a 401) never reach `failed`:

```js
import { connectEconumoFrame } from './econumo-app.js'

const frame = connectEconumoFrame({ trustedIssuers: ['https://econumo.example.com'] })
let info
try {
  info = await frame.init
} catch {
  document.body.textContent = 'Open this app inside Econumo.'
}
if (info) {
  try {
    const { start } = await import('./main.js')
    start(frame, info) // synchronous first render; it starts sign-in without awaiting it here
  } catch {
    frame.failed()
  }
}
```

An app that says `ready` before its interface has loaded is otherwise broken without Econumo
knowing; `failed` is how it tells.

## 7. When Econumo clears the code

| Level | When | What happens |
|---|---|---|
| 1. New build | every open | nothing on Econumo's side: the worker's `update()` finds the new build and installs it whole |
| 2. Self-repair | online, the app says no `ready` in time, or posts `failed` | Econumo removes the frame, runs the reset page and opens the app once more at the same path, once each time the app is opened. A second failure shows the error notice; its Try again resets again and opens the manifest's `page` |
| 3. Reset app | the user presses Reset app in the app's settings popup, over the app or from Settings > Apps (online only) | Econumo runs the reset page and says when it is done. Over the app it takes the frame away at once and opens the app again in that tab once the popup is closed |
| 4. Clear the cache and reload | the user runs it from Econumo's Settings | every listed app with `offline: true` is reset on its next online open |
| 5. Kill switch | the app's operator | the app's server serves a worker that removes the caches and itself (section 8) |

- "In time" is 10 seconds after each `load` of the frame, and 20 seconds in all before the first
  `ready` however often the page reloads itself (`contract.md` section 4).
- A reset that could not finish (the tab was closed, the reset page did not answer) runs before
  the app next opens in that browser, also after the user signed out and in again. So does a
  `failed` posted while the browser is offline: the reset runs on the next online open.
- One reset of an origin runs at a time in a browser: a reset first waits up to 15 seconds for
  one in another tab. When the reset page then gives no `ok: true` within 10 seconds, the frame's
  place shows "Could not reset the app" with Try again and Open anyway. Open anyway opens the
  app with whatever code the browser holds (after a second failure, at the manifest's `page`);
  the reset is still done before the next open. In the settings popup a failure shows the text
  alone.
- After three failed resets of the same request Econumo stops waiting for the reset page before
  it opens the app. Econumo's server check cannot see a page that fails only in the browser (a
  `Content-Security-Policy` that blocks its inline script, `frame-ancestors` without Econumo), so
  test a reset in the browser and fix such a page (`local-testing.md`).
- A frame already running is left alone, in other tabs too; only Reset app replaces the frame
  in its own tab.
- Uninstalling an app with `offline: true` also resets it, best effort.
- Without `offline: true`, a missing `ready` and `failed` show the error notice only.
- An app on Econumo's own origin has no reset.

## 8. The kill switch

Give the app a switch that makes its server answer, at the worker script's address, a worker
that activates at once (`skipWaiting()`), deletes every cache and unregisters itself; asked to
check itself, it does the same. In the starter it is `REMOVED` in `sw.js`: deploy it as `true`. Pages that still register it do no harm: it removes itself
again. Keep `offline: true` in the manifest while the switch is on, so every reset keeps
working. The kill-switch worker, answering the same check message the registration in
section 5 sends (run once in Chromium: an installed worker with a cache was gone after the
switch), for a server that answers with a separate script:

```js
async function removeAll() {
  for (const name of await caches.keys()) await caches.delete(name)
  await self.registration.unregister()
}
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(removeAll()))
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'check-build') event.waitUntil(removeAll())
})
```

Never remove the worker script's address, also when the app gives up its code cache for good:
browsers keep a worker whose script answers 404, so a device that cached the app once would keep
its old code. A browser that has the worker registered must always be able to fetch a script
that removes it: serve the kill-switch worker there for good.

## 9. Checklist

- [ ] `"offline": true` in the manifest exactly when the app has a service worker.
- [ ] No worker's scope includes `/.well-known/`; no frame path is `/.well-known` or under it.
- [ ] `/.well-known/econumo-reset.html` is the asset byte for byte: 200 with no redirect,
      `text/html`, `no-store`, the same `frame-ancestors`, title `Econumo app reset`.
- [ ] Complete builds, current and previous kept, caches read by name, a miss answered by the
      network and not stored, only a 200 stored, the cache opened before the downloads, `update()`
      and the self-check message on every online open and neither offline, the script served
      `no-cache`.
- [ ] Each build's files have their own addresses, and every deploy, a rollback included, raises
      the number in all three places: the directory's name, `index.html` and `BUILD` in `sw.js`.
      Forgotten in `index.html`: the new build is refused and the old one stays. In `BUILD`: users
      with a cached build keep it, the others get the new one without offline use. In the
      directory's name: the page's scripts answer 404, so the app is broken for users without a
      cached build. The worker reports none of these in the app.
- [ ] A missing script under the app's path answers 404, never the app's HTML.
- [ ] Nothing about the user in a cache: no API answer stored.
- [ ] `failed` only while the build starts (load, first render, a build the server refuses),
      after `init`; never from a running app.
- [ ] The API accepts the previous build; an API version number lets the server refuse a much
      older one.
- [ ] A kill switch exists, and the worker script's address is served for good.
