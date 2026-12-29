# Differential harness

The harness checks that Blood Meridian behaves like Meridian. It runs two
implementations, A and B, against a stub `claude` CLI, sends both the same
HTTP requests, and compares what comes back and what is left behind:

- the HTTP status, headers, and body (SSE streams parsed into events),
- everything each implementation sends to the CLI: argv, environment, and
  every stdin line,
- the files each implementation writes under its home directory
  (`sessions.json`, `session-gc.json`, lock directories, and so on),
- the implementation's exit status after a graceful `SIGTERM`.

Any difference fails the run. Until Blood Meridian exists, both sides are
Meridian, and the acceptance test is that Meridian matches itself.

## Run it

You need macOS (for the kernel sandbox), Bun, and Node 22 or newer:

```sh
cd harness
bun install
bun setup.ts               # prepare upstream/, see below
bun run.ts --self-check    # Meridian vs Meridian, then a mutated run
```

Other runs:

```sh
bun run.ts                                     # all scenarios, A = B = Meridian
bun run.ts --scenario messages-text-stream     # one scenario (repeatable)
bun run.ts --task P5                           # the scenarios that gate plan task P5 (repeatable; unions with --scenario)
bun run.ts --impl-b meridian-bun               # Meridian under Node vs under Bun
bun run.ts --impl-b ./blood-meridian --impl-b-cwd ..   # Meridian vs Blood Meridian
bun run.ts --mutate                            # B's CLI output perturbed; must fail
bun run.ts --keep                              # keep the temp roots for inspection
```

The runner prints `✓` or `✗` per scenario with up to 25 differences each
(`--max-diffs`), and exits 1 on any difference or error. The normalised
artefacts for both sides, the server logs, and `report.json` land in
`harness/.out/<timestamp>/` (gitignored); diff `<scenario>.A.json` against
`<scenario>.B.json` for the full picture.

### Implementations

`--impl-a` and `--impl-b` take a preset or a command:

