# Plugin golden tests

These scripts regenerate `plugin_opencode_scrub_golden_tests.blood` by running
the published `@rynfar/meridian-plugin-opencode-scrub` 0.2.0 and upstream's own
`transform.ts`, `messages.ts`, `plugins/loader.ts` and `plugins/stats.ts` under
Bun. The Blood port must then match them byte for byte.

They cover:

- The scrub on synthetic system prompts: an OpenCode `anthropic.txt`-style
  prompt, the environment append and its variants, an OhMyOpenCode Sisyphus
  persona with `<omo-env>`, an appended `CLAUDE.md`, prompts the plugin leaves
  alone, and its own output (idempotence).
- The plugin's `onRequest` through upstream's pipeline, from string and
  block-array `system` fields, for OpenCode and for adapters it is not scoped to.
- Upstream's loader against the installed package: `plugins.json` variants,
  disabled and duplicate entries, and symbolic links in `plugins/`. The
  generated tests rebuild each layout in a temporary directory and check that
  Blood Meridian selects the native port and reports the same `/plugins/list`
  and reload bodies.

To regenerate the golden tests, run these commands from the repository root:

```sh
work="$(mktemp -d)"
(cd "$work" && npm pack @rynfar/meridian-plugin-opencode-scrub@0.2.0 && tar xzf rynfar-meridian-plugin-opencode-scrub-0.2.0.tgz)
HOME="$(mktemp -d)" bun tools/goldens/plugins/ref.ts "$work/package" "$PWD/upstream" > "$work/ref.json"
bun tools/goldens/plugins/gen.ts "$work/ref.json" "$work/package" plugin_opencode_scrub_golden_tests.blood
blood test plugin_opencode_scrub_golden_tests.blood
```

`ref.ts` refuses to run unless `HOME` is a temporary directory, so upstream
never reads your real Meridian config. Keep the tarball out of the repository:
`gen.ts` embeds `dist/index.js` and `dist/scrub.js` under the plugin's MIT
licence, and only the identity fields of `package.json` (name, version, type,
main, licence), which are all the loader reads.

0.2.0 shipped no tests of its own. The plugin's later releases add tests, but
they test rules 0.2.0 does not have (OhMyOpenCode 4.x identity blocks and a
kept working directory), so they are not ported.
