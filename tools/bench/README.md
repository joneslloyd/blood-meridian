# Memory and startup benchmark

The benchmark measures Meridian and Blood Meridian the same way: in the
harness's sandbox, with the harness's environment, against the harness's stub
`claude` CLI. It reports physical footprint and RSS for the server process,
the same separately for its child processes, the time to a healthy
`/health`, and the size on disk.

It reuses the harness by import (`harness/lib/impl.ts`, `sandbox.ts`,
`capture.ts`, and `setup.ts`), so the sandbox, the environment, the stub, and
the launcher are the harness's own, not copies.

## Run it

You need macOS (for `sandbox-exec`, `footprint`, and `vmmap`), Bun, Node, and
a prepared `upstream/` (`cd harness && bun install && bun setup.ts`):

```sh
cd tools/bench
bun install
bun bench.ts                         # A = B = Meridian, 3 repetitions
bun bench.ts --reps 5 --reference-live
```

To compare Meridian with Blood Meridian, build the binary (`blood build` in
the repository root) and pass it as B. Blood Meridian does not serve model
requests yet, so skip its load phases:

```sh
bun bench.ts --impl-b ./blood_meridian --impl-b-cwd ../.. --no-load-b
```

The options are:

| Option | Default | Meaning |
| --- | --- | --- |
| `--impl-a`, `--impl-b` | `meridian` | `meridian` runs `node dist/cli.js` in `upstream/`, exactly as the launchd agent runs Meridian. Any other value is a command, run in `--impl-*-cwd`. |
| `--no-load-a`, `--no-load-b` | off | Skip the load and after-load phases for that side. |
| `--reps` | 3 | Repetitions per side. Cells report the median and the range. |
| `--requests`, `--concurrency` | 50, 4 | The workload. |
| `--idle-wait`, `--after-wait` | 60, 30 | Seconds idle after start, and after the load. |
| `--sample-ms` | 250 | Interval between memory samples under load. |
| `--scenario` | see below | Scenario to replay (repeatable). |
| `--reference-live` | off | Read the live Meridian on port 3456 with `footprint` and `ps`, for context only. |
| `--out` | `.out/<timestamp>/` | Where `results.md` and `results.json` go. `.out/` is gitignored. |

## Method

Each repetition starts each side once, in a fresh temp root and on a fresh
port (never 3456), and runs these phases:

1. **Startup.** The clock starts just before the harness's `startImpl`
   spawns the process, and stops at the first `200` from `/health`, polled
   every 10 ms. The time includes `sandbox-exec`, process exec, and runtime
   initialisation.
2. **Idle right after start.** One memory reading as soon as `/health`
   answers.
3. **Idle after 60 s.** One reading, plus a `vmmap --summary` cross-check of
   the footprint.
4. **Load.** The workload replays harness scenarios N times at the given
   concurrency while a sampler reads memory every 250 ms. The table reports
   the highest sampled footprint and RSS, and the lifetime footprint peak at
   the end.
5. **Idle 30 s after the load.** One reading and a `vmmap` cross-check, to see
   whether the process returns memory.

Every memory reading covers the server process and, separately, every live
descendant:

- **Physical footprint** comes from `footprint` (`phys_footprint` and
  `phys_footprint_peak`). It is the figure Activity Monitor shows as Memory
  and `vmmap --summary` shows as Physical footprint; the cross-check rows
  confirm the two agree. The peak is the kernel's lifetime high-water mark for
  the process, so it includes startup.
- **RSS** comes from `ps`.
- The **server process** is the spawned process itself. `sandbox-exec` execs
  its command, so the pid is the server's.
- **Child processes** are every descendant except zombies: the stub CLI (a
  `/bin/sh` wrapper that execs Bun), and anything the server itself starts,
  such as Meridian's `ps` probes. They are reported but kept out of the
  server's numbers.

### Workload

The default scenarios are the single-request message scenarios that run under
the default server configuration: `messages-text-stream`,
`messages-text-nonstream`, `claude-code-request`, `openai-chat-stream`, and
`openai-chat-nonstream`. These are excluded:

- `passthrough-*`, which need `MERIDIAN_PASSTHROUGH=1`, a different config.
- `messages-tool-loop` and `messages-session-resume`, whose two requests
  depend on each other and need different CLI scripts.
- `rate-limit-*`, which are mostly Meridian's retry back-off, that is, idle
  time.
- `models-list` and `malformed-json`, which start no CLI process.

The stub reads one script file per server, so requests that need different
scripts cannot be in flight together. The N requests are split evenly across
the scenarios and run in blocks, one scenario at a time, each block at the
given concurrency. Session and request id headers (`x-session-id`,
`x-session-affinity`, `x-opencode-session`, `x-request-id`) get a per-replay
suffix, so replays are independent conversations rather than 50 turns of one
session. A request counts as failed unless it returns `200` and, for SSE, has
no `error` event.

### Fairness

- Both sides get the same sandbox, environment (`baseEnv`), stub, scenarios,
  and workload.
- Meridian runs as `node dist/cli.js`, as the launchd agent runs it.
- The sides alternate which goes first in each repetition, so drift in
  machine load does not favour one side.
- The run records `uptime` at the start and the load average before each run,
  and warns when the 1-minute load average exceeds the core count. When it
  does, compare medians and ranges rather than single numbers, and rerun on a
  quieter machine before quoting a result.
- The client and the sampler run in the benchmark's own Bun process. The
  sampler starts `ps` and `footprint` asynchronously so it does not stall the
  client.

### Size on disk

For Meridian, the size is `upstream/dist/` plus `upstream/node_modules/` as
`harness/setup.ts` installs them. That includes development dependencies, and
it excludes the Claude Code binaries, which `setup.ts` replaces with small
tombstones. A real `npm install -g` carries those binaries (over 500 MB on
macOS arm64); they are the `claude` CLI, not Meridian, so they are left out
here as the CLI's memory is. The Node runtime is not counted either.

For Blood Meridian, the size is the binary. It links only against
`libSystem`, so it needs no runtime.

## Limits

- **The real `claude` CLI is excluded.** Both implementations start the same
  CLI binary for each request, so its memory is identical either way. The
  benchmark runs the stub instead, and the child-process rows describe the
  stub and the server's own helpers, not Claude Code.
- **Child-process numbers are lower bounds.** A stub process lives for a few
  hundred milliseconds, so a 250 ms sampler misses some processes and some
  peaks.
- **Fresh processes, not a long-running one.** Each run lasts about two
  minutes with telemetry persistence off (`MERIDIAN_TELEMETRY_PERSIST=0`, from
  the harness environment), one default profile, and no dashboard use. A
  Meridian that has run for days with real profiles, telemetry, and the
  dashboard holds much more than a fresh one; `--reference-live` shows the
  live process's figures for context, but they are not comparable with the
  table. Measuring long-run growth needs a soak run, which this benchmark
  does not do.
- **Garbage collection timing.** Whether Node returns memory within 30 s
  depends on when V8 collects and when the allocator releases pages; one
  reading is a sample, not a steady state.
- **Machine load.** On a busy machine, startup times and sampled peaks vary
  from run to run. The table shows the range for that reason.
- **macOS only.** `footprint`, `vmmap`, and `sandbox-exec` are macOS tools.
