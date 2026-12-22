# Econumo skills

Agent skills for building on [Econumo](https://github.com/econumo/econumo), the self-hosted
personal finance and budgeting app. The repository is a Claude Code plugin and its own
marketplace.

## Install

In Claude Code:

```
/plugin marketplace add econumo/skills
/plugin install econumo@econumo
```

Any other agent that reads skills can use the folders under `skills/` directly: each one is a
self-contained `SKILL.md` with its references and assets.

## Skills

| Skill | Use it to |
| --- | --- |
| [`build-econumo-app`](skills/build-econumo-app/SKILL.md) | Build an Econumo embedded app (a web app that opens inside Econumo with the access the user allows) to the Econumo app standard, or check an existing app against it: manifest, silent sign-in handshake, tokens, allowed API routes, launcher text, notifications, a service worker and Econumo's reset of its cached code, saved data and opening offline, deleting the user's data when they uninstall the app, an MCP server for AI assistants, security, local testing. |
| [`build-econumo-bridge`](skills/build-econumo-bridge/SKILL.md) | Build an Econumo import bridge (a small self-hosted service that speaks the SimpleFIN protocol so Econumo can pull transactions from a bank it does not support), or check an existing bridge: token claim, access URL, accounts endpoint, date ranges, pending holds, stable ids, errors, security, `ECONUMO_IMPORT_BRIDGES`, a dependency-free starter, local testing. |

## Source of truth

Econumo itself defines what the skills restate for an agent:

- Embedded apps: the developer guide
  [`docs/apps.md`](https://github.com/econumo/econumo/blob/main/docs/apps.md) and the reference
  client [`docs/apps/econumo-app.js`](https://github.com/econumo/econumo/tree/main/docs/apps).
- Import bridges: the operator guide
  [`docs/import-bridges.md`](https://github.com/econumo/econumo/blob/main/docs/import-bridges.md)
  and the example bridge with its protocol page and checker,
  [`econumo/bridge-example`](https://github.com/econumo/bridge-example).

Where a skill disagrees with the guide of the Econumo version you target, the guide wins. Please
open an issue here when you find such a difference.

## License

MIT
