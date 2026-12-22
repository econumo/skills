# Deleting the user's data when Econumo asks

Derived from the Econumo repository: `docs/apps.md` ("Deleting the user's data", the manifest
table, "Identity", "Tokens", "Limits", the security checklist), the design
`docs/superpowers/specs/2026-12-21-app-data-deletion-design.md` and `internal/model/app.go`
(`AppManifest.validate`, the `dataDeletion` path check). Checked on 2026-12-21. If this disagrees with `docs/apps.md` in the
Econumo version you target, the doc wins.

Uninstalling an app ends its access in Econumo, but the app's own server keeps what it stored:
the user's records, a copy of their profile, sealed refresh tokens. An app that keeps data about
the user on a server opts in to a request, and Econumo then asks it to delete that data when the
user uninstalls it or their account is wiped. A browser-only app keeps nothing on a server (its
one saved string is erased by Econumo itself, `contract.md` section 16) and leaves the field out.

## 1. Opting in

One optional manifest field, not a permission (like `offline`):

| Field | Rules |
|---|---|
| `dataDeletion` | a path on the app's origin where Econumo posts data deletion requests: the path rules of `logo` (`contract.md` section 3; it may lie under `/.well-known`), and no `?` or `#`. Example: `"/api/econumo/delete-user-data"` |

- An app without it gets nothing posted.
- Adding, changing or removing it needs no new approval; it applies with the next manifest
  refresh (about once a day, `app:update --refresh`, Check for updates).
- Econumo posts to the app's origin and the `dataDeletion` path of its stored copy of the
  manifest **at the event** (the uninstall or the wipe), and keeps that address through every
  retry. After changing the path, keep the old one answering for a while (up to 30 days,
  section 5).

## 2. The request

```
POST <origin><dataDeletion>
Content-Type: application/json

{"econumo": 1, "type": "delete-user-data", "issuer": "https://econumo.example.com",
 "clientId": "0193…", "token": "<base64url, no padding, of 32 random bytes: 43 characters>"}
```

`issuer` is the Econumo origin to confirm at, `clientId` the app's client id there. The body
names no user, and on its own proves nothing: anyone can post it. The app learns who
the request is for, and that it is genuine, only by confirming the token (section 3).

Check the shape first and refuse anything else with a non-2xx: `econumo` is `1`, `type` is
`delete-user-data`, `issuer`, `clientId` and `token` are non-empty strings. Recommended: bound
the body (a genuine one is about 200 bytes).

## 3. Confirming

Before deleting anything, confirm the token at the issuer, inside the same request:

```
POST {issuer}/oauth/app-data-deletion
Content-Type: application/x-www-form-urlencoded

token=…&client_id=<clientId from the body>
```

Fields are read from the form body only, never the query string (form body at most 64 KB). The
route needs no credentials, the token is the proof: send no client secret and no bearer token
(the uninstall already revoked every token of the app for that user).

### Where the app may confirm

- **Only at an issuer the app already works with, compared exactly.** An app serving one
  Econumo: the body's `issuer` equals its configured issuer string, byte for byte, or the
  request is refused without any call. A multi-tenant app: the issuer is on its list of issuers,
  and that list is kept apart from its user rows, so deleting an issuer's last user does not make
  the next retry for that issuer unknown. Never confirm at an issuer the app has never seen: that
  would let anyone make the app's server post to an address of their choice.
- `client_id` is the body's `clientId`. Check it against the client id you know for that issuer
  when you keep one (an app serving one Econumo with a fixed client id); a multi-tenant app
  installed by address has a different client id on every Econumo and for every user.
- No redirects (refuse a 3xx rather than follow it), an HTTPS issuer (plain `http://` only on
  loopback), and a short timeout: Econumo waits at most 30 seconds for the whole request, the
  delete included (the reference implementation gives the confirm 10).
- A multi-tenant app connects through a guard that refuses private addresses at connection
  time, not only when the issuer was added: DNS can change after the sign-in.

### The answers

| Status | Body | The app |
|---|---|---|
| 200 | `{"id": "…", "user_id": "…", "origin": "https://checklists.example.com", "reason": "uninstalled" \| "user_deleted", "requested_at": "2026-12-21T10:00:00Z"}` | checks `origin` (below), then deletes `user_id`'s data |
| 400 | `{"error": "invalid_request"}` | refuses: the token is unknown, finished or replaced, the `client_id` does not match, or the form is malformed (one answer for all) |
| 404 | `{"error": "invalid_request", "error_description": "not available"}` | the OAuth server is off (as `/oauth/token`); answer a non-2xx |
| 429 | `{"error": "temporarily_unavailable"}`, with `Retry-After` in seconds | more than 60 refused calls (400) a minute from one caller address; confirmations that succeed are not counted; answer a non-2xx, Econumo retries |

- **`origin` must equal the app's own origin exactly**, or the app refuses and deletes nothing.
  This is what stops a relay: a malicious app that receives a genuine token when a user
  uninstalls it, and forwards the body to another app, gets the malicious app's origin back.
- `user_id` is the Econumo user id, the same one the app read from `get-user-data` at sign-in;
  key it with the issuer, as every user row is (`contract.md` section 8).
- `id` is the same on every retry of one request. `reason` is `uninstalled` or `user_deleted`;
  `requested_at` is the time of the event in RFC 3339 UTC (not Econumo's usual
  `Y-m-d H:i:s`). Both are informational.
  Treat a 200 the app cannot use (missing fields, a `user_id` that is not a UUID) as a failure
  worth a retry: answer non-2xx.
