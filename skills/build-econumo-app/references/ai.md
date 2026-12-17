# App AI

Derived from the Econumo repository: `docs/apps.md` ("AI", "Permissions", "Installing",
"Limits"), `docs/internals/embedded-apps.md` ("App AI"), `internal/authserver/ai.go` (refusal
order, limits), `internal/web/middleware/appaccess.go` (`AppAskAIPath`, `AppDecideAIPath`), and
the reference client `docs/apps/econumo-app.js` (`askAI`, `makeAIDecision`). Checked on
2026-12-14. If this disagrees with `docs/apps.md` in the Econumo version you target, the doc
wins.

## Contents

- Who may use it
- Privacy
- `init.ai`
- Asking: `ask-ai`
- Decisions: `make-ai-decision`
- Refusals and what to do on each
- The reference client
- Limits

## Who may use it

An app can use the AI model the operator configured for Econumo (`ECONUMO_AI_DSN`) only when
all of these hold:

- **The app is official**: registered by the operator (`app:register`, or made global with
  `app:make-global`). The AI runs on the operator's provider and account, so a manifest that
  lists `ai` cannot be previewed or installed by address ("Only official apps can use AI.",
  `authserver.app_ai_not_allowed`), and a refresh of an app installed by address to such a
  manifest is refused the same way and keeps the previous copy. An app that stops being
  official gets `authserver.app_ai_not_approved` on its next call.
- **The manifest lists `ai`** in `permissions`. Adding it later is a permission change: every
  user approves the app again.
- **The user granted it.** `ai` is optional: it starts switched on on the approval screen under the row
  "Use AI with your data" and its hint "It will be able to send your data, including amounts
  and transaction descriptions, to the AI provider.". The user
  can switch it on or off at any time in the app's settings popup in Econumo, without a new
  approval; the app's tokens keep working and the change applies to their next call. The
  operator can grant it when installing the app for users with `app:install <id> --ai`.
- **The server has a model** for that kind of call (a chat model for `ask-ai`, a decision model
  for `make-ai-decision`), and **the user's own AI switch** in their Econumo settings is on.

Econumo chooses the model; the request has no model field. The app needs no AI account or key
of its own.

## Privacy

- Econumo's own AI features send the provider only an allowlist of names and types, never
  amounts, dates or descriptions. That allowlist does NOT apply to what an app sends: the app
  already reads the user's data and chooses what to put in its request, and the consent says
  so. Send only what the request needs (a payee and a note, not the whole transaction list).
- Nothing of a request or a reply is stored or logged by Econumo: no prompt, system text,
  schema, state, question or answer. A failure logs the user, the app and the kind of error.
- The user's activity log lists each call as "AI: asked" or "AI: decided", never with its
  content. Every call is visible there, so do not call the model in the background without a
  reason the user would recognise.

## `init.ai`

`init` carries `ai: { ask, decisions }` (booleans):

- `ask` is true when `ai` is granted, the server has a chat model and the user's own AI switch
  is on (and the account is not read-only); `decisions` the same with the decision model.
- Both are false when the shell sent none.

It is a snapshot taken when the frame starts. Switching the app's `ai` permission restarts the
frame (any change of the granted set does), so the new `init` shows it. A later change of the
user's own AI switch, or of the server's AI settings, does NOT restart the frame. So:

- Offer an AI feature only when `init.permissions` includes `ai` and the matching `init.ai`
  flag is true.
- Treat the flags as a hint and let each call's answer decide: handle
  `authserver.app_ai_off` and `authserver.app_ai_unavailable` on every call.
- Keep the app fully usable without AI: the user may never grant it.

## Asking: `ask-ai`

```
POST {issuer}/api/v1/apps/ask-ai
Authorization: Bearer <access_token>
Content-Type: application/json

{"system": "You sort shopping lists.", "prompt": "milk, nails, bread",
 "schema": {"name": "sorted", "json": {"type": "object", "additionalProperties": false,
   "required": ["food"], "properties": {"food": {"type": "array", "items": {"type": "string"}}}}}}
```

