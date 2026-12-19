// Minimal browser-only Econumo app: handshake, tokens in memory, API calls,
// in-app routes, launcher text, and opening offline with the data it last
// saved. Plain ES module, no dependencies besides econumo-app.js (the
// reference client) next to it.

import { connectEconumoFrame, exchangeCode, refreshTokens } from './econumo-app.js'

// The one Econumo origin this app serves. Must match the instance's
// ECONUMO_URL exactly (scheme, host, port; no path, no trailing slash).
const ECONUMO_ORIGIN = 'http://localhost:8181'

const EXPIRY_MARGIN_MS = 60_000

// The shape of the saved string. Raise it when the shape changes: a string
// with another number is ignored.
const SAVED_SCHEMA = 1

// The client's own API calls (the launcher text) end with the connection as api() does.
// paints: Econumo shows the frame once start() has drawn init (frame.painted() below).
const frame = connectEconumoFrame({
  trustedIssuers: [ECONUMO_ORIGIN],
  paints: true,
  fetch: (url, init) => fetchWhile(connection.signal)(url, init),
})

let info = null
// Tokens live in this document's memory only: never in storage, cookies or URLs.
// Dropped with the connection: Econumo takes a save only after a code delivered
// since the latest drop, and a refresh brings tokens without one.
let tokens = null
let renewing = null
let online = false
// The accounts on the screen, the saved ones included until the server has answered.
let shown = []
// Aborted when the connection drops: every request of a session start carries
// its signal, so nothing goes out while offline and nothing late is applied.
let connection = new AbortController()

function withExpiry(t) {
  return { ...t, expiresAt: Date.now() + t.expires_in * 1000 }
}

function fetchWhile(signal) {
  return (url, init) => fetch(url, { ...init, signal })
}

async function signIn(signal) {
  tokens = null
  const auth = await frame.authorize()
  tokens = withExpiry(await exchangeCode(auth, { fetch: fetchWhile(signal) }))
}

// One renewal at a time: two refreshes with the same refresh token would be a
// replay. A refresh that fails for any reason is never repeated with the same
// token (the server may already have rotated it); the app signs in again instead.
function renew() {
  if (renewing === null) {
    const stale = tokens
    const { signal } = connection
    const run = (async () => {
      if (stale !== null) {
        try {
          tokens = withExpiry(await refreshTokens(stale, { clientId: info.clientId, fetch: fetchWhile(signal) }))
          return
        } catch {
          // fall through to a fresh sign-in
        }
      }
      signal.throwIfAborted()
      await signIn(signal)
    })().finally(() => {
      // A new connection may have started its own renewal meanwhile.
      if (renewing === run) {
        renewing = null
      }
    })
    renewing = run
  }
  return renewing
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body && typeof body.message === 'string' && body.message !== '' ? body.message : `http_${status}`)
    this.status = status
    this.body = body
  }
}

