# Configuration inventory

This inventory lists every environment variable, CLI flag, config file and
`settings.json` key that Meridian's Claude path reads, as of `meridian-v1.101.0`
(`upstream/`). It is the checklist for the `config` port in the root package
(`config*.blood`, namespace `blood_meridian.config`). Source lines refer to
`upstream/`.

## Summary

The counts, by status:

| Group | Count | Status |
| --- | --- | --- |
| Environment variables, Claude path | 133 | Ported to `blood_meridian.config`. |
| Environment variables shaping the SDK child process | 17 | Deferred to the query subsystem, which builds the child environment. |
| Internal and test-only variables | 12 | Deferred to the subsystems that set them for their own children. |
| Antigravity variables (`MERIDIAN_AGY_*`) | 25 | Later phase. |
| ChatGPT and Codex variables | 4 | Later phase. |
| CLI commands and flags | 25 | Ported (`parse_command`), except the bodies of `setup --antigravity`, `chatgpt-migrate` and `instance-import`, which are later phase. |
| Config and cache files | 23 | Paths ported (`resolve_paths`); `settings.json` read and parse ported; every other file's contents belong to its owning subsystem. |
| `settings.json` keys | 21 Claude-path keys, 5 later-phase | Claude-path keys read by their resolvers; the settings API's validation belongs to the HTTP subsystem. |

## Reading conventions

Meridian's parsing is the specification, including its accidents. Each row
says which of these shapes applies:

* **`env(S)`** (`src/env.ts:13`): `MERIDIAN_S ?? CLAUDE_PROXY_S`. Because it uses
  `??`, an empty `MERIDIAN_` value wins over a set alias. Blood: `Env.alias`.
* **`envBool`** (`src/env.ts:52`): exactly `1`, `true` or `yes`; case-sensitive,
  untrimmed. Blood: `Env.bool`.
* **`envInt` / `envIntValue`** (`src/env.ts:81-95`): unset or `""` falls back;
  otherwise `parseInt(v, 10)` if finite. `"12abc"` is 12, `" 7"` is 7, `"1e3"`
  is 1, `"0x10"` is 0. No clamp unless the call site adds one. Blood:
  `Env.int`, `Env.int_value`, `js_parse_int`.
* **`Number()`**: the whole trimmed string must be a number; `""` and
  whitespace are 0, `"0x10"` is 16, `"1e3"` is 1000, `"Infinity"` is infinite.
  Blood: `js_number`.
* **`/^\d+$/` gate**: ASCII digits only, no sign, space, point or exponent;
  leading zeros allowed. Blood: `all_ascii_digits`.
* **`??` versus `||`**: `??` keeps `""`; `||` and truthiness treat it as unset.
  The difference changes behaviour for several variables, flagged below.
* **`trim`** means ECMAScript `trim`, which strips Unicode whitespace
  (`js_trim`), and `toLowerCase` uses `std.text.lower`.

Read timing also follows upstream. **Start** means read once (at import or
when the server starts); **request** means re-read on each request or
evaluation, so the Blood caller must resolve again with a fresh `Env` and
`Settings`.

## Listener and process