The answer is `{"success": true, "message": "", "data": {"text": "..."}}`.

| Field | Rules |
|---|---|
| `system` | optional, at most 8192 bytes |
| `prompt` | required, 1 to 65536 bytes |
| `schema` | optional: `name` matches `^[A-Za-z0-9_-]{1,64}$`, and `name` and `json` together are at most 16384 bytes |

- The whole body is at most 131072 bytes, trailing bytes included. Sizes are bytes of UTF-8,
  not characters.
- The reply is capped at 4096 tokens and the call at 60 seconds. A reply cut by the cap answers
  `authserver.app_ai_failed`, never part of a text.
- With `schema`, the reply follows it and `text` is the JSON document as a string: parse it
  with `JSON.parse`. The schema must fit the structured-output subset the providers enforce:
  - every object (a node with `properties` or `"type": "object"`) has
    `"additionalProperties": false` and lists ALL its properties in `required` (make a value
    optional by allowing `null`, for example `"type": ["string", "null"]`);
  - no node uses `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, `maxItems`,
    `pattern` or `format`.

  A schema outside the subset is a validation error on the `schema` field naming where it
  leaves the subset.
- A schema is never dropped. On a server that cannot enforce reply schemas, a request with a
  schema (valid name and size) answers `authserver.app_ai_unavailable`, and the schema's form
  is checked only on a server that supports schemas. When the provider refuses a request that
  carries a schema (a schema it will not take, or a prompt over the model's context window: the
  server cannot tell them apart), the answer is `authserver.app_ai_unavailable` too, for that
  request alone. A reply that is not valid JSON answers `authserver.app_ai_failed`.
- Without a schema, ask for JSON in the prompt and parse it yourself, defensively.

## Decisions: `make-ai-decision`

Yes/no and pick-one answers from the decision model, with a probability and a confidence.

```
POST {issuer}/api/v1/apps/make-ai-decision
Authorization: Bearer <access_token>
Content-Type: application/json

{"state": {"payee": "Corner Shop", "note": "weekly"},
 "questions": {
   "groceries": {"type": "yesno", "instructions": "Is this a grocery purchase?",
                 "criteria": {"true": "food or household goods", "false": "anything else"}},
   "store": {"type": "choice", "instructions": "Which store kind is it?",
             "criteria": {"super": "a supermarket", "corner": "a small shop"}}}}
```

answers

```json
{"success": true, "message": "", "data": {"answers": {
  "groceries": {"type": "yesno", "value": 0.92, "confidence": 0.8},
  "store": {"type": "choice", "choice": "corner", "confidence": 0.7,
            "probabilities": {"super": 0.3, "corner": 0.7}}}}}
