# Route inventory

This is every HTTP route Meridian 1.101.0 serves (the pin in
`UPSTREAM_VERSION`), in registration order, taken from
`upstream/src/proxy/server.ts` and `upstream/src/telemetry/routes.ts`. It is
the checklist for plan tasks P4 to P7 and later. The same table, with the
matching rules, lives in `server_routes.blood` (`route_table`); keep the two
in step.

## Summary

The table has 93 routes. 14 answer as Meridian does; the other 79
answer `501` with `{"error":{"type":"not_implemented","message":"Blood Meridian has
not ported METHOD PATTERN yet (TODO: plan task Pn)"}}`, naming the plan task
that ports them.

Two ported routes depend on facts another task supplies:

* `GET /health` reports `degraded` ("Could not verify auth status") until P6
  provides the active profile's `claude auth status`, and its `build` block
  carries only `source`, `version` and the `MERIDIAN_BUILD_*` stamps until
  build provenance is ported (P7). Every other branch, including draining
  and the boot-identity refusal, is complete.
* `GET /v1/models` cannot yet tell whether the plan includes legacy Opus
  4.6's 1M window, which needs the subscription type from P6.

`GET /` answers its JSON form fully; the HTML landing page is P7.

## Behaviour shared by every route

These rules apply to every route:

* **CORS.** Hono's `cors()` runs first on every path:
  `access-control-allow-origin: *` on every response, and every `OPTIONS`
  request is answered `204` before authentication with
  `access-control-allow-methods: GET,HEAD,PUT,POST,DELETE,PATCH,QUERY`, the
  trimmed `Access-Control-Request-Headers` echoed back with
  `vary: Access-Control-Request-Headers`, and `content-type: text/plain; charset=UTF-8`.
* **Matching.** Strict trailing slashes (`/health/` is the catch-all), `GET`
  routes answer `HEAD`, `:param` takes one non-empty segment, a trailing `/*`
  also matches the bare prefix, the path is dot-segment-normalised and
  `decodeURI`-decoded before matching, and the first registered route wins.
* **Authentication.** With `MERIDIAN_API_KEY` set, `app.use` gates apply by
  path whatever route matches (so an unknown `/v1/...` path is `401`, not
  `404`): `/v1/*`, `/messages`, `/metrics`, `/design-login`, `/drain`,
  `/upstream-reachability`, `/antigravity/*`, `/auth/*` need the key header;
  `/telemetry`, `/profiles`, `/plugins`, `/settings`, `/providers` (and their
  subtrees) also accept the admin cookie and redirect HTML navigations to
  `/login`; `/build-status`, `GET /v1/usage/quota/all` and
  `POST /v1/usage/quota/reset` accept the cookie without the redirect. The
  key-header half is ported; cookies and the redirect are P6.