| Name | Alias | Default | Parsing and quirks | Precedence | Read | Source | Blood |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `MERIDIAN_PORT` | `CLAUDE_PROXY_PORT` | `3456` | `parseInt(M ?? C ?? "3456", 10)`. Empty is `NaN`, not 3456; `"3457abc"` is 3457. `profile switch` uses the unparsed string in its URL. | Env only; no CLI flag. | Start | `bin/cli.ts:324`, `src/proxy/profileCli.ts:851` | `ServerConfig.port`, `port_text` |
| `MERIDIAN_HOST` | `CLAUDE_PROXY_HOST` | `127.0.0.1` | `??`, so `""` is kept (binds all interfaces); untrimmed. | Env only. | Start | `bin/cli.ts:325` | `ServerConfig.host` |
| `MERIDIAN_IDLE_TIMEOUT_SECONDS` | `CLAUDE_PROXY_IDLE_TIMEOUT_SECONDS` | `120` | `parseInt(... ?? "120")`; empty is `NaN`. Becomes `keepAliveTimeout = s*1000`, `headersTimeout = s*1000 + 1000`, unvalidated. | Env only. | Start | `bin/cli.ts:326`, `src/proxy/server.ts:14932` | `idle_timeout_seconds` |
| `MERIDIAN_IDLE_EXIT_SECONDS` | `CLAUDE_PROXY_IDLE_EXIT_SECONDS` | unset (never) | `/^\d+$/`, then 1 to `MAX_SAFE_INTEGER/1000`; anything else silently ignored. Empty `MERIDIAN_` hides the alias. | Env only. | Start | `src/proxy/socketActivation.ts:59` | `parse_idle_exit_seconds` |
| `LISTEN_PID`, `LISTEN_FDS` | none | unset | Both `/^\d+$/`; `LISTEN_PID` must equal the pid; `LISTEN_FDS >= 1`; returns fd 3. Both are deleted from the environment after adoption. | Wins over port binding. | Start | `src/proxy/socketActivation.ts:31` | `socket_activation_fd` |
| `MERIDIAN_PLUGIN_DIR` | none | `<config dir>/plugins` | `??`: `""` is kept and disables discovery. | Env, then default. | Start | `bin/cli.ts:327`, `src/proxy/server.ts:1791` | `plugin_dir` |
| `MERIDIAN_PLUGIN_CONFIG` | none | `<config dir>/plugins.json` | As above. | Env, then default. | Start | `bin/cli.ts:328`, `src/proxy/server.ts:1792` | `plugin_config` |
| `MERIDIAN_BACKEND` | none | `claude` | Exact `claude`, `antigravity`, `combined`; anything else, `""` included, throws `MERIDIAN_BACKEND must be claude, antigravity or combined`. | `ProxyConfig.backend`, env, default. | Start | `src/proxy/types.ts:74` | `resolve_backend` |
| `MERIDIAN_DEBUG` | `CLAUDE_PROXY_DEBUG` | off | Two readings: `=== "1"` for `ProxyConfig.debug`, truthiness for agent logging, so `"0"` enables the latter. | Env. | Start, request | `src/proxy/types.ts:154`, `src/proxy/server.ts:5240` | `debug`, `debug_agents` |
| `MERIDIAN_SILENT` | `CLAUDE_PROXY_SILENT` | off | `=== "1"`. | `ProxyConfig.silent`, env. | Start | `src/proxy/types.ts:158` | `silent` |
| `MERIDIAN_MAX_CONCURRENT` | `CLAUDE_PROXY_MAX_CONCURRENT` | `10` | `/^\d+$/`, safe, `> 0`; otherwise warns once `[PROXY] Invalid MERIDIAN_MAX_CONCURRENT value "<raw>"; using default 10`. Unset is silent. | `ProxyConfig.maxConcurrent`, env, default. | Per instance | `src/proxy/concurrency.ts:31` | `resolve_max_concurrent` |
| `MERIDIAN_UPSTREAM_IDLE_MS` | alias | `90000` | `envInt`; `<= 0` disables the guard. | Env. | Start (import) | `src/proxy/server.ts:433` | `upstream_idle_ms` |
| `MERIDIAN_DENY_HOLD_TIMEOUT_MS` | alias | idle + 30000 | `envInt`, derived default from the resolved idle value. | Env. | Start (import) | `src/proxy/server.ts:456` | `deny_hold_timeout_ms` |
| `MERIDIAN_UPSTREAM_IDLE_MAX_CONSECUTIVE` | alias | `3` | `envInt`, unclamped; `<= 0` disables. | Env. | Start (import) | `src/proxy/server.ts:463` | `upstream_idle_max_consecutive` |
| `MERIDIAN_SHUTDOWN_GRACE_MS` | alias | `30000` | `envInt`, unclamped. | Env. | Start (import) | `src/proxy/server.ts:469` | `shutdown_grace_ms` |
| `MERIDIAN_SHUTDOWN_CLEANUP_DEADLINE_MS` | alias | `10000` | `max(1, envInt)`. | Env. | Start (import) | `src/proxy/server.ts:474` | `shutdown_cleanup_deadline_ms` |
| `MERIDIAN_BUSY_RETRY_DELAY_MS` | **none** | `500` | `parseInt(raw ?? "500")`; empty is `NaN`. | Env. | Per instance | `src/proxy/server.ts:1038` | `busy_retry_delay_ms` |
| `MERIDIAN_RATE_LIMIT_BASE_DELAY_MS` | alias | `1000` | `envInt`, unclamped. | Env. | Request | `src/proxy/server.ts:6386` | `rate_limit_base_delay_ms` |
| `MERIDIAN_ALLOW_MISSING_BOOT_IDENTITY` | alias | off | `envBool`. | Env. | Start | `src/proxy/server.ts:14778` | `allow_missing_boot_identity` |
| `MERIDIAN_HOST_ID` | none | derived | Trimmed; blank is unset; then hashed as `pinned:<value>`. | Env. | Request | `src/proxy/session/processIncarnation.ts:335` | `host_id_pin` |
| `MERIDIAN_CREDENTIALS_READONLY` | alias | off | `envBool`. | Env only, deliberately not a setting. | Request | `src/proxy/credentialsMode.ts:43` | `credentials_readonly` |
| `OPENCODE_CLAUDE_PROVIDER_DEBUG` | none | off | Truthiness, so `"0"` enables it. | Env. | Request | `src/logger.ts:7` | `provider_debug` |
| `OPENCODE_CLAUDE_PROVIDER_STREAM_DEBUG` | none | off | Truthiness; needs the previous one too. | Env. | Request | `src/logger.ts:8` | `provider_stream_debug` |

## Session store and garbage collection

`hold` is the resolved `MERIDIAN_SESSION_TURN_MAX_HOLD_MS`. All use `envInt`
with the alias unless stated, and are read once per server instance.

