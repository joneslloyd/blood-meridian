# Plugins

Meridian loads user plugins, JavaScript modules that export a `Transform`,
from the files `~/.config/meridian/plugins.json` lists and the files in
`~/.config/meridian/plugins/`. Blood Meridian cannot run JavaScript, so it runs
known plugins as native Blood ports instead, and skips the rest with a warning
until a JavaScript plugin host exists (plan task L3).

The specification is upstream's: `upstream/src/proxy/plugins/SPEC.md`,
`upstream/PLUGINS.md`, and `upstream/.agents/references/api-contract.md`.

## Loading

Loading follows `loadPlugins` (`upstream/src/proxy/plugins/loader.ts`) step for
step:

- `plugins.json` entries come first, in file order, then every other `.js` or
  `.ts` file in the plugin directory. A relative entry counts only when the
  plugin directory holds that file; an absolute entry always counts.
- An entry is enabled only when its `enabled` value is truthy, so an entry
  without `enabled` is listed as disabled.
- A repeated plugin name is reported as `Skipped: duplicate plugin name "<name>"`.
- An entry whose `path` is not a string throws Node's `TypeError`. As upstream,
  the previous plugins stay loaded, but their statistics are already reset.
- Adapter built-in transforms run first, then active plugins in load order,
  each scoped by its `adapters` list.

The code lives in these files:

| File | Contents |
| --- | --- |
| `plugin_loader.blood` | Ordering, resolution, log lines, and the `/plugins/list` and `/plugins/reload` bodies. |
| `plugin_io.blood` | The thin I/O layer: list the directory, read `plugins.json`, probe each file. |
| `plugin_package.blood` | The package a plugin file belongs to (upstream's `findPluginPackage`). |
| `plugin_registry.blood` | The native registry and the identity rule. |
| `plugin_validation.blood` | `validateTransform`, for native transforms and for exports the JavaScript host will report. |
| `plugin_stats.blood` | Per-plugin hook counters, durations, and the last error. |
| `plugin_runtime.blood` | Pipeline runners that keep those statistics. |
| `plugin_opencode_scrub.blood` | The native `opencode-scrub`. |

## Plugin identity

A `plugins.json` entry runs as a native port only when all of these hold:

1. The file exists. Symbolic links are followed to the file `import` would run.
2. The nearest `package.json` above that file names a package, found the way
   upstream's plugin update check finds it: name-less `package.json` files
   (build markers such as `{"type":"module"}`) are skipped, and the search
   never reaches the home directory, the plugin directory, or a directory
   above either.
3. The registry has a port of that package name at exactly the installed
   `version`.
4. The file is the module the port was made from, relative to the package
   root (`dist/index.js` for `opencode-scrub`).
5. Every file the module's behaviour comes from has the SHA-256 of the
   published release (`dist/index.js` and `dist/scrub.js`).

Any other file is listed with status `error`, the error
`Needs the JavaScript plugin host: <reason>`, and a warning on stderr:

```text
[PLUGIN] Skipped "<path>": it needs the JavaScript plugin host, which Blood Meridian does not have yet (<reason>)
```

The reasoning for each part of the rule:

- **The package, not the file name or the plugin's `name`.** The `name` a
  plugin exports is only known after running it, and file names are the
  user's choice. The package name is the identity npm and Meridian's own
  update check already use.
- **An exact version.** A port is checked byte for byte against one release.
  Later `opencode-scrub` releases change the scrub rules (0.2.1 adds
  OhMyOpenCode 4.x rules and keeps the working directory; 0.3.0 adds a
  minimal mode), so running the 0.2.0 port in their place would silently
  change what reaches Claude.
- **File hashes.** A locally edited copy keeps its name and version. Running
  the port in its place would ignore the edit; the hash check sends it to the
  JavaScript host instead.
- **The module path.** A different module of the same package exports
  something else (`dist/scrub.js` exports a function, not a `Transform`).

Upgrading the plugin therefore needs a new port. Until it exists, the upgraded
plugin is skipped with a warning naming the version the port covers.

## Differences from Meridian

These differences are deliberate or unavoidable:

- A file with no port is not loaded. It appears on `/plugins` with status
  `error` and counts as an error in the `Plugins loaded` line.
- A missing file reports `Failed to load: Cannot find module '<path>'`. Node
  adds `imported from <Meridian's own file>`, which has no Blood equivalent.
- Directory listings come back sorted by name. Node returns `readdirSync`
  order, which on APFS is usually but not always sorted. Order only matters
  for files not listed in `plugins.json`.
- The pipeline runners in `transform_core.blood` cannot report a successful
  call or its duration. `plugin_runtime.blood` therefore has its own runners
  that keep statistics; the server should call those for plugin hooks.
- Plugin update checks (`pluginUpdateCheck.ts`) are not ported here.
- Upstream computes a warning for `adapters` names no adapter has, and never
  logs it. Blood Meridian computes it too, and also does not log it.

## The JavaScript plugin host

A plugin with no native port runs in the JavaScript plugin host: a small
program, [`plugin-host/host.mjs`](../plugin-host/host.mjs), that Blood
Meridian runs under Node or Bun. It has no dependencies, no static imports
and no top-level await, so it runs as `node -e <source>` or `bun -e <source>`.
The binary carries its own copy (`plugin_host_source.blood`, generated by
`tools/goldens/plugin-host/embed.ts`, and checked against `host.mjs` by a
test), so nothing is installed beside it.

### When it runs

The host is a thread (`run_plugin_host` in `plugin_host_proc.blood`) that
starts the process only when a request needs it:

- Loading with the host (`load_plugins_hosted` in
  `plugin_host_loader.blood`) sends it the files that identify as needing it,
  in one batch. When there are none, it asks the host to load nothing, which
  never starts the process and stops one that is running.
- A hosted hook call starts it again after a crash.

Without a runtime, or when the host cannot start, those plugins are listed
with status `error`, the error `Needs the JavaScript plugin host: <why>`, and
the warning `[PLUGIN] Skipped "<path>": it needs the JavaScript plugin host,
which is unavailable: <why> (<reason>)`.

### Finding the runtime

Upstream has no setting that names Node: it runs `node` from `PATH`
(`sdkProcessGate.ts`, `sessionLifecycle.ts`). The host therefore runs `node`
from `PATH`, then `bun` from `PATH` if there is no `node`. Node 22 or later
is supported, as Meridian's `engines` field requires. As in Meridian,
TypeScript plugins load only where the runtime strips types: always under
Bun, and under Node versions that do so by default.

### Loading and validation

The host imports each file exactly as `loadPlugins` does: the raw path with
the `?t=<Date.now()>-<counter>` cache-buster (a `file://` URL on Windows),
`mod.default ?? mod`, and an array export taken item by item. It reports
each export's shape (`typeof`, `name`, the type of each known hook,
`adapters`, `description`, `version`), and Blood Meridian validates it with
`validate_export`, then deduplicates and registers it in load order with the
native exports, as `loadPlugins` does. An import that throws is listed as
`Failed to load: <message>`, the runtime's own message.

### Calls