| Value | Runs |
| --- | --- |
| `meridian` (default) | `node dist/cli.js` in `upstream/`, which is how Meridian runs in production. |
| `meridian-bun` | `bun bin/cli.ts` in `upstream/` (upstream's `proxy:direct`). |
| any other string | That command, split on spaces, run in `--impl-*-cwd` (default: the current directory). `{port}` in an argument is replaced by the port. |

An implementation must honour the environment Meridian honours. The runner
sets, for both sides:

| Variable | Value |
| --- | --- |
| `HOME` | `<root>/home`, so `~/.config/meridian` and `~/.cache/meridian` are fresh. |
| `MERIDIAN_PORT`, `MERIDIAN_HOST` | A free port (never 3456) on `127.0.0.1`. |
| `MERIDIAN_CONFIG_DIR`, `MERIDIAN_SESSION_DIR` | Under `<root>/home`, at their default locations. |
| `MERIDIAN_DESIGN_TOKEN_PATH` | Under the config dir; this path does not follow `MERIDIAN_CONFIG_DIR`. |
| `MERIDIAN_WORKDIR`, `PWD` | `<root>/work`. |
| `MERIDIAN_CLAUDE_PATH` | The stub CLI. |
| `MERIDIAN_CREDENTIALS_READONLY=1` | Belt and braces: no credential refresh or write is even attempted. |
| `MERIDIAN_NO_UPDATE_CHECK=1`, `MERIDIAN_NO_SELF_UPDATE=1`, `MERIDIAN_TELEMETRY_PERSIST=0`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | No background network work. |
| `XDG_*_HOME`, `TMPDIR` | Under `<root>`. |
| `PATH` | The caller's `PATH` without any directory that holds a `claude`. |
| `TZ=UTC`, `LANG=LC_ALL=C.UTF-8`, `USER=LOGNAME=harness` | Fixed. |

The environment starts from that list, not from yours. A scenario can add
variables (`serverEnv`), such as `MERIDIAN_PASSTHROUGH=1`; `{ROOT}` in a
value is the side root.

A scenario can also place inputs under the side root before the
implementation starts, identically for both sides:

- `files`: config files such as `profiles.json` or `plugins.json`, written
  at a root-relative path (`{ROOT}` in the text is the side root);
- `copies`: trees copied from `harness/` (the vendored plugin package);
- `stateExcludes`: root-relative prefixes of copied inputs that are not
  implementation state, left out of the state comparison.

A request can carry `delayMs`, a pause before it is sent, for routes that
report work finished after the previous response (telemetry rows).

## How the stub replaces the real CLI

Meridian resolves the Claude Code executable in
`upstream/src/proxy/models.ts` (`resolveClaudeExecutableAsync`). The order is:
a non-empty `MERIDIAN_CLAUDE_PATH` that exists, which wins unconditionally;
then a custom path chosen in Settings; then `claude` on `PATH` (probed with
`--version`); then the packaged binary
(`@anthropic-ai/claude-code/bin/claude.exe` if it is over 4 KB, or
`@anthropic-ai/claude-code-<os>-<arch>/claude`). The resolved path goes to the
Agent SDK as `pathToClaudeCodeExecutable` (`src/proxy/query.ts`), and the SDK
spawns it directly, because it is not a `.js` file, with
`--output-format stream-json --verbose --input-format stream-json …`.
Meridian also runs it as `claude auth status` (JSON on stdout) and
`claude --version`.

The harness sets `MERIDIAN_CLAUDE_PATH` to a per-run wrapper,
`<root>/harness/bin/claude`, which `exec`s `bun stub-cli/stub.ts`. The stub:

- answers `--version` with `2.1.354 (Claude Code)` and `auth status` with
  `{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}`;
- otherwise speaks the CLI side of stream-json: it answers every
  `control_request` from the SDK with a `control_response` (`initialize` gets
  an empty command and model list), and on each `{"type":"user"}` message it
  writes the scripted SDK messages to stdout;
- sets each message's `session_id` to the session the real CLI would use:
  `--session-id`, else `--resume` unless `--fork-session`, else an id derived
  from the spawn, so both sides see the same value;
- exits with the scripted code once the SDK closes stdin (which the SDK does
  after the first `result`), after writing any scripted stderr;
- appends every invocation (argv, every environment variable name, values only
  for a non-secret allowlist such as `CLAUDE_CODE_*` and
  `ANTHROPIC_DEFAULT_*_MODEL`) and every stdin line to `<root>/harness/cli.jsonl`.

The runner picks the script, not the request: before each request it writes
that request's `cli` entry to `<root>/harness/scenario/cli.json`, and resets
an atomic per-request spawn counter. A script is
`{ "spawns": [ … ], "default": { … } }`; spawn *n* of the request plays
`spawns[n]`, falling back to `default`. Each spawn has `messages` (played on
the first user message), optional `turns` (for later user messages),
`exitCode`, `stderr`, and `exitAfterScript`. Two directives can appear among
the messages: `{"$stub":"sleep","ms":50}` and
`{"$stub":"control_request","request":{…}}`, which sends a CLI-to-SDK control
request (such as `hook_callback` or `mcp_message`) and waits for the SDK's
answer, which is logged.

The protocol follows the Python SDK
(`_internal/transport/subprocess_cli.py`, `_internal/query.py`) and the
TypeScript SDK pinned by upstream
(`node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs`).

## Isolation and safety

Each scenario runs in a fresh temp root. Side A runs first; the root is moved
aside; side B then runs at the **same** root path and port. Sharing the path
matters: Meridian hashes the working directory into session fingerprints, so
path-derived values compare exactly instead of being normalised away.

`bun setup.ts`:

1. Runs `bun install --frozen-lockfile --ignore-scripts` in `upstream/`, so
   Claude Code's postinstall never downloads a binary.
2. Replaces every real Claude binary the platform packages ship
   (`@anthropic-ai/claude-code-<os>-<arch>/claude` and
   `@anthropic-ai/claude-agent-sdk-<os>-<arch>/claude`) with a tombstone
   script that logs and exits 126. The runner refuses to start while a real
   binary remains, and fails a scenario if a tombstone was run.
3. Builds `upstream/dist` as `bun run build` does, with Git provenance
   disabled (`GIT_DIR` pointed at nothing): a certified build would write a
   build store into the superproject's `.git/modules/upstream/`.
4. Checks `git -C upstream status` is clean. Only gitignored paths
   (`node_modules/`, `dist/`) are written.
5. Fetches the third-party plugin the plugin scenarios load
   (`@rynfar/meridian-plugin-opencode-scrub@0.2.0`) with `npm pack`, checks
   the tarball against the sha512 integrity pinned in `setup.ts`
   (`VENDORED`), and unpacks it into `harness/.vendor/` (gitignored). It is
   never read from your own `~/.config`. `--no-vendor` skips this step.

On macOS every implementation runs under `sandbox-exec` with a profile
(`lib/sandbox.ts`) that, at the kernel level, denies network egress other
than loopback; any connect to or bind of port 3456 (your live Meridian);
running `/usr/bin/security` (the login Keychain, where Claude Code keeps OAuth
tokens; Meridian reads it on macOS when no profile is configured); running
any real `claude` found on your `PATH`; and reading or writing your real
`~/.claude`, `~/.claude.json`, `~/.config/meridian`, `~/.cache/meridian`,
`~/Library/Keychains`, and `~/Library/LaunchAgents`. Before the first
scenario, the runner proves the profile holds by attempting each of these from
inside it, and refuses to run if any succeeds.

One exception is allowed: `/bin/ps` runs outside the sandbox. It is setuid
root, a sandboxed process may not exec setuid binaries, and Meridian reads
process start times with `ps -o lstart=` to identify session-lock owners;
without it every session request fails with `cannot capture publication owner
incarnation`. `ps` only reads.

On other platforms the runner refuses to start unless you pass
`--no-sandbox`. Only do that inside a disposable container or VM with no
network and no real credentials.

### In CI

The `harness` job in `.github/workflows/ci.yml` runs `bun setup.ts` and
`bun run.ts --self-check` on a `macos-15` runner, so the sandbox applies there
too. It uploads `harness/.out/` as an artifact when it fails. A commented step
in the same job shows the Meridian against Blood Meridian run; enable it once
Blood Meridian serves model requests. The `blood` job runs
`bun setup.ts --no-build`, which prepares `upstream/node_modules` for the
Blood tests without building `dist/`.

## Scenarios

Scenarios live in `fixtures/scenarios/*.json`, generated by
`fixtures/extract.ts` from `fixtures/scenarios.ts`. The SDK message lists are
built with upstream's own test helpers (`upstream/src/__tests__/helpers.ts`:
`messageStart`, `textDelta`, `toolUseBlockStart`, `inputJsonDelta`,
`blockStop`, `assistantMessage`, `makeRequest`, …) and copy the
`mockMessages` of the upstream test each one cites. Request bodies and client
headers come from upstream's captured fixtures
(`opencode-request.json`, `claude-code-request.json`, `client-headers.json`)
or from the cited test.