| Name | Default | Clamp and quirks | Source | Blood (`SessionConfig`) |
| --- | --- | --- | --- | --- |
| `MERIDIAN_SESSION_TURN_MAX_HOLD_MS` | `600000` | Unclamped. | `src/proxy/server.ts:1050` | `turn_max_hold_ms` |
| `MERIDIAN_SESSION_TURN_STALE_MS` | `30000` | `max(1000, v)`. | `src/proxy/server.ts:1054` | `turn_stale_ms` |
| `MERIDIAN_SESSION_TURN_ACQUIRE_TIMEOUT_MS` | `hold + 30000` | `max(1000, v)`. | `src/proxy/server.ts:1062` | `turn_acquire_timeout_ms` |
| `MERIDIAN_SESSION_TURN_RETRY_MS` | `25` | `max(1, v)`. | `src/proxy/server.ts:1068` | `turn_retry_ms` |
| `MERIDIAN_SESSION_TURN_FENCE_RETRY_MS` | `1000` | `max(1, v)`. | `src/proxy/server.ts:1071` | `turn_fence_retry_ms` |
| `MERIDIAN_SESSION_TURN_FENCE_RETRY_MAX_MS` | `60000` | `max(initial, v)`. | `src/proxy/server.ts:1075` | `turn_fence_retry_max_ms` |
| `MERIDIAN_SESSION_GC_MAX_DELETES` | `64` | `max(1, v)`; the shutdown sweep uses `min(v, 16)`. | `src/proxy/sessionGcLimits.ts:106` | `gc_max_deletes`, `gc_shutdown_max_deletes` |
| `MERIDIAN_SESSION_GC_GRACE_MS` | `hold + 60000` | `max(0, v)`. | `src/proxy/sessionGcLimits.ts:107` | `gc_grace_ms` |
| `MERIDIAN_SESSION_GC_INTERVAL_MS` | `60000` | `max(0, v)`; 0 means no periodic sweep and counts as 60000 in the backlog formula. Read twice. | `src/proxy/sessionGcLimits.ts:108`, `src/proxy/server.ts:14834` | `gc_interval_ms` |
| `MERIDIAN_SESSION_GC_MAX_PENDING` | `max(256, ceil(deletes * grace / interval) * 3)`, 2112 by default | `max(1, v)`. | `src/proxy/sessionGcLimits.ts:58,113` | `gc_max_pending` |
| `MERIDIAN_SESSION_GC_PREPARED_GRACE_MS` | `hold + 60000` | `max(hold + 60000, v)`. | `src/proxy/server.ts:1144` | `gc_prepared_grace_ms` |
| `MERIDIAN_SESSION_GC_LOCK_WAIT_MS` | `2000` | **Two parsers.** JSON bookkeeping: `max(100, envInt)`. SQLite: `Number()` on `M ?? C ?? SESSION_GC_LOCK_WAIT_MS` (an extra **unprefixed** name), safe integer `>= 0`, else 2000; then `max` with the lock timeout below. `"1e3"` is 100 in one and 1000 in the other. | `src/proxy/server.ts:1152`, `src/proxy/session/bookkeeping/connection.ts:67` | `gc_lock_wait_ms`, `bookkeeping_lock_wait_ms` |
| `MERIDIAN_SESSION_GC_DELETE_TIMEOUT_MS` | `30000` | `max(1000, v)`. | `src/proxy/server.ts:1156` | `gc_delete_timeout_ms` |
| `MERIDIAN_SESSION_GC_HANDSHAKE_TIMEOUT_MS` | `30000` | `max(1000, v)`. | `src/proxy/server.ts:1159` | `gc_handshake_timeout_ms` |
| `MERIDIAN_SESSION_GC_RUN_TIMEOUT_MS` | `30000` | `max(1000, v)`. | `src/proxy/server.ts:1160` | `gc_run_timeout_ms` |
| `MERIDIAN_SESSION_PROFILE_COPY_PRUNE` | off | `envBool`. | `src/proxy/server.ts:1220` | `profile_copy_prune` |
| `MERIDIAN_SESSION_PROFILE_COPY_GRACE_MS` | `86400000` | `max(0, v)`. | `src/proxy/server.ts:1221` | `profile_copy_grace_ms` |
| `MERIDIAN_MAX_SESSIONS` | `1000` | `!raw` is the default; `parseInt`; `<= 0` or `NaN` warns `[PROXY] Invalid MERIDIAN_MAX_SESSIONS value "<raw>"; using default 1000` on every read. | `src/proxy/session/cache.ts:75` | `resolve_max_sessions` |
| `MERIDIAN_MAX_STORED_SESSIONS` | `10000` | Alias; `!raw`, `parseInt`, `<= 0` is the default, silently. | `src/proxy/sessionStore.ts:176` | `max_stored_sessions` |
| `MERIDIAN_MAX_PRIORITY_ASSIGNMENTS` | `5000` | **No alias**; as above. | `src/proxy/sessionStore.ts:184` | `max_priority_assignments` |
| `MERIDIAN_MAX_PRIORITY_ATTEMPTS` | `5000` | **No alias**; as above. | `src/proxy/sessionStore.ts:192` | `max_priority_attempts` |
| `MERIDIAN_SESSION_LOCK_TIMEOUT_MS` | `10000` | Alias; `parseInt`; `< 0` is the default, **0 allowed**. Also feeds the SQLite lock wait with `Number()`. | `src/proxy/sessionStore.ts:200` | `lock_timeout_ms` |
| `MERIDIAN_SESSION_DIR` | `~/.cache/meridian` | **`||` chain** with `CLAUDE_PROXY_SESSION_DIR`, so empty falls through to the alias. The default is symlinked from `~/.cache/opencode-claude-max-proxy` when only that exists. | `src/proxy/sessionStore.ts:797,816` | `Paths.session_dir`, `io_session_dir` |
| `MERIDIAN_BOOKKEEPING` | `json` | `?? "json"`; anything but exact `json`/`sqlite`, `""` included, throws `MERIDIAN_BOOKKEEPING must be json or sqlite`. | `src/proxy/session/bookkeeping/runtime.ts:24` | `resolve_bookkeeping` |
| `BOOKKEEPING_ALLOW_UNVERIFIED_FS` | off | **Unprefixed**; `=== "1"`. | `src/proxy/session/bookkeeping/storagePaths.ts:29` | `allow_unverified_fs` |
| `MERIDIAN_COMPACTION_SURVIVAL` | off | No alias; `=== "1"`. | `src/proxy/session/cache.ts:407` | `compaction_survival` |

## Routing and settings-backed switches

Each reads `process.env.X ?? getSetting(key)` per request unless stated.

