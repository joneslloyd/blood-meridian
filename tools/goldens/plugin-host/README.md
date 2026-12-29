# Plugin host golden tests

These scripts check Blood Meridian's JavaScript plugin host
(`plugin-host/host.mjs`) against upstream. See the "JavaScript plugin host"
section of [`docs/plugins.md`](../../../docs/plugins.md).

- `embed.ts` writes `plugin_host_source.blood`, the copy of `host.mjs` the
  binary runs. Run it after editing `host.mjs`; a test fails until you do.
- `ref.ts` runs the scenarios in `test-fixtures/plugins/scenarios.json`
  through upstream's own loader, stats, pipeline and built-in transforms, and
  writes `test-fixtures/plugins/golden.json`, which
  `plugin_host_tests.blood` compares against.
- `scrub-check.sh` fetches the published
  `@rynfar/meridian-plugin-opencode-scrub` 0.2.0 into a temporary directory and
  runs `plugin_host_scrub_tests.blood`, which runs it in the host and checks it
  against the native port and upstream's outputs.

To regenerate and run everything, run these commands from the repository
root:

```sh
bun tools/goldens/plugin-host/embed.ts
HOME="$(mktemp -d)" bun tools/goldens/plugin-host/ref.ts "$PWD/upstream" > test-fixtures/plugins/golden.json
blood test plugin_host_tests.blood plugin_host_wire_tests.blood
tools/goldens/plugin-host/scrub-check.sh
```

`ref.ts` refuses to run unless `HOME` is a temporary directory, so upstream
never reads your real Meridian config. The goldens come from Bun, as upstream
runs from source; the parity tests run the host under Bun for byte-for-byte
comparison, and the main scenario again under Node, where error messages are
Node's own.
