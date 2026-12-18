// The app's code cache: the starter opens from it, with or without a connection. It holds the
// app's own files only, never an API answer or anything else about the user.
// The rules it follows: the skill's references/service-worker.md, sections 5 and 8.

// Every build lives in a directory of its own, /app/build-<BUILD>/, and index.html loads its
// scripts from there. A deploy that changes any file raises BUILD, renames the directory and
// changes the address in index.html. Never reuse or lower a number (a rollback gets a new one
// too), and never change a file in a directory already deployed.
const BUILD = 1
// The kill switch: deploy with true and the worker removes every cache and itself. Keep serving
// this address for good: a browser keeps a worker whose script answers 404.
const REMOVED = false

const PAGE = '/app/index.html'
const PREFIX = 'build-'
const CACHE = PREFIX + BUILD
const DIR = `/app/${CACHE}/`
// Every other file of the build. A file missing here is missing offline.
const FILES = ['app.js', 'econumo-app.js'].map((name) => DIR + name)

async function download(path) {
  const res = await fetch(path, { cache: 'reload' })
  // Only a plain 200 is the file. A browser also refuses a redirected answer for a navigation.
  if (res.status !== 200 || res.redirected) {
    throw new Error(`${path}: ${res.redirected ? 'redirected' : res.status}`)
  }
  // Read to the end before the next file is waited for: a few unread answers are enough for the
  // browser to hold back further requests, and the install would never finish.
  const copy = res.clone()
  await res.arrayBuffer()
  return copy
}

// Downloads the complete build before it stores any of it. The files cannot be another build's:
// their addresses name this one. The page's address does not, and the server may hold an older or
// a newer page than this script, so the page must load this build's directory.
// The caller opens the cache before anything is downloaded: when a reset deletes it meanwhile, the
// files go into the deleted cache and nothing comes back.
async function fill(cache) {
  const [page, ...files] = await Promise.all([PAGE, ...FILES].map(download))
  if (!(await page.clone().text()).includes(`"${DIR}app.js"`)) {
    throw new Error(`${PAGE} does not load ${DIR}app.js`)
  }
  await Promise.all(files.map((res, i) => cache.put(FILES[i], res)))
  // Last: a cache with the page is a complete build (previousBuild()).
  await cache.put(PAGE, page)
}

async function install() {
  const cache = await caches.open(CACHE)
  const wasEmpty = (await cache.keys()).length === 0
  try {
    await fill(cache)
  } catch (err) {
    // Only what this install left: an active worker of the same build may be using the cache.
    if (wasEmpty && (await cached(PAGE, CACHE)) === undefined) {
      await caches.delete(CACHE)
    }
    throw err
  }
}

// By name, never through caches.open(), which would create the cache again, empty, after a reset.
// Only an install and the self-check, which fill it, open it.
// A cache that cannot be read is a miss: the network still answers.
function cached(request, cacheName) {
  return caches.match(request, { cacheName, ignoreVary: true }).catch(() => undefined)
}

async function olderCaches() {
  const builds = (await caches.keys())
    .filter((name) => name.startsWith(PREFIX))
    .map((name) => Number(name.slice(PREFIX.length)))
  return builds.filter((build) => build < BUILD).sort((a, b) => b - a)
}

// The newest complete one. A browser closed during an install leaves a cache without the page.
async function previousBuild() {
  for (const build of await olderCaches()) {
    if ((await cached(PAGE, PREFIX + build)) !== undefined) {
      return build
    }
  }
  return undefined
}

// The previous build stays: a page still open may load a file that only its own build has.
async function removeOldBuilds() {
  const previous = await previousBuild()
  for (const build of await olderCaches()) {
    if (build !== previous) {
      await caches.delete(PREFIX + build)
    }
  }
}

// After a reset the browser may hand a reopened app this worker back, without its cache and
// without installing it again, so the page asks on every online open. Several tabs can ask at once:
// one check runs at a time, and the next finds the cache whole, or tries again after a failure. A
// failed one deletes nothing, because the next may already hold the same cache.
let lastCheck = Promise.resolve()
async function checkBuild() {
  // Before the wait, so that a reset from here on deletes this cache for good (fill()).
  const cache = await caches.open(CACHE)
  const check = lastCheck.then(async () => {
    for (const path of [PAGE, ...FILES]) {
      if ((await cache.match(path, { ignoreVary: true })) === undefined) {
        await fill(cache)
        return
      }
    }
  })
  lastCheck = check.catch(() => {})
  await check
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
  // This build's own file, lost from its cache: only the server has the right one.
  if (FILES.includes(new URL(request.url).pathname)) {
    return fetch(request)
  }
  const previous = await previousBuild().catch(() => undefined)
  const older = previous === undefined ? undefined : await cached(request, PREFIX + previous)
  return older ?? fetch(request)
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (!REMOVED) {
      await install()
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