- The token works only while that attempt is in flight: Econumo issues a new token for every
  attempt and kills the old one when the attempt ends. So confirm synchronously in the request
  handler; never queue the body to confirm later.

## 4. Deleting and answering

1. **Confirm**, then in **one transaction** delete the user's sessions, stored tokens, profile
   copy and what they own. What the user owns is the app's call; data others share follows the
   app's own rules (a checklist app deletes the lists the user owns, members included, and
   removes the user from lists they only joined). Rows that point at the user without a foreign
   key (memberships, assignments) are deleted too. Background work for the user stops or finds
   the user gone.
2. **Answer 2xx only after that transaction committed**, also when there was nothing to delete
   (a retry after a commit whose answer was lost, or a user whose rows are already gone). Econumo counts a 2xx as done only when
   the token was confirmed during that attempt: a 2xx without a confirmation is retried, as is
   any other answer or none within 30 seconds. Econumo reads at most 64 KB of the answer and
   discards it.
3. **A request you refuse** (an unknown issuer, a failed confirmation, another origin) gets any
   non-2xx answer; a 4xx is suggested. Econumo retries it. A failure a retry could fix (the
   confirm call failed, the database is busy) is also a non-2xx (the reference implementation
   answers 5xx).
4. **Idempotent.** The same `id` may arrive again with a new token (a retry after a lost
   answer); deleting twice is not an error, and a missing user row is not one either.

### Signing in again

While a user's request for an origin is open, Econumo does not sign the user in to any app at
that origin: the shell shows "This app is still deleting your earlier data. Try again in a few
minutes." with Try again where the frame would be (`issue-app-code` refuses with
`authserver.app_data_deletion_pending`), and the token endpoint refuses a code issued earlier
with `invalid_grant` (that refusal does not burn the code). Installing and approving the app
again stay allowed. So the deletion always finishes before the app can sign the user in again,
and everything the app holds for the user when it deletes is older than the event: delete
everything for `user_id`, there is no cut-off date to compare. The exception is a request
Econumo gave up (section 5).

## 5. Delivery and retries (Econumo's side, for planning)

- Econumo stores the request with the event and posts it from a background pass, also when
  the app was down at the event. A reachable app is asked within seconds of an uninstall; a
  wiped account's requests go out on the next pass, within about 30 seconds.
- Each attempt: a POST with a 30-second limit, **no redirects**, a 3xx is a failure (serve the endpoint at the
  manifest's path directly, not behind a redirect to `https` or a trailing slash), the same
  guard as the manifest fetch for an app installed by address (a public address only, and
  `https://` only, unless the operator set `ECONUMO_APPS_ALLOW_HTTP=true`); an official app at
  the address the operator registered is trusted.
- After a failed attempt the next comes after 1 min, 5 min, 30 min, 2 h, 6 h, then every 12 h.
  Econumo gives up after 15 attempts, or 30 days after the event: the app's old data may then
  remain, and the user can sign in to the app again.
- While `ECONUMO_APPS` is off nothing is sent, and a request waits for at most those 30 days.
- A request is never cancelled: installing the app again does not stop it.

## 6. Who gets a request

An app has **connected** a user once it exchanged a code for them: only then does it know who
they are. A request goes only to an app the user connected to, at the origin where they
connected, and only when the manifest Econumo holds at the event has `dataDeletion`.

| Event | Request |
|---|---|
| The user uninstalls an app they connected to (Settings > Apps, or Connected apps), unless it was already uninstalled | yes, `reason: uninstalled` |
| The user's account is wiped: a deletion scheduled by the user or for inactivity, once its waiting period has passed, or the operator's `user:delete` | yes, `reason: user_deleted`, for every connected app the user had not uninstalled, apps the user installed by address included |
| An app the user never connected to (an official app installed by the operator and never opened, an install never approved) | no: the app never learned who the user is |
| A deletion the user can still cancel by signing in, a revoke, a password reset, a deactivation, `app:disconnect`, a changed permission list, a permission switched off | no: the user can come back to their data |
| The operator's `app:delete` | no: the operator runs the app and decides about its data |
| Anything while the OAuth server is off (the desktop app has none, so it asks no app) | no: nothing is queued |
| An official app moved to a new address the user never opened it at | no: neither address gets a request; moving the app's data is the operator's migration |

## 7. Serving the endpoint

- Register it **outside session auth**: Econumo's dispatcher calls it server to server with no
  cookie and no bearer token, so it must not sit behind the app's session middleware, CSRF check
  or login redirect.
- Register it **outside the SPA catch-all**: the path must reach the handler, never the fallback
  that answers the app's HTML with 200 (that 200 is not a confirmed delete, so Econumo would
  retry it until it gives up, and the data stays). Recommended: answer other methods with 405.
- **Never log the token or the user id**, nor the request body. Log the request `id` from the
  confirmation, the reason and the outcome.

## 8. Checks

- A body with an issuer the app does not know: refused with no outgoing request.
- A body whose token Econumo answers 400: no deletion, non-2xx (a 4xx).
- A body whose `clientId` is not the app's own (when it keeps one): refused with no outgoing
  request.
- A confirmation whose `origin` is another origin: no deletion, non-2xx.
- A genuine request: every row for the user is gone and another user's rows stay; the answer is
  2xx only after the commit.
- A retry of a finished request: the old token is refused (non-2xx); a newly confirmed
  attempt with the same `id` deletes nothing more and answers 2xx after the commit.
- The endpoint without a session cookie reaches the handler; a `GET` answers 405, not the
  app's HTML.
- No token, user id or body in the app's logs.