Upstream mocks replace the SDK's `query()`, so they omit two messages the real
CLI always sends. `frame()` adds a `system/init` first and a `result` last, as
upstream's own `passthrough-early-stop-integration.test.ts` mock does for its
result.

The scenarios are:

| Scenario | What it covers | Upstream source |
| --- | --- | --- |
| `messages-text-stream` | Streamed text to the captured OpenCode request and headers. | `claude-executable-settings.test.ts` event list; `opencode-request.json`; `client-headers.json` |
| `messages-text-nonstream` | Non-streamed text; usage from the assistant message. | `integration.test.ts` › forwards input/output tokens… |
| `messages-tool-loop` | Two requests: `tool_use`, then `tool_result` answered with text (headerless, so Meridian starts a fresh session and replays). | `integration.test.ts` › Step 1 and Step 2 |
| `messages-session-resume` | Two requests with one `x-opencode-session`; the second runs `--resume`. | `proxy-session-resume.test.ts` › should use resume option… |
| `passthrough-thinking-stream` | Passthrough, streamed: thinking then a client `tool_use`, `mcp__oc__` prefix stripped. | `proxy-passthrough-thinking.test.ts` › forwards thinking and tool_use blocks with correct indices |
| `passthrough-thinking-nonstream` | Passthrough, non-streamed: Turn 2 thinking and prose suppressed. | `proxy-passthrough-thinking.test.ts` › returns only Turn 1 tool_use blocks… |
| `rate-limit-nonstream`, `rate-limit-stream` | CLI ends with an `is_error` result and exits 1; Meridian retries, then answers 429 (or an SSE `error` event). | `error-telemetry-profile.test.ts` › keeps a pinned failure attributed… |
| `openai-chat-nonstream`, `openai-chat-stream` | `POST /v1/chat/completions`. | `proxy-openai-compat.test.ts` |
| `claude-code-request` | The captured Claude Code request (multi-block system prompt). | `claude-code-request.json` |
| `models-list` | `GET /v1/models`. | `proxy-openai-compat.test.ts` |
| `malformed-json` | A truncated body is rejected with 400 before any CLI spawn. | `proxy-openai-compat.test.ts`, `error-telemetry-profile.test.ts` |