| Name | Setting key | Default | Parsing and quirks | Source | Blood |
| --- | --- | --- | --- | --- | --- |
| `MERIDIAN_ROUTING` (no alias) | `routing` | `active` | Lowercased, **not trimmed**; exact `sticky`, `priority`; `active+priority` with whitespace, `+`, `_` and `-` removed. An empty variable overrides the setting and gives `active`. A non-string setting throws `TypeError`. | `src/proxy/routing.ts:67`, `src/proxy/server.ts:3802` | `resolve_routing_mode` |
| `MERIDIAN_PRIORITY_FAILBACK` | `priorityFailback` | `new-conversation` | Lowercased, not trimmed; only `next-user-turn`. Non-string setting throws. | `src/proxy/routing.ts:79` | `resolve_priority_failback` |
| `MERIDIAN_CLAUDE_EXTRA_USAGE` | `claudeExtraUsage` | `reserve` | Trimmed and lowercased; `never`, `immediately`, else `reserve`. Empty env overrides the setting. Non-string setting throws. | `src/proxy/routing.ts:1054` | `resolve_extra_usage` |
| `MERIDIAN_PROFILE_ORDER` | `profileOrder` | config order | Non-blank env split on `,`, trimmed, empties dropped. Blank env defers to a non-empty setting array, whose items are not type-checked. | `src/proxy/server.ts:1947` | `resolve_profile_order` |
| `MERIDIAN_WEEKLY_RESERVE` | `weeklyReserve` | none | Non-blank env replaces the setting wholesale, even if every entry is invalid. Entries `id=pct`, `Number()` parse, `0 < pct < 100`; `indexOf("=") <= 0` is invalid. Repeated ids keep first position, last value. The setting is walked with `Object.entries`, so array-index keys sort first and arrays count. | `src/proxy/routing.ts:912` | `resolve_weekly_reserves` |
| `MERIDIAN_CACHE_KEEPALIVE` (alias) | `cacheKeepalive` | off | Trimmed, lowercased: `client`; `1/true/yes/on`; `0/false/no/off`. Anything else, `""` included, defers to the setting, where only `"client"` and `true` count. | `src/proxy/cacheKeepalive.ts:74` | `resolve_cache_keepalive` |
| `MERIDIAN_CACHE_KEEPALIVE_MAX_BEATS` (alias) | none | `3` | `envIntValue`; `max(1, v)`. Start. | `src/proxy/cacheKeepalive.ts:85` | `resolve_cache_keepalive_max_beats` |
| `MERIDIAN_CACHE_KEEPALIVE_MAX_IN_FLIGHT` (alias) | none | `1` | Clamped to 1 to 2. Start. | `src/proxy/cacheKeepalive.ts:91` | `resolve_cache_keepalive_max_in_flight` |
| `MERIDIAN_UPSTREAM_UNREACHABLE_AFTER_MS` (alias) | `upstreamUnreachableAfterMs` | `120000` | Env if non-blank and `Number()` is a safe integer 0 to 8.64e15; else the setting if a JSON number meeting the same test (strings ignored; a non-object document is `{}`); else default. | `src/proxy/upstreamReachability.ts:289` | `resolve_reachability` |
| `MERIDIAN_UPSTREAM_UNREACHABLE_HOLD_MS` (alias) | `upstreamUnreachableHoldMs` | `300000` | As above; 0 never fails readiness. | same | same |
| `MERIDIAN_UPSTREAM_UNREACHABLE_MIN_FAILURES` (alias) | `upstreamUnreachableMinFailures` | `3` | As above with maximum `MAX_SAFE_INTEGER`, then `max(1, v)`. | same | same |
| `MERIDIAN_AUTH_RENEWAL_WARN_DAYS` | none | `3` | `raw ? Number(raw) : NaN`; finite and `>= 0`, fractions kept; `"   "` is 0. | `src/proxy/tokenRefresh.ts:631` | `resolve_renewal_warn_days` |
| `MERIDIAN_TRANSCRIPT_SWEEP_INTERVAL_MS` (alias) | none | `10800000` | `max(0, envInt)`; 0 disables. Start. | `src/proxy/server.ts:1788` | `Config.transcript_sweep_interval_ms` |
| `MERIDIAN_TRANSCRIPT_RETENTION_DAYS` (alias) | `transcriptRetentionDays` | 0 (off) | Env trimmed, `/^\d+$/`, `0` or 1 to 3650; out of range is ignored, not clamped. Setting must be an integer 1 to 3650. A profile root's own `cleanupPeriodDays` is applied later, per root. | `src/proxy/transcriptRetention.ts:61` | `resolve_transcript_retention` |

## Per-request switches

| Name | Alias | Default | Parsing | Source | Blood (`RequestFlags`) |
| --- | --- | --- | --- | --- | --- |
| `MERIDIAN_PASSTHROUGH` | yes | off | `envBool` in the server; adapters use `resolvePassthrough(default)` (`0/false/no` turn a default-on adapter off). | `src/proxy/server.ts:4738`, `src/env.ts:72` | `passthrough`, `Env.passthrough` |
| `MERIDIAN_PASSTHROUGH_EARLY_STOP` | **no** | on | `!== "0"`. | `src/proxy/server.ts:5869` | `passthrough_early_stop` |
| `MERIDIAN_PASSTHROUGH_UNCAPTURED_TOOL_RECOVERY` | yes | confirmed only | `"1"` adds experimental recovery, `"0"` disables both. | `src/proxy/server.ts:6363,7774` | `uncaptured_tool_recovery` |
| `MERIDIAN_SILENT_TURN_RECOVERY` | yes | on | `!== "0"`. | `src/proxy/server.ts:7783` | `silent_turn_recovery` |
| `MERIDIAN_STRIP_THINKING` | yes | off | `=== "1"`, not `envBool`. | `src/proxy/server.ts:5255` | `strip_thinking` |
| `MERIDIAN_LOAD_CONTEXT` | yes | off | `envBool`, or `sdkFeatures.claudeMd === "full"`. | `src/proxy/server.ts:5659` | `load_context` |
| `MERIDIAN_ENFORCE_MAX_TOKENS` | yes | off | `envBool`. | `src/proxy/server.ts:3717` | `enforce_max_tokens` |
| `MERIDIAN_NO_FILE_CHANGES` | yes | tracking on | **Truthiness**: any non-empty value, `"0"` included, turns tracking off; an empty `MERIDIAN_` value hides a set alias. | `src/proxy/server.ts:6057` | `track_file_changes` |
| `MERIDIAN_DEBUG_FORCE_SILENT_TURN` | yes | off | Truthy: `"1"` every session, else an exact session id. | `src/proxy/turnOutcome.ts:132` | `debug_force_silent_turn` |
| `MERIDIAN_SUPPRESS_SCRATCHPAD` | no | on | `!== "0"`; passthrough only. | `src/proxy/query.ts:640` | `suppress_scratchpad` |
| `MERIDIAN_SUPPRESS_SCRATCHPAD_ENV` | no | off | `=== "1"`, and only when the previous is on. | `src/proxy/query.ts:888` | `suppress_scratchpad_env` |
| `MERIDIAN_SUPPRESS_IMPLICIT_ATTACHMENTS` | no | on | `!== "0"`. | `src/proxy/query.ts:752` | `suppress_implicit_attachments` |
| `MERIDIAN_NO_UPDATE_CHECK` | yes | off | `envBool`; forces the update check off. | `src/proxy/updateCheck.ts:151` | `no_update_check` |
| `MERIDIAN_WORKDIR` | yes | `process.cwd()` | `M ?? C`; the SDK path then uses `||`, so `""` falls to the adapter's cwd. | `src/proxy/server.ts:4158`, `src/proxy/cwd.ts:76` | `workdir` |
| `CLAUDE_CODE_DISABLE_1M_CONTEXT` | n/a | off | `=== "1"`; a profile's own env wins. | `src/proxy/server.ts:14116` | `disable_1m_context` |

## Models, tools and adapters

All are re-read per request.