* **Draining.** After SIGTERM/SIGINT, `POST` `/v1/messages`, `/messages`,
  `/v1/chat/completions` and `/v1/responses` answer `503` with
  `x-meridian-draining: 1` and `Retry-After: 5`, in the Anthropic envelope (or
  OpenAI's for `/v1/responses`), and `/health` answers `503 draining`.
* **Headers.** JSON is `content-type: application/json`; text is
  `text/plain; charset=UTF-8`; HTML is `text/html; charset=UTF-8`. Node adds
  `Connection: keep-alive` and `Keep-Alive: timeout=<MERIDIAN_IDLE_TIMEOUT_SECONDS>`.

## Routes

Columns: request and response content types; the upstream line that
registers the route; and the port status.

| # | Method | Path | Purpose | Backend | Request | Response | Upstream | Blood status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `ALL` | `/antigravity/*` | Antigravity provider (combined backend); 404 `not_found_error` when not enabled | Antigravity | any | JSON or SSE | server.ts:1850 | ported |
| 2 | `GET` | `/providers` | Provider overview page | none | - | HTML | server.ts:1899 | 501 placeholder, P7 |
| 3 | `GET` | `/providers/status` | Provider status JSON for the page | Claude telemetry, Antigravity | - | JSON | server.ts:1900 | 501 placeholder, P7 |
| 4 | `GET` | `/providers/view` | Provider view JSON | Claude telemetry, Antigravity | - | JSON | server.ts:1900 | 501 placeholder, P7 |
| 5 | `GET` | `/` | Landing page; JSON service description when `Accept` asks for JSON only | none | - | HTML or JSON | server.ts:2804 | ported |
| 6 | `GET` | `/login` | Admin sign-in page (`MERIDIAN_API_KEY` set) | none | - | HTML / 302 | server.ts:2823,2830 | 501 placeholder, P6 |
| 7 | `POST` | `/login` | Admin sign-in; issues `meridian_session` cookie | none | form | HTML / 302 / JSON 403 | server.ts:2823,2830 | 501 placeholder, P6 |
| 8 | `POST` | `/logout` | Revoke admin session | none | - | 302 / JSON 403 | server.ts:2853 | 501 placeholder, P6 |
| 9 | `POST` | `/v1/messages` | Anthropic Messages API | Claude CLI (or ChatGPT by model) | JSON | JSON or SSE | server.ts:11774 | 501 placeholder, P4 |
| 10 | `POST` | `/messages` | Alias of `/v1/messages` | Claude CLI | JSON | JSON or SSE | server.ts:11775 | 501 placeholder, P4 |
| 11 | `POST` | `/v1/sessions/:key/cancel` | Cancel live requests in a session subtree | in-process | - | JSON | server.ts:11787 | ported |
| 12 | `POST` | `/v1/sessions/:key/cache-beat` | Client-requested prompt-cache keepalive beat | Claude CLI (client mode) | - | JSON | server.ts:11819 | ported |
| 13 | `GET` | `/telemetry` | Telemetry dashboard or its JSON API | telemetry store | - | HTML/SVG | telemetry/routes.ts:38 | 501 placeholder, P7 |
| 14 | `GET` | `/telemetry/icon.svg` | Telemetry dashboard or its JSON API | telemetry store | - | HTML/SVG | telemetry/routes.ts:43 | 501 placeholder, P7 |
| 15 | `GET` | `/telemetry/requests` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:46 | 501 placeholder, P7 |
| 16 | `GET` | `/telemetry/routes` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:67 | 501 placeholder, P7 |
| 17 | `GET` | `/telemetry/retention` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:76 | 501 placeholder, P7 |
| 18 | `GET` | `/telemetry/summary` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:81 | 501 placeholder, P7 |
| 19 | `GET` | `/telemetry/timeseries` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:91 | 501 placeholder, P7 |
| 20 | `GET` | `/telemetry/logs` | Telemetry dashboard or its JSON API | telemetry store | - | JSON | telemetry/routes.ts:110 | 501 placeholder, P7 |
| 21 | `GET` | `/settings` | Settings page | none | - | HTML | server.ts:11838 | 501 placeholder, P7 |
| 22 | `GET` | `/settings/api/features` | Settings API: features | settings.json / config files | - | JSON | server.ts:11842 | 501 placeholder, P4 |
| 23 | `PATCH` | `/settings/api/features/:adapter` | Settings API: features | settings.json / config files | JSON | JSON | server.ts:11846,11859 | 501 placeholder, P4 |
| 24 | `DELETE` | `/settings/api/features/:adapter` | Settings API: features | settings.json / config files | - | JSON | server.ts:11846,11859 | 501 placeholder, P4 |
| 25 | `GET` | `/settings/api/routing` | Settings API: routing | settings.json / config files | - | JSON | server.ts:11870,11893 | 501 placeholder, P6 |
| 26 | `PUT` | `/settings/api/routing` | Settings API: routing | settings.json / config files | JSON | JSON | server.ts:11870,11893 | 501 placeholder, P6 |
| 27 | `GET` | `/settings/api/telemetry` | Settings API: telemetry | settings.json / config files | - | JSON | server.ts:11931,11978 | 501 placeholder, P7 |
| 28 | `PUT` | `/settings/api/telemetry` | Settings API: telemetry | settings.json / config files | JSON | JSON | server.ts:11931,11978 | 501 placeholder, P7 |
| 29 | `GET` | `/settings/api/updates` | Settings API: updates | settings.json / config files | - | JSON | server.ts:12015,12016 | 501 placeholder, P7 |
| 30 | `PUT` | `/settings/api/updates` | Settings API: updates | settings.json / config files | JSON | JSON | server.ts:12015,12016 | 501 placeholder, P7 |
| 31 | `GET` | `/settings/api/header` | Settings API: header | settings.json / config files | - | JSON | server.ts:12045,12046 | 501 placeholder, P7 |
| 32 | `PUT` | `/settings/api/header` | Settings API: header | settings.json / config files | JSON | JSON | server.ts:12045,12046 | 501 placeholder, P7 |
| 33 | `GET` | `/settings/api/chatgpt` | Settings API: chatgpt | settings.json / config files | - | JSON | server.ts:12065,12076,12097 | 501 placeholder, L2 |
| 34 | `PATCH` | `/settings/api/chatgpt` | Settings API: chatgpt | settings.json / config files | JSON | JSON | server.ts:12065,12076,12097 | 501 placeholder, L2 |
| 35 | `DELETE` | `/settings/api/chatgpt` | Settings API: chatgpt | settings.json / config files | - | JSON | server.ts:12065,12076,12097 | 501 placeholder, L2 |
| 36 | `GET` | `/settings/api/layout` | Settings API: layout | settings.json / config files | - | JSON | server.ts:12106,12107 | 501 placeholder, P7 |
| 37 | `PUT` | `/settings/api/layout` | Settings API: layout | settings.json / config files | JSON | JSON | server.ts:12106,12107 | 501 placeholder, P7 |
| 38 | `GET` | `/settings/api/claude-executable` | Settings API: claude-executable | settings.json / config files | - | JSON | server.ts:12127,12128 | 501 placeholder, P2 |
| 39 | `PUT` | `/settings/api/claude-executable` | Settings API: claude-executable | settings.json / config files | JSON | JSON | server.ts:12127,12128 | 501 placeholder, P2 |
| 40 | `GET` | `/settings/api/transcripts` | Settings API: transcripts | settings.json / config files | - | JSON | server.ts:12130,12131 | 501 placeholder, P1 |
| 41 | `PUT` | `/settings/api/transcripts` | Settings API: transcripts | settings.json / config files | JSON | JSON | server.ts:12130,12131 | 501 placeholder, P1 |
| 42 | `GET` | `/settings/api/pricing` | Settings API: pricing | settings.json / config files | - | JSON | server.ts:12133 | 501 placeholder, P7 |
| 43 | `PUT` | `/settings/api/pricing/:model` | Settings API: pricing | settings.json / config files | JSON | JSON | server.ts:12138,12151 | 501 placeholder, P7 |
| 44 | `DELETE` | `/settings/api/pricing/:model` | Settings API: pricing | settings.json / config files | - | JSON | server.ts:12138,12151 | 501 placeholder, P7 |
| 45 | `GET` | `/metrics` | Prometheus metrics | telemetry store | - | text/plain; version=0.0.4 | server.ts:12162 | 501 placeholder, P7 |
| 46 | `GET` | `/inflight` | Admitted client requests per upstream; loopback only | in-process | - | JSON | server.ts:12184 | ported |
| 47 | `POST` | `/drain` | Restart drain hold (start or end); loopback, no Origin, API key | in-process | JSON (≤1 KiB) | JSON | server.ts:12211,12252 | ported |
| 48 | `DELETE` | `/drain` | Restart drain hold (start or end); loopback, no Origin, API key | in-process | - | JSON | server.ts:12211,12252 | ported |
| 49 | `GET` | `/livez` | Liveness probe | none | - | text/plain | server.ts:12265 | ported |
| 50 | `GET` | `/readyz` | Readiness probe (profiles, executable, upstream reachability) | profiles, executable resolver | - | text/plain | server.ts:12272 | ported |
| 51 | `PUT` | `/upstream-reachability` | Force/clear reachability override; loopback | in-process | JSON | JSON | server.ts:12294 | 501 placeholder, P4 |
| 52 | `GET` | `/build-status` | Runtime vs on-disk build provenance | build info | - | JSON / 404 | server.ts:12333 | 501 placeholder, P7 |
| 53 | `GET` | `/health` | Health: auth, build, mode, plugins, upstream reachability | `claude auth status`, credential store | - | JSON | server.ts:12369 | ported |
| 54 | `GET` | `/profiles/list` | Claude profile management / OAuth login | profiles, Anthropic OAuth | - | JSON | server.ts:12520 | 501 placeholder, P6 |
| 55 | `GET` | `/profiles/events` | Claude profile management / OAuth login | profiles, Anthropic OAuth | - | SSE | server.ts:12705 | 501 placeholder, P6 |
| 56 | `GET` | `/profiles/health` | Claude profile management / OAuth login | profiles, Anthropic OAuth | - | JSON | server.ts:12723 | 501 placeholder, P6 |
| 57 | `GET` | `/profiles` | Claude profile management / OAuth login | profiles, Anthropic OAuth | - | HTML | server.ts:12735 | 501 placeholder, P6 |
| 58 | `POST` | `/profiles/active` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:12740 | 501 placeholder, P6 |
| 59 | `POST` | `/profiles/chatgpt/connect/start` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12896 | 501 placeholder, L2 |
| 60 | `POST` | `/profiles/chatgpt/connect/device` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12918 | 501 placeholder, L2 |
| 61 | `POST` | `/profiles/chatgpt/connect/cancel` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12933 | 501 placeholder, L2 |
| 62 | `GET` | `/profiles/chatgpt/connect/status` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12946 | 501 placeholder, L2 |
| 63 | `POST` | `/profiles/chatgpt/connect/complete` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12955 | 501 placeholder, L2 |
| 64 | `POST` | `/profiles/chatgpt/refresh` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:12977 | 501 placeholder, L2 |
| 65 | `POST` | `/profiles/rename` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13002 | 501 placeholder, P6 |
| 66 | `POST` | `/profiles/chatgpt/remove` | ChatGPT seat management | ChatGPT | JSON | JSON | server.ts:13103 | 501 placeholder, L2 |
| 67 | `POST` | `/profiles/claude/remove` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13126 | 501 placeholder, P6 |
| 68 | `POST` | `/profiles/login/start` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13199 | 501 placeholder, P6 |
| 69 | `GET` | `/profiles/login/status` | Claude profile management / OAuth login | profiles, Anthropic OAuth | - | JSON | server.ts:13234 | 501 placeholder, P6 |
| 70 | `POST` | `/profiles/login/complete` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13402 | 501 placeholder, P6 |
| 71 | `GET` | `/callback` | Anthropic OAuth redirect target (not API-key gated) | Anthropic OAuth | - | HTML | server.ts:13442 | 501 placeholder, P6 |
| 72 | `POST` | `/profiles/add/start` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13473 | 501 placeholder, P6 |
| 73 | `POST` | `/profiles/add/complete` | Claude profile management / OAuth login | profiles, Anthropic OAuth | JSON | JSON | server.ts:13501 | 501 placeholder, P6 |
| 74 | `GET` | `/plugins/list` | Plugin management | plugins | - | JSON | server.ts:13538 | 501 placeholder, L3 |
| 75 | `POST` | `/plugins/reload` | Plugin management | plugins | - | JSON | server.ts:13555 | 501 placeholder, L3 |
| 76 | `GET` | `/plugins` | Plugin management | plugins | - | HTML | server.ts:13577 | 501 placeholder, L3 |
| 77 | `POST` | `/auth/refresh` | Refresh the OAuth token now | Anthropic OAuth | - | JSON | server.ts:13582 | 501 placeholder, P6 |
| 78 | `POST` | `/v1/chat/completions` | OpenAI Chat Completions, translated to Messages | Claude CLI via /v1/messages | JSON | JSON or SSE | server.ts:13614 | ported |
| 79 | `POST` | `/v1/responses` | OpenAI Responses (Codex), translated to Messages or ChatGPT | Claude CLI or ChatGPT | JSON | JSON or SSE | server.ts:14096 | ported (Claude; ChatGPT models are L2w) |
| 80 | `POST` | `/v1/images/generations` | Image generation/edit (ChatGPT only) | ChatGPT | JSON / multipart | JSON | server.ts:14097 | 501 placeholder, L2 |
| 81 | `POST` | `/v1/images/edits` | Image generation/edit (ChatGPT only) | ChatGPT | JSON / multipart | JSON | server.ts:14098 | 501 placeholder, L2 |
| 82 | `GET` | `/v1/models` | OpenAI-style model list | `claude auth status` (subscription) | - | JSON | server.ts:14108 | ported |
| 83 | `POST` | `/v1/usage/quota/reset` | Usage windows / banked reset redemption | Anthropic OAuth usage API | JSON | JSON | server.ts:14121 | 501 placeholder, P6 |
| 84 | `GET` | `/v1/usage/quota` | Usage windows / banked reset redemption | Anthropic OAuth usage API | - | JSON | server.ts:14177 | 501 placeholder, P6 |
| 85 | `GET` | `/v1/usage/quota/all` | Usage windows / banked reset redemption | Anthropic OAuth usage API | - | JSON | server.ts:14321 | 501 placeholder, P6 |
| 86 | `GET` | `/v1/sessions/:claudeSessionId/context-usage` | Context usage for an SDK session | session store | - | JSON | server.ts:14401 | 501 placeholder, P1 |
| 87 | `GET` | `/v1/sessions/recover` | Session recovery commands | session store | - | JSON | server.ts:14416 | 501 placeholder, P1 |
| 88 | `GET` | `/v1/sessions/:key/recover` | Session recovery commands | session store | - | JSON | server.ts:14437 | 501 placeholder, P1 |
| 89 | `GET` | `/design-login` | Claude Design MCP proxy / OAuth | claude.ai design API | - | JSON | server.ts:14463,14465 | 501 placeholder, P6 |
| 90 | `POST` | `/design-login` | Claude Design MCP proxy / OAuth | claude.ai design API | JSON | JSON | server.ts:14463,14465 | 501 placeholder, P6 |
| 91 | `GET` | `/v1/design/*` | Claude Design MCP proxy / OAuth | claude.ai design API | - | JSON | server.ts:14484,14499 | 501 placeholder, P6 |
| 92 | `POST` | `/v1/design/*` | Claude Design MCP proxy / OAuth | claude.ai design API | JSON | JSON | server.ts:14484,14499 | 501 placeholder, P6 |
| 93 | `ALL` | `*` | Catch-all: logs `[PROXY] UNHANDLED`, 404 `not_found` | none | any | JSON | server.ts:14549 | ported |