Since H2, scenarios are built by one module per area, all called from
`buildScenarios`: `scenarios-openai.ts` (P5), `scenarios-profiles.ts` (P6),
`scenarios-telemetry.ts` (P7), `scenarios-plugins.ts` (PL1),
`scenarios-admin.ts` (admin and probe routes), with the shared framing
helpers in `common.ts`. The P1b scenarios are the P4 message scenarios
cloned in `scenarios.ts` with `MERIDIAN_BOOKKEEPING=sqlite`. Every scenario
carries a `task` field naming the plan task (`docs/plan.md`) it is the
definition of done for; `--task` selects by it.

| Scenario | Task | What it covers | Upstream source |
| --- | --- | --- | --- |
| `admin-session-routes` | P1 | `/v1/sessions/recover`, `/v1/sessions/:key/recover` (known and unknown), `context-usage` for an unknown session, after one keyed request. | `proxy-session-recovery.test.ts`, `proxy-context-usage-store.test.ts`, E2E E29 |
| `*-sqlite` (8 scenarios: `messages-text-stream`, `messages-text-nonstream`, `messages-tool-loop`, `messages-session-resume`, `passthrough-thinking-stream`, `passthrough-thinking-nonstream`, `rate-limit-nonstream`, `claude-code-request`) | P1b | The P4 scenario of the same name with `MERIDIAN_BOOKKEEPING=sqlite`; `session-bookkeeping.sqlite` and `session-bookkeeping-maintenance.sqlite` compared by content. | As the P4 scenario; E2E "Asynchronous JSON store and SQLite transaction parity (#1220)"; `docs/configuration.md` "SQLite session bookkeeping" |
| `admin-routes-ported` | P3 | The routes routes.md lists as ported: `/livez`, `/readyz`, `/health` (GET, HEAD), `/inflight`, JSON landing, CORS preflight, session cancel and cache-beat, disabled `/antigravity/*`, `/health/` and the catch-all, `/drain` start, malformed body and end. | `drain.test.ts`, `inflight.test.ts`, `proxy-health-degraded.test.ts`, E2E E12, E16 |
| `models-list` | P3 | See above. | |
| `admin-upstream-reachability` | P4 | `PUT /upstream-reachability` set, clear, and its 400s, seen through `/readyz` and `/health`. | `upstream-reachability-routes.test.ts` |
| The 11 phase-1 message scenarios above | P4 | See above. | |
| `openai-chat-nonstream`, `openai-chat-stream` | P5 | See above. | |
| `openai-chat-tools-stream` | P5 | Three streamed tool_use blocks: tool_call indexes 0, 1, 2. | `proxy-openai-compat.test.ts` › multiple sequential tool_use blocks… |
| `openai-chat-tools-interleaved-stream` | P5 | Interleaved argument fragments across two tool calls; text then tool. | `proxy-openai-compat.test.ts` › keeps each tool's arguments…; text-then-tool stream… |
| `openai-chat-tool-results` | P5 | A headerless client-driven tool loop over three rounds (`tool_calls`, then `tool` messages). | `openai-tool-loop-identity.test.ts` |
| `openai-chat-images` | P5 | `image_url` data URL and a base64 PDF `file` part. | `proxy-openai-compat.test.ts` › preserves data-url image_url…; preserves base64 PDF… |
| `openai-chat-response-format`, `openai-chat-response-format-stream` | P5 | `json_schema` answered from `structured_output`, `null`, `json_object` (400), schema or `json_object` with tools; streamed schema. | `proxy-openai-compat.test.ts` (five non-streaming tests, one streaming) |
| `openai-chat-errors` | P5 | Truncated, empty, null, array bodies; missing and empty `messages`. | `proxy-openai-compat.test.ts` › rejects $label…; returns 400…; E2E E16 |
| `openai-chat-system-thinking` | P5 | Thinking filtered; plain system prompt; `reasoning_effort`. | `proxy-openai-compat.test.ts` |
| `openai-chat-stream-usage` | P5 | `stream_options.include_usage` with cache tokens. | `proxy-openai-compat.test.ts` › emits complete cached usage… |
| `openai-chat-zed-session`, `openai-chat-zed-effort` | P5 | Zed: `prompt_cache_key` sessions, title one-shot, neutral cwd, effort default/none/low, `x-meridian-agent: zed`. | `proxy-openai-compat.test.ts` › Zed session continuity; E2E "Zed adapter" |
| `responses-text-nonstream`, `responses-text-stream` | P5 | `/v1/responses` object and SSE sequence. | `proxy-responses-endpoint.test.ts` |
| `responses-errors` | P5 | OpenAI-shaped 400s: malformed, null, array, object input, object tools, missing input. | `proxy-responses-endpoint.test.ts` |
| `responses-forced-passthrough` | P5 | Passthrough forced with `MERIDIAN_PASSTHROUGH=0`. | `proxy-responses-endpoint.test.ts` |
| `responses-images` | P5 | `input_image` (both modes) and `input_file` PDF. | `proxy-responses-image.test.ts`, E2E E18 |
| `responses-prompt-cache-key` | P5 | Resume on a stable `prompt_cache_key`, not across keys or without one. | `proxy-responses-endpoint.test.ts` (#655) |
| `responses-codex-thread` | P5 | Codex subagent thread isolation via `x-codex-turn-metadata`. | `proxy-responses-endpoint.test.ts`, E2E E47 |
| `responses-codex-namespaces-nonstream`, `-stream` | P5 | Codex namespace and custom tools, an aliased call returned with `namespace`, then an array `function_call_output`. | `openai-responses-namespaces.test.ts`, E2E E46 |
| `profiles-admin-routes` | P6 | `/profiles/list`, `/profiles/health`, `/health`, switch active and back, unknown profile 400, rename 400s and read-only 403, `/settings/api/routing`. | `profile-switch-integration.test.ts`, `routing-settings-routes.test.ts`, E2E P1, P2, P7, P9 |
| `profiles-header-selection` | P6 | `x-meridian-profile` per request; same messages on the other profile start fresh. | `profile-switch-integration.test.ts`, E2E P4 to P6 |
| `profiles-pinned-strict` | P6 | Priority routing; a pin naming no profile is `400 unknown_profile` on messages, `/auth/refresh` and `/v1/design/*`. | `pinned-profile-strict.test.ts` |
| `profiles-sticky-routing` | P6 | `MERIDIAN_ROUTING=sticky` across both profiles, repeat stickiness, header override, subagent. | `sticky-routing-integration.test.ts` |
| `profiles-active-routing-golden` | P6 | Default routing: everything on the first profile. | `sticky-routing-integration.test.ts` › GOLDEN… |
| `telemetry-json-memory`, `telemetry-json-persisted` | P7 | Two requests, then every `/telemetry/*` JSON route, `/metrics` and `/settings/api/telemetry`; persisted run compares `telemetry.db`. | `telemetry-routes.test.ts`, `telemetry-sqlite.test.ts`, E2E E11 |
| `telemetry-empty` | P7 | The same routes on an empty store. | `telemetry-routes.test.ts`, `telemetry-prometheus.test.ts` |
| `settings-api-read` | P7 | Every `GET /settings/api/*`. | `*-settings-routes.test.ts`, `claude-executable-settings.test.ts` |
| `dashboard-pages` | P7 | HTML pages `/`, `/telemetry`, `/profiles`, `/providers`, `/settings`, `/plugins`, the icon, `/providers/status`, `/providers/view`. | `telemetry-routes.test.ts`, `telemetry-icon.test.ts`, E2E "Responsive contained/wide pages" |
| `plugin-opencode-scrub-stream`, `-nonstream` | PL1 | The captured OpenCode request through opencode-scrub 0.2.0 from `plugins.json`: the scrubbed system prompt in the CLI's `initialize`, `/health`, `/plugins/list`. | `plugin-integration.test.ts`, E2E "Scrub plugin headless acceptance", `docs/plugins.md` |

Some scenarios reach a route whose behaviour belongs to a later task than
the one named: `dashboard-pages` reads `/plugins` (L3) and
`settings-api-read` reads `/settings/api/chatgpt` (L2), and the plugin
scenarios read `/plugins/list` (L3). They are listed under the task that
owns most of their content.

The profile scenarios write the same `profiles.json` into the sandbox
config dir: two `oauthToken` profiles, `personal` and `work`, with fake
token strings. The stub logs the token variable by name only, and logs the
per-profile `CLAUDE_CONFIG_DIR`, so the CLI record shows which profile
served each request. The sandbox still blocks the Keychain and every
non-loopback connection.

The rate-limit mock in upstream throws `429 rate limit reached for this
account` from `query()`. The stub reproduces how the real SDK raises the same
condition: the CLI emits an `is_error` result with that text and exits 1, and
the SDK throws `Claude Code returned an error result: …`.

### Add a scenario

1. Find the upstream test that covers the behaviour, under
   `upstream/src/__tests__/`.
2. Add a block to `buildScenarios` in `fixtures/scenarios.ts`. Call
   `reseed("<name>")` first, build the messages with the same helper calls as
   the test, wrap them with `frame()`, and cite the test as
   `"<file> :: <describe> › <test title>"` in `sources`.
3. Run `bun fixtures/extract.ts`, then `bun run.ts --scenario <name>`.
4. Commit the scenario module, the new JSON, and `fixtures/manifest.json`.

Sources are cited relative to `upstream/src/__tests__/` for tests and their
fixtures, and relative to `upstream/` for `E2E.md`, `docs/…`, `scripts/…`
and `src/…`. A markdown source with a ` :: <heading>` names a section: the
extractor checks the heading still exists and records a hash of that
section only, so an unrelated E2E.md edit does not flag the scenario.

### Regenerate after an upstream bump

After moving the submodule and `UPSTREAM_VERSION`:

```sh
bun setup.ts                      # reinstall, neutralise binaries, rebuild dist
bun fixtures/extract.ts --check   # what drifted
```

`--check` fails if a cited upstream file or test title has gone, if a cited
file's hash differs from `fixtures/manifest.json` (re-read that test and
update `scenarios.ts` if its mocks changed), or if regeneration would change
any JSON. Then run `bun fixtures/extract.ts` and `bun run.ts --self-check`.
`crypto.randomUUID` is seeded during extraction, per scenario, so unchanged
inputs give byte-identical output.

