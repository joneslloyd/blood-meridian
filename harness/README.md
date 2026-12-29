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
variables (`serverEnv`), such as `MERIDIAN_PASSTHROUGH=1`.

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
4. Commit `fixtures/scenarios.ts`, the new JSON, and `fixtures/manifest.json`.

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
| `macos-cf-env` | `__CF_USER_TEXT_ENCODING` is dropped from the CLI's logged environment. | macOS CoreFoundation sets it in any process that loads CF (Node does, Bun does not) and children inherit it. Found by running Meridian under Node against Meridian under Bun. |
| `stub-pid` | The stub log's `pid` is dropped. | Process ids. |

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
- **Profiles and accounts.** Every scenario uses the default profile with the
  Keychain blocked. Multi-profile routing, OAuth usage, and credential refresh
  need fake credentials and a loopback OAuth server.
- **Server logs are not compared.** They are saved for debugging only.
- **macOS only** for the sandbox; elsewhere you must supply your own isolation.
- **Timing-dependent behaviour** (idle timeouts, keepalive pings, retries with
  back-off) is exercised only where a scenario's timing is stable; the
  rate-limit scenarios include Meridian's real retry delays, so each takes a
  few seconds.
