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
| S2 | Spike: `bsqlite` against Meridian's telemetry and SQLite bookkeeping files (`spikes/bsqlite/`). | None. | running |
| H1 | Differential harness: stub CLI, fixtures from upstream mocks, side-by-side runner, Meridian-vs-Meridian self-check (`harness/`). | None. | running |
| C1 | Port configuration and environment loading, with `docs/config-inventory.md`. | None. | running |

## Phase 2: the Claude path

Each item is done when the harness shows no differences for it:

| ID | Task | Depends on | Status |
| --- | --- | --- | --- |
| P1 | JSON session store (`~/.cache/meridian/sessions.json` and its locks, GC, and temp-file writes), same format. Takes its paths and settings as parameters, so it doesn't wait for C1. | None. | running |
| P1b | SQLite bookkeeping backend (`MERIDIAN_BOOKKEEPING=sqlite`) behind the same store interface. JSON stays the default. | P1, S2. | todo |
| P2 | SDK transport: translate the Python SDK's `subprocess_cli.py` and `query.py` to Blood. | S1. | running |
| P3 | HTTP server skeleton: port 3456 binding, routing, health, admission and throttling, cancellation. | S1, C1. | todo |
| P4 | `/v1/messages` (Anthropic), streaming and non-streaming. | P1, P2, P3, H1. | todo |
| P5 | OpenAI-compatible endpoints (`/v1/chat/completions`, Responses). | P4. | todo |
| P6 | Profiles, auth, and routing. | P4. | todo |
| P7 | Telemetry store and dashboard. | S2, P4. | todo |
| P8 | Drop-in trial: run Blood Meridian on a spare port with real config, then propose the launchd swap to Lloyd. | P4 to P7. | todo |

## Phase 3: later

These items wait for phase 2:

| ID | Task | Depends on | Status |
| --- | --- | --- | --- |
| L1 | Antigravity backend. | P8. | todo |
| L2 | ChatGPT backend. | P8. | todo |
| L3 | Plugins. | P8. | todo |
| L4 | Scheduled upstream tracking: diff new Meridian releases, re-extract fixtures, list port work. | H1. | todo |