// Calls the Econumo API with the app's token and returns the envelope's data.
// GET for reads, POST with a JSON body for writes. A 401 renews the tokens once
// and retries once; a second 401 means the route is not allowed for this token
// or the app lost its approval, and is thrown to the caller. Offline it rejects
// without a request.
export async function api(method, path, body) {
  const { signal } = connection
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    if (tokens === null || Date.now() > tokens.expiresAt - EXPIRY_MARGIN_MS) {
      await renew()
    }
    const sent = tokens
    const headers = { Authorization: `Bearer ${sent.access_token}`, 'X-Timezone': info.timezone }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    const res = await fetchWhile(signal)(`${sent.issuer}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    })
    if (res.status === 401 && attempt === 0) {
      if (tokens === sent) {
        await renew()
      }
      continue
    }
    const json = await res.json().catch(() => null)
    if (!res.ok || json === null || json.success !== true) {
      throw new ApiError(res.status, json)
    }
    return json.data
  }
}

function render(path) {
  const view = document.querySelector('#view')
  view.textContent = `Page ${path}`
}

function setStatus(text, { retry = false } = {}) {
  document.querySelector('#status').textContent = text
  document.querySelector('#retry').hidden = !retry
}

function showAccounts(accounts) {
  shown = accounts
  document.querySelector('#accounts').replaceChildren(...accounts.map((a) => {
    const li = document.createElement('li')
    li.textContent = `${a.name}: ${a.balance} ${a.currency}`
    return li
  }))
}

// saved is absent from an older Econumo, and null when nothing is usable.
function readSaved(saved) {
  try {
    const data = JSON.parse(saved.data)
    return data.schema === SAVED_SCHEMA && Array.isArray(data.accounts) ? data.accounts : null
  } catch {
    return null
  }
}

// Everything here runs online only: the worker's own maintenance waits for a
// connection as the API calls do.
async function maintainWorker() {
  if (!('serviceWorker' in navigator)) {
    return
  }
  const registration = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/', updateViaCache: 'none' })
  if (!online) {
    return
  }
  registration.active?.postMessage({ type: 'check-build' })
  await registration.update()
}

// One session start: sign in (the first api() call has no tokens), fetch,
// replace what is shown and saved. A failure while online offers Try again and
// never repeats by itself: each sign-in costs a code and every request is in
// the user's activity log.
async function load() {
  const { signal } = connection
  setStatus('Connecting...')
  try {
    const me = await api('GET', '/api/v1/user/get-user-data')
    // The identity is data.user.id from this answer, never init.userId.
    setStatus(`Hello, ${me.user.name}`)
    const { items } = await api('GET', '/api/v1/account/get-account-list')
    const accounts = items.map((a) => ({ id: a.id, name: a.name, balance: a.balance, currency: a.currency.code }))
    // An account deleted or no longer shared: withdraw it now. A string may be ignored (only one
    // tab's frame may save one), null is not.
    if (shown.some((old) => !accounts.some((a) => a.id === old.id))) {
      frame.save(null)
    }
    showAccounts(accounts)
    // Only what the server just answered, and never a token, code or verifier.
    // A list too large to save must not leave an outdated one behind.
    if (!frame.save(JSON.stringify({ schema: SAVED_SCHEMA, accounts }))) {
      frame.save(null)
    }
    // Shown only while the user allows notifications with Status text on: the
    // manifest lists notifications for this line, though the starter sends none.
    await frame.setLauncherText(tokens, `${accounts.length} accounts`)
  } catch (err) {
    // api() renewed once already, so the server confirmed that this data is no
    // longer the user's to see: withdraw what was saved and shown, also when the
    // connection dropped right after. A newer connection gets its own answer,
    // which this late one must not undo.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403) && signal === connection.signal) {
      frame.save(null)
      showAccounts([])
    }
    // The connection dropped: the next online message starts over.
    if (signal.aborted) {
      return
    }
    // not_approved: the shell is showing its approval screen; nothing to do.
    if (err.message === 'not_approved') {
      setStatus('')
    } else if (err.message === 'offline') {
      // Not an error: online: true starts over.
      setStatus('Offline')
    } else {
      setStatus(`Error: ${err.message}`, { retry: true })
    }
  }
}

// An app with controls that write disables them while offline, here.
function setOnline(value) {
  online = value
  connection.abort()
  tokens = null
  renewing = null
  if (!online) {
    setStatus('Offline')
    return
  }
  connection = new AbortController()
  maintainWorker().catch(() => {})
  void load()
}

function start() {
  document.documentElement.dataset.theme = info.theme
  document.documentElement.lang = info.language
  frame.on('theme', (theme) => {
    document.documentElement.dataset.theme = theme
  })
  frame.on('language', (language) => {
    document.documentElement.lang = language
  })
  // What the user granted, as of when the frame started. Offer a feature that
  // needs an optional permission (notifications, ai) only when it is listed
  // here; Econumo restarts the frame when the user changes the set, so a new
  // init carries the new list.
  document.querySelector('#permissions').textContent = `Permissions: ${info.permissions.join(', ')}`
  // Back/Forward in Econumo, or a link to another path of the app.
  frame.on('route', (path) => render(path))
  render(info.path)

  // In-app links: render without reloading the document (a reload repeats the
  // handshake and loses the tokens held in memory) and report the path.
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[data-route]') : null
    if (link === null) {
      return
    }
    event.preventDefault()
    const path = link.getAttribute('href')
    render(path)
    frame.route(path)
  })

  document.querySelector('#retry').addEventListener('click', () => void load())

  // Online too: the saved list shows at once, until the fresh one replaces it.
  const saved = readSaved(info.saved)
  if (saved !== null) {
    showAccounts(saved)
  }
}

async function main() {
  try {
    info = await frame.init
  } catch {
    setStatus('Open this app inside Econumo.')
    return
  }
  try {
    start()
  } catch (err) {
    console.error(err)
    // This build cannot start: Econumo clears it and opens the app again. Only
    // here, never from a running app, whose unsaved work would be lost.
    frame.failed()
    return
  }
  frame.painted()
  frame.on('online', setOnline)
  setOnline(info.online)
}

void main()
