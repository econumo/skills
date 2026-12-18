// The app's code cache: the starter opens from it, with or without a connection. It holds the
// app's own files only, never an API answer or anything else about the user.
// The rules it follows: the skill's references/service-worker.md, sections 5 and 8.

// Raise BUILD on every deploy that changes any file below, here and in index.html's
// <meta name="build">, and never reuse or lower a number (a rollback gets a new one too).
const BUILD = 1
// The kill switch: deploy with true and the worker removes every cache and itself. Keep serving
// this address for good: a browser keeps a worker whose script answers 404.
const REMOVED = false

const PAGE = '/app/index.html'
// Every other file of the build. A file missing here is missing offline.
const FILES = ['/app/app.js', '/app/econumo-app.js']

const PREFIX = 'build-'
const CACHE = PREFIX + BUILD

async function download(path) {
  const res = await fetch(path, { cache: 'reload' })
  // A browser refuses a redirected answer for a navigation, so it must not be stored as the page.
  if (!res.ok || res.redirected) {
    throw new Error(`${path}: ${res.redirected ? 'redirected' : res.status}`)
  }
  // Read to the end before the next file is waited for: a few unread answers are enough for the
  // browser to hold back further requests, and the install would never finish.
  const copy = res.clone()
  await res.arrayBuffer()
  return copy
}

// Stores the complete build, or nothing.
async function fill() {
  const files = await Promise.all(FILES.map(download))
  // The server may have moved on since it sent this script. The page names its build and is asked
  // for last, so when it is still this build, the files before it were too.
  const page = await download(PAGE)
  if (!(await page.clone().text()).includes(`<meta name="build" content="${BUILD}">`)) {
    throw new Error(`${PAGE} is not build ${BUILD}`)
  }
  const cache = await caches.open(CACHE)
  try {
    await Promise.all(files.map((res, i) => cache.put(FILES[i], res)))
    await cache.put(PAGE, page)
  } catch (err) {
    await caches.delete(CACHE)
    throw err
  }
}

// By name, never through caches.open(), which would create the cache again, empty, after a reset.
// A cache that cannot be read is a miss: the network still answers.
function cached(request, cacheName) {
  return caches.match(request, { cacheName, ignoreVary: true }).catch(() => undefined)
}

async function olderBuilds() {
  const builds = (await caches.keys())
    .filter((name) => name.startsWith(PREFIX))
    .map((name) => Number(name.slice(PREFIX.length)))
  return builds.filter((build) => build < BUILD).sort((a, b) => b - a)
}

// The previous build stays: a page still open may load a file that only its own build has.
async function removeOldBuilds() {
  for (const build of (await olderBuilds()).slice(1)) {
    await caches.delete(PREFIX + build)
  }
}

// After a reset the browser may hand a reopened app this worker back, without its cache and
// without installing it again, so the page asks on every online open.
async function checkBuild() {
  for (const path of [PAGE, ...FILES]) {
    if ((await cached(path, CACHE)) === undefined) {
      await fill()
      return
    }
  }
}

async function removeAll() {
  for (const name of await caches.keys()) {
    await caches.delete(name)
  }
  await self.registration.unregister()
}

async function page(request) {
  return (await cached(PAGE, CACHE)) ?? fetch(request)
}

// Nothing fetched here is stored: only fill() writes, and only this build's own list.
async function asset(request) {
  const own = await cached(request, CACHE)
  if (own !== undefined) {
    return own
  }
  const [previous] = await olderBuilds().catch(() => [])
  const older = previous === undefined ? undefined : await cached(request, PREFIX + previous)
  return older ?? fetch(request)
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (!REMOVED) {
      await fill()
    }
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(REMOVED ? removeAll() : removeOldBuilds())
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'check-build') {
    event.waitUntil(REMOVED ? removeAll() : checkBuild().catch(() => {}))
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  const mine = url.origin === self.location.origin && url.pathname.startsWith('/app/') && !url.pathname.startsWith('/app/api/')
  if (REMOVED || request.method !== 'GET' || !mine) {
    return
  }
  event.respondWith(request.mode === 'navigate' ? page(request) : asset(request))
})