## What is compared, and every normalisation

Both sides are normalised the same way, then compared structurally. Values
are compared exactly unless a rule below applies. Each rule is narrow and
exists because the value is genuinely volatile; the list is the `RULES`
array in `lib/normalise.ts`.

| Rule | What | Why |
| --- | --- | --- |
| `derived-resource-key` | A 64-hex value equal to `sha256(configDir + NUL + sessionId)` for a locator found in the same artefacts becomes `<resource-key configDir\|sessionId>`; a `meta.fenceSlots` key equal to its first 4 hex becomes `<fence-slot …>`. Applied first (`lib/derived.ts`). | Transcript resource keys and lifecycle fence slots hash the random session id. The derivation is recomputed, not ignored, so a wrongly derived key still differs. |
| `root-path` | The scenario's temp root, and its `/private` alias, becomes `<ROOT>`. | Both sides share the root, so this never hides a difference; it keeps artefacts readable across runs. |
| `port` | The scenario's port after `127.0.0.1`, `localhost` or `[::1]` becomes `<PORT>`. | As `root-path`. |
| `uuid` | Each distinct UUID becomes `<uuid:N>`, numbered by first appearance across the side's responses, then CLI log, then state. | Session, generation and request ids are random. Numbering by appearance keeps relations: the `x-claude-session-id` header must equal `--session-id` and the id in `sessions.json`. |
| `control-request-id` | `request_id` of SDK control requests and responses becomes `<ctrl:N>`. | The Agent SDK generates them randomly. |
| `epoch-ms` | Integers in the epoch-millisecond range under keys ending `At`, `_at`, `time`, `timestamp` or `date` become `<epoch-ms>`; `msg_<13 digits>` ids become `msg_<epoch-ms>`. | `createdAt`, `lastUsedAt`, `updatedAt`, and non-streamed message ids built from `Date.now()`. |
| `epoch-s` | An OpenAI `created` field in epoch seconds becomes `<epoch-s>`. | Wall-clock time per completion. |
| `header-date` | The `date` response header is dropped. | Wall-clock time. |
| `connection-keep-alive` | A `connection: keep-alive` response header is dropped. | Blood's `http` package writes no `Connection` line on a persistent HTTP/1.1 reply, where Node writes `keep-alive`; the two mean the same. Any other value, such as `close` on a JSON reply, still differs. |
| `sse-connection` | On a `text/event-stream` response, the `connection` header is dropped. | Blood's `http` package always ends a streamed body with `Connection: close`, where Node keeps the connection alive. The events are compared as usual; only connection reuse after a stream differs. |
| `macos-cf-env` | `__CF_USER_TEXT_ENCODING` is dropped from the CLI's logged environment. | macOS CoreFoundation sets it in any process that loads CF (Node does, Bun does not) and children inherit it. Found by running Meridian under Node against Meridian under Bun. |
| `stub-pid` | The stub log's `pid` is dropped. | Process ids. |