| Name | Alias | Default | Parsing and quirks | Source | Blood (`ModelConfig`) |
| --- | --- | --- | --- | --- | --- |
| `MERIDIAN_1M_CONTEXT_SUPPORT` | yes | 1M on | Exactly `0`, `false` or `no` turns it off; untrimmed. | `src/proxy/models.ts:240` | `one_m_context_disabled` |
| `MERIDIAN_FABLE_MODEL` | yes | `fable[1m]` | Trimmed, lowercased: `fable` opts out, `fable[1m]` is a no-op; any other non-empty value warns once, verbatim with an em dash and naming `MERIDIAN_` even for the alias. | `src/proxy/models.ts:310,219` | `fable_tier`, `tier_warning` |
| `MERIDIAN_OPUS_MODEL` | yes | `opus[1m]` | As above. | `src/proxy/models.ts:333` | `opus_tier` |
| `MERIDIAN_SONNET_MODEL` | yes (`??`) | `sonnet` | Exactly `sonnet[1m]`, untrimmed and case-sensitive; others silently ignored. | `src/proxy/models.ts:349` | `sonnet_1m` |
| `MERIDIAN_DEFAULT_{FABLE,OPUS,SONNET,HAIKU}_MODEL` | no | `claude-fable-5-1`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` | `??`: `""` pins the empty string. Shell `ANTHROPIC_DEFAULT_*`, then profile env, then explicit pins override in the child. | `src/proxy/models.ts:84` | `pins` |
| `MERIDIAN_CLAUDE_PATH` | no | unset | `""` is unset; a missing path falls through silently to the saved preference. Outranks `claudeExecutable`. | `src/proxy/models.ts:1074` | `claude_path` |
| `MERIDIAN_PASSTHROUGH_MAX_TURNS` | yes | 3 (+1 with deferred tools) | `envInt`; set but unparseable still counts as pinned (lifts the single-turn cap); `<= 0` uses the default. | `src/proxy/query.ts:346` | `passthrough_max_turns` |
| `MERIDIAN_DEFER_TOOL_THRESHOLD` | no | `15` | `parseInt`; `""`, `NaN` or negative is 15; 0 disables. | `src/proxy/passthroughTools.ts:238` | `defer_tool_threshold` |
| `MERIDIAN_MAX_TOOL_RESULT_PCT` | no | off | `Number()`, blank is unset, negative is off; bytes `max(1, floor(window * pct / 100 * 2))`; no upper bound; the exported 5 and 20 percent constants are not defaults. | `src/proxy/toolResultLimits.ts:79` | `resolve_tool_result_limits` |
| `MERIDIAN_MAX_TURN_RESULTS_PCT` | no | off | As above, per turn. | same | same |
| `MERIDIAN_MAX_TOOL_RESULT_BYTES` | no | off | `Number()`; overrides the percentage; 0 forces no limit. | same | same |
| `MERIDIAN_TOOL_RESULT_NOTE`, `MERIDIAN_NO_TOOL_RESULT_NOTE` | no | off | `1` or `true` after trim and lowercase (not `yes`); the kill switch wins. | `src/proxy/toolResultLimits.ts:98` | `tool_result_note` |
| `MERIDIAN_COMPACTION_NOTE`, `MERIDIAN_NO_COMPACTION_NOTE` | no | off | `1`, `true`, `yes`, `on` after trim and lowercase; the kill switch wins. | `src/proxy/compactionNote.ts:38` | `compaction_note` |
| `MERIDIAN_REPLAY_BUDGET_TOKENS` | no | computed | Test-only; `!raw`, `parseInt`, `<= 0` falls back. | `src/proxy/replayBudget.ts:73` | `replay_budget_tokens` |
| `MERIDIAN_BETA_POLICY` | no | `allow-safe` | Exact `allow-safe`, `strip-all`, `allow-all`. | `src/proxy/betas.ts:63` | `beta_policy` |
| `MERIDIAN_DEFAULT_AGENT` | no | `opencode` | Runtime lowercases (`|| ""`), the load-time warning tests the raw value, so `Pi` warns yet works. | `src/proxy/adapters/detect.ts:90` | `default_agent`, `default_agent_warning` |
| `MERIDIAN_ADAPTER_INSTANCES` | no | file | Truthy env replaces `adapter-instances.json` even when invalid; the JSON shape is validated by the adapters subsystem. | `src/proxy/adapterInstances.ts:107` | `adapter_instances_json` |
| `MERIDIAN_FOLLOW_ACTIVE` | yes | off | Trimmed; bare `host:port` gets `http://`; http and https only; reduced to `scheme://host[:port]`. Invalid warns once per value. Self-follow detection needs the bound address and belongs to the follow subsystem. | `src/proxy/followActive.ts:79,322` | `parse_follow_target` |
| `MERIDIAN_USAGE_CACHE_TTL_MS` | yes | `30000` | `min(300000, max(30000, envIntValue ?? 0))`. | `src/proxy/oauthUsage.ts:867` | `usage_cache_ttl_ms` |

## Telemetry, error reporting, updates, build, auth and clients