```

| Field | Rules |
|---|---|
| `state` | optional: a JSON object of at most 16384 bytes, what the questions are about |
| `questions` | 1 to 25, keyed by an id matching `^[a-z0-9_]{1,32}$` |
| `type` | `yesno` (`criteria` exactly the keys `true` and `false`) or `choice` (2 to 50 options, keyed like the ids) |
| `instructions` | 1 to 2048 bytes |
| `criteria` | each description at most 2048 bytes |

- The whole body is at most 262144 bytes; the call has 30 seconds.
- Every asked id is answered:
  - `yesno`: `value` (0 to 1, how likely the answer is yes) and `confidence`;
  - `choice`: `choice` (the chosen option key), `confidence` and, when the model gave them,
    `probabilities`;
  - `{"type": "none"}`: the model refused, left the question out or answered in the wrong
    form. Never a guess: decide for yourself what a `none` means (usually: ask the user).
- Pick your own thresholds on `value` and `confidence`; act automatically only on clear
  answers and let the user confirm the rest.

## Refusals and what to do on each

Both routes check in this order. Every refusal except the 401, the 402 and the 429 is HTTP 400
with a stable `messageCode` to match on and `errors` empty; a validation error has the fields
in `errors` instead (match on the field keys, not on the message). Never match translated
message text.

| Answer | When | What the app should do |
|---|---|---|
| 401 `"Invalid access token"` | not a live token of this app (a session, a personal or MCP token, another `Origin`, an approval gone or replaced) | the 401 rule: renew once (refresh, else `authorize()`), retry once |
| 402 | the user's account is read-only | hide AI until the next start |
| `authserver.app_ai_not_approved` | the user has not granted `ai` (switched off at approval or later), or the app is not official | offer the feature only when `init.permissions` has `ai`; tell the user they can switch AI on in the app's settings in Econumo |
| 429 `"Too many attempts. Try again later."` | over 20 calls a minute or 300 a day for this user and app, both routes together | the 429 carries `Retry-After` (seconds); wait that long (`err.retryAfter`, which may still be `undefined`: then wait a minute) and never retry in a loop |
| `authserver.app_ai_unavailable` | the server has no model for this kind of call or cannot enforce reply schemas, or the provider refused this request with a schema | hide the feature only when `init.ai` says false or a request without a schema gets it too; a request with a schema may get it for that request alone |
| validation error | the body breaks a rule above (`errors` names the field) | fix the request |
| `authserver.app_ai_off` | the user's own AI switch is off (checked right before the provider is called) | tell the user AI is off in their Econumo settings, and stop offering it until the next start |
| `authserver.app_ai_failed` | the provider failed, timed out, or answered unusably | let the user try again later |

- Every request that gets past `authserver.app_ai_not_approved` counts against the limits,
  refused and malformed ones included.
- `Idempotency-Key` is ignored: a retried call asks the model again and counts again. Retry
  only on the user's request.
- The permission and the user's AI switch are read on every call: switching `ai` on in the
  popup lets the tokens the app holds call at once, and switching it off stops the next call
  (also one already admitted, before it reaches the provider).

## The reference client

`frame.askAI(tokens, { system, prompt, schema })` resolves with `{ text }`;
`frame.makeAIDecision(tokens, { state, questions })` resolves with `{ answers }` (types
`EconumoAISchema`, `EconumoAIQuestion`, `EconumoAIAnswer` in `assets/econumo-app.d.ts`). Both
wait for `init`, then post with the app's own token to the issuer `tokens` came from:

- `Error('issuer_mismatch')`, nothing sent, when the instance framing the app now is not the
  tokens' issuer.
- A non-2xx answer rejects with an `EconumoCallError`: `message` is `http_<status>`,
  `.description` the envelope's message, `.code` its `messageCode` (empty when there is none),
  `.errors` the field errors (`{}` when there are none), `.retryAfter` the seconds of a 429's
  `Retry-After` (otherwise `undefined`; the header is read only on a 429).
- `Error('bad_response')` when a 200 does not carry `text` or `answers`; a network failure,
  also one while reading the response body, rejects with that error (never `bad_response`).

The client does not renew tokens: route the call through the app's own 401 handling (for
example wrap it like any other API call, renewing once on `http_401`).

```js
const info = await frame.init
const aiOffered = info.permissions.includes('ai') && info.ai.ask
if (aiOffered) {
  try {
    const { text } = await frame.askAI(tokens, { prompt: 'Suggest a name for a savings goal.' })
    show(text)
  } catch (err) {
    if (err.code === 'authserver.app_ai_off') {
      tellUserAIIsOffInSettings()
    } else if (err.code === 'authserver.app_ai_unavailable') {
      hideAI()
    } else if (err.message === 'http_429') {
      showTryLater(err.retryAfter ?? 60)
    } else {
      throw err
    }
  }
}
```

## Limits

| What | Limit |
|---|---|
| `ask-ai` and `make-ai-decision` together | 20 per minute and 300 per day per user and app, across all of its connections (fixed, not the rate-limit window) |
| `ask-ai` | body 128 KB; `system` 8 KB; `prompt` 64 KB; `schema` 16 KB; reply 4096 tokens; 60 s |
| `make-ai-decision` | body 256 KB; 25 questions; 2 to 50 options; `state` 16 KB; texts 2 KB; 30 s |
| Requests per connection | `ECONUMO_RATE_LIMIT_APP` per minute applies as well |