The hosted runners in `plugin_host_runtime.blood`
(`run_request_hook_hosted`, `run_session_hook_hosted`,
`run_response_hook_hosted`, `run_telemetry_hook_hosted`) are upstream's
`runTransformHook` and `runObserveHook` with the plugin statistics. A hosted
plugin's hooks are stubs that return `HOSTED_HOOK`; the runner sends those to
the host through the `PluginHost` service (`PluginHost.Live` over the host
thread's channel; `PluginHost.Absent` when there is none). The metered
runners in `plugin_runtime.blood` are the hosted runners with
`PluginHost.Absent`.

The host thread runs one request at a time, so hook calls are serialised, as
upstream's single-threaded pipeline runs them. In the host, each call follows
`runTransformHook`:

- The scoping check is upstream's own, `transform.adapters &&
  !transform.adapters.includes(adapterName)`, so an `adapters` value that is
  not an array behaves as it does in Meridian.
- The hook runs synchronously as `fn.call(transform, ctx)`, timed with
  `performance.now()`. That duration is what the statistics record.
- A throw returns `err.message` (or `String(err)`); the runner keeps the
  previous context, records the error, and reports the failure for the
  `[PLUGIN] Transform "<name>" threw in <hook>: <message>` line.
- Upstream does not await hooks, so neither does the host: an async hook's
  Promise is the result. A rejected Promise is logged as Meridian's process
  handler logs it, `[PROXY] Unhandled rejection (recovered): <message>`.
- Upstream sets no time limit on a hook, so the host sets none.

### Contexts

A context travels as JSON in the shape upstream's plugins see. The fields JSON
cannot carry travel as markers that the host turns back into JavaScript
values: `body` (returned by identity), `headers` (a real `Headers`),
`sdkHooks`, and `extractFileChangesFromToolUse` (functions that run in Blood
Meridian and throw if a plugin calls them). A result field that is still the
value the host made comes back as a marker, and Blood Meridian keeps its own
value.

The host keeps each result. When the next hosted hook in the same pipeline
run gets a context that nothing changed in between, Blood Meridian names that
result instead, so the hook receives the very value upstream would pass on,
including a Promise, `undefined`, or fields JSON cannot hold.

### Output

The protocol owns the host's stdout. What a plugin writes there
(`console.log`, `process.stdout.write`) is forwarded and written to Blood
Meridian's stdout. The host's stderr (`console.error`, the rejection lines)
goes to Blood Meridian's stderr.

### Crashes

When the process exits, the call in flight fails with `the JavaScript plugin
host exited with code <n> during the call`, which the pipeline logs and counts
as a throw. The next call that needs the host starts it again after a
back-off that doubles from 250 ms to 30 s, and resets once a process has
lived a minute. Calls inside the back-off fail with `the JavaScript plugin
host exited and restarts in <n> ms`. A restarted host imports the same files
again and reactivates the same plugins before it answers, so module
top-level code runs again; in Meridian a crashing plugin takes down the whole
process instead.

### Protocol

The protocol is newline-delimited JSON, one object per line. On start the
host writes `{"ready":true,"protocol":1,"runtime":"node"|"bun","version":"..."}`.
Requests carry a numeric `id`, and each reply repeats it; replies come in
request order:

| Request | Reply |
| --- | --- |
| `{"id":1,"op":"load","modules":[{"path":"/abs/a.js"}]}` | `{"id":1,"ok":true,"modules":[{"ok":true,"exports":[<shape>]} or {"ok":false,"error":"Failed to load: ..."}]}`. A load replaces the previous modules. |
| `{"id":2,"op":"activate","plugins":[{"name":"p","module":0,"export":0}]}` | `{"id":2,"ok":true}`. Names the active plugins. |
| `{"id":3,"op":"call","plugin":"p","hook":"onRequest","adapter":"opencode","ctx":{...},"ref":7}` | `{"id":3,"ok":true,"ms":0.12,"kind":"object","ref":8,"ctx":{...}}`, `{"id":3,"ok":true,"skipped":true}`, or `{"id":3,"ok":false,"ms":0.1,"error":"..."}` for a throw. `ref` is optional. |
| `{"id":4,"op":"ping"}` | `{"id":4,"ok":true}`, after pending timers run. |

An export shape is `{"typeOf","isNull","nameType","name","hookTypes":[[hook,type]],"adapters"?,"adaptersNotArray"?,"description"?,"version"?}`.
`kind` is the JavaScript kind of the hook's result (`object`, `promise`,
`undefined`, ...). A reply with `"host":true` is the host's own failure (an
unknown plugin or request), not a throw. The context markers are
`{"$bm":"keep","value":v}`, `{"$bm":"headers","entries":[[name,value]]}`,
`{"$bm":"fn"}`, `{"$bm":"opaque","value":template}` and, in results,
`{"$bm":"same","key":field}`. Output a plugin writes to stdout arrives as
`{"stdout":"text"}` between replies. The host exits when its stdin ends.

### Parity

`plugin_host_tests.blood` runs the fixtures in `test-fixtures/plugins/`
(every hook, async hooks, a throwing hook, a slow hook, bad exports,
CommonJS, named exports, TypeScript, adapter scoping, output, and a plugin
that edits the system prompt) through Blood Meridian and the host under Bun,
and compares contexts, `/plugins/list` bodies, statistics and log lines byte
for byte with what upstream's loader and pipeline make of them
(`test-fixtures/plugins/golden.json`), with durations and timestamps masked.
It also runs the main scenario under Node, and tests crashes, restarts, and a
missing runtime. `plugin_host_scrub_tests.blood` runs the published
opencode-scrub 0.2.0 in the host and checks it against the native port and
upstream. To regenerate the goldens or run that check, see
[`tools/goldens/plugin-host/README.md`](../tools/goldens/plugin-host/README.md).

### Differences from Meridian

These differences are deliberate or unavoidable:

- Blood Meridian holds a context in typed fields. A hook result that is not an
  object (an async hook's Promise, `undefined`) reaches native code and the
  request handler with every field as `undefined` reads: empty strings and
  lists, `false`, and no system prompt. Upstream fails such a request for its
  empty history either way. Hosted hooks after it get the real value.
- A field of a type the context cannot hold reads as `undefined` would (a
  non-string `model` is `""`, non-strings in `blockedTools` are dropped). A
  plugin-built `sdkHooks` is dropped, and a replaced
  `extractFileChangesFromToolUse` is cleared, because Blood Meridian cannot
  run JavaScript functions.
- In-place edits to `body` or `headers` are not carried back. Upstream does
  not read either from the context after the pipeline.
- Keys that adapter transforms add come in one fixed order (`coreToolNames`,
  `passthrough`, `sdkHooks`, `settingSources`, `hidesInternalTools`,
  `prefersStreaming`, `extractFileChangesFromToolUse`), which matches the
  built-ins that add them. `Object.keys(ctx)` can differ for other orders.
- A plugin's `description` or `version` that is not a string is not listed;
  an `adapters` value that is not an array is listed as absent, although the
  host still applies it as upstream does.
- A crashing plugin fails its call and the host restarts, where Meridian
  would exit.

## Native ports

### opencode-scrub

`plugin_opencode_scrub.blood` ports `@rynfar/meridian-plugin-opencode-scrub`
0.2.0 by Trevor Walker
([source](https://github.com/rynfar/meridian-plugin-opencode-scrub)). It has
the same single `onRequest` hook, is scoped to the `opencode` adapter, and
reports the same metadata on `/plugins`: name `opencode-scrub`, version `0.1.0`
(the 0.2.0 package still declares `0.1.0` in its export), and description
"Strip opencode-identifying fingerprints from the system prompt before it
reaches Claude".

Each of the plugin's regular expressions is matched by hand with JavaScript
semantics: only the first match of a non-global pattern is replaced, `\s` is
JavaScript's whitespace set, and `\b` treats only ASCII letters, digits and `_`
as word characters. `plugin_opencode_scrub_golden_tests.blood` checks the port
against the published package, byte for byte. To regenerate it, see
[`tools/goldens/plugins/README.md`](../tools/goldens/plugins/README.md).

The port and the embedded copies of the published files are used under the
plugin's licence:

```text
MIT License

Copyright (c) 2026 Trevor Walker

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