| Name | Alias | Default | Parsing and quirks | Source | Blood |
| --- | --- | --- | --- | --- | --- |
| `MERIDIAN_TELEMETRY_PERSIST` | yes | setting `telemetryPersist === true` | Any **set** value decides, `""` and `"0"` included; then exact `1/true/yes`. | `src/telemetry/index.ts:29` | `TelemetryConfig.persist` |
| `MERIDIAN_TELEMETRY_DB` | yes | `<config dir>/telemetry.db` | `??`, so `""` is kept. | `src/telemetry/index.ts:49` | `Paths.telemetry_db` |
| `MERIDIAN_TELEMETRY_RETENTION_DAYS` | yes | setting, else 7 | `envInt(..., getSetting(...) ?? 7)`: no clamp, and the saved value is used whatever its JSON type. | `src/telemetry/index.ts:50` | `retention_days` |
| `MERIDIAN_TELEMETRY_SIZE` | yes (`??`) | setting, else 1000 | `!raw` defers to the setting (finite, `> 0`, floored); set but invalid forces 1000. | `src/telemetry/store.ts:18` | `resolve_telemetry_size` |
| `MERIDIAN_DIAGNOSTIC_LOG_SIZE` | yes | setting, else 500 | **Any set value, `""` included,** outranks the setting; invalid forces 500. | `src/telemetry/logStore.ts:27` | `resolve_diagnostic_log_size` |
| `MERIDIAN_QUIET` | yes | off | `envBool`. | `src/telemetry/index.ts:113` | `quiet` |
| `MERIDIAN_PRICING_CONFIG` | yes | `<config dir>/model-pricing.json` | Truthy. | `src/telemetry/pricingStore.ts:29` | `Paths.pricing_file` |
| `MERIDIAN_ERROR_REPORTING_DSN` | **no** | setting `errorReportingDsn` | Trimmed, non-empty wins; else the trimmed string setting. An invalid env DSN still wins and leaves reporting off. | `src/errorReporting/index.ts:83` | `resolve_error_reporting_dsn` |
| `MERIDIAN_UPDATE_CHECK_PATH` | yes | `~/.cache/meridian/update-check.json` | `??`. | `src/proxy/updateCheck.ts:58` | `Paths.update_check_file` |
| `MERIDIAN_UPDATE_CHECK_URL` | yes | npm dist-tags URL | `??`, `""` kept. A truthy value without a registry turns plugin checks off. | `src/proxy/updateCheck.ts:63`, `src/proxy/pluginUpdateCheck.ts:166` | `UpdateCheckConfig` |
| `MERIDIAN_UPDATE_CHECK_REGISTRY` | yes | `https://registry.npmjs.org` | Truthy; trailing slashes removed. | `src/proxy/pluginUpdateCheck.ts:165` | `plugin_registry` |
| `MERIDIAN_PLUGIN_UPDATE_CHECK_PATH` | yes | `~/.cache/meridian/plugin-update-check.json` | `??`. | `src/proxy/pluginUpdateCheck.ts:103` | `Paths.plugin_update_check_file` |
| `MERIDIAN_BUILD_SOURCE` | no | from the install path | Exact `npm`, `local`, `dev`. | `src/proxy/buildInfo.ts:140` | `resolve_build_stamp` |
| `MERIDIAN_BUILD_SHA`, `MERIDIAN_BUILD_BRANCH` | no | omitted | `?.trim() || undefined`. | `src/proxy/buildInfo.ts:162` | same |
| `MERIDIAN_BUILD_DIRTY` | no | omitted | Unset omitted; `1/true/yes` true; anything else, `""` included, false. | `src/proxy/buildInfo.ts:145` | same |
| `MERIDIAN_API_KEY` | no | auth off | `|| undefined`, untrimmed. | `src/proxy/auth.ts:28` | `AuthConfig.api_key` |
| `MERIDIAN_PROFILES` | no | disk discovery | Truthy; JSON parsed by the profiles subsystem, which logs `[meridian] Failed to parse MERIDIAN_PROFILES: <msg>` and falls back to disk. When valid, disk discovery is off. | `bin/cli.ts:368` | `profiles_json` |
| `MERIDIAN_DEFAULT_PROFILE` | no | first profile | Read only when `MERIDIAN_PROFILES` is truthy (and parses); `|| undefined`. | `bin/cli.ts:371` | `default_profile` |
| `MERIDIAN_OPENCODE_ATTESTATION_KEY` | no | `<dir>/opencode-turn.key` | Any set value, `""` included, replaces the file (so `""` disables attestation). Key decoding belongs to the attestation subsystem. | `src/proxy/priorityAttestation.ts:67` | `attestation_key` |
| `MERIDIAN_DESIGN_TOKEN_PATH` | no | `~/.config/meridian/design-token.json` | `||`; the default ignores `MERIDIAN_CONFIG_DIR`. | `src/proxy/design.ts:51` | `Paths.design_token_file` |
| `MERIDIAN_CONFIG_DIR` | **no** | `~/.config/meridian` | `||`, not resolved to absolute; `XDG_CONFIG_HOME` deliberately ignored. The attestation key path alone uses `??`, so `""` puts `opencode-turn.key` in the working directory. | `src/configDir.ts:35`, `src/proxy/priorityAttestation.ts:47` | `resolve_paths` |
| `HOME` | n/a | OS | `os.homedir()` uses `$HOME` when set, even `""` (then paths become relative). | Node `os.homedir` | `io_home` |
| `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`, `APPDATA` | n/a | `~/.config/opencode` | First truthy of `OPENCODE_CONFIG_DIR` (verbatim), `$XDG_CONFIG_HOME/opencode`, `%APPDATA%/opencode` on Windows. | `src/proxy/setup.ts:80` | `opencode_config_dir` |
| `OPENCODE_BIN` | n/a | detection | Truthy; `--opencode-bin` wins. | `bin/cli.ts:207` | `parse_command` |
| `PI_CODING_AGENT_DIR` | n/a | `~/.pi/agent` | Falsy default; `~` is home; `~/x` joins home; else `path.resolve` against cwd. | `src/proxy/piSetup.ts:42` | `pi_agent_dir` |

## Deferred: SDK child environment

