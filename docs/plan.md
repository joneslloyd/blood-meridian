# Plan

This file tracks the port's work items and their status. The orchestrating
agent updates it as work finishes and starts.

Statuses are `todo`, `running`, `review` (finished, awaiting the orchestrator),
`done`, and `blocked`.

## Phase 1: feasibility and harness

These items run in parallel:

| ID | Task | Depends on | Status |
| --- | --- | --- | --- |
| S1 | Spike: drive `claude.exe` over piped NDJSON while serving concurrent SSE (`spikes/process-sse/`). | None. | done |
| S2 | Spike: `bsqlite` against Meridian's telemetry and SQLite bookkeeping files (`spikes/bsqlite/`). | None. | done |
| H1 | Differential harness: stub CLI, fixtures from upstream mocks, side-by-side runner, Meridian-vs-Meridian self-check (`harness/`). | None. | done |
| C1 | Port configuration and environment loading, with `docs/config-inventory.md`. | None. | done |

## Phase 2: the Claude path

Each item is done when the harness shows no differences for it:

| ID | Task | Depends on | Status |
| --- | --- | --- | --- |
| P1 | JSON session store (`~/.cache/meridian/sessions.json` and its locks, GC, and temp-file writes), same format. Takes its paths and settings as parameters, so it doesn't wait for C1. | None. | done |
| B1 | Add expression-index write support to bsqlite, in a local copy, so it can open Meridian's bookkeeping file for writing (see `docs/spike-findings.md`). | S2. | done |
| P1c | Session machinery P1 deferred: the `session-gc.json` lock and transactions, the GC deletion child, turn locks, SDK process gates, deletion gates, and lineage verification (`verifyLineage`). | P1. | done |
| P1b | SQLite bookkeeping backend (`MERIDIAN_BOOKKEEPING=sqlite`) behind the same store interface, on the patched bsqlite at `joneslloyd/blood` branch `bsqlite-expression-index`. JSON stays the default. | P1, B1. | done |
| P7a | Telemetry store (`telemetry.db`) on bsqlite, as a storage module. | S2. | done |
| P2 | SDK transport: translate the Python SDK's `subprocess_cli.py` and `query.py` to Blood. | S1. | done |
| P3 | HTTP server skeleton: port 3456 binding, routing, health, admission and throttling, cancellation, error responses (`errors.ts`). Takes config as parameters until C1 lands. | S1. | done |
| T1 | Client adapters and transforms (`adapters/`, `transforms/`, `adapter.ts`, `transform.ts`, `messages.ts`), as pure logic. | None. | done |
| T2 | OpenAI translation (`openai.ts`, `openaiResponses.ts`), as pure logic. | None. | done |
| T3 | Model catalogue and mapping (`models.ts`), as pure logic. | None. | done |
| P1d | SQLite bookkeeping, lifecycle half: resources, leases, GC and deletion in SQLite mode (`lifecycle*Sql.ts`), behind a lifecycle service in `session_backend.blood`, with the correlated `EXISTS` queries rewritten as `IN (SELECT ... JOIN ...)` and each proved equivalent in `sqlite3`. Also the bookkeeping maintenance CLI, migration and export. Until then, `MERIDIAN_BOOKKEEPING=sqlite` is half supported. | P1b, P4. | todo |
| J1 | Merge the four copies of the JavaScript JSON helpers (`config_js`, `messages_js`, `openai_js`, `session_json`, `errors_js`, `pricing_js`, `ui_js`, and P6a's `routing_json`) into one module. | P1c, P6a, P3. | todo |
| P4 | `/v1/messages` (Anthropic), streaming and non-streaming. | P1, P1c, P2, P3, T1, H1. | done |
| P4b | `/v1/messages` follow-ups P4 deferred (structured output and the auxiliary 5-minute pin and replay blocks were done in P5): `PUT /upstream-reachability` and its state machine; `x-meridian-cache-ttl`; `anthropic-beta` filtering; tool-result caps and replay trimming; mid-conversation tool changes; automatic tool deferral; undo forks; passthrough early-stop checkpoints; auxiliary forks; interrupted turns; CLI busy-session retries; compaction notes and file-change summaries; prompt-cache keepalive; internal-mode MCP file tools; copying the tool-results-withheld and compaction headers to OpenAI clients; restart-drain holds and cancelling a non-streamed turn when its client disconnects; the `claudeLog` event stream; and wiring SQLite bookkeeping into turns. Also: turns see the environment as it was at startup (`std.sys.Env.Fixed`), so check that against upstream. | P4. | todo |
| P5 | OpenAI-compatible endpoints (`/v1/chat/completions`, Responses). | P4. | done |
| P6a | Profiles, routing, and rate-limit state as pure logic and file formats; login, token refresh, and usage calls excluded. | C1. | done |
| P6b | Profile login, token refresh, usage and organisation fetches, Keychain access, and the `meridian profile` commands, as I/O modules tested against a fake server. | P6a. | done |
| P6 | Profiles, auth, and routing: wiring into requests and timers (drain the auth-lifecycle queue promptly, drive `schedule_next`, log lifecycle transitions, never hold the server lock across network calls), concurrent request sharing and refresh deduplication, `meridian profile remove` and `rename`, and hidden token input. | P4, P6a, P6b. | running |
| T4a | Telemetry data, pricing, and the telemetry JSON and `/metrics` APIs, as pure logic. | C1. | done |
| T4b | Server-rendered dashboard pages, as pure rendering. | C1. | done |
| Z1 | Local time zones from the system's zoneinfo (Blood has no time-zone database), for the dashboard's reset times. | T4b. | done |
| P7 | Telemetry and dashboard wiring into the server. Also store `LocalClock` offsets in seconds, not minutes (Z1 found pre-1900 local-mean-time offsets render 20 s off). | P4, P7a, T4a, T4b, Z1. | running |
| PL1 | Plugin loading (`plugins.json`) and a native Blood rewrite of `@rynfar/meridian-plugin-opencode-scrub`, byte for byte against the original. | T1. | done |
| SEC1 | Security housekeeping from an outside scan. Done: `SECURITY.md` (private reporting enabled, unaudited crypto, FFI/libc, process probes). Done in CI2: the transport tests' portable PATH. Remaining: (2) pin the Blood toolchain in `package.blood`; (3) run the `which claude` lookup in `transport_claude_cli.blood` as an argument list, not `/bin/sh -c`. | P4, P1b. | todo |
| H2 | Harness scenarios for P5, P6, P7, P1b and plugins, extracted from upstream's tests and E2E procedures. | H1. | done |
| BM1 | Memory and startup benchmark: both implementations, same sandbox and workload, footprint idle, under load, and after. | H1. | done |
| BM2 | Soak benchmark: run both implementations for hours under a replayed realistic workload (several profiles, telemetry on, many sessions) and chart footprint over time, so the long-run growth seen in the live Meridian (75 MiB fresh, 543 MB after ten days) is compared like with like. | BM1, P4. | todo |
| R1 | Put the benchmark results front and centre in the README, directly under the banner: Meridian against Blood Meridian on idle and peak memory, startup time and size on disk, measured with `tools/bench/` on the same workload, with the method linked. Only full, like-for-like numbers, never the partial pre-P4 ones; quote fresh and soak figures separately. | BM1, BM2, P4. | todo |
| CI1 | GitHub Actions CI: Blood check, lint, test and build; the harness self-check; the tracker's tests. | H1. | done |
| L3b | Wire the JavaScript plugin host into the server: fork `run_plugin_host` beside it, provide `PluginHost.Live`, load with `load_plugins_hosted`, and run hooks with the hosted runners (`messages_route_prepare.blood` has the TODO). | P4, L3. | todo |
| CI2 | Make CI green: the five SQLite parity tests failing only on GitHub's macOS runner, remaining lint findings outside the ChatGPT files, and the transport tests' hard-coded PATH. | CI1. | done |
| P8 | Drop-in trial: run Blood Meridian on a spare port with real config, then propose the launchd swap to Lloyd. | P4 to P7, PL1. | todo |

## Phase 3: later

These items wait for phase 2:

| ID | Task | Depends on | Status |
| --- | --- | --- | --- |
| L1a | Antigravity backend, pure logic: protocol, translation, history, replay, trimming, tokens. | C1, T2. | done |
| L1 | Antigravity backend's I/O half as modules: the `agy` process and runtime, `AgState` on SQLite, jobs, attachments, grammar and schema, plugins. | L1a. | running |
| L1w | Wire the Antigravity backend into the server. | P4, L1. | todo |
| L2a | ChatGPT backend, pure logic: translation, catalogue, credentials, refresh decisions, seats and usage. | C1, T2. | done |
| L2 | ChatGPT backend: the I/O half (HTTP, streaming reads, login, lease staging, store writes, seat CLI, migration), the unported logic (`parity.ts`, `profiles.ts`, `profileSurface.ts`, `external.ts`, `importPool.ts`, `seatOps.ts`, `recovery.ts`, `codex/service.ts`, provider cards), as modules. | L2a. | running |
| L2w | Wire the ChatGPT backend into the server. | P4, L2. | todo |
| L3 | A sidecar process (Bun or Node) that hosts arbitrary JavaScript plugins with no native rewrite, started only when `plugins.json` lists one. | PL1. | done |
| L4 | Scheduled upstream tracking: diff new Meridian releases, re-extract fixtures, list port work. | H1. | done |
