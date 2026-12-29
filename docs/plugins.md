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