The query subsystem builds the Claude child's environment, so these live
there: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` and `CLAUDE_CODE_USE_POWERSHELL_TOOL`
(removed from the inherited environment, `src/proxy/server.ts:4204`); the four
`ANTHROPIC_DEFAULT_*_MODEL` (inherited, beating Meridian's pins); the six
`CLAUDE_CODE_USE_{BEDROCK,VERTEX,FOUNDRY,ANTHROPIC_AWS,ANTHROPIC_GOOGLE_CLOUD,MANTLE}`
provider flags (`src/proxy/query.ts:65`); `CLAUDE_CODE_DISABLE_ATTACHMENTS`
(`src/proxy/query.ts:748`); `CLAUDE_CONFIG_DIR` (`src/proxy/query.ts:107`,
`src/proxy/profiles.ts:426`); and `CLAUDE_CODE_OAUTH_TOKEN`. The spread order
is in `src/proxy/query.ts:821-895`.

## Deferred: internal and test-only variables

Meridian sets these for its own children or tests:
`MERIDIAN_TEST_DISABLE_SDK_PROCESS_GATE` (`src/proxy/server.ts:1652`),
`MERIDIAN_SDK_GATE_PATH` and `MERIDIAN_SDK_CANCEL_PATH`
(`src/proxy/session/sdkProcessGate.ts:139`), `MERIDIAN_GC_SDK_URL`,
`MERIDIAN_GC_SESSION_ID`, `MERIDIAN_GC_PROJECT_DIR`, `MERIDIAN_GC_ABSENT_PHRASE`,
`MERIDIAN_GC_GATE_PATH`, `MERIDIAN_GC_GATE_TIMEOUT_MS`,
`MERIDIAN_GC_RESULT_PREFIX` (`src/proxy/sessionLifecycle.ts:1165-1454`),
`MERIDIAN_ERROR_REPORTING_FLUSH_JOB` (`src/errorReporting/index.ts:169`) and
`MERIDIAN_BOOKKEEPING_TEST_CRASH`
(`src/proxy/session/bookkeeping/maintenanceJournal.ts:161`).

## Later phase

These are not on the Claude path:

* **Antigravity:** `MERIDIAN_AGY_ADAPT_THINKING_BUDGETS`,
  `_ALLOW_NATIVE_BROWSER`, `_ALLOW_NATIVE_SUBAGENTS`, `_ALLOW_TOOL_BRIDGE`,
  `_BROWSER_MCP_PATH`, `_CHUNKED_HISTORY`, `_GRAMMAR_PYTHON`,
  `_HISTORY_MAX_STEPS`, `_HISTORY_STEP_BYTES`, `_IDLE_CONVERSATION_MS`,
  `_MAX_CONCURRENT`, `_MAX_CONTEXT_TOKENS`, `_MAX_PROMPT_BYTES`,
  `_MAX_REQUEST_MIB`, `_MAX_STEP_TOKENS`, `_MAX_TOOL_CALLS`,
  `_MCP_INLINE_BYTES`, `_PATH`, `_PLUGIN_PATHS`, `_STATE_PATH`,
  `_STREAM_HOLD_MS`, `_TOOL_TIMEOUT_MS`, `_TURN_MAX_DURATION_MS`,
  `_TURN_TIMEOUT_MS`, `_WHISPER_MODEL` (`src/proxy/types.ts:79-91`,
  `src/proxy/backends/antigravity*.ts`). `MERIDIAN_BACKEND` is ported because
  the Claude path must refuse an invalid value.
* **ChatGPT and Codex:** `MERIDIAN_CHATGPT_CREDENTIALS`
  (`src/proxy/chatgpt/config.ts:21`), `MERIDIAN_CHATGPT_STORE_PATH`
  (`src/proxy/chatgpt/paths.ts:22`), `MERIDIAN_CODEX_POOL_PATH`
  (`src/proxy/codex/pool.ts:68`), `CODEX_KEYCHAIN`
  (`src/proxy/chatgpt/migrate/processes.ts:166`).

## CLI

`args` is `process.argv.slice(2)`, tested with `includes` and `indexOf` in this
order (`bin/cli.ts`). **No flag sets the port, host or idle timeout.** Blood:
`parse_command`.

| Order | Test | Command | Source |
| --- | --- | --- | --- |
| 1 | `--version` or `-v` anywhere | Print the version, exit 0. Wins over everything. | `bin/cli.ts:14` |
| 2 | `--help` or `-h` anywhere, unless `args[0]` is `chatgpt-migrate` or `instance-import` | Print help, exit 0. | `bin/cli.ts:19` |
| 3 | `args[0] == "profile"` | `add <id>` (with `--headless`, `--chatgpt` anywhere), `add <id> --oauth-token [tok]` (searched from index 3; a token starting `--` is dropped), `list`/`ls`, `remove <id>`, `rename <id> <new>`, `switch <id>`, `login <id>`; anything else prints profile help and exits 0. The id is `args[2]` even when it is a flag. | `bin/cli.ts:85-108` |
| 4 | `setup` with `--antigravity` anywhere | Antigravity setup (later phase). Checked before `--client`. | `bin/cli.ts:111` |
| 5 | `setup` | `--client=<x>` (first inline form) wins over `--client <x>`; default `opencode`; other values exit 1 `Choose --client opencode or --client pi`. With `pi`, `--v1`, `--v2` or `--opencode-bin` exit 1. `--v1` with `--v2` exits 1. `--opencode-bin` needs a value not starting `--`. | `bin/cli.ts:130-210` |
| 6 | `chatgpt-migrate`, `instance-import` | Later phase. | `bin/cli.ts:272-280` |
| 7 | `refresh-token`, `test-error-report`, `status` | As named. | `bin/cli.ts:282-345` |
| 8 | anything else | Start the server, including an unknown first argument such as `meridian foo`. | `bin/cli.ts:494` |

## Config and cache files

Paths are ported in `resolve_paths`; each file's reader and writer belongs to
its subsystem.

| File | Default | Override | Follows `MERIDIAN_CONFIG_DIR` | Missing or invalid | Source |
| --- | --- | --- | --- | --- | --- |
| `settings.json` | `<config>/settings.json` | dir | yes | Missing, unreadable or invalid JSON is `{}`. Valid non-object JSON is returned as is: `null` makes every `getSetting` throw `TypeError`; arrays and scalars have no keys. Re-read on every `getSetting`. Writes merge, `JSON.stringify(_, null, 2) + "\n"`, mode 0600. | `src/settings.ts:197` |
| `profiles.json` | `<config>/profiles.json` | dir | yes (the docs' claim that it does not is out of date; the code and tests move it) | Missing is `[]`; invalid warns and is `[]`; 5 s cache by path. | `src/proxy/profiles.ts:75` |
| `profiles/<id>/` | `<config>/profiles/<id>` | dir | yes | Per-profile `CLAUDE_CONFIG_DIR`. | `src/proxy/profiles.ts:433` |
| `plugins.json`, `plugins/` | `<config>/...` | `MERIDIAN_PLUGIN_CONFIG`, `MERIDIAN_PLUGIN_DIR` | default only | Missing is none; invalid is `[]`. | `src/proxy/plugins/loader.ts` |
| `sdk-features.json` | `<config>/sdk-features.json` | dir | yes | Missing or invalid is `{}`; `null` throws on use. Reading creates the config dir. | `src/proxy/sdkFeatures.ts:183` |
| `adapter-instances.json` | `<config>/adapter-instances.json` | `MERIDIAN_ADAPTER_INSTANCES` (inline JSON) | yes | Missing is `{}`; invalid warns. | `src/proxy/adapterInstances.ts:110` |
| `model-pricing.json` | `<config>/model-pricing.json` | `MERIDIAN_PRICING_CONFIG` | default only | Missing, invalid or `null` is `{}`. | `src/telemetry/pricingStore.ts:29` |
| `telemetry.db` | `<config>/telemetry.db` | `MERIDIAN_TELEMETRY_DB` | default only | Open failure falls back to memory with a warning. | `src/telemetry/index.ts:17` |
| `organizations.json` | `<config>/organizations.json` | dir (truthy) | yes | Missing or invalid is `{}`. | `src/proxy/organizationName.ts:47` |
| `opencode-turn.key` | `<config>/opencode-turn.key` | `MERIDIAN_OPENCODE_ATTESTATION_KEY` | yes, with `??` | Fails closed. | `src/proxy/priorityAttestation.ts:47` |
| `auth-lifecycle.json` | `<config>/auth-lifecycle.json` | dir | yes | Auth subsystem. | `src/proxy/authLifecycle.ts:382` |
| `error-reports/` | `<config>/error-reports` | dir | yes | Spool. | `src/errorReporting/index.ts:91` |
| `workdir/` | `<config>/workdir` | dir | yes | Neutral SDK cwd. | `src/proxy/cwd.ts:39` |
| `design-token.json` | `~/.config/meridian/design-token.json` | `MERIDIAN_DESIGN_TOKEN_PATH` | **no** | Any error is null. | `src/proxy/design.ts:51` |
| `update-check.json`, `plugin-update-check.json` | `~/.cache/meridian/...` | `MERIDIAN_UPDATE_CHECK_PATH`, `MERIDIAN_PLUGIN_UPDATE_CHECK_PATH` | **no** | Invalid is no cache. | `src/proxy/updateCheck.ts:58`, `src/proxy/pluginUpdateCheck.ts:103` |
| Session store | `~/.cache/meridian/` | `MERIDIAN_SESSION_DIR` / `CLAUDE_PROXY_SESSION_DIR` | **no** | Created 0700; legacy symlink. | `src/proxy/sessionStore.ts:793` |
| `chatgpt-accounts.json` | `<config>/chatgpt-accounts.json` | `MERIDIAN_CHATGPT_STORE_PATH` | default only | Later phase. | `src/proxy/chatgpt/paths.ts:24` |

## `settings.json` keys

| Key | Type | Env override | Read | Blood |
| --- | --- | --- | --- | --- |
| `activeProfile` | string | none (header and follow mode win per request) | Start | Profiles subsystem, via `Settings.string`. |
| `routing` | string | `MERIDIAN_ROUTING` | Request | `resolve_routing_mode` |
| `profileOrder` | string[] | `MERIDIAN_PROFILE_ORDER` | Request | `resolve_profile_order` |
| `priorityFailback` | string | `MERIDIAN_PRIORITY_FAILBACK` | Request | `resolve_priority_failback` |
| `weeklyReserve` | object | `MERIDIAN_WEEKLY_RESERVE` | Request | `resolve_weekly_reserves` |
| `claudeExtraUsage` | string | `MERIDIAN_CLAUDE_EXTRA_USAGE` | Request | `resolve_extra_usage` |
| `telemetryPersist` | boolean | `MERIDIAN_TELEMETRY_PERSIST` | Start | `resolve_telemetry` |
| `telemetryRetentionDays` | int (API 1 to 3650) | `MERIDIAN_TELEMETRY_RETENTION_DAYS` | Start | `resolve_telemetry` |
| `telemetrySize` | int (API 10 to 1000000) | `MERIDIAN_TELEMETRY_SIZE` | Start | `resolve_telemetry_size` |
| `diagnosticLogSize` | int (API 10 to 1000000) | `MERIDIAN_DIAGNOSTIC_LOG_SIZE` | Start | `resolve_diagnostic_log_size` |
| `errorReportingDsn` | string | `MERIDIAN_ERROR_REPORTING_DSN` | Start | `resolve_error_reporting_dsn` |
| `transcriptRetentionDays` | int 1 to 3650 | `MERIDIAN_TRANSCRIPT_RETENTION_DAYS` | Request | `resolve_transcript_retention` |
| `checkForUpdates` | boolean | `MERIDIAN_NO_UPDATE_CHECK` (off only) | Request | `resolve_update_check` |
| `cacheKeepalive` | `true` or `"client"` | `MERIDIAN_CACHE_KEEPALIVE` | Request | `resolve_cache_keepalive` |
| `showHostname` | boolean | none | Request | Header subsystem: `=== true`. |
| `layout` | `contained` or `wide` | none | Request | Dashboard subsystem; unknown is `contained`. |
| `claudeExecutable` | `system`, `bundled`, `custom` | `MERIDIAN_CLAUDE_PATH` outranks | Request | Models subsystem. |
| `claudeExecutablePath` | string | as above | Request | Models subsystem. |
| `upstreamUnreachableAfterMs`, `upstreamUnreachableHoldMs`, `upstreamUnreachableMinFailures` | int | `MERIDIAN_UPSTREAM_UNREACHABLE_*` | Request | `resolve_reachability` |
| `integrations.codexUsage`, `chatgpt`, `chatGptActiveSeat`, `chatGptProfileNames`, `chatGptProfileAliases` | various | none | Request | Later phase. |

The settings API's validation messages and its partial writes (the routing and
telemetry PUTs save earlier keys before a later one fails) belong to the HTTP
subsystem; they are in `upstream/src/proxy/server.ts:11893-12120`,
`src/proxy/transcriptRetentionSettings.ts`, `src/headerSettings.ts` and
`src/proxy/claudeExecutableSettings.ts`.

## Known divergences

These are deliberate or forced, and each is small:

* **Unset `HOME`.** Node falls back to the password database; Blood has no
  such call, so `io_home` returns `""`. launchd and systemd always set `HOME`.
* **Integers beyond `i64`.** Meridian keeps a float; Blood saturates. No
  setting means anything that large.
* **`settings.json` holding `null`.** Meridian throws on every `getSetting`.
  `Settings.is_null` reports it, so the HTTP layer can answer as upstream does;
  the resolvers read it as `{}`, which matches the reachability reader (it
  checks `isRecord`) but not the others.
* **`toLowerCase`** uses Unicode simple case mapping, which differs from
  JavaScript only for a handful of characters no setting value uses.
* **`MERIDIAN_FOLLOW_ACTIVE`** implements the part of the WHATWG URL parser a
  base URL exercises (scheme, userinfo, host, port, default-port removal); IDN
  and percent-encoded hosts are not normalised. The harness should compare it
  with Node.
* **Legacy session directory.** `io_session_dir` reports the planned symlink
  instead of creating it, because the session store owns writes under
  `~/.cache/meridian`; Blood's `exists` does not follow symlinks where Node's
  `existsSync` does.
