# Spike findings

These are the results of the phase 1 feasibility spikes, against Blood 0.0.26
and Meridian v1.101.0.

## S1: driving the claude CLI while serving SSE

The spike is in `spikes/process-sse/`. Blood can drive long-lived child
processes over piped NDJSON while one HTTP server keeps serving other requests:

- SSE events reach the client 0 to 1 ms after the child writes the line.
- `/ping` answers in under 1 ms while two streams run.
- Two children run concurrently and stay alive between turns.
- The real CLI completes the `initialize` control exchange and one turn.

The design is one `std.tasks.PoolTasks` runner thread per child, blocking on
stdout and publishing frames into a mutex-protected table, then calling
`ServerHandle.wake()`. `std.sys.IoChild` keeps its pipe descriptors private, so
child output cannot join the server's event loop directly.

Findings the port must act on:

- The CLI child inherits `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` from the
  shell. The transport must build the child environment exactly as Meridian
  does, or the CLI loops back into the proxy.
- The CLI's `result` message does not start with `"type"`. Parse each line as
  JSON; never match on a line prefix.
- Cancellation on client disconnect, a bounded job queue, stderr handling, and
  child restart are not in the spike and belong to P2 and P3.

Blood traps hit:

- Layer `view` parameters fail to parse, despite `language.md`.
- `fork { ... }` needs its errors handled inside (`?? ()`), joined with
  `join_ok`.
- Linear values created before a fallible `?` give `linear_not_consumed`.
- Enum errors in `catch` need an `err =>` arm, not a struct pattern.

## S2: bsqlite against Meridian's SQLite files

The spike is in `spikes/bsqlite/`.

### Telemetry: supported

`telemetry.db` (`MERIDIAN_TELEMETRY_DB`, default
`$MERIDIAN_CONFIG_DIR/telemetry.db`) is off by default and enabled by
`MERIDIAN_TELEMETRY_PERSIST` or the `telemetryPersist` setting. Blood ran
upstream's startup SQL on fresh, legacy, and crash-left WAL databases, wrote
every upstream insert, and returned byte-identical results for all 11 upstream
read queries. `integrity_check` passed throughout.

One gap: in `journal_mode=DELETE`, a Blood writer lost 2 to 5% of writes to
`database is locked` while another process read every 5 ms, and the busy
timeout did not help. Upstream already drops failed telemetry writes, so the
port retries instead.

### SQLite bookkeeping: read-only until bsqlite is fixed

`session-bookkeeping.sqlite` (`MERIDIAN_BOOKKEEPING=sqlite`, off by default)
has 12 `STRICT` tables, 11 triggers, and JSON `CHECK` constraints, and upstream
refuses a file whose `sqlite_master` differs from its expected text. Replaying
upstream's 330 recorded statements, 297 gave identical results. Three gaps
remain:

1. **Expression index blocks write opens.** `resources_due` indexes
   `coalesce(next_attempt_at,0)`; every bsqlite write open fails with
   `unsupported SQLite feature`. Dropping the index is not an option, because
   upstream then rejects the file. This needs a fix in bsqlite.
2. **Correlated `EXISTS` and `NOT EXISTS`** are unsupported. The port rewrites
   them as `IN (SELECT ... JOIN ...)`, which gave identical results.
3. **`PRAGMA quick_check`** is unsupported. The port uses `integrity_check`.

Concurrent WAL access between libsql and Blood processes was clean in both
directions over 200 writes.

### Update: the bsqlite fix (B1)

Branch `bsqlite-expression-index` on `github.com/joneslloyd/blood` (commits
`f445b0d5` and `db41954c`) adds expression-index maintenance on every write
path and `PRAGMA quick_check`. bsqlite's full suite passes (1,844 tests). From
Blood, it opened Meridian's real bookkeeping schema for writing, replayed
upstream's recorded writes, and produced a file whose `.dump` is byte-identical
to upstream's; `sqlite3` checks and upstream's verifier accept it. Correlated
`EXISTS` stays unsupported, so the port keeps its `IN (SELECT ... JOIN ...)`
rewrite.