H2 added rules for the new scenarios. They live in `lib/volatile.ts`
(`VOLATILE_RULES`), applied after `lib/derived.ts` and before the rules
above, so `lib/normalise.ts` is unchanged:

| Rule | What | Why |
| --- | --- | --- |
| `responses-id` | `resp_<32 hex>` becomes `resp_<hex:N>` by first appearance, also inside `msg_resp_…` item ids. | Meridian mints it from randomUUID per response; numbering keeps the item ids tied to their response. |
| `epoch-s-created-at` | An epoch-seconds integer under `created_at` becomes `<epoch-s>`. | The Responses object's wall-clock creation time. |
| `epoch-ms-asof` | An epoch-ms integer under `asOf` becomes `<epoch-ms>`. | `/profiles/health` stamps its answer; the key escapes `epoch-ms`. |
| `iso-now` | An ISO-8601 UTC instant within two days of the run, whole or inside text, becomes `<iso-now>`. | `/health` `upstream.claude.since` and the `/readyz` override expiry. Fixed dates further away are left alone. |
| `telemetry-timing` | Only in responses to `/telemetry/*`, `/metrics` and `/plugins/list`, and in `telemetry.db`: measured durations (`ttfbMs`, `totalDurationMs`, `upstreamDurationMs`, `proxyOverheadMs`, the queue waits, `avgTotalMs`, `p50TotalMs`, `p50TtfbMs`, their snake_case columns, the percentile objects, a plugin hook's `totalMs`) become `<ms>`; `requestsPerMinute` becomes `<rate>`; timeseries `start`/`end` become `<epoch-ms>`; `meridian_request_duration_ms_bucket` and `_sum` sample values become `<timing>`; `sessionWait=<n>ms` in log text becomes `sessionWait=<ms>`; `content-length` of these responses is dropped. | Wall-clock measurements of the stub and the scheduler. Counts, models, modes, statuses, tokens, costs, lineage, labels and `_count` stay exact; the body that content-length measures is compared after normalisation. |

`derived-resource-key` also recognises the SQLite store's shapes: a
`resources` row's `config_dir`/`session_id` columns are locators, and a
`fence_slots` row's `slot` value is a fence slot.

**SQLite files** are compared by content, never bytes (`lib/sqlite.ts`). A
file with the SQLite header is copied with its `-wal`/`-shm` to a scratch
directory (so reading it cannot checkpoint the original) and captured as
the non-`INSERT` lines of `sqlite3 .dump` (schema, pragmas, transaction
framing) plus every table's rows from `sqlite3 -json`, so each value keeps
its column name and the rules above apply as they do to JSON (timestamps
under `timestamp`/`created_at`, UUIDs, derived keys). A `*_json` text column
becomes `{"$json": <parsed>}` only when re-serialising gives back exactly
the stored text, so the comparison stays byte-exact. Sidecar files
(`-wal`, `-shm`, `-journal`) are listed but not compared.

Structural choices, also deliberate:

- **Probes are compared as a set.** `claude --version` and `claude auth
  status` runs are compared as the set of distinct invocations over the whole
  scenario, not per request or by count. Meridian runs them from background
  timers and caches (auth status has a 60-second TTL), so their timing and
  count depend on scheduling, not on behaviour.
- **CLI records are grouped per request and ordered by spawn.** Records from
  concurrent spawns interleave arbitrarily in the log; within one spawn,
  order is kept.
- **Settling.** After each response the runner waits for every spawned stub
  to exit (up to 15 seconds) and for the files under the root to stop changing
  for 300 ms (up to 5 seconds). State is captured after a graceful shutdown.
- **State excludes harness plumbing**: `<root>/harness/` (stub, logs,
  sandbox profile) and `<root>/xdg/cache/bun/` (the stub's own Bun cache).
  JSON and JSONL files are compared parsed; other text files as text; binary
  files by size and SHA-256. Directories are listed, so lock directories that
  are left behind count.

## Known gaps

- **Passthrough without hooks.** The stub does not call Meridian's
  `PreToolUse` hook or its in-process MCP server the way the real CLI does
  when the model calls a client tool; it replays what upstream's mocks
  replay. The `$stub` `control_request` directive is the way to script
  those exchanges once a scenario needs them.
- **No transcripts on disk.** The stub writes no
  `~/.claude/projects/…/<session>.jsonl`. Meridian resumes anyway (it does
  not check), but anything that reads transcripts back, such as session GC
  deletion or `importSessionToStore`, is not exercised.
- **Profiles and accounts.** The P6 scenarios use two `oauthToken` profiles
  with fake tokens. `claudeConfigDir` profiles (Keychain-backed on macOS),
  OAuth login, usage and organisation fetches, and credential refresh need a
  loopback OAuth server and are not exercised; `/profiles/events` (an
  unbounded SSE stream) and the write routes of `/settings/api/*` are not
  requested.
- **Responses tool continuation.** The stub does not emit the passthrough
  checkpoint the real CLI's hooks produce, so a Codex follow-up after a
  forwarded tool call starts a fresh session here, as it does under
  upstream's mocks.
- **Server logs are not compared.** They are saved for debugging only.
- **macOS only** for the sandbox; elsewhere you must supply your own isolation.
- **Timing-dependent behaviour** (idle timeouts, keepalive pings, retries with
  back-off) is exercised only where a scenario's timing is stable; the
  rate-limit scenarios include Meridian's real retry delays, so each takes a
  few seconds.
